import * as React from 'react';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { LibraryTreeEntry } from 'workdsh-contracts/library';
import type { IngestRule, KbCitation, KbChunkStrategy, KbConflictPolicy, KbDocument, KbFolder, KbIngestStatus, KbNameConflict, KnowledgeBase } from 'workdsh-contracts/knowledge';
import type { KnowledgeClient, KbPreviewResult } from './management.js';
import { conflictOf } from './management.js';
import { buildManifestCsv, manifestFileName } from './manifest.js';
import { breadcrumbOf, ensureExistingPath, listDirectory } from './explorer.js';
import { ConflictDialog, FolderNameDialog, MoveDialog, type ConflictChoice } from './FolderDialogs.js';
import { Notice } from './components/Notice.js';
import { saveBlob, saveDownloadedFile } from './download.js';
import { kbBaseFromUrl, kbPathFromUrl, withKbPath } from './url.js';
import { kbCss } from './styles.js';

/**
 * Knowledge page: the addressable `main` panel paired with
 * its `sidebar.panellist` entry. Tabs over the SAME Host KnowledgeService
 * (no second state source): 文档状态列表 (`listDocuments`, with per-row 分块预览
 * `previewDocument` and the 「从资料库登记」attach picker), 检索/问答 with the
 * 来源面板 (citations from `search`/`ask`) and 规则编辑 (`getRule`/`updateRule`).
 * The former local-file 分块预览 tab was removed with the v8 semantics: preview
 * addresses an already-ingested document (library revision content), never a
 * freshly picked local file.
 *
 * The page is the full-content surface: unlike the model tools it never
 * truncates citations. Data paths stay single-sourced — every read/write goes
 * through the management bridge (`management.ts`) onto the Host Remote, the
 * actor is the signed-in operator and authorization happens server-side.
 */
type Props = PropsRuntime<'main'> & InjectFace<{
  management: KnowledgeClient;
  focusBase: (kbId: string) => void;
  toggleNavigation: () => void;
}>;

type Tab = 'documents' | 'retrieve' | 'rule';

const DOCUMENT_STATUSES: readonly { readonly value: KbIngestStatus | ''; readonly label: string }[] = [
  { value: '', label: '全部状态' },
  { value: 'pending', label: '待处理' },
  { value: 'parsing', label: '解析中' },
  { value: 'indexing', label: '索引中' },
  { value: 'ready', label: '就绪' },
  { value: 'failed', label: '失败' },
] as const;

/** 切分策略下拉（2026-10-28 需求①）：0.1 服务端仅实现 recursive（chunking.ts 明确
 * 诊断「其余策略按 recursive 执行」），页面只展示 recursive，不再陈列契约保留项。 */
const CHUNK_STRATEGIES: readonly KbChunkStrategy[] = ['recursive'];

const STATUS_LABELS: Readonly<Record<KbIngestStatus, string>> = {
  pending: '待处理', parsing: '解析中', indexing: '索引中', ready: '就绪', failed: '失败',
};

const formatDate = (value: string): string => {
  try { return new Date(value).toLocaleString(); } catch { return value; }
};

/** Read one picked file as canonical base64 (the wire form `documents.upload` requires). */
const fileBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(reader.error ?? new Error('读取文件失败。'));
  reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
  reader.readAsDataURL(file);
});

/**
 * 批量/文件夹上传的登记名。服务端 `cleanDocumentName` 把路径分隔符折成
 * 空格并限制 256 字符，所以这里先折成「a b c.md」保留目录线索，过长时退回文件名，
 * 避免整份文档只因路径太长被拒。
 */
/**
 * 文件夹上传时保留目录结构。
 *
 * 浏览器把相对路径放在 `File.webkitRelativePath`（形如 `动物防疫/2026/预案.pdf`）。
 * 以前这里把 `/` 折成空格塞进文件名，目录层级就永久丢了。现在拆成两份：
 * - `name` 永远是**纯文件名**；
 * - `relativePath` 是**目录部分**（`动物防疫/2026`），由服务端再规范化一次。
 * 单文件上传没有 `webkitRelativePath`，目录部分为 `undefined`（= 根目录）。
 */
const uploadPathOf = (file: File): { name: string; relativePath?: string } => {
  const relative = (file.webkitRelativePath || '').trim().replace(/\\/g, '/');
  if (relative === '') return { name: file.name };
  const segments = relative.split('/').filter((part) => part !== '');
  const directory = segments.slice(0, -1).join('/');
  return directory === '' ? { name: file.name } : { name: file.name, relativePath: directory };
};

/** 兼容旧调用点的纯文件名（进度文案与失败清单用）。 */
const uploadDocumentName = (file: File): string => uploadPathOf(file).name;

/** 文件夹选择必然带上系统垃圾文件；静默跳过，不让它们占用进度与失败清单。 */
const uploadIgnored = (file: File): boolean =>
  /(^|[\\/])(\.[^\\/]*|Thumbs\.db|desktop\.ini)$/i.test(file.webkitRelativePath || file.name);

/**
 * 文档名展示截断：超长文档名会把「就绪/分块预览/删除」等
 * 操作挤出卡片边框——展示层限 32 字符（超出以省略号收尾），完整名保留在
 * title 悬浮提示；服务端登记名与分块不受影响。
 */
const displayDocumentName = (name: string): string =>
  name.length <= 32 ? name : `${name.slice(0, 31)}…`;

/**
 * 跨页面切换存续的上传会话：进度状态放模块级单例并广播给
 * 订阅者。切到其他模块组件卸载后，串行上传请求继续执行；切回知识库页时订阅
 * 重建，进度条与结果摘要恢复显示，不再丢失。kbId 绑定会话——切到其他库不
 * 显示不属于它的进度。
 */
interface UploadSessionState {
  readonly kbId: string;
  readonly total: number;
  readonly done: number;
  readonly current: string;
  readonly failures: readonly { readonly name: string; readonly reason: string }[];
  readonly busy: boolean;
  /** 上传结束后的结果摘要；保留到下一次上传开始，切走再切回仍可见。 */
  readonly result?: {
    readonly ok: number;
    readonly failed: number;
    readonly failures: readonly { readonly name: string; readonly reason: string }[];
  };
}
let uploadSession: UploadSessionState | undefined;
let uploadVersion = 0;
const uploadSessionSubscribers = new Set<() => void>();
/** useSyncExternalStore 订阅面：发布即递增版本号，组件据此重渲染。 */
const subscribeUploadSession = (notify: () => void): (() => void) => {
  uploadSessionSubscribers.add(notify);
  return () => {
    uploadSessionSubscribers.delete(notify);
  };
};
const publishUploadSession = (next: UploadSessionState | undefined): void => {
  uploadSession = next;
  uploadVersion += 1;
  for (const notify of uploadSessionSubscribers) notify();
};

/**
 * 关闭上传结果摘要：结果存于模块级会话。
 * 2026-11-19 修复：关闭后不得退回进度条——结果只在上传结束时产生，此时整段
 * 会话已无进行中进度，直接收起整段会话；仅当仍在 busy（异常路径）时保留进度。
 */
const dismissUploadResult = (kbId: string): void => {
  if (uploadSession === undefined || uploadSession.kbId !== kbId || uploadSession.result === undefined) return;
  publishUploadSession(uploadSession.busy ? { ...uploadSession, result: undefined } : undefined);
};

export function KnowledgePanel({ management, focusBase, toggleNavigation }: Props) {
  const [bases, setBases] = React.useState<readonly KnowledgeBase[]>();
  // 服务端解析的受信主体 id：列表「我的/组织/共享」分区据此判定。
  const [principalId, setPrincipalId] = React.useState<string>();
  // 运行模式：单人模式在标题旁显示徽标。
  const [mode, setMode] = React.useState<'governed' | 'single-user'>('governed');
  // library-optional：资料库缺失时隐藏「从资料库登记」入口并调整提示文案。
  const [libraryAvailable, setLibraryAvailable] = React.useState(true);
  // The base focus is addressable: `?kb=<id>` restores the selection on a cold
  // load; a stale id falls back to the first base once the list arrives.
  const [activeKb, setActiveKb] = React.useState<string | undefined>(() => kbBaseFromUrl(window.location.href));
  const [tab, setTab] = React.useState<Tab>('documents');
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  // 建库：页面按钮与模型 `kb_create` 走同一条服务端 `createBase`。
  const [createOpen, setCreateOpen] = React.useState(false);
  // 「设置」：改当前库的名称/描述，与模型工具同一个 `updateBase`。
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  // 「删除」= 归档：确认弹框持有目标库，服务端幂等，库内数据保留可恢复。
  const [archiveTarget, setArchiveTarget] = React.useState<KnowledgeBase>();
  const [archiveBusy, setArchiveBusy] = React.useState(false);
  const [archiveError, setArchiveError] = React.useState('');
  // 彻底删除：归档分组行的「删除」，不可恢复，二次确认。
  const [purgeTarget, setPurgeTarget] = React.useState<KnowledgeBase>();
  const [purgeBusy, setPurgeBusy] = React.useState('');
  const [purgeError, setPurgeError] = React.useState('');
  // 恢复归档：非破坏性，无需确认弹框；忙时只锁当前行按钮。
  const [restoreBusy, setRestoreBusy] = React.useState('');

  const refreshBases = React.useCallback(async () => {
    try {
      const page = await management.listBases();
      setBases(page.bases);
      setPrincipalId(page.principalId);
      if (page.mode !== undefined) setMode(page.mode);
      if (page.libraryAvailable !== undefined) setLibraryAvailable(page.libraryAvailable);
      setError('');
      setActiveKb((current) => {
        if (current !== undefined && page.bases.some((base) => base.id === current)) return current;
        // 默认落在第一个未归档库，避免归档库成为打开页面时的只读默认项。
        return (page.bases.find((base) => base.status !== 'archived') ?? page.bases[0])?.id;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [management]);

  React.useEffect(() => { void refreshBases(); }, [refreshBases]);

  const activeBase = bases?.find((base) => base.id === activeKb);
  const selectBase = (kbId: string): void => {
    setActiveKb(kbId);
    focusBase(kbId);
  };

  const confirmArchive = async (): Promise<void> => {
    if (archiveTarget === undefined || archiveBusy) return;
    setArchiveBusy(true); setArchiveError('');
    try {
      await management.archiveBase(archiveTarget.id);
      setNotice(`已归档「${archiveTarget.title}」。资料保留，可在「已归档」分组恢复。`);
      setArchiveTarget(undefined);
      await refreshBases();
    } catch (cause) {
      setArchiveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setArchiveBusy(false);
    }
  };

  // 恢复：归档是 metadata-only，恢复只改状态、解除只读，无破坏性，直接执行。
  const restoreBase = async (base: KnowledgeBase): Promise<void> => {
    if (restoreBusy !== '') return;
    setRestoreBusy(base.id); setNotice('');
    try {
      await management.restoreBase(base.id);
      setNotice(`已恢复「${base.title}」。`);
      await refreshBases();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRestoreBusy('');
    }
  };

  const confirmPurge = async (): Promise<void> => {
    if (purgeTarget === undefined || purgeBusy !== '') return;
    setPurgeBusy(purgeTarget.id); setPurgeError('');
    try {
      await management.purgeBase(purgeTarget.id);
      setNotice(`已删除「${purgeTarget.title}」及其全部文档。`);
      if (activeKb === purgeTarget.id) setActiveKb(undefined);
      setPurgeTarget(undefined);
      await refreshBases();
    } catch (cause) {
      setPurgeError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPurgeBusy('');
    }
  };

  // 归档库不留在正常列表里（需求 v9）：收进独立「已归档」分组目录，行内提供「恢复」。
  const visibleBases = (bases ?? []).filter((base) => base.status !== 'archived');
  const archivedBases = (bases ?? []).filter((base) => base.status === 'archived');
  // 列表分区：个人库=我的知识库；组织库单列并标注范围与创建者；
  // 「共享给我的」是防御性兜底（当前服务端枚举只返回组织 scope 的跨主体库）。
  const mineBases = visibleBases.filter((base) => base.owner.scope === 'personal' && base.owner.ownerPrincipalId === principalId);
  const orgBases = visibleBases.filter((base) => base.owner.scope === 'organization');
  const sharedBases = visibleBases.filter((base) => base.owner.scope === 'personal' && base.owner.ownerPrincipalId !== principalId);
  const tabs: [Tab, string][] = [
    ['documents', '文档'],
    ['retrieve', '检索'],
    ['rule', '入库规则'],
  ];

  /** 分组目录渲染：与「已归档」同用 details/summary 折叠语言；组织库行标注来源。 */
  const renderGroup = (label: string, groupBases: readonly KnowledgeBase[], org: boolean) => (
    groupBases.length === 0 ? null : (
      <details className="wd-kb-group" open>
        <summary><span>{label}</span><small>{groupBases.length}</small></summary>
        {groupBases.map((base) => (
          <button
            key={base.id}
            type="button"
            className={`wd-kb-item${base.id === activeKb ? ' selected' : ''}`}
            onClick={() => selectBase(base.id)}
          >
            <strong>{base.title}</strong>
            <small>{org ? `组织库 · 创建者 ${base.owner.ownerPrincipalId}` : formatDate(base.createdAt)}</small>
          </button>
        ))}
      </details>
    )
  );

  return (
    <div className="wd-kb">
      <style>{kbCss}</style>
      <aside className="wd-kb-sidebar">
        <header>
          <button type="button" className="wd-kb-nav-toggle wd-kb-link" onClick={toggleNavigation}>导航</button>
          <h1>知识库{mode === 'single-user' && <span className="wd-kb-mode-badge" title="单人模式：未安装治理底座（audit/identity/access），数据归属当前唯一主体，无授权与审计落库。">单人模式</span>}</h1>
        </header>
        <div className="wd-kb-form">
          <button type="button" onClick={() => { setNotice(''); setCreateOpen(true); }}>新建知识库</button>
          <button
            type="button"
            disabled={activeBase === undefined || activeBase.status === 'archived'}
            onClick={() => { setNotice(''); setSettingsOpen(true); }}
          >
            设置
          </button>
          <button
            type="button"
            className="wd-kb-danger"
            disabled={activeBase === undefined || activeBase.status === 'archived'}
            onClick={() => { if (activeBase !== undefined) { setArchiveError(''); setArchiveTarget(activeBase); } }}
          >
            归档
          </button>
        </div>
        <div className="wd-kb-list">
          {renderGroup('我的知识库', mineBases, false)}
          {renderGroup('组织知识库', orgBases, true)}
          {renderGroup('共享给我的', sharedBases, false)}
          {archivedBases.length > 0 && (
            <details className="wd-kb-group" open>
              <summary>
                <span>已归档</span>
                <small>{archivedBases.length}</small>
              </summary>
              {archivedBases.map((base) => (
                <div key={base.id} className={`wd-kb-item wd-kb-item-archived${base.id === activeKb ? ' selected' : ''}`}>
                  <button type="button" className="wd-kb-item-main" onClick={() => selectBase(base.id)}>
                    <strong>{base.title}</strong>
                    <small>{formatDate(base.createdAt)}</small>
                  </button>
                  <button
                    type="button"
                    className="wd-kb-restore"
                    disabled={restoreBusy !== ''}
                    onClick={() => void restoreBase(base)}
                  >
                    {restoreBusy === base.id ? '恢复中…' : '恢复'}
                  </button>
                  <button
                    type="button"
                    className="wd-kb-restore wd-kb-danger"
                    disabled={purgeBusy !== ''}
                    onClick={() => { setPurgeError(''); setPurgeTarget(base); }}
                  >
                    删除
                  </button>
                </div>
              ))}
            </details>
          )}
          {bases !== undefined && bases.length === 0 && (
            <div className="wd-kb-state">还没有知识库。点上方「新建知识库」直接创建，或让模型用 kb_create 工具建库。</div>
          )}
          {bases === undefined && <div className="wd-kb-state">正在加载…</div>}
        </div>
      </aside>
      <section className="wd-kb-content">
        {error && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
        {notice && <Notice tone="ok" onClose={() => setNotice('')}>{notice}</Notice>}
        {activeBase === undefined ? (
          <div className="wd-kb-state">选择左侧知识库查看文档、检索与规则。</div>
        ) : (
          <>
            <div className="wd-kb-head">
              <h2>{activeBase.title}</h2>
              <span>{activeBase.status === 'archived' ? '已归档（只读）' : `建于 ${formatDate(activeBase.createdAt)}`}</span>
            </div>
            {activeBase.description !== '' && <p className="wd-kb-desc">{activeBase.description}</p>}
            <nav className="wd-kb-tabs" aria-label="知识库页面分区">
              {tabs.map(([value, label]) => (
                <button key={value} type="button" className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{label}</button>
              ))}
            </nav>
            {tab === 'documents' && <DocumentsTab management={management} kbId={activeBase.id} archived={activeBase.status === 'archived'} libraryAvailable={libraryAvailable} />}
            {tab === 'retrieve' && <RetrieveTab management={management} kbId={activeBase.id} />}
            {tab === 'rule' && <RuleTab management={management} kbId={activeBase.id} archived={activeBase.status === 'archived'} />}
          </>
        )}
      </section>
      {createOpen && (
        <CreateBaseModal
          management={management}
          onClose={() => setCreateOpen(false)}
          onCreated={(base) => {
            setCreateOpen(false);
            setNotice(`已创建知识库「${base.title}」。`);
            void refreshBases().then(() => selectBase(base.id));
          }}
        />
      )}
      {settingsOpen && activeBase !== undefined && (
        <SettingsModal
          management={management}
          base={activeBase}
          onClose={() => setSettingsOpen(false)}
          onSaved={async (base) => {
            setSettingsOpen(false);
            setNotice(`已更新知识库「${base.title}」。`);
            await refreshBases();
          }}
        />
      )}
      {archiveTarget !== undefined && (
        <ConfirmArchiveModal
          target={archiveTarget}
          busy={archiveBusy}
          error={archiveError}
          onDismissError={() => setArchiveError('')}
          onCancel={() => { if (!archiveBusy) setArchiveTarget(undefined); }}
          onConfirm={() => void confirmArchive()}
        />
      )}
      {purgeTarget !== undefined && (
        <ConfirmPurgeModal
          target={purgeTarget}
          busy={purgeBusy !== ''}
          error={purgeError}
          onDismissError={() => setPurgeError('')}
          onCancel={() => { if (purgeBusy === '') setPurgeTarget(undefined); }}
          onConfirm={() => void confirmPurge()}
        />
      )}
    </div>
  );
}

function DocumentsTab({ management, kbId, archived, libraryAvailable = true }: { management: KnowledgeClient; kbId: string; archived: boolean; libraryAvailable?: boolean }) {
  const [documents, setDocuments] = React.useState<readonly KbDocument[]>();
  const [status, setStatus] = React.useState<KbIngestStatus | ''>('');
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  // Per-row chunk preview: exactly one row expanded at a time; the result
  // is read-only and never persisted, so no cache beyond the open row.
  const [previewDoc, setPreviewDoc] = React.useState<string>();
  const [preview, setPreview] = React.useState<KbPreviewResult>();
  const [previewBusy, setPreviewBusy] = React.useState(false);
  const [previewError, setPreviewError] = React.useState('');
  const [pickerOpen, setPickerOpen] = React.useState(false);
  // 页面直传：本地文件 → 浏览器读为 base64 → `documents.upload` bytes 模式。
  // 文件与文件夹两个入口共用同一条逐文件串行通道，进度按「已完成/总数」呈现
  //（`documents.upload` 一次一份文档、各自独立 operationId，且请求有 60s 超时，
  // 所以不做并发批量，也不伪造字节级进度）。
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const folderInputRef = React.useRef<HTMLInputElement>(null);
  // 上传进度改走模块级会话：切到其他模块组件卸载后上传继续，
  // 切回时 useSyncExternalStore 重新订阅恢复显示；版本号变化触发重渲染。
  React.useSyncExternalStore(subscribeUploadSession, () => uploadVersion);
  const uploadBusy = uploadSession?.busy === true && uploadSession.kbId === kbId;
  // 进度条只在真正上传中显示：结束后的结果摘要被关闭时不得退回「N/N · 100% 正在上传…」。
  const uploadProgress =
    uploadSession !== undefined && uploadSession.kbId === kbId && uploadSession.busy && uploadSession.result === undefined
      ? uploadSession
      : undefined;
  const uploadResult =
    uploadSession !== undefined && uploadSession.kbId === kbId ? uploadSession.result : undefined;
  // 元数据：规则定义的 metadataKeys 默认全部选填，metadataRequired
  // 是其中必须填写的子集；弹窗统一展示全部键（必填/选填徽标），缺必填键才拦截上传。
  const [requiredMetadataKeys, setRequiredMetadataKeys] = React.useState<readonly string[]>([]);
  const [ruleMetadataKeys, setRuleMetadataKeys] = React.useState<readonly string[]>([]);
  const [metadataValues, setMetadataValues] = React.useState<Readonly<Record<string, string>>>({});
  const [metaModalOpen, setMetaModalOpen] = React.useState(false);
  // 规则键值刷新：入库规则可随时修改（规则页保存后本页状态必须跟上），
  // 因此抽成 refreshRule 在挂载、打开弹窗、点「刷新」和上传前都重新拉取。
  const refreshRule = React.useCallback(async (): Promise<void> => {
    try {
      const rule = await management.getRule(kbId);
      setRequiredMetadataKeys(rule.metadataRequired);
      setRuleMetadataKeys(rule.metadataKeys ?? []);
    } catch {
      // 规则读取失败不阻塞上传（服务端仍会按规则把关）。
      setRequiredMetadataKeys([]);
      setRuleMetadataKeys([]);
    }
  }, [management, kbId]);
  React.useEffect(() => { void refreshRule(); }, [refreshRule]);
  const metadataComplete = requiredMetadataKeys.every((key) => (metadataValues[key] ?? '').trim() !== '');
  // 弹窗键列表：只跟入库规则一致（规则键 ∪ 必填键，顺序同规则单框）；
  // 规则里删除的键不再因历史文档携带而残留在弹窗中（2026-11-11 用户报障）。
  const ruleMetadataAllKeys = React.useMemo(
    () => [...ruleMetadataKeys, ...requiredMetadataKeys.filter((key) => !ruleMetadataKeys.includes(key))],
    [ruleMetadataKeys, requiredMetadataKeys],
  );
  // 过滤行键列表 = 规则键 ∪ 已有文档携带键：历史文档的键仍可用于过滤旧文档。
  const availableMetadataKeys = React.useMemo(() => {
    const keys = new Set([...ruleMetadataKeys, ...requiredMetadataKeys]);
    for (const document of documents ?? []) {
      for (const key of Object.keys(document.metadata ?? {})) keys.add(key);
    }
    return [...keys];
  }, [ruleMetadataKeys, requiredMetadataKeys, documents]);
  // 元数据过滤（2026-11-11 需求 ④）：单条件（键 + 值子串）客户端过滤文档列表，
  // 方便查看相关文档。空值 = 不过滤。
  const [metadataFilterKey, setMetadataFilterKey] = React.useState('');
  const [metadataFilterValue, setMetadataFilterValue] = React.useState('');
  /**
   * 文件夹（M2ex）：浏览视图的层级来源。
   *
   * 文件夹是实体（`kbFolders`），所以空文件夹也在列表里；当前路径的列表一律由
   * `listDirectory` 从 `documents + folders` 现算——没有第二份本地目录状态，
   * 因此移动/改名/删除之后不需要任何同步代码。
   */
  const [folders, setFolders] = React.useState<readonly KbFolder[]>([]);
  /** 文件夹列表至少成功加载过一次（深链路径的回退判定要等这一刻）。 */
  const [foldersLoaded, setFoldersLoaded] = React.useState(false);
  /**
   * 当前路径：初始值直接取自 URL 的 `path`（深链/刷新要落回同一个文件夹）。
   *
   * 先读、后写：首帧的写回必须跳过，否则「刚读到的 path 被立刻清掉」——这正是
   * 深链第一次验收失败的原因（刷新后 URL 里的 path 消失）。
   */
  const [currentFolderId, setCurrentFolderId] = React.useState<string | undefined>(() => kbPathFromUrl(window.location.href));
  const pathWriteStarted = React.useRef(false);
  // 归档文档默认不列；打开开关才显示（可恢复）。
  const [showArchived, setShowArchived] = React.useState(false);
  const listing = React.useMemo(
    () => listDirectory(documents ?? [], folders, currentFolderId),
    [documents, folders, currentFolderId],
  );
  /**
   * 库级搜索（M2ex）：跨路径按文件名找，命中后平铺并标出所在路径，
   * 点一下直接跳到那个文件夹。搜索不改变当前路径状态，清空即回到原来的位置。
   */
  const [query, setQuery] = React.useState('');
  const searching = query.trim() !== '';
  const searchHits = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return [];
    return (documents ?? [])
      .filter((document) => document.name.toLowerCase().includes(needle))
      .map((document) => ({ document, path: document.relativePath ?? '' }))
      .sort((left, right) => (left.path === right.path ? 0 : left.path < right.path ? -1 : 1) || left.document.name.localeCompare(right.document.name));
  }, [documents, query]);
  // 元数据过滤仍作用于当前路径下的文件（跨路径找东西走库级搜索）。
  const filteredDocuments = React.useMemo(() => {
    const needle = metadataFilterValue.trim().toLowerCase();
    if (metadataFilterKey === '' || needle === '') return listing.files;
    return listing.files.filter((document) =>
      (document.metadata?.[metadataFilterKey] ?? '').toLowerCase().includes(needle),
    );
  }, [listing.files, metadataFilterKey, metadataFilterValue]);
  // 多选：`d:<id>` / `f:<id>`，文档与文件夹混选（移动要能一起搬）。
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const lastClicked = React.useRef<{ id: string; index: number } | undefined>(undefined);
  const [moveOpen, setMoveOpen] = React.useState(false);
  const [moveBusy, setMoveBusy] = React.useState(false);
  const [moveError, setMoveError] = React.useState('');
  const [newFolderOpen, setNewFolderOpen] = React.useState(false);
  const [renameTarget, setRenameTarget] = React.useState<KbFolder>();
  const [nameBusy, setNameBusy] = React.useState(false);
  const [nameError, setNameError] = React.useState('');
  // 重名三选一：弹窗等用户选完再带着策略重试同一次写操作。
  const [conflictAsk, setConflictAsk] = React.useState<{
    readonly conflict: KbNameConflict;
    readonly batch: boolean;
    readonly resolve: (choice: ConflictChoice | undefined, applyToAll: boolean) => void;
  }>();
  /** 批量场景里「其余同类冲突同样处理」的选择；一轮批量开始前清空。 */
  const batchChoice = React.useRef<ConflictChoice | undefined>(undefined);
  const keyOfDocument = (id: string): string => `d:${id}`;
  const keyOfFolder = (id: string): string => `f:${id}`;
  // 删除：确认弹框持有目标文档（单条删除）。
  // 删除是终态文档的管理操作，服务端仍逐项授权。
  const [removeTarget, setRemoveTarget] = React.useState<KbDocument>();
  const [removeBusy, setRemoveBusy] = React.useState(false);
  // 下载原件：按文档 id 记忙态，避免重复点击起两路下载。
  const [downloadBusy, setDownloadBusy] = React.useState<string>();
  const [removeError, setRemoveError] = React.useState('');
  // Sequence guard: a slow response from a stale filter must not overwrite the
  // newer filter's result when the two resolve out of order.
  const seqRef = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const [list, folderPage] = await Promise.all([
        management.listDocuments(kbId, status === '' ? undefined : status, showArchived),
        management.listFolders(kbId),
      ]);
      if (seq !== seqRef.current) return;
      setDocuments(list);
      setFolders(folderPage.folders);
      setFoldersLoaded(true);
      setError('');
    } catch (cause) {
      if (seq !== seqRef.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [management, kbId, status, showArchived]);

  React.useEffect(() => { void refresh(); }, [refresh]);

  // 切库回到根目录（每个库的目录树是各自独立的）；首帧保留 URL 里的深链路径。
  const firstKbRender = React.useRef(true);
  React.useEffect(() => {
    setSelected(new Set());
    setQuery('');
    if (firstKbRender.current) {
      firstKbRender.current = false;
      return;
    }
    setCurrentFolderId(undefined);
  }, [kbId]);

  // 浏览路径写进 URL：刷新/分享回到同一个文件夹；文件夹改名后链接仍然有效（存的是 id）。
  React.useEffect(() => {
    if (!pathWriteStarted.current) {
      pathWriteStarted.current = true;
      return;
    }
    window.history.replaceState(window.history.state, '', withKbPath(window.location.href, currentFolderId));
  }, [currentFolderId]);

  // 当前路径被删掉（删空目录、删整棵子树）时回退到最近存在的祖先，绝不停在坏路径上。
  //
  // 必须等**首次加载完成**再判断：挂载瞬间 `folders` 还是空数组，此时判定「路径不存在」
  // 会把 URL 里带进来的深链路径立刻清掉（真浏览器验收踩到过）。
  React.useEffect(() => {
    if (!foldersLoaded) return;
    setCurrentFolderId((current) => {
      if (current === undefined) return undefined;
      const next = ensureExistingPath(folders, current);
      return next === current ? current : next;
    });
  }, [folders, foldersLoaded]);

  const togglePreview = async (documentId: string): Promise<void> => {
    if (previewDoc === documentId) {
      setPreviewDoc(undefined); setPreview(undefined); setPreviewError('');
      return;
    }
    setPreviewDoc(documentId); setPreview(undefined); setPreviewError(''); setPreviewBusy(true);
    try {
      setPreview(await management.previewDocument(kbId, documentId));
    } catch (cause) {
      setPreviewError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPreviewBusy(false);
    }
  };

  /**
   * 批量上传：文件与文件夹共用。一文件一请求串行执行，单个失败不中断
   * 后续文件，失败项逐条列出；全部结束后刷新一次列表。
   * 进度写模块级会话（跨页面切换存续）；结果摘要也入会话，切走
   * 再切回仍可见。
   */
  const uploadPicked = async (picked: FileList | null | undefined): Promise<void> => {
    const files = Array.from(picked ?? []).filter((file) => !uploadIgnored(file));
    if (files.length === 0 || uploadBusy) return;
    // 上传前先刷新规则键值，避免规则页刚改过的必填/选填在本页仍用旧值判断。
    await refreshRule();
    if (requiredMetadataKeys.length > 0 && !metadataComplete) {
      setError(`本库有必填元数据未填写（点击「填写元数据」补齐）：${requiredMetadataKeys.join('、')}。`);
      return;
    }
    setError(''); setNotice('');
    // 选填键留空即不携带（v38 元数据选填语义）；必填键已被上方守卫保证非空。
    const metadataPayload: Record<string, string> = {};
    for (const key of availableMetadataKeys) {
      const value = (metadataValues[key] ?? '').trim();
      if (value !== '') metadataPayload[key] = value;
    }
    const metadata = Object.keys(metadataPayload).length === 0 ? undefined : metadataPayload;
    const failures: { name: string; reason: string }[] = [];
    let done = 0;
    const publish = (busy: boolean, result?: UploadSessionState['result']): void =>
      publishUploadSession({
        kbId,
        total: files.length,
        done,
        current: files[Math.min(done, files.length - 1)] !== undefined ? uploadDocumentName(files[Math.min(done, files.length - 1)]) : '',
        failures,
        busy,
        result,
      });
    publish(true);
    // 一轮批量开始前清空"其余同样处理"的记忆：跨轮沿用会让上一轮的选择悄悄生效。
    batchChoice.current = undefined;
    for (const file of files) {
      const { name, relativePath } = uploadPathOf(file);
      // 上传落点 = 当前路径：单文件带 folderId，文件夹上传把当前路径前缀到相对路径上，
      // 这样在 /动物防疫/2026 里点上传，文件不会跑到根目录去。
      const prefixed = relativePath === undefined
        ? undefined
        : (listing.path === '' ? relativePath : `${listing.path}/${relativePath}`);
      publish(true);
      try {
        const done = await settle(async (policy) => {
          await management.uploadDocument(
            kbId,
            name,
            await fileBase64(file),
            metadata,
            prefixed,
            prefixed === undefined ? currentFolderId : undefined,
            policy,
          );
        }, true);
        if (!done) failures.push({ name, reason: '已取消（保留已有的同名项）。' });
      } catch (cause) {
        failures.push({ name, reason: cause instanceof Error ? cause.message : String(cause) });
      }
      done += 1;
      publish(true);
    }
    // 上传结束即收起进度条：结果统一由会话结果摘要呈现（切走再切回仍可见）。
    const ok = files.length - failures.length;
    publish(false, { ok, failed: failures.length, failures });
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
    await refresh();
  };

  /** 删除单份文档：确认弹框 → `documents.remove` → 刷新列表。 */
  const confirmRemove = async (): Promise<void> => {
    if (removeTarget === undefined || removeBusy) return;
    setRemoveBusy(true); setRemoveError('');
    try {
      await management.removeDocument(kbId, removeTarget.id);
      setNotice('已删除文档。');
      setRemoveTarget(undefined);
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoveBusy(false);
      await refresh();
    }
  };

  /**
   * 下载一份文档的原件。
   *
   * 字节由 Host 以 base64 回传，这里拼 Blob 触发浏览器下载——不经过任何中间目录，
   * 也不要求外壳支持本地文件系统。没有原件的历史记录以 `KB_ORIGINAL_MISSING` 的
   * 原文提示出来（不静默、不产生空文件）。
   */
  const downloadOne = async (document: KbDocument): Promise<void> => {
    if (downloadBusy !== undefined) return;
    setDownloadBusy(document.id);
    try {
      const file = await management.downloadDocument(kbId, document.id);
      saveDownloadedFile(file);
      setNotice(`已下载原件「${file.file_name}」。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDownloadBusy(undefined);
    }
  };

  /**
   * 导出文件清单。
   *
   * 清单是纯函数产物（`client/manifest.ts`）：相对路径、目录、文件名、状态、分块数、
   * 失败码、更新时间。用户拿它和本地原始文件夹逐个对照，就能确认「有没有漏传」。
   */
  const exportManifest = (): void => {
    const all = documents ?? [];
    if (all.length === 0) return;
    const csv = buildManifestCsv(all);
    // 文件名带上库标题（点导出时查一次，只在点击路径上发生）。
    void management.listBases()
      .then((list) => list.bases.find((entry) => entry.id === kbId)?.title ?? '知识库')
      .catch(() => '知识库')
      .then((title) => {
        saveBlob([csv], manifestFileName(title), 'text/csv;charset=utf-8');
        setNotice(`已导出 ${all.length} 条文件记录。`);
      });
  };

  /**
   * 重名三选一的重试通道。
   *
   * 先按"未指定策略"发一次请求：撞名时服务端回 `KB_NAME_CONFLICT` + 冲突摘要，
   * 弹窗问清后带着策略重试**同一次**写操作。批量场景（上传一批文件、移动多项）里
   * 用户勾了"其余同样处理"就把选择记在 ref 里，后续同类冲突不再逐个问。
   */
  const askConflict = (conflict: KbNameConflict, batch: boolean): Promise<{ choice: ConflictChoice | undefined; applyToAll: boolean }> =>
    new Promise((resolve) => setConflictAsk({
      conflict,
      batch,
      resolve: (choice, applyToAll) => {
        setConflictAsk(undefined);
        resolve({ choice, applyToAll });
      },
    }));

  const settle = async (
    attempt: (policy?: KbConflictPolicy) => Promise<void>,
    batch = false,
  ): Promise<boolean> => {
    try {
      await attempt(batch ? batchChoice.current : undefined);
      return true;
    } catch (cause) {
      const conflict = conflictOf(cause);
      if (conflict === undefined) throw cause;
      if (batch && batchChoice.current !== undefined) {
        await attempt(batchChoice.current);
        return true;
      }
      const { choice, applyToAll } = await askConflict(conflict, batch);
      if (choice === undefined || choice === 'abort') return false;
      if (batch && applyToAll) batchChoice.current = choice;
      await attempt(choice);
      return true;
    }
  };

  /** 新建文件夹（冲突同样走三选一）。 */
  const submitNewFolder = async (name: string): Promise<void> => {
    setNameBusy(true); setNameError('');
    try {
      const done = await settle((policy) => management.createFolder(kbId, name, currentFolderId, policy).then(() => undefined));
      if (!done) { setNameError('已取消：保留已有的同名项。'); return; }
      setNewFolderOpen(false);
      setNotice(`已新建文件夹「${name}」。`);
      await refresh();
    } catch (cause) {
      setNameError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setNameBusy(false);
    }
  };

  /** 重命名文件夹：只改 folder 行，文档、分块与引用一律不动。 */
  const submitRename = async (name: string): Promise<void> => {
    if (renameTarget === undefined) return;
    setNameBusy(true); setNameError('');
    try {
      const done = await settle((policy) => management.renameFolder(kbId, renameTarget.id, name, policy).then(() => undefined));
      if (!done) { setNameError('已取消：保留已有的同名项。'); return; }
      setRenameTarget(undefined);
      setNotice(`已重命名为「${name}」。`);
      await refresh();
    } catch (cause) {
      setNameError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setNameBusy(false);
    }
  };

  /**
   * 删除文件夹：空目录直接删，非空把其中文档一并**归档**（不是物理删除），
   * 所以确认框必须写清会有几篇一起走。
   */
  const removeFolder = async (folder: KbFolder): Promise<void> => {
    const scoped = listDirectory(documents ?? [], folders, folder.id);
    const count = scoped.folders.reduce((sum, row) => sum + row.total, 0) + scoped.files.length;
    const message = count === 0
      ? `删除空文件夹「${folder.name}」？`
      : `「${folder.name}」里有 ${count} 篇文档，删除文件夹会把它们一并归档（可以恢复）。继续？`;
    if (!window.confirm(message)) return;
    try {
      const result = await management.deleteFolder(kbId, folder.id);
      setNotice(result.archived > 0 ? `已删除文件夹，${result.archived} 篇文档已归档。` : '已删除文件夹。');
      setSelected(new Set());
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const selectedDocumentIds = [...selected].filter((key) => key.startsWith('d:')).map((key) => key.slice(2));
  const selectedFolderIds = [...selected].filter((key) => key.startsWith('f:')).map((key) => key.slice(2));
  const selectedCount = selectedDocumentIds.length + selectedFolderIds.length;

  /** 多选移动：文档与文件夹混选，目标由弹窗给出（缺省 = 根目录）。 */
  const moveSelected = async (targetFolderId: string | undefined): Promise<void> => {
    setMoveBusy(true); setMoveError(''); batchChoice.current = undefined;
    try {
      const done = await settle(async (policy) => {
        await management.moveEntries(kbId, {
          ...(selectedDocumentIds.length === 0 ? {} : { documentIds: selectedDocumentIds }),
          ...(selectedFolderIds.length === 0 ? {} : { folderIds: selectedFolderIds }),
          targetFolderId,
          ...(policy === undefined ? {} : { onConflict: policy }),
        });
      }, true);
      if (!done) { setMoveError('已取消：保留已有的同名项。'); return; }
      setMoveOpen(false);
      setSelected(new Set());
      setNotice(`已移动 ${selectedCount} 项。`);
      await refresh();
    } catch (cause) {
      setMoveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setMoveBusy(false);
    }
  };

  /** 归档 / 恢复选中文档（chunks 与原件保留，检索不再召回归档文档）。 */
  const setSelectedArchived = async (archivedNow: boolean): Promise<void> => {
    if (selectedDocumentIds.length === 0) return;
    try {
      const count = archivedNow
        ? (await management.archiveDocuments(kbId, selectedDocumentIds)).archived
        : (await management.restoreDocuments(kbId, selectedDocumentIds)).restored;
      setNotice(archivedNow ? `已归档 ${count} 篇文档。` : `已恢复 ${count} 篇文档。`);
      setSelected(new Set());
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const removeSelected = async (): Promise<void> => {
    if (selectedDocumentIds.length === 0) return;
    if (!window.confirm(`删除选中的 ${selectedDocumentIds.length} 篇文档？原件与索引数据会一并移除，不可恢复。`)) return;
    try {
      for (const id of selectedDocumentIds) await management.removeDocument(kbId, id);
      setNotice(`已删除 ${selectedDocumentIds.length} 篇文档。`);
      setSelected(new Set());
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const downloadSelected = async (): Promise<void> => {
    const targets = (documents ?? []).filter((document) => selectedDocumentIds.includes(document.id));
    for (const document of targets) {
      try {
        saveDownloadedFile(await management.downloadDocument(kbId, document.id));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };

  /** 多选：单击切换；Shift 连选按当前可见顺序成段选中（文件夹行在前、文件行在后）。 */
  const toggleSelect = (key: string, index: number, shiftKey: boolean): void => {
    const order = [...listing.folders.map((row) => keyOfFolder(row.id)), ...filteredDocuments.map((document) => keyOfDocument(document.id))];
    setSelected((current) => {
      const next = new Set(current);
      const anchor = lastClicked.current;
      if (shiftKey && anchor !== undefined) {
        const from = order.indexOf(anchor.id);
        const to = index;
        if (from >= 0 && to >= 0) {
          for (const rangeKey of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(rangeKey);
          return next;
        }
      }
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
    lastClicked.current = { id: key, index };
  };

  const toggleSelectAll = (): void => {
    const order = [...listing.folders.map((row) => keyOfFolder(row.id)), ...filteredDocuments.map((document) => keyOfDocument(document.id))];
    setSelected((current) => (current.size >= order.length ? new Set() : new Set(order)));
  };

  return (
    <div>
      <div className="wd-kb-toolbar">
        <div className="wd-kb-toolbar-group">
          <button type="button" className="wd-kb-btn primary" disabled={archived || uploadBusy} onClick={() => { setNotice(''); setError(''); fileInputRef.current?.click(); }}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 10V2.5M4.5 5.5 8 2l3.5 3.5M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5" />
            </svg>
            {uploadBusy ? '上传中…' : '上传文档'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => void uploadPicked(event.currentTarget.files)}
          />
          <button type="button" className="wd-kb-btn" disabled={archived || uploadBusy} onClick={() => { setNotice(''); setError(''); folderInputRef.current?.click(); }}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.2 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
            </svg>
            上传文件夹
          </button>
          <input
            ref={folderInputRef}
            type="file"
            multiple
            hidden
            aria-hidden="true"
            tabIndex={-1}
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={(event) => void uploadPicked(event.currentTarget.files)}
          />
          {/* library-optional：资料库未安装时隐藏登记入口（服务端同样拒绝）。 */}
          {libraryAvailable && (
            <button type="button" className="wd-kb-btn" disabled={archived} onClick={() => { setNotice(''); setPickerOpen(true); }}>从资料库登记</button>
          )}
          {/* 填写元数据（2026-11-11 v39 用户指令）：与登记按钮同行；仅当规则开启元数据键时显示。
              打开前刷新规则键值（v41），确保弹窗内容与最新规则一致。 */}
          {(ruleMetadataKeys.length > 0 || requiredMetadataKeys.length > 0) && (
            <button
              type="button"
              className="wd-kb-btn"
              disabled={archived}
              onClick={() => { setNotice(''); setError(''); void refreshRule().then(() => setMetaModalOpen(true)); }}
            >
              填写元数据
            </button>
          )}
          {archived && <span className="wd-kb-muted">知识库已归档，不能登记新文档。</span>}
        </div>
        <div className="wd-kb-toolbar-group">
          <select className="wd-kb-select" value={status} onChange={(event) => setStatus(event.currentTarget.value as KbIngestStatus | '')} aria-label="按状态过滤">
            {DOCUMENT_STATUSES.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          {/* 文件清单导出（M2 优化一）：拿这份 CSV 和本地文件夹逐一比对有没有漏传。 */}
          <button
            type="button"
            className="wd-kb-btn"
            disabled={(documents ?? []).length === 0}
            title="导出本库全部文件的相对路径与状态，便于和本地文件夹对照"
            onClick={() => exportManifest()}
          >
            导出文件清单
          </button>
          <button type="button" className="wd-kb-btn" onClick={() => { void refreshRule(); void refresh(); }}>刷新</button>
        </div>
      </div>
      {/* 元数据过滤行（2026-11-11 v39）：仅过滤控件；「填写元数据」按钮已移至按钮行。 */}
      {availableMetadataKeys.length > 0 && (
        <div className="wd-kb-meta" role="group" aria-label="元数据过滤">
          <span className="wd-kb-muted">按元数据过滤文档：</span>
          <label>
            <span>键</span>
            <select value={metadataFilterKey} onChange={(event) => setMetadataFilterKey(event.currentTarget.value)}>
              <option value="">（不过滤）</option>
              {availableMetadataKeys.map((key) => (
                <option key={key} value={key}>{key}</option>
              ))}
            </select>
          </label>
          {/* 键未选择（不过滤）时不显示值输入。 */}
          {metadataFilterKey !== '' && (
            <label>
              <span>值包含</span>
              <input
                type="text"
                value={metadataFilterValue}
                placeholder="如：办公室 / 10月"
                onChange={(event) => setMetadataFilterValue(event.currentTarget.value)}
              />
            </label>
          )}
          {(metadataFilterKey !== '' || metadataFilterValue !== '') && (
            <button type="button" onClick={() => { setMetadataFilterKey(''); setMetadataFilterValue(''); }}>清除过滤</button>
          )}
          {metadataFilterKey !== '' && metadataFilterValue.trim() !== '' && (
            <span className="wd-kb-muted">
              {filteredDocuments?.length ?? 0}/{documents?.length ?? 0} 份匹配
            </span>
          )}
        </div>
      )}
      {uploadProgress !== undefined && (
        <div className="wd-kb-progress" role="status" aria-live="polite">
          <div className="wd-kb-progress-bar">
            <i style={{ width: `${uploadProgress.total === 0 ? 0 : Math.round((uploadProgress.done / uploadProgress.total) * 100)}%` }} />
          </div>
          <span>
            {uploadProgress.done}/{uploadProgress.total} 份 · {Math.round((uploadProgress.total === 0 ? 0 : uploadProgress.done / uploadProgress.total) * 100)}%
            {uploadProgress.current !== '' ? ` · 正在上传「${displayDocumentName(uploadProgress.current)}」` : ''}
            {` · 目标「${listing.path === '' ? '全部文件' : listing.path}」`}
            {uploadProgress.failures.length > 0 ? ` · ${uploadProgress.failures.length} 份失败` : ''}
          </span>
        </div>
      )}
      {uploadResult !== undefined && (
        <Notice
          tone={uploadResult.failed === 0 ? 'ok' : 'error'}
          onClose={() => dismissUploadResult(kbId)}
        >
          {uploadResult.failed === 0
            ? `已上传 ${uploadResult.ok} 份文档，入库任务已排队。`
            : `${uploadResult.ok > 0 ? `已上传 ${uploadResult.ok} 份文档，入库任务已排队。 ` : ''}${uploadResult.failed} 份未上传：${uploadResult.failures.map((item) => `${displayDocumentName(item.name)}（${item.reason}）`).join('；')}`}
        </Notice>
      )}
      {notice && <Notice tone="ok" onClose={() => setNotice('')}>{notice}</Notice>}
      {error && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
      {/* 文件管理器一体化容器（M2ex 界面优化）：路径面包屑 + 视图工具 + 批量操作 + 列表 */}
      <div className="wd-kb-explorer">
        <div className="wd-kb-explorer-bar">
          {/* 路径面包屑（M2ex）：当前路径 = 知识库内的一层目录，每段可回退。 */}
          <nav className="wd-kb-crumbs" aria-label="当前路径">
            <button type="button" data-current={listing.breadcrumb.length === 0 ? '' : undefined} onClick={() => setCurrentFolderId(undefined)}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 6.5 8 2l6 4.5v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7Z" />
              </svg>
              全部文件
            </button>
            {listing.breadcrumb.map((crumb, index) => (
              <React.Fragment key={crumb.id}>
                <span className="sep">/</span>
                <button
                  type="button"
                  data-current={index === listing.breadcrumb.length - 1 ? '' : undefined}
                  title={crumb.name}
                  onClick={() => setCurrentFolderId(crumb.id)}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            ))}
            {listing.breadcrumb.length > 0 && (
              <button
                type="button"
                className="wd-kb-crumbs-up"
                title="回到上一级"
                onClick={() => setCurrentFolderId(listing.breadcrumb[listing.breadcrumb.length - 2]?.id)}
              >
                ↑ 上一级
              </button>
            )}
          </nav>
          <div className="wd-kb-explorer-tools">
            <button type="button" className="wd-kb-btn" disabled={archived} onClick={() => { setNewFolderOpen(true); setNameError(''); }}>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.2 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7ZM8 7v3.5M6.25 8.75h3.5" />
              </svg>
              新建文件夹
            </button>
            <label className="wd-kb-toggle" title="归档文档默认不列出：它们保留在库里但不再参与检索">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.currentTarget.checked)} />
              显示已归档
            </label>
            {/* 库级搜索：跨路径按文件名找，命中后平铺并标出路径。 */}
            <label className="wd-kb-search-box">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" />
                <path d="m10.5 10.5 3 3" />
              </svg>
              <input
                type="search"
                value={query}
                placeholder="在整库里找文件…"
                aria-label="在整库里找文件"
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
          </div>
        </div>
        {selectedCount > 0 && (
          <div className="wd-kb-batch" role="group" aria-label="已选中的条目">
            <strong>已选 {selectedCount} 项</strong>
            <button type="button" disabled={archived} onClick={() => { setMoveError(''); setMoveOpen(true); }}>移动…</button>
            <button type="button" disabled={archived || selectedDocumentIds.length === 0} onClick={() => void setSelectedArchived(true)}>归档</button>
            <button type="button" disabled={archived || selectedDocumentIds.length === 0} onClick={() => void setSelectedArchived(false)}>取消归档</button>
            <button type="button" disabled={selectedDocumentIds.length === 0} onClick={() => void downloadSelected()}>下载原件</button>
            <button type="button" className="wd-kb-danger" disabled={archived || selectedDocumentIds.length === 0} onClick={() => void removeSelected()}>删除</button>
            <button type="button" className="wd-kb-batch-clear" onClick={() => setSelected(new Set())}>清除选择</button>
          </div>
        )}
        {searching && (
          <>
            <div className="wd-kb-search-banner">
              <span>全库搜索「{query.trim()}」：命中 {searchHits.length} 篇（点「打开所在文件夹」跳过去）</span>
              <button type="button" className="wd-kb-row-btn" onClick={() => setQuery('')}>退出搜索</button>
            </div>
            {searchHits.length === 0 ? (
              <div className="wd-kb-empty">整库里没有文件名匹配的文件。</div>
            ) : (
              <div className="wd-kb-explorer-list">
                {searchHits.map(({ document, path }) => (
                  <div key={document.id} className="wd-kb-item-wrap">
                    <div className="wd-kb-item-row is-file">
                      <span className="wd-kb-row-icon file" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M9.5 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5L9.5 2Z" />
                          <path d="M9.5 2v3.5H13" />
                        </svg>
                      </span>
                      <div className="wd-kb-row-main">
                        <div className="wd-kb-row-title">
                          <strong title={document.name}>{displayDocumentName(document.name)}</strong>
                          <i className={`wd-kb-status ${document.status}`}>{STATUS_LABELS[document.status]}</i>
                        </div>
                        <div className="wd-kb-row-sub">
                          <span title={path === '' ? '根目录' : path}>位置：{path === '' ? '全部文件' : path}</span>
                        </div>
                      </div>
                      <div className="wd-kb-row-actions">
                        <button
                          type="button"
                          className="wd-kb-row-btn"
                          onClick={() => { setCurrentFolderId(document.folderId); setQuery(''); }}
                        >
                          打开所在文件夹
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {!searching && documents !== undefined && (listing.folders.length > 0 || (filteredDocuments ?? []).length > 0) && (
          <div className="wd-kb-explorer-head">
            <label>
              <input
                type="checkbox"
                checked={selectedCount > 0 && selectedCount >= listing.folders.length + filteredDocuments.length}
                onChange={() => toggleSelectAll()}
              />
              全选
            </label>
            <span className="wd-kb-head-count">
              {listing.folders.length > 0 ? `${listing.folders.length} 个文件夹` : ''}
              {listing.folders.length > 0 && filteredDocuments.length > 0 ? ' · ' : ''}
              {filteredDocuments.length > 0 ? `${filteredDocuments.length} 份文档` : ''}
            </span>
          </div>
        )}
        {!searching && (
          <div className="wd-kb-explorer-list">
            {listing.folders.map((row, folderIndex) => {
              const record = folders.find((folder) => folder.id === row.id);
              const selectionKey = keyOfFolder(row.id);
              return (
                <div key={row.id} className="wd-kb-item-wrap">
                  <div
                    className="wd-kb-item-row is-folder"
                    data-picked={selected.has(selectionKey) ? '' : undefined}
                    role="button"
                    tabIndex={0}
                    onClick={() => setCurrentFolderId(row.id)}
                    onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') setCurrentFolderId(row.id); }}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(selectionKey)}
                      aria-label={`选择文件夹 ${row.name}`}
                      onClick={(event) => { event.stopPropagation(); toggleSelect(selectionKey, folderIndex, event.shiftKey); }}
                      onChange={() => undefined}
                    />
                    <span className="wd-kb-row-icon folder" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.2 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
                      </svg>
                    </span>
                    <div className="wd-kb-row-main">
                      <div className="wd-kb-row-title">
                        <strong title={row.name}>{row.name}</strong>
                        <span className="wd-kb-row-pill">{row.total} 项</span>
                        {row.failed > 0 && <span className="wd-kb-row-pill bad">{row.failed} 失败</span>}
                      </div>
                    </div>
                    <div className="wd-kb-row-actions">
                      <button type="button" className="wd-kb-row-btn" onClick={(event) => { event.stopPropagation(); setCurrentFolderId(row.id); }}>打开</button>
                      <button
                        type="button"
                        className="wd-kb-row-btn"
                        disabled={archived || record === undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (record !== undefined) { setNameError(''); setRenameTarget(record); }
                        }}
                      >
                        重命名
                      </button>
                      <button
                        type="button"
                        className="wd-kb-row-btn wd-kb-danger"
                        disabled={archived || record === undefined}
                        onClick={(event) => { event.stopPropagation(); if (record !== undefined) void removeFolder(record); }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {(filteredDocuments ?? []).map((document, fileIndex) => (
              <article key={document.id} className="wd-kb-item-wrap">
                <div
                  className="wd-kb-item-row is-file"
                  data-picked={selected.has(keyOfDocument(document.id)) ? '' : undefined}
                >
                  <input
                    type="checkbox"
                    checked={selected.has(keyOfDocument(document.id))}
                    aria-label={`选择文件 ${document.name}`}
                    onClick={(event) => toggleSelect(keyOfDocument(document.id), listing.folders.length + fileIndex, event.shiftKey)}
                    onChange={() => undefined}
                  />
                  <span className="wd-kb-row-icon file" aria-hidden="true">
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9.5 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5L9.5 2Z" />
                      <path d="M9.5 2v3.5H13" />
                    </svg>
                  </span>
                  <div className="wd-kb-row-main">
                    <div className="wd-kb-row-title">
                      <strong title={document.name}>{displayDocumentName(document.name)}</strong>
                      <i className={`wd-kb-status ${document.status}`}>{STATUS_LABELS[document.status]}</i>
                      {document.archivedAt !== undefined && <span className="wd-kb-row-pill archived">已归档</span>}
                      {/* 元数据标签（2026-11-11 需求 ②）：登记的键值随文档展示，chip 样式与状态徽标同语言。 */}
                      {Object.entries(document.metadata ?? {}).map(([key, value]) => (
                        <i key={key} className="wd-kb-meta-tag" title={`${key}: ${value}`}>
                          {key}: {displayDocumentName(value)}
                        </i>
                      ))}
                    </div>
                    <div className="wd-kb-row-sub">
                      <span>{document.chunkCount} 块</span>
                      <span>·</span>
                      <span>尝试 {document.attempts}</span>
                      <span>·</span>
                      <span>更新于 {formatDate(document.updatedAt)}</span>
                      {document.status === 'failed' && document.failure !== undefined && (
                        <>
                          <span>·</span>
                          <span>{document.failure.code}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="wd-kb-row-actions">
                    <button
                      type="button"
                      className="wd-kb-row-btn"
                      aria-expanded={previewDoc === document.id}
                      disabled={previewBusy && previewDoc === document.id}
                      onClick={() => void togglePreview(document.id)}
                    >
                      {previewDoc === document.id ? '收起预览' : previewBusy && previewDoc === document.id ? '解析中…' : '分块预览'}
                    </button>
                    {/* 下载原件（M2 优化一）：原件在共享存储里，别人的上传同样可取；没有原件的
                        历史记录由服务端明确报 KB_ORIGINAL_MISSING，这里照原文提示，不静默失败。 */}
                    <button
                      type="button"
                      className="wd-kb-row-btn"
                      disabled={downloadBusy === document.id}
                      title="下载这份文档上传时的原始文件"
                      onClick={() => void downloadOne(document)}
                    >
                      {downloadBusy === document.id ? '下载中…' : '下载原件'}
                    </button>
                    <button
                      type="button"
                      className="wd-kb-row-btn wd-kb-danger"
                      disabled={archived || removeBusy}
                      onClick={() => { setRemoveError(''); setRemoveTarget(document); }}
                    >
                      删除
                    </button>
                  </div>
                </div>
                {(document.failure !== undefined || document.warnings.length > 0) && (
                  <div className="wd-kb-row-alerts">
                    {document.failure !== undefined && <span className="wd-kb-failure">失败：{document.failure.message}</span>}
                    {document.warnings.length > 0 && <span className="wd-kb-warning">警告：{document.warnings.join('；')}</span>}
                  </div>
                )}
                {previewDoc === document.id && (
                  <div className="wd-kb-preview" aria-label={`分块预览：${document.name}`}>
                    {previewBusy && <div className="wd-kb-state">正在按当前规则预览分块…</div>}
                    {previewError !== '' && <Notice tone="error" onClose={() => setPreviewError('')}>{previewError}</Notice>}
                    {preview !== undefined && (
                      <>
                        {preview.diagnostics.length > 0 && <p className="wd-kb-warning">诊断：{preview.diagnostics.join('；')}</p>}
                        {preview.chunks.map((chunk) => (
                          <article key={chunk.ordinal} className="wd-kb-chunk">
                            <small>
                              块 {chunk.ordinal} · 原文 {chunk.start}..{chunk.end}
                              {chunk.contextHeader !== undefined ? ` · ${chunk.contextHeader}` : ''}
                            </small>
                            <pre>{chunk.content}</pre>
                          </article>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
        {!searching && documents !== undefined && listing.folders.length === 0 && (filteredDocuments ?? []).length === 0 && (
          <div className="wd-kb-empty">
            {listing.breadcrumb.length === 0
              ? (libraryAvailable
                ? '该知识库还没有文档。用上方「上传文档」「上传文件夹」或「从资料库登记」选择资料，或让模型用 kb_upload 工具上传。'
                : '该知识库还没有文档。用上方「上传文档」「上传文件夹」添加 markdown/纯文本资料，或让模型用 kb_upload 工具上传。')
              : '这个文件夹是空的：可以直接上传文件到当前路径，或用「新建文件夹」继续分层。'}
          </div>
        )}
        {documents === undefined && <div className="wd-kb-state">正在加载…</div>}
      </div>
      {newFolderOpen && (
        <FolderNameDialog
          title="新建文件夹"
          busy={nameBusy}
          error={nameError}
          confirmLabel="新建"
          onCancel={() => { if (!nameBusy) setNewFolderOpen(false); }}
          onConfirm={(name) => void submitNewFolder(name)}
        />
      )}
      {renameTarget !== undefined && (
        <FolderNameDialog
          title={`重命名文件夹「${renameTarget.name}」`}
          initial={renameTarget.name}
          busy={nameBusy}
          error={nameError}
          confirmLabel="保存"
          onCancel={() => { if (!nameBusy) setRenameTarget(undefined); }}
          onConfirm={(name) => void submitRename(name)}
        />
      )}
      {moveOpen && (
        <MoveDialog
          folders={folders}
          count={selectedCount}
          blockedFor={selectedFolderIds}
          busy={moveBusy}
          error={moveError}
          onCancel={() => { if (!moveBusy) setMoveOpen(false); }}
          onMove={(targetFolderId) => void moveSelected(targetFolderId)}
        />
      )}
      {conflictAsk !== undefined && (
        <ConflictDialog
          conflict={conflictAsk.conflict}
          batch={conflictAsk.batch}
          busy={false}
          onChoose={(choice, applyToAll) => conflictAsk.resolve(choice, applyToAll)}
        />
      )}
      {pickerOpen && (
        <AttachPickerModal
          management={management}
          kbId={kbId}
          onClose={() => setPickerOpen(false)}
          onAttached={({ attached, failed }) => {
            const head = `已登记 ${attached.length} 份资料，入库任务已排队。`;
            const tail = failed.length === 0
              ? ''
              : ` ${failed.length} 份未登记：${failed.map((item) => `${item.name}（${item.reason}）`).join('；')}`;
            if (failed.length === 0) setNotice(`${head}${tail}`);
            else setError(`${head}${tail}`);
            setPickerOpen(false);
            void refresh();
          }}
        />
      )}
      {/* 元数据填写弹窗（2026-11-11 v38）：全部键集中展示，必填/选填徽标区分；
          值即输即存（metaModal 关闭不丢），必填键缺失在上传时统一拦截。 */}
      {metaModalOpen && (
        <div className="wd-kb-modal-mask" onClick={() => setMetaModalOpen(false)}>
          <dialog
            className="wd-kb-modal wd-kb-meta-modal"
            aria-label="填写元数据"
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <h3>填写元数据</h3>
              <button type="button" className="wd-kb-modal-close" aria-label="关闭" onClick={() => setMetaModalOpen(false)}>×</button>
            </header>
            <div className="wd-kb-modal-list">
              <p className="wd-kb-muted">这些键来自入库规则（修改规则后此处同步变化）；选填键留空即不携带，值会随本库之后上传的文档一起登记（本批共用）。</p>
              {ruleMetadataAllKeys.map((key) => {
                const required = requiredMetadataKeys.includes(key);
                return (
                  <label key={key} className="wd-kb-field">
                    <span>
                      {key}
                      <i className={`wd-kb-meta-badge${required ? ' required' : ''}`}>{required ? '必填' : '选填'}</i>
                    </span>
                    <input
                      type="text"
                      value={metadataValues[key] ?? ''}
                      placeholder={required ? '必填' : '选填，可留空'}
                      aria-label={`元数据 ${key}`}
                      onChange={(event) => {
                        // 先取值再进 updater：React 批处理渲染时事件已派发完，
                        // currentTarget 已置 null，updater 内读取会抛 TypeError 白屏。
                        const value = event.currentTarget.value;
                        setMetadataValues((prev) => ({ ...prev, [key]: value }));
                      }}
                    />
                  </label>
                );
              })}
            </div>
            <div className="wd-kb-modal-actions">
              <button type="button" onClick={() => setMetaModalOpen(false)}>完成</button>
            </div>
          </dialog>
        </div>
      )}
      {removeTarget !== undefined && (
        <ConfirmRemoveModal
          target={removeTarget}
          busy={removeBusy}
          error={removeError}
          onDismissError={() => setRemoveError('')}
          onCancel={() => { if (!removeBusy) setRemoveTarget(undefined); }}
          onConfirm={() => void confirmRemove()}
        />
      )}
    </div>
  );
}

const LIBRARY_KIND_LABELS: Readonly<Record<string, string>> = {
  markdown: 'Markdown', text: 'TXT', html: 'HTML', pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint',
};

/**
 * 「从资料库登记」picker. Walks the actor-scoped library tree through the
 * KB page's own remote (`library.nodes` → injected `LibraryService.list` —
 * the knowledge plugin's EXISTING required dependency, no cross-plugin client
 * import) and registers the chosen assets via `documents.attach`. Registration
 * copies no bytes; admission (format/size/dedup) is re-checked server-side and
 * failures surface in this dialog, never as a fake success.
 *
 * v10 (2026-10-29 用户反馈「无法选择、没有目录结构、无法批量」): the picker now
 * keeps the folder hierarchy (expand/collapse), gives every file a checkbox,
 * cascades folder-level selection, and registers the whole selection in one
 * batch while reporting per-name failures instead of claiming full success.
 */
type LibraryTreeRow = LibraryTreeEntry & { readonly children?: readonly LibraryTreeRow[] };

/** 可登记文件（有资产、未停用）；文件夹本身不登记，只递归收集其下文件。 */
function collectAttachable(entries: readonly LibraryTreeRow[]): readonly LibraryTreeEntry[] {
  return entries.flatMap((entry) => (entry.kind === 'folder'
    ? collectAttachable(entry.children ?? [])
    : entry.asset !== undefined && entry.asset.status !== 'disabled' ? [entry] : []));
}

function AttachPickerModal({ management, kbId, onClose, onAttached }: {
  management: KnowledgeClient;
  kbId: string;
  onClose: () => void;
  onAttached: (summary: { readonly attached: readonly string[]; readonly failed: readonly { readonly name: string; readonly reason: string }[] }) => void;
}) {
  const [tree, setTree] = React.useState<readonly LibraryTreeRow[]>();
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    let disposed = false;
    const walk = async (parentId?: string): Promise<readonly LibraryTreeRow[]> =>
      Promise.all((await management.listLibraryNodes(parentId)).map(async (entry) =>
        entry.kind === 'folder' ? { ...entry, children: await walk(entry.id) } : entry));
    walk()
      .then((list) => {
        if (disposed) return;
        setTree(list);
        // 顶层默认展开，让用户一眼看到目录结构而不是空白列表。
        setExpanded(new Set(list.filter((row) => row.kind === 'folder').map((row) => row.id)));
      })
      .catch((cause: unknown) => { if (!disposed) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { disposed = true; };
  }, [management]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const toggleFile = (id: string, checked: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  };

  const toggleFolder = (row: LibraryTreeRow, checked: boolean): void => {
    const ids = collectAttachable(row.children ?? []).map((entry) => entry.id);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) { if (checked) next.add(id); else next.delete(id); }
      return next;
    });
  };

  const selectedEntries = (): readonly LibraryTreeEntry[] =>
    collectAttachable(tree ?? []).filter((entry) => selected.has(entry.id));

  const attachSelected = async (): Promise<void> => {
    const entries = selectedEntries();
    if (busy || entries.length === 0) return;
    setBusy(true); setError('');
    const attached: string[] = [];
    const failed: { name: string; reason: string }[] = [];
    for (const entry of entries) {
      if (entry.asset === undefined) continue;
      try {
        await management.attachAsset(kbId, entry.asset.id, entry.revision?.id, entry.name);
        attached.push(entry.name);
      } catch (cause) {
        failed.push({ name: entry.name, reason: cause instanceof Error ? cause.message : String(cause) });
      }
    }
    setBusy(false);
    // 全部失败时留在弹框内逐项说明原因；有成功项则关闭并把汇总交回列表页。
    if (attached.length === 0) {
      setError(failed.map((item) => `${item.name}：${item.reason}`).join('；'));
      return;
    }
    onAttached({ attached, failed });
  };

  const fileRow = (entry: LibraryTreeEntry, depth: number): React.ReactNode => {
    const disabled = entry.asset === undefined || entry.asset.status === 'disabled';
    const kindLabel = entry.asset === undefined ? '' : LIBRARY_KIND_LABELS[entry.asset.kind] ?? entry.asset.kind;
    const flags = [
      entry.asset?.status === 'disabled' ? '已停用' : '',
      entry.revision?.conversionStatus === 'failed' ? '转换失败' : '',
      entry.revision?.conversionStatus === 'pending' ? '转换中' : '',
    ].filter((flag) => flag !== '').join(' · ');
    return (
      <label
        key={entry.id}
        className={`wd-kb-modal-row wd-kb-modal-file${disabled ? ' disabled' : ''}`}
        style={{ paddingLeft: 12 + depth * 20 }}
      >
        <input
          type="checkbox"
          checked={selected.has(entry.id)}
          disabled={disabled || busy}
          onChange={(event) => toggleFile(entry.id, event.currentTarget.checked)}
        />
        <span className="wd-kb-modal-name">{entry.name}</span>
        <small>
          {kindLabel}
          {flags === '' ? '' : ` · ${flags}`}
        </small>
      </label>
    );
  };

  const rows = (entries: readonly LibraryTreeRow[], depth: number): readonly React.ReactNode[] =>
    entries.map((entry) => {
      if (entry.kind !== 'folder') return fileRow(entry, depth);
      const children = entry.children ?? [];
      const files = collectAttachable(children);
      const checkedCount = files.filter((file) => selected.has(file.id)).length;
      const open = expanded.has(entry.id);
      return (
        <React.Fragment key={entry.id}>
          <div className="wd-kb-modal-row wd-kb-modal-folder" style={{ paddingLeft: 12 + depth * 20 }}>
            <button
              type="button"
              className="wd-kb-modal-disclosure"
              aria-expanded={open}
              aria-label={open ? `收起 ${entry.name}` : `展开 ${entry.name}`}
              onClick={() => setExpanded((prev) => {
                const next = new Set(prev);
                if (open) next.delete(entry.id); else next.add(entry.id);
                return next;
              })}
            >
              {open ? '▾' : '▸'}
            </button>
            <input
              type="checkbox"
              checked={files.length > 0 && checkedCount === files.length}
              disabled={busy || files.length === 0}
              ref={(node) => { if (node !== null) node.indeterminate = checkedCount > 0 && checkedCount < files.length; }}
              aria-label={`全选 ${entry.name} 中的可登记文件`}
              onChange={(event) => toggleFolder(entry, event.currentTarget.checked)}
            />
            <span className="wd-kb-modal-name">{entry.name}</span>
            <small>{files.length === 0 ? '空文件夹' : `${checkedCount}/${files.length}`}</small>
          </div>
          {open && rows(children, depth + 1)}
        </React.Fragment>
      );
    });

  const allFiles = collectAttachable(tree ?? []);
  const count = selectedEntries().length;

  return (
    <div className="wd-kb-modal-mask" onClick={() => { if (!busy) onClose(); }}>
      <dialog
        className="wd-kb-modal wd-kb-picker"
        aria-label="从资料库登记文档"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h3>从资料库登记</h3>
          <button type="button" className="wd-kb-modal-close" aria-label="关闭" onClick={onClose}>×</button>
        </header>
        <p className="wd-kb-muted">勾选一份或多份资料库资料登记进该知识库；勾选文件夹可批量选中其下全部文件。登记会把原件复制进共享知识库，资料库里的文件保持不变；入库按该库规则解析与切分。</p>
        {allFiles.length > 0 && (
          <div className="wd-kb-picker-bar">
            <label className="wd-kb-picker-all">
              <input
                type="checkbox"
                checked={count === allFiles.length && allFiles.length > 0}
                disabled={busy}
                ref={(node) => { if (node !== null) node.indeterminate = count > 0 && count < allFiles.length; }}
                onChange={(event) => setSelected(event.currentTarget.checked ? new Set(allFiles.map((entry) => entry.id)) : new Set())}
              />
              全选（{count}/{allFiles.length}）
            </label>
            <span className="wd-kb-muted">已选 {count} 项</span>
          </div>
        )}
        {error !== '' && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
        <div className="wd-kb-modal-list">
          {tree === undefined && <div className="wd-kb-state">正在读取资料库…</div>}
          {tree !== undefined && tree.length === 0 && <div className="wd-kb-state">资料库还没有资料。先在资料库导入文件。</div>}
          {rows(tree ?? [], 0)}
        </div>
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" disabled={busy || count === 0} onClick={() => void attachSelected()}>
            {busy ? '登记中…' : count === 0 ? '登记' : `登记所选（${count}）`}
          </button>
        </div>
      </dialog>
    </div>
  );
}

/**
 * 新建知识库弹框：名称 + 可选描述，明确取消/创建。建库走服务端
 * `createBase`——和模型 `kb_create` 工具完全同一条路径，规则取服务端默认值，
 * 之后可在「入库规则」页调整；失败留在弹框内展示，绝不静默成功。
 */
function CreateBaseModal({ management, onClose, onCreated }: {
  management: KnowledgeClient;
  onClose: () => void;
  onCreated: (base: KnowledgeBase) => void;
}) {
  const [title, setTitle] = React.useState('');
  // 描述：可选，空串表示不填；回车只在名称框提交，描述框是换行输入。
  const [description, setDescription] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const submit = async (): Promise<void> => {
    if (busy) return;
    if (!title.trim()) { setError('请输入知识库名称。'); return; }
    setBusy(true); setError('');
    try {
      onCreated(await management.createBase(title.trim(), description));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wd-kb-modal-mask" onClick={() => { if (!busy) onClose(); }}>
      <dialog
        className="wd-kb-modal"
        aria-label="新建知识库"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h3>新建知识库</h3>
          <button type="button" className="wd-kb-modal-close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button>
        </header>
        <p className="wd-kb-muted">创建后即可上传文档开始使用。入库规则先取默认值，可在「入库规则」页调整。</p>
        <label className="wd-kb-field">
          <span>名称</span>
          <input
            type="text"
            value={title}
            maxLength={256}
            autoFocus
            placeholder="例如：产品手册"
            disabled={busy}
            onChange={(event) => setTitle(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void submit(); }}
          />
        </label>
        <label className="wd-kb-field">
          <span>描述（可选）</span>
          <textarea
            value={description}
            maxLength={1024}
            rows={3}
            placeholder="说明这个知识库存放什么资料，方便团队识别。"
            disabled={busy}
            onChange={(event) => setDescription(event.currentTarget.value)}
          />
        </label>
        {error !== '' && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" disabled={busy || !title.trim()} onClick={() => void submit()}>{busy ? '创建中…' : '创建'}</button>
        </div>
      </dialog>
    </div>
  );
}

/**
 * 知识库「设置」弹框：改名称与描述（服务端 `updateBase`）。无变化时保存直接关闭。
 */
function SettingsModal({ management, base, onClose, onSaved }: {
  management: KnowledgeClient;
  base: KnowledgeBase;
  onClose: () => void;
  onSaved: (base: KnowledgeBase) => void | Promise<void>;
}) {
  const [title, setTitle] = React.useState(base.title);
  const [description, setDescription] = React.useState(base.description);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const dirty = title.trim() !== base.title || description.trim() !== base.description;

  const submit = async (): Promise<void> => {
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) { setError('请输入知识库名称。'); return; }
    if (!dirty) { onClose(); return; }
    setBusy(true); setError('');
    try {
      const patch: { title?: string; description?: string } = {};
      if (cleanTitle !== base.title) patch.title = cleanTitle;
      if (description.trim() !== base.description) patch.description = description.trim();
      await onSaved(await management.updateBase(base.id, patch));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wd-kb-modal-mask" onClick={() => { if (!busy) onClose(); }}>
      <dialog
        className="wd-kb-modal"
        aria-label="知识库设置"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h3>知识库设置</h3>
          <button type="button" className="wd-kb-modal-close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button>
        </header>
        <p className="wd-kb-muted">描述只影响本页展示，不参与检索。</p>
        <label className="wd-kb-field">
          <span>名称</span>
          <input
            type="text"
            value={title}
            maxLength={256}
            autoFocus
            disabled={busy}
            onChange={(event) => setTitle(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void submit(); }}
          />
        </label>
        <label className="wd-kb-field">
          <span>描述（可选）</span>
          <textarea
            value={description}
            maxLength={1024}
            rows={3}
            placeholder="说明这个知识库存放什么资料，方便团队识别。"
            disabled={busy}
            onChange={(event) => setDescription(event.currentTarget.value)}
          />
        </label>
        {error !== '' && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" disabled={busy || !title.trim() || !dirty} onClick={() => void submit()}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </dialog>
    </div>
  );
}

/**
 * 知识库「归档」确认弹框（UI-DESIGN §6，2026-11-09 用户指令改名）：底层是
 * 归档（AGENTS.md：已发布对象删除使用归档），因此必须写清「资料保留、可恢复」，
 * 避免用户以为会毁掉已入库内容；失败留在弹框内展示。破坏性的「删除」入口
 * 在归档分组行内（ConfirmPurgeModal）。
 */
function ConfirmArchiveModal({ target, busy, error, onDismissError, onCancel, onConfirm }: {
  target: KnowledgeBase;
  busy: boolean;
  error: string;
  onDismissError: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="wd-kb-modal-mask" onClick={onCancel}>
      <dialog
        className="wd-kb-modal"
        aria-label="归档知识库"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h3>归档知识库</h3>
          <button type="button" className="wd-kb-modal-close" aria-label="关闭" disabled={busy} onClick={onCancel}>×</button>
        </header>
        <p>
          将把「{target.title}」标记为已归档：库内文档与分块全部保留，
          数据不删除、可恢复；恢复前该库为只读，不能登记新文档。
        </p>
        {error !== '' && <Notice tone="error" onClose={onDismissError}>{error}</Notice>}
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onCancel}>取消</button>
          <button type="button" className="wd-kb-danger" disabled={busy} onClick={onConfirm}>{busy ? '归档中…' : '确认归档'}</button>
        </div>
      </dialog>
    </div>
  );
}

/**
 * 「彻底删除」确认弹框：仅出现在「已归档」分组行内，删除库与全部文档，不可恢复。
 */
function ConfirmPurgeModal({ target, busy, error, onDismissError, onCancel, onConfirm }: {
  target: KnowledgeBase;
  busy: boolean;
  error: string;
  onDismissError: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="wd-kb-modal-mask" onClick={onCancel}>
      <dialog className="wd-kb-modal" aria-label="彻底删除知识库" onClick={(event) => event.stopPropagation()}>
        <header>
          <h3>彻底删除知识库</h3>
          <button type="button" className="wd-kb-modal-close" aria-label="关闭" disabled={busy} onClick={onCancel}>×</button>
        </header>
        <p>
          将不可恢复地删除知识库「{target.title}」及其全部文档（含原件、分块与索引）。成员资料库里的文件不受影响。
        </p>
        {error !== '' && <Notice tone="error" onClose={onDismissError}>{error}</Notice>}
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onCancel}>取消</button>
          <button type="button" className="wd-kb-danger" disabled={busy} onClick={onConfirm}>{busy ? '删除中…' : '确认删除'}</button>
        </div>
      </dialog>
    </div>
  );
}

/**
 * 删除确认弹框：标题、右上关闭、明确取消/确认、Escape/遮罩关闭；
 * 危险操作写明目标与影响（原件、分块与索引一并移除，不可撤销），
 * 失败留在弹框内展示，绝不静默成功。
 */
function ConfirmRemoveModal({ target, busy, error, onDismissError, onCancel, onConfirm }: {
  target: KbDocument;
  busy: boolean;
  error: string;
  onDismissError: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="wd-kb-modal-mask" onClick={onCancel}>
      <dialog className="wd-kb-modal" aria-label="删除文档" onClick={(event) => event.stopPropagation()}>
        <header>
          <h3>删除文档</h3>
          <button type="button" className="wd-kb-modal-close" aria-label="关闭" disabled={busy} onClick={onCancel}>×</button>
        </header>
        <p>
          将从该知识库删除文档「{target.name}」，其原件、{target.chunkCount} 个分块与索引一并移除，此操作不可撤销。成员资料库里的文件不受影响。
        </p>
        {error !== '' && <Notice tone="error" onClose={onDismissError}>{error}</Notice>}
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onCancel}>取消</button>
          <button type="button" className="wd-kb-danger" disabled={busy} onClick={onConfirm}>{busy ? '删除中…' : '确认删除'}</button>
        </div>
      </dialog>
    </div>
  );
}

function CitationsView({ citations }: { citations: readonly KbCitation[] }) {
  return (
    <div className="wd-kb-citations" aria-label="来源">
      {citations.map((citation, index) => (
        <article key={citation.chunkId} className="wd-kb-cite">
          <header>
            <strong>[{index + 1}] {citation.name}</strong>
            {citation.location !== undefined && <span>{citation.location}</span>}
            <span>chunk {citation.chunkId}</span>
            <span>score {citation.score.toFixed(4)}</span>
          </header>
          <blockquote>{citation.excerpt}</blockquote>
        </article>
      ))}
    </div>
  );
}

function RetrieveTab({ management, kbId }: { management: KnowledgeClient; kbId: string }) {
  const [query, setQuery] = React.useState('');
  const [citations, setCitations] = React.useState<readonly KbCitation[]>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  // 2026-10-28 需求②：检索页只保留检索（验证命中分块）——问答/问答会话入口移除
  // （问答由对话侧 @知识库 与 Host 注入承担，管理页不再重复提供提问面）。

  const runSearch = async (): Promise<void> => {
    if (!query.trim()) return;
    setBusy(true);
    setError('');
    try {
      const result = await management.search(kbId, query.trim());
      setCitations(result.citations);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <form
        className="wd-kb-form"
        onSubmit={(event) => { event.preventDefault(); void runSearch(); }}
      >
        <input type="search" value={query} placeholder="检索该知识库…" onChange={(event) => setQuery(event.currentTarget.value)} />
        <button type="submit" disabled={busy}>{busy ? '进行中…' : '检索'}</button>
      </form>
      {error && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
      {citations !== undefined && (citations.length > 0
        ? <CitationsView citations={citations} />
        : <div className="wd-kb-state">没有命中的引用。</div>)}
    </div>
  );
}

interface RuleDraft {
  formats: string;
  maxBytes: number;
  namePattern: string;
  dedup: 'sha256' | 'name+size' | 'none';
  /** 元数据键单框：`键*` 必填、`键` 选填，空格分隔。 */
  metadata: string;
  chunkSize: number;
  chunkOverlap: number;
  chunkStrategy: KbChunkStrategy;
  chunkMaxChunks: number;
  vector: boolean;
  maxAttempts: number;
}

function RuleTab({ management, kbId, archived }: { management: KnowledgeClient; kbId: string; archived: boolean }) {
  const [draft, setDraft] = React.useState<RuleDraft>();
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    let disposed = false;
    management.getRule(kbId).then((rule: IngestRule) => {
      if (disposed) return;
      // 单框回填：metadataKeys 在前，metadataRequired 中不在 keys 的存量键补在尾部；
      // 必填键以 `*` 后缀标记（2026-11-11 用户指令：一个填空区分必填/选填）。
      const ruleMetadataKeys = rule.metadataKeys ?? [];
      const allKeys = [...ruleMetadataKeys, ...rule.metadataRequired.filter((key) => !ruleMetadataKeys.includes(key))];
      setDraft({
        formats: rule.formats.join(' '),
        // 入库规则大小上限 UI 以 MB 展示/输入，内部仍是字节。
        maxBytes: Math.round((rule.maxBytes / 1048576) * 10) / 10,
        namePattern: rule.namePattern ?? '',
        dedup: rule.dedup,
        metadata: allKeys.map((key) => `${key}${rule.metadataRequired.includes(key) ? '*' : ''}`).join(' '),
        chunkSize: rule.chunk.size,
        chunkOverlap: rule.chunk.overlap,
        chunkStrategy: rule.chunk.strategy,
        chunkMaxChunks: rule.chunk.maxChunks,
        vector: rule.indexing.vector,
        maxAttempts: rule.retry.maxAttempts,
      });
    }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
    return () => { disposed = true; };
  }, [management, kbId]);

  if (draft === undefined) {
    // A failed load must render the error, not an empty "loading" shell.
    return error !== ''
      ? <Notice tone="error" onClose={() => setError('')}>{error}</Notice>
      : <div className="wd-kb-state">正在加载…</div>;
  }

  const save = async (): Promise<void> => {
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      // The Host Remote carries over the fields the page does not edit
      // (separators/token budget) and the service clamps/validates the rest.
      // 元数据键单框解析：`键*` → 必填，`键` → 选填；
      // 顺序保留、重复键去重，派生 metadataKeys 与 metadataRequired。
      const metadataKeys: string[] = [];
      const metadataRequired: string[] = [];
      for (const token of draft.metadata.trim().split(/\s+/).filter(Boolean)) {
        const required = token.endsWith('*');
        const key = required ? token.slice(0, -1) : token;
        if (key === '' || metadataKeys.includes(key)) continue;
        metadataKeys.push(key);
        if (required) metadataRequired.push(key);
      }
      await management.updateRule(kbId, {
        formats: draft.formats.trim().split(/\s+/).filter(Boolean),
        maxBytes: Math.round(draft.maxBytes * 1048576),
        ...(draft.namePattern.trim() ? { namePattern: draft.namePattern.trim() } : {}),
        dedup: draft.dedup,
        metadataRequired,
        metadataKeys,
        chunk: { size: draft.chunkSize, overlap: draft.chunkOverlap, strategy: draft.chunkStrategy, maxChunks: draft.chunkMaxChunks },
        vector: draft.vector,
        maxAttempts: draft.maxAttempts,
      });
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="wd-kb-card">
      <p>入库规则决定哪些文件能进库、如何去重与切分。修改对后续上传立即生效；已入库文档不回溯重切。</p>
      <label className="wd-kb-field">
        <span>格式白名单（空格分隔的扩展名）</span>
        <input type="text" value={draft.formats} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, formats: event.currentTarget.value })} />
      </label>
      <label className="wd-kb-field">
        <span>单文档大小上限（MB）</span>
        <input type="number" min={0.1} step={0.1} value={draft.maxBytes} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, maxBytes: Number(event.currentTarget.value) })} />
      </label>
      <label className="wd-kb-field">
        <span>命名规则（正则，可选）</span>
        <input type="text" value={draft.namePattern} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, namePattern: event.currentTarget.value })} />
        <small>对整份文档名（含扩展名）整串匹配的正则；留空不限制。不匹配即拒绝（KB_NAME_INVALID）。</small>
      </label>
      <label className="wd-kb-field">
        <span>去重策略</span>
        <select value={draft.dedup} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, dedup: event.currentTarget.value as RuleDraft['dedup'] })}>
          <option value="sha256">sha256（内容去重）</option>
          <option value="name+size">文件名+大小</option>
          <option value="none">不去重</option>
        </select>
      </label>
      <label className="wd-kb-field">
        <span>元数据键（空格分隔，可选）</span>
        <input type="text" value={draft.metadata} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, metadata: event.currentTarget.value })} />
        <small>定义随文档携带的元数据键，默认选填；键名后紧跟 <code>*</code> 表示必填，如 <code>department* month</code>（department 必填、month 选填）。选填键在「填写元数据」弹窗中留空即不携带、不影响上传；必填键缺失拒绝上传（KB_METADATA_MISSING）。填了值的键随文档展示、可过滤、可检索。</small>
      </label>
      <label className="wd-kb-field">
        <span>切分块大小（字符，1..7500）</span>
        <input type="number" min={1} step={1} value={draft.chunkSize} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, chunkSize: Number(event.currentTarget.value) })} />
      </label>
      <label className="wd-kb-field">
        <span>相邻块重叠（超过块大小一半会被钳制）</span>
        <input type="number" min={0} step={1} value={draft.chunkOverlap} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, chunkOverlap: Number(event.currentTarget.value) })} />
      </label>
      <label className="wd-kb-field">
        <span>切分策略（recursive：按分隔符层级递归切分）</span>
        <select value={draft.chunkStrategy} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, chunkStrategy: event.currentTarget.value as KbChunkStrategy })}>
          {CHUNK_STRATEGIES.map((strategy) => <option key={strategy} value={strategy}>{strategy}</option>)}
        </select>
      </label>
      <label className="wd-kb-field">
        <span>单文档块数上限（超限明确失败 KB_CHUNK_LIMIT）</span>
        <input type="number" min={1} step={1} value={draft.chunkMaxChunks} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, chunkMaxChunks: Number(event.currentTarget.value) })} />
      </label>
      <label className="wd-kb-switch">
        <input
          type="checkbox"
          role="switch"
          checked={draft.vector}
          disabled={saving || archived}
          onChange={(event) => setDraft({ ...draft, vector: event.currentTarget.checked })}
        />
        <span>开启向量索引（需在设置中配置 embedding，否则检索失败 KB_RETRIEVAL_UNAVAILABLE）</span>
      </label>
      <label className="wd-kb-field">
        <span>重试预算（attempts 上限）</span>
        <input type="number" min={1} step={1} value={draft.maxAttempts} disabled={saving || archived} onChange={(event) => setDraft({ ...draft, maxAttempts: Number(event.currentTarget.value) })} />
      </label>
      <div className="wd-kb-actions">
        <button type="button" className="wd-kb-save" disabled={saving || archived} onClick={() => void save()}>{saving ? '保存中…' : '保存规则'}</button>
        {saved && <span className="wd-kb-ok">已保存，对后续上传立即生效</span>}
        {archived && <span className="wd-kb-error">知识库已归档，规则只读。</span>}
      </div>
      {error !== '' && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
    </div>
  );
}

