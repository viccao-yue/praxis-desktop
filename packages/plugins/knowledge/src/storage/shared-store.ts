import {
  existsSync, linkSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  ingestRuleRecordSchema,
  kbChunkRecordSchema,
  kbDocumentRecordSchema,
  kbFolderRecordSchema,
  type KbFolderRecord,
  kbDefaultSelectionRecordSchema,
  kbSelectionRecordSchema,
  kbSessionRecordSchema,
  kbVectorRecordSchema,
  knowledgeBaseRecordSchema,
  standaloneDocSchema,
  type IngestRuleRecord,
  type KbChunkRecord,
  type KbDocumentRecord,
  type KbDefaultSelectionRecord,
  type KbSelectionRecord,
  type KbSessionRecord,
  type KbVectorRecord,
  type KnowledgeBaseRecord,
  type StandaloneDocRecord,
} from './domain.js';

/**
 * 共享知识库的落盘层：一个目录、一把文件锁、每次读都看 mtime。
 *
 * 为什么不用官方 `ctx.storageDomain`：它是**每进程**语义——打开时把整份单元读进
 * 内存，之后不再回读磁盘。Web 是一成员一 Host 进程（[B1-002]），两个成员的上传
 * 会各自覆盖自己内存里的旧快照，最后写入者把另一个人的记录整段抹掉；`single`
 * 布局的整文件重写更是必丢。原始设计（`praxis_web`）是单机单人，从来没有跨进程
 * 读者，所以这个缺陷在那里不会显形。
 *
 * 本实现的语义因此固定为三条：
 * 1. **读路径**：每次 `get` / `entries` / `keys` / `size` 先比文件（或目录）的
 *    `mtimeMs:size` 指纹，变了就重读。任何进程写的记录，其他进程下一次读就能看见。
 * 2. **写路径**：拿 lockfile → **在锁内重新读盘** → 只改这一条 → 同目录临时文件
 *    `rename` 原子替换 → 释放锁。两个人的并发上传因此是「各自读最新、各加一条」，
 *    不是互相覆盖。
 * 3. **锁不会永久卡死**：持有者持续刷新 mtime，超过 `STALE_MS` 未刷新即夺锁；
 *    等待超过 `TIMEOUT_MS` 明确抛错。
 *
 * 布局（全部在 `storageRoot` 之下）：
 * ```
 * <root>/index/<table>.json                     # 整表一个对象（库/规则/会话/勾选）
 * <root>/index/<table>/<key>.json               # 一条一个文件（文档/分块/向量/正文）
 * <root>/objects/<docId>/<revId>/original.<ext> # 原件，只写不改
 * <root>/locks/<table>.lock                     # 表级互斥
 * ```
 */

/** mtime 超过这个时长没刷新即认为持有者已死。 */
const STALE_MS = 10_000;
/** 持有者刷新 mtime 的间隔。 */
const HEARTBEAT_MS = 2_000;
/** 等锁上限；超时明确失败，不静默跳过写入。 */
const TIMEOUT_MS = 15_000;
/** 轮询间隔（带抖动，避免同步抢锁）。 */
const RETRY_MS = 8;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 目录名/文件名安全化：与 storage-domain 的 per-record key 规则保持一致。 */
const safePart = (value: string): string => {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]+/g, '-');
  if (sanitized && /[^_-]/.test(sanitized)) return sanitized;
  // 纯非法字符的键会全部塌缩成同一个桶——用稳定哈希兜底。
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `k-${hash.toString(16).padStart(8, '0')}`;
};

/** `mtimeMs:size` 指纹；文件不存在返回 `absent`。 */
const fingerprintOf = (path: string): string => {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'absent';
  }
};

const temporaryFor = (path: string): string => `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;

/** Windows 上目标文件正被其他进程（杀毒、索引、并发读者）短暂占用时 rename 会报这些码，重试即可。 */
const TRANSIENT_RENAME = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 10;
const transient = (error: unknown): boolean => TRANSIENT_RENAME.has((error as NodeJS.ErrnoException).code ?? '');
const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const renameRetrySync = (from: string, to: string): void => {
  for (let attempt = 1; ; attempt += 1) {
    try { renameSync(from, to); return; } catch (error) {
      if (!transient(error) || attempt >= RENAME_ATTEMPTS) throw error;
      pause(attempt * 5);
    }
  }
};

const renameRetry = async (from: string, to: string): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try { await rename(from, to); return; } catch (error) {
      if (!transient(error) || attempt >= RENAME_ATTEMPTS) throw error;
      await sleep(attempt * 5);
    }
  }
};

/** 同目录临时文件 + rename：读者要么看到旧内容，要么看到新内容，绝无半截 JSON。 */
const writeAtomicSync = (path: string, content: string): void => {
  const temporary = temporaryFor(path);
  writeFileSync(temporary, content, 'utf8');
  try {
    renameRetrySync(temporary, path);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* best effort */ }
    throw error;
  }
};

const writeAtomic = async (path: string, content: string): Promise<void> => {
  const temporary = temporaryFor(path);
  await writeFile(temporary, content, 'utf8');
  try {
    await renameRetry(temporary, path);
  } catch (error) {
    try { await unlink(temporary); } catch { /* best effort */ }
    throw error;
  }
};

/**
 * 跨进程文件锁。
 *
 * - 互斥原语是 `wx` 排他创建；锁文件内容是持有者 token。
 * - 持有期间每 `HEARTBEAT_MS` 刷新 mtime，慢操作不会被误判过期。
 * - 夺锁先把过期锁 rename 成唯一墓碑名（只有一个等待者能成功），再核对墓碑仍是过期的；
 *   若抢到的其实是刚建的新锁，用 `link` 原样放回。
 * - 释放只删 token 仍是自己的锁，绝不删别人的。
 * - 同一进程内的并发调用先在 `tail` 上排队，不会两个异步写同时以为自己持锁。
 */
export class FileLock {
  private token?: string;
  private heartbeat?: ReturnType<typeof setInterval>;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  private async acquire(): Promise<void> {
    mkdirSync(join(this.path, '..'), { recursive: true });
    const token = `${process.pid}.${randomBytes(8).toString('hex')}`;
    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      try {
        writeFileSync(this.path, token, { flag: 'wx' });
        this.token = token;
        this.heartbeat = setInterval(() => {
          try { const now = new Date(); utimesSync(this.path, now, now); } catch { /* 下次释放时核对 token */ }
        }, HEARTBEAT_MS);
        this.heartbeat.unref();
        return;
      } catch (error) {
        // Windows 上另一个进程刚删掉 lockfile 的瞬间，`wx` 可能报 EPERM/EBUSY 而不是
        // EEXIST（杀毒与索引进程也会短暂占用）。它们是**同一个"没抢到锁"的语义**，
        // 重试即可；其它错误照旧抛出去。
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && !transient(error)) throw error;
      }
      if (this.breakIfStale(token)) continue;
      if (Date.now() > deadline) {
        throw new Error(`knowledge/store-lock-timeout: 等待 ${this.path} 超过 ${TIMEOUT_MS}ms`);
      }
      await sleep(RETRY_MS + Math.floor(Math.random() * RETRY_MS));
    }
  }

  /** 返回 true 表示锁已不在（被释放或被夺），可以立刻重试。 */
  private breakIfStale(token: string): boolean {
    let mtime: number;
    try { mtime = statSync(this.path).mtimeMs; } catch { return true; }
    if (Date.now() - mtime <= STALE_MS) return false;
    const grave = `${this.path}.${token}.stale`;
    try { renameSync(this.path, grave); } catch { return true; }
    try {
      if (Date.now() - statSync(grave).mtimeMs <= STALE_MS) {
        try { linkSync(grave, this.path); } catch { /* 已有新持有者 */ }
        return false;
      }
      return true;
    } finally {
      rmSync(grave, { force: true });
    }
  }

  private release(): void {
    clearInterval(this.heartbeat);
    try {
      if (readFileSync(this.path, 'utf8') === this.token) unlinkSync(this.path);
    } catch { /* 已不在 */ }
    this.token = undefined;
  }

  withLock<T>(body: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(async () => {
      await this.acquire();
      try {
        return await body();
      } finally {
        this.release();
      }
    });
    this.tail = run.catch(() => undefined);
    return run;
  }
}

/**
 * 知识库表的最小读写面（与官方 `KvTable` 结构兼容，调用点无需改签名）。
 *
 * 写方法全部是「锁内重读 + 单条改动 + 原子替换」，读方法全部先比指纹。
 */
export interface KnowledgeTable<K extends string, V> {
  get(key: K): V | undefined;
  entries(): IterableIterator<[K, V]>;
  keys(): IterableIterator<K>;
  readonly size: number;
  put(key: K, value: V): Promise<void>;
  delete(key: K): Promise<boolean>;
  deleteMany(keys: readonly K[]): Promise<number>;
  update(key: K, fn: (current: V) => V): Promise<V>;
  /**
   * 锁内批量更新（M2ex）：一次加锁、逐条重读、逐条原子替换。缺失的键跳过。
   *
   * 存在的意义是别把「多选移动 20 篇文档」做成 20 次加锁——那会在两次之间对外
   * 暴露「移了一半」的中间态（B2-004）。
   */
  updateMany(keys: readonly K[], fn: (current: V, key: K) => V): Promise<number>;
  /**
   * 锁内事务（M2ex）：在表锁持有期间拿到一个不受锁影响的视图，跨记录读写。
   *
   * 重名判定必须与写入在同一次加锁内完成，否则两个成员同时上传同名文件时会同时
   * 通过检查再互相覆盖。回调抛错即视为放弃：整表视图（`SingleJsonTable`）不落盘。
   */
  transaction<T>(body: (tx: KnowledgeTransaction<K, V>) => Promise<T> | T): Promise<T>;
}

/**
 * 锁内事务视图：只在 `transaction` 的回调里有效，操作的是锁持有期间的快照。
 *
 * `put`/`delete` 立刻生效（同一回调内后续 `get` 看得到），但不单独抢锁——这就是它
 * 与表方法 `put` 的区别，也是回调里**不能**再调表方法的原因（会死锁）。
 */
export interface KnowledgeTransaction<K extends string, V> {
  get(key: K): V | undefined;
  entries(): readonly (readonly [K, V])[];
  put(key: K, value: V): Promise<void>;
  delete(key: K): Promise<boolean>;
}

/** 坏记录搬走后仍然让表可用：把内容留在 `.invalid` 兄弟文件里供人工核对。 */
const quarantine = (path: string): void => {
  try {
    renameSync(path, `${path}.invalid`);
  } catch {
    try { rmSync(path, { force: true }); } catch { /* best effort */ }
  }
};

/** 记录文件的信封：键随记录一起存，文件名只是定位手段。 */
interface RecordEnvelope<V> { readonly key: string; readonly value: V }

/** 一条记录一个文件（文档 / 分块 / 向量 / 正文这类量大且可弃的表）。 */
export class RecordJsonTable<K extends string, V> implements KnowledgeTable<K, V> {
  private readonly directory: string;
  private readonly fileOf: (key: K) => string;
  private readonly cache = new Map<string, { fingerprint: string; key: K; value: V }>();
  private readonly lock: FileLock;
  private listingFingerprint = 'absent';
  private listing: string[] = [];

  constructor(
    root: string,
    private readonly name: string,
    private readonly parse: (raw: unknown) => V,
    private readonly log: (message: string) => void,
  ) {
    this.directory = join(root, 'index', name);
    this.fileOf = (key) => join(this.directory, `${safePart(key)}.json`);
    this.lock = new FileLock(join(root, 'locks', `${name}.lock`));
    mkdirSync(this.directory, { recursive: true });
  }

  /** 目录列表只在目录指纹变化时重建；单条内容每次按文件指纹判断。 */
  private refreshListing(): string[] {
    const fingerprint = fingerprintOf(this.directory);
    if (fingerprint !== this.listingFingerprint) {
      this.listingFingerprint = fingerprint;
      this.listing = readdirSync(this.directory).filter((entry) => entry.endsWith('.json'));
    }
    return this.listing;
  }

  private readOne(path: string): { key: K; value: V } | undefined {
    const fingerprint = fingerprintOf(path);
    if (fingerprint === 'absent') {
      this.cache.delete(path);
      return undefined;
    }
    const cached = this.cache.get(path);
    if (cached && cached.fingerprint === fingerprint) return cached;
    let entry: { fingerprint: string; key: K; value: V };
    try {
      const envelope = JSON.parse(readFileSync(path, 'utf8')) as RecordEnvelope<unknown>;
      entry = { fingerprint, key: envelope.key as K, value: this.parse(envelope.value) };
    } catch (error) {
      this.log(`knowledge-store: ${this.name} 记录 ${path} 校验失败，已隔离（${error instanceof Error ? error.message : String(error)}）`);
      quarantine(path);
      this.cache.delete(path);
      this.listingFingerprint = 'absent';
      return undefined;
    }
    this.cache.set(path, entry);
    return entry;
  }

  get(key: K): V | undefined {
    return this.readOne(this.fileOf(key))?.value;
  }

  entries(): IterableIterator<[K, V]> {
    const pairs: [K, V][] = [];
    for (const entry of this.refreshListing()) {
      const record = this.readOne(join(this.directory, entry));
      if (record) pairs.push([record.key, record.value]);
    }
    return pairs.values();
  }

  keys(): IterableIterator<K> {
    return [...this.entries()].map(([key]) => key).values();
  }

  get size(): number {
    return [...this.entries()].length;
  }

  async put(key: K, value: V): Promise<void> {
    await this.lock.withLock(async () => {
      const path = this.fileOf(key);
      await writeAtomic(path, JSON.stringify({ key, value } satisfies RecordEnvelope<V>));
      this.cache.set(path, { fingerprint: fingerprintOf(path), key, value });
      this.listingFingerprint = 'absent';
    });
  }

  async delete(key: K): Promise<boolean> {
    return this.lock.withLock(async () => {
      const path = this.fileOf(key);
      if (!existsSync(path)) return false;
      await unlink(path);
      this.cache.delete(path);
      this.listingFingerprint = 'absent';
      return true;
    });
  }

  async deleteMany(keys: readonly K[]): Promise<number> {
    return this.lock.withLock(async () => {
      let removed = 0;
      for (const key of new Set(keys)) {
        const path = this.fileOf(key);
        if (!existsSync(path)) continue;
        await unlink(path);
        this.cache.delete(path);
        removed += 1;
      }
      if (removed > 0) this.listingFingerprint = 'absent';
      return removed;
    });
  }

  async update(key: K, fn: (current: V) => V): Promise<V> {
    return this.lock.withLock(async () => {
      const path = this.fileOf(key);
      // 锁内重读：另一进程可能刚写过这条，必须基于最新值合并。
      this.cache.delete(path);
      const current = this.readOne(path)?.value;
      if (current === undefined) throw new Error(`knowledge/store-missing-key: ${this.name}/${String(key)}`);
      const next = fn(current);
      await writeAtomic(path, JSON.stringify({ key, value: next } satisfies RecordEnvelope<V>));
      this.cache.set(path, { fingerprint: fingerprintOf(path), key, value: next });
      this.listingFingerprint = 'absent';
      return next;
    });
  }

  async updateMany(keys: readonly K[], fn: (current: V, key: K) => V): Promise<number> {
    return this.lock.withLock(async () => {
      let updated = 0;
      for (const key of new Set(keys)) {
        const path = this.fileOf(key);
        this.cache.delete(path);
        const current = this.readOne(path)?.value;
        if (current === undefined) continue;
        const next = fn(current, key);
        await writeAtomic(path, JSON.stringify({ key, value: next } satisfies RecordEnvelope<V>));
        this.cache.set(path, { fingerprint: fingerprintOf(path), key, value: next });
        updated += 1;
      }
      if (updated > 0) this.listingFingerprint = 'absent';
      return updated;
    });
  }

  transaction<T>(body: (tx: KnowledgeTransaction<K, V>) => Promise<T> | T): Promise<T> {
    return this.lock.withLock(async () => {
      const tx: KnowledgeTransaction<K, V> = {
        get: (key) => {
          const path = this.fileOf(key);
          this.cache.delete(path);
          return this.readOne(path)?.value;
        },
        entries: () => {
          const pairs: (readonly [K, V])[] = [];
          for (const entry of this.refreshListing()) {
            const record = this.readOne(join(this.directory, entry));
            if (record) pairs.push([record.key, record.value] as const);
          }
          return pairs;
        },
        put: async (key, value) => {
          const path = this.fileOf(key);
          await writeAtomic(path, JSON.stringify({ key, value } satisfies RecordEnvelope<V>));
          this.cache.set(path, { fingerprint: fingerprintOf(path), key, value });
          this.listingFingerprint = 'absent';
        },
        delete: async (key) => {
          const path = this.fileOf(key);
          if (!existsSync(path)) return false;
          await unlink(path);
          this.cache.delete(path);
          this.listingFingerprint = 'absent';
          return true;
        },
      };
      return body(tx);
    });
  }
}

/** 整表一个 JSON 对象（库 / 规则 / 问答会话 / 勾选这类小而常改的表）。 */
export class SingleJsonTable<K extends string, V> implements KnowledgeTable<K, V> {
  private readonly path: string;
  private readonly lock: FileLock;
  private cache?: { fingerprint: string; doc: Record<string, V> };

  constructor(
    root: string,
    private readonly name: string,
    private readonly parse: (raw: unknown) => V,
    private readonly log: (message: string) => void,
  ) {
    this.path = join(root, 'index', `${name}.json`);
    this.lock = new FileLock(join(root, 'locks', `${name}.lock`));
    mkdirSync(join(root, 'index'), { recursive: true });
  }

  private readDoc(force = false): Record<string, V> {
    const fingerprint = fingerprintOf(this.path);
    if (fingerprint === 'absent') {
      this.cache = { fingerprint, doc: {} };
      return this.cache.doc;
    }
    if (!force && this.cache && this.cache.fingerprint === fingerprint) return this.cache.doc;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>;
    } catch (error) {
      // 整表损坏是重伤：绝不静默清空（那会「看起来一切正常地」丢光所有库）。
      throw new Error(`knowledge/store-unreadable: ${this.path}（${error instanceof Error ? error.message : String(error)}）`);
    }
    const doc: Record<string, V> = {};
    for (const [key, value] of Object.entries(raw)) {
      try {
        doc[key] = this.parse(value);
      } catch (error) {
        this.log(`knowledge-store: ${this.name}/${key} 校验失败，已跳过（${error instanceof Error ? error.message : String(error)}）`);
      }
    }
    this.cache = { fingerprint, doc };
    return doc;
  }

  private writeDoc(doc: Record<string, V>): void {
    writeAtomicSync(this.path, JSON.stringify(doc));
    this.cache = { fingerprint: fingerprintOf(this.path), doc };
  }

  get(key: K): V | undefined {
    return this.readDoc()[key];
  }

  entries(): IterableIterator<[K, V]> {
    return (Object.entries(this.readDoc()) as [K, V][]).values();
  }

  keys(): IterableIterator<K> {
    return (Object.keys(this.readDoc()) as K[]).values();
  }

  get size(): number {
    return Object.keys(this.readDoc()).length;
  }

  async put(key: K, value: V): Promise<void> {
    await this.lock.withLock(() => {
      const doc = this.readDoc(true);
      doc[key] = value;
      this.writeDoc(doc);
    });
  }

  async delete(key: K): Promise<boolean> {
    return this.lock.withLock(() => {
      const doc = this.readDoc(true);
      if (!(key in doc)) return false;
      delete doc[key];
      this.writeDoc(doc);
      return true;
    });
  }

  async deleteMany(keys: readonly K[]): Promise<number> {
    return this.lock.withLock(() => {
      const doc = this.readDoc(true);
      let removed = 0;
      for (const key of new Set(keys)) {
        if (!(key in doc)) continue;
        delete doc[key];
        removed += 1;
      }
      if (removed > 0) this.writeDoc(doc);
      return removed;
    });
  }

  async update(key: K, fn: (current: V) => V): Promise<V> {
    return this.lock.withLock(() => {
      const doc = this.readDoc(true);
      const current = doc[key];
      if (current === undefined) throw new Error(`knowledge/store-missing-key: ${this.name}/${String(key)}`);
      const next = fn(current);
      doc[key] = next;
      this.writeDoc(doc);
      return next;
    });
  }

  async updateMany(keys: readonly K[], fn: (current: V, key: K) => V): Promise<number> {
    return this.lock.withLock(() => {
      const doc = this.readDoc(true);
      let updated = 0;
      for (const key of new Set(keys)) {
        const current = doc[key];
        if (current === undefined) continue;
        doc[key] = fn(current, key);
        updated += 1;
      }
      if (updated > 0) this.writeDoc(doc);
      return updated;
    });
  }

  transaction<T>(body: (tx: KnowledgeTransaction<K, V>) => Promise<T> | T): Promise<T> {
    return this.lock.withLock(async () => {
      const doc = this.readDoc(true);
      let dirty = false;
      const tx: KnowledgeTransaction<K, V> = {
        get: (key) => doc[key],
        entries: () => Object.entries(doc) as unknown as (readonly [K, V])[],
        put: (key, value) => {
          doc[key] = value;
          dirty = true;
          return Promise.resolve();
        },
        delete: (key) => {
          if (!(key in doc)) return Promise.resolve(false);
          delete doc[key];
          dirty = true;
          return Promise.resolve(true);
        },
      };
      // 回调抛错即放弃：整表一次落盘，没有「写了一半」的中间态。
      const result = await body(tx);
      if (dirty) this.writeDoc(doc);
      return result;
    });
  }
}

/**
 * 一个库的**结构操作锁**（M2ex）：文件夹新建/改名/移动、多选移动、非空删除、
 * 以及上传时的重名判定，全部走这一把跨进程锁。
 *
 * 为什么不是表锁：结构操作要同时读写 `folders` 与 `documents` 两张表，而表锁是
 * 一表一把、不可重入的。用一把库级结构锁把整段操作框住，表方法照常在内部抢自己的
 * 表锁（**锁序恒为 结构锁 → 表锁**，不存在反向获取，因此不会死锁）。
 *
 * 重名判定必须落在锁内：两个成员同时上传同名文件时，检查与写入之间只要有缝隙，
 * 后写的一方就会静默覆盖前一方——这正是 `onConflict` 三态要挡住的事。
 */
export function openStructuralLock(root: string, kbId: string): FileLock {
  const name = kbId.replace(/[^a-zA-Z0-9_-]+/g, '-');
  return new FileLock(join(root, 'locks', `structure-${name}.lock`));
}

/** 一个 `storageRoot` 打开出来的整套表。 */
export interface KnowledgeStore {
  readonly root: string;
  readonly objects: ObjectStore;
  readonly bases: KnowledgeTable<string, KnowledgeBaseRecord>;
  readonly rules: KnowledgeTable<string, IngestRuleRecord>;
  readonly sessions: KnowledgeTable<string, KbSessionRecord>;
  readonly selections: KnowledgeTable<string, KbSelectionRecord>;
  readonly defaults: KnowledgeTable<string, KbDefaultSelectionRecord>;
  readonly documents: KnowledgeTable<string, KbDocumentRecord>;
  readonly folders: KnowledgeTable<string, KbFolderRecord>;
  readonly chunks: KnowledgeTable<string, KbChunkRecord>;
  readonly vectors: KnowledgeTable<string, KbVectorRecord>;
  readonly standaloneDocs: KnowledgeTable<string, StandaloneDocRecord>;
}

/**
 * 知识库原件区：`<root>/objects/<docId>/<revId>/original.<ext>`。
 *
 * 三条硬约束：
 * - **不可变**：一个路径写完就不再改，重复写等同空操作（内容寻址语义的简化版）；
 *   因此同一份原件被两个成员同时下载/预览时永远读到同一份字节。
 * - **自持**：原件不再进上传者的私有 `DSH_HOME/library`。成员 A 上传、成员 B 下载
 *   是「全员共库」的最低要求，把原件放在 A 的 home 里做不到这件事。
 * - **不出目录**：`docId` / `revId` / 扩展名全部经 `safePart` 归一化并拒绝 `..`
 *   与绝对路径，越界写直接抛错（`knowledge/store-path-escape`）。
 */
export class ObjectStore {
  constructor(readonly root: string) {}

  private segment(part: string): string {
    if (!part || part === '.' || part === '..' || /[\\/]/.test(part)) {
      throw new Error(`knowledge/store-path-escape: 非法路径片段「${part}」`);
    }
    return safePart(part);
  }

  private extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    const raw = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    return /^[a-z0-9]{1,8}$/.test(raw) ? raw : 'bin';
  }

  /** 写入（或复用）一份原件，返回相对 `objects/` 的路径。 */
  async putOriginal(documentId: string, revisionId: string, fileName: string, bytes: Uint8Array): Promise<string> {
    const relative = join('objects', this.segment(documentId), this.segment(revisionId), `original.${this.extensionOf(fileName)}`);
    const target = join(this.root, relative);
    if (existsSync(target)) return relative;
    mkdirSync(join(this.root, 'objects', this.segment(documentId), this.segment(revisionId)), { recursive: true });
    const temporary = temporaryFor(target);
    await writeFile(temporary, bytes);
    try {
      await renameRetry(temporary, target);
    } catch (error) {
      try { await unlink(temporary); } catch { /* best effort */ }
      throw error;
    }
    return relative;
  }

  /** 相对路径 → 绝对路径（越界直接抛错）。 */
  absolute(relative: string): string {
    const normalized = relative.replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.split('/').some((part) => part === '..' || part === '')) {
      throw new Error(`knowledge/store-path-escape: ${relative}`);
    }
    return join(this.root, ...normalized.split('/'));
  }

  /** 读取原件；路径缺失返回 `undefined`（调用方给出「原件已丢失」的明确提示）。 */
  readOriginal(relative: string): Uint8Array | undefined {
    const target = this.absolute(relative);
    try {
      return new Uint8Array(readFileSync(target));
    } catch {
      return undefined;
    }
  }

  /**
   * 删除一份原件（文档被删除时的生命周期终点）。
   *
   * 「不可变」说的是写入语义：同一个路径的内容永不改写。文档删除后原件不再被任何
   * 记录引用，留着只会白占磁盘，所以随文档一起回收。文件已不存在视为成功。
   */
  async removeOriginal(relative: string): Promise<void> {
    const target = this.absolute(relative);
    // 整个 `objects/<docId>/` 都属于这一份文档：文档删除时连目录一起收掉，
    // 只删文件会留下空壳目录，让「还有几份原件」看起来永远不为零。
    const document = join(target, '..', '..');
    try {
      rmSync(document, { recursive: true, force: true });
      return;
    } catch { /* 目录被别的句柄占着时退回单文件删除 */ }
    try { await unlink(target); } catch { /* 已经不在就是目标状态 */ }
  }
}

/**
 * 打开（必要时首次创建）一个共享知识库存储根。
 *
 * 纯文件系统操作，没有常驻服务、没有第二个进程：谁都能先启动，目录不存在就建。
 */
export function openKnowledgeStore(root: string, log: (message: string) => void): KnowledgeStore {
  mkdirSync(join(root, 'index'), { recursive: true });
  mkdirSync(join(root, 'objects'), { recursive: true });
  mkdirSync(join(root, 'locks'), { recursive: true });
  const single = <K extends string, V>(name: string, parse: (raw: unknown) => V) =>
    new SingleJsonTable<K, V>(root, name, parse, log);
  const records = <K extends string, V>(name: string, parse: (raw: unknown) => V) =>
    new RecordJsonTable<K, V>(root, name, parse, log);
  return {
    root,
    objects: new ObjectStore(root),
    bases: single<string, KnowledgeBaseRecord>('bases', (raw) => knowledgeBaseRecordSchema.parse(raw)),
    rules: single<string, IngestRuleRecord>('rules', (raw) => ingestRuleRecordSchema.parse(raw)),
    sessions: single<string, KbSessionRecord>('sessions', (raw) => kbSessionRecordSchema.parse(raw)),
    selections: single<string, KbSelectionRecord>('selections', (raw) => kbSelectionRecordSchema.parse(raw)),
    defaults: single<string, KbDefaultSelectionRecord>('defaults', (raw) => kbDefaultSelectionRecordSchema.parse(raw)),
    documents: records<string, KbDocumentRecord>('documents', (raw) => kbDocumentRecordSchema.parse(raw)),
    folders: records<string, KbFolderRecord>('folders', (raw) => kbFolderRecordSchema.parse(raw)),
    chunks: records<string, KbChunkRecord>('chunks', (raw) => kbChunkRecordSchema.parse(raw)),
    vectors: records<string, KbVectorRecord>('vectors', (raw) => kbVectorRecordSchema.parse(raw)),
    standaloneDocs: records<string, StandaloneDocRecord>('standalone', (raw) => standaloneDocSchema.parse(raw)),
  };
}
