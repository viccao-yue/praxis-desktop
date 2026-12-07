import * as React from 'react';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { LibraryTreeEntry } from 'workdsh-contracts/library';
import type { IngestRule, KbCitation, KbChunkStrategy, KbDocument, KbIngestStatus, KnowledgeBase } from 'workdsh-contracts/knowledge';
import type { KnowledgeClient, KbGrantsSnapshot, KbPreviewResult } from './management.js';
import { buildManifestCsv, manifestFileName, summarizeDirectories } from './manifest.js';
import { GrantPanel } from './components/GrantPanel.js';
import { Notice } from './components/Notice.js';
import { kbBaseFromUrl } from './url.js';
import { kbCss } from './styles.js';

/**
 * Knowledge page (KB-06, plan §9): the addressable `main` panel paired with
 * its `sidebar.panellist` entry. Tabs over the SAME Host KnowledgeService
 * (no second state source): 文档状态列表 (`listDocuments`, with per-row 分块预览
 * `previewDocument` and the 「从资料库登记」attach picker), 检索/问答 with the
 * 来源面板 (citations from `search`/`ask`) and 规则编辑 (`getRule`/`updateRule`).
 * The former local-file 分块预览 tab was removed with the v8 semantics: preview
 * addresses an already-ingested document (library revision content), never a
 * freshly picked local file.
 *
 * IA-09 adds the 成员授权 tab and the sidebar's 我的/组织/共享 partitioning:
 * both ride the same management bridge onto the official `workdshAccess` grant
 * methods. The tab is probed per base and only rendered for `manage` holders —
 * the page is never the authorization boundary; the Host re-checks every call.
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

type Tab = 'documents' | 'retrieve' | 'rule' | 'grants';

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
 * 批量/文件夹上传的登记名（v12）。服务端 `cleanDocumentName` 把路径分隔符折成
 * 空格并限制 256 字符，所以这里先折成「a b c.md」保留目录线索，过长时退回文件名，
 * 避免整份文档只因路径太长被拒。
 */
/**
 * 文件夹上传时保留目录结构（M2 优化一）。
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
 * 文档名展示截断（2026-11-11 需求）：超长文档名会把「就绪/分块预览/删除」等
 * 操作挤出卡片边框——展示层限 32 字符（超出以省略号收尾），完整名保留在
 * title 悬浮提示；服务端登记名与分块不受影响。
 */
const displayDocumentName = (name: string): string =>
  name.length <= 32 ? name : `${name.slice(0, 31)}…`;

/**
 * 跨页面切换存续的上传会话（2026-11-11 需求）：进度状态放模块级单例并广播给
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
 * 关闭上传结果摘要（2026-11-18 用户指令）：结果存于模块级会话。
 * 2026-11-19 修复：关闭后不得退回进度条——结果只在上传结束时产生，此时整段
 * 会话已无进行中进度，直接收起整段会话；仅当仍在 busy（异常路径）时保留进度。
 */
const dismissUploadResult = (kbId: string): void => {
  if (uploadSession === undefined || uploadSession.kbId !== kbId || uploadSession.result === undefined) return;
  publishUploadSession(uploadSession.busy ? { ...uploadSession, result: undefined } : undefined);
};

export function KnowledgePanel({ management, focusBase, toggleNavigation }: Props) {
  const [bases, setBases] = React.useState<readonly KnowledgeBase[]>();
  // 服务端解析的受信主体 id（IA-09）：列表「我的/组织/共享」分区据此判定。
  const [principalId, setPrincipalId] = React.useState<string>();
  // 治理栈可选化（governance-optional §4.3/§5）：运行模式——单人模式显示徽标、
  // 隐藏成员授权面板，设置弹框提供 MCP 固定 Token 轮换。
  const [mode, setMode] = React.useState<'governed' | 'single-user'>('governed');
  // library-optional（2026-11-05）：资料库缺失时隐藏「从资料库登记」入口并调整提示文案。
  const [libraryAvailable, setLibraryAvailable] = React.useState(true);
  // The base focus is addressable: `?kb=<id>` restores the selection on a cold
  // load; a stale id falls back to the first base once the list arrives.
  const [activeKb, setActiveKb] = React.useState<string | undefined>(() => kbBaseFromUrl(window.location.href));
  const [tab, setTab] = React.useState<Tab>('documents');
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  // 建库（v8 补）：页面按钮与模型 `kb_create` 走同一条服务端 `createBase`。
  const [createOpen, setCreateOpen] = React.useState(false);
  // 「设置」（v11 补）：改当前库的名称/描述，与模型工具同一个 `updateBase`。
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  // 「删除」= 归档：确认弹框持有目标库，服务端幂等，库内数据保留可恢复。
  const [archiveTarget, setArchiveTarget] = React.useState<KnowledgeBase>();
  const [archiveBusy, setArchiveBusy] = React.useState(false);
  const [archiveError, setArchiveError] = React.useState('');
  // 彻底删除（2026-11-09 用户指令）：归档分组行的「删除」——库 + 全部文档 +
  // 资料库对应目录与文档，不可恢复；二次确认弹框。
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
  // 归档库只读：不探测也不渲染成员授权（服务端同样拒绝 grants.put/revoke）。
  const activeBaseArchived = activeBase?.status === 'archived';

  // 成员授权面板（IA-09）：tab 可见性 = grants.list 探测结果——manage 持有者
  // 得到快照；access/* 拒绝（页面不是授权边界，Host 侧同样被拒）收为 'denied'
  // 且不渲染 tab；其他错误响亮进顶部横幅。切库即重探，授权变更后 onRefresh
  // 重新拉取，不需要重启或重新登录。
  const [grants, setGrants] = React.useState<KbGrantsSnapshot | 'denied'>();
  const grantsSeqRef = React.useRef(0);
  const refreshGrants = React.useCallback(async (kbId: string) => {
    const seq = ++grantsSeqRef.current;
    try {
      const snapshot = await management.listGrants(kbId);
      if (seq !== grantsSeqRef.current) return;
      setGrants(snapshot);
    } catch (cause) {
      if (seq !== grantsSeqRef.current) return;
      const code = (cause as { code?: string }).code;
      if (code === undefined || !code.startsWith('access/')) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      setGrants('denied');
      setTab((current) => (current === 'grants' ? 'documents' : current));
    }
  }, [management]);

  React.useEffect(() => {
    // 先让在途响应失效，避免切换后旧库快照回写；渲染侧另有 base.id 守卫。
    grantsSeqRef.current += 1;
    setGrants(undefined);
    // 归档库没有授权 tab，停在 grants 会渲染空白内容区。
    if (activeBaseArchived) setTab((current) => (current === 'grants' ? 'documents' : current));
    // 单人模式没有授权面板（母方案 §5 UI 行），直接隐藏。
    if (mode === 'single-user') setTab((current) => (current === 'grants' ? 'documents' : current));
    if (activeKb !== undefined && !activeBaseArchived && mode !== 'single-user') void refreshGrants(activeKb);
  }, [activeKb, activeBaseArchived, mode, refreshGrants]);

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

  // 恢复（v9）：归档是 metadata-only，恢复只改状态、解除只读，无破坏性，直接执行。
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

  // 彻底删除（2026-11-09 用户指令）：库 + 全部文档 + 资料库对应目录与文档。
  // 服务端逐段删除、库本体最后删；级联失败不阻断本体删除（审计留痕）。
  const confirmPurge = async (): Promise<void> => {
    if (purgeTarget === undefined || purgeBusy !== '') return;
    setPurgeBusy(purgeTarget.id); setPurgeError('');
    try {
      await management.purgeBase(purgeTarget.id);
      setNotice(`已删除「${purgeTarget.title}」及其全部文档${libraryAvailable ? '，资料库中对应目录已一并移除' : ''}。`);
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
  // 列表分区（IA-09）：个人库=我的知识库；组织库单列并标注范围与创建者；
  // 「共享给我的」是防御性兜底（当前服务端枚举只返回组织 scope 的跨主体库）。
  const mineBases = visibleBases.filter((base) => base.owner.scope === 'personal' && base.owner.ownerPrincipalId === principalId);
  const orgBases = visibleBases.filter((base) => base.owner.scope === 'organization');
  const sharedBases = visibleBases.filter((base) => base.owner.scope === 'personal' && base.owner.ownerPrincipalId !== principalId);
  // 成员授权 tab（IA-09）仅在快照确属当前库且非归档时出现；探测成功即 manage 持有者。
  const grantsForActive = !activeBaseArchived && grants !== undefined && grants !== 'denied'
    && grants.base.id === activeBase?.id
    ? grants
    : undefined;
  const tabs: [Tab, string][] = [
    ['documents', '文档'],
    ['retrieve', '检索'],
    ['rule', '入库规则'],
  ];
  if (grantsForActive !== undefined && mode !== 'single-user') tabs.push(['grants', '成员授权']);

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
            {tab === 'grants' && grantsForActive !== undefined && (
              <GrantPanel
                key={grantsForActive.base.id}
                management={management}
                snapshot={grantsForActive}
                onRefresh={() => { if (activeBase !== undefined) void refreshGrants(activeBase.id); }}
              />
            )}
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
          libraryAvailable={libraryAvailable}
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
  // Per-row chunk preview (v8): exactly one row expanded at a time; the result
  // is read-only and never persisted, so no cache beyond the open row.
  const [previewDoc, setPreviewDoc] = React.useState<string>();
  const [preview, setPreview] = React.useState<KbPreviewResult>();
  const [previewBusy, setPreviewBusy] = React.useState(false);
  const [previewError, setPreviewError] = React.useState('');
  const [pickerOpen, setPickerOpen] = React.useState(false);
  // 页面直传（v8 补）：本地文件 → 浏览器读为 base64 → `documents.upload` bytes 模式。
  // v12：文件与文件夹两个入口共用同一条逐文件串行通道，进度按「已完成/总数」呈现
  //（`documents.upload` 一次一份文档、各自独立 operationId，且请求有 60s 超时，
  // 所以不做并发批量，也不伪造字节级进度）。
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const folderInputRef = React.useRef<HTMLInputElement>(null);
  // 上传进度改走模块级会话（2026-11-11）：切到其他模块组件卸载后上传继续，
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
  // 元数据（2026-11-11 v38）：规则定义的 metadataKeys 默认全部选填，metadataRequired
  // 是其中必须填写的子集；弹窗统一展示全部键（必填/选填徽标），缺必填键才拦截上传。
  const [requiredMetadataKeys, setRequiredMetadataKeys] = React.useState<readonly string[]>([]);
  const [ruleMetadataKeys, setRuleMetadataKeys] = React.useState<readonly string[]>([]);
  const [metadataValues, setMetadataValues] = React.useState<Readonly<Record<string, string>>>({});
  const [metaModalOpen, setMetaModalOpen] = React.useState(false);
  // 规则键值刷新（v41）：入库规则可随时修改（规则页保存后本页状态必须跟上），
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
  // 弹窗键列表（v42）：只跟入库规则一致（规则键 ∪ 必填键，顺序同规则单框）；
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
   * 目录联动（M2 优化一）：`null` = 不过滤；字符串 = 只看该目录（含其全部子目录）。
   *
   * 目录树只做筛选入口，不做第二份文档状态——树的每个节点都是
   * `summarizeDirectories(documents)` 的实时投影。
   */
  const [directoryFilter, setDirectoryFilter] = React.useState<string | null>(null);
  const directorySummary = React.useMemo(() => summarizeDirectories(documents ?? []), [documents]);
  const filteredDocuments = React.useMemo(() => {
    const scoped = directoryFilter === null
      ? documents
      : (documents ?? []).filter((document) => {
        const directory = (document.relativePath ?? '').trim();
        if (directoryFilter === '') return directory === '';
        return directory === directoryFilter || directory.startsWith(`${directoryFilter}/`);
      });
    const needle = metadataFilterValue.trim().toLowerCase();
    if (metadataFilterKey === '' || needle === '') return scoped;
    return (scoped ?? []).filter((document) =>
      (document.metadata?.[metadataFilterKey] ?? '').toLowerCase().includes(needle),
    );
  }, [documents, metadataFilterKey, metadataFilterValue, directoryFilter]);
  // 删除（v8 补）：确认弹框持有目标文档（单条删除）。
  // 删除是终态文档的管理操作，服务端仍逐项授权。
  const [removeTarget, setRemoveTarget] = React.useState<KbDocument>();
  const [removeBusy, setRemoveBusy] = React.useState(false);
  // 下载原件（M2 优化一）：按文档 id 记忙态，避免重复点击起两路下载。
  const [downloadBusy, setDownloadBusy] = React.useState<string>();
  const [removeError, setRemoveError] = React.useState('');
  // Sequence guard: a slow response from a stale filter must not overwrite the
  // newer filter's result when the two resolve out of order.
  const seqRef = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const list = await management.listDocuments(kbId, status === '' ? undefined : status);
      if (seq !== seqRef.current) return;
      setDocuments(list);
      setError('');
    } catch (cause) {
      if (seq !== seqRef.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [management, kbId, status]);

  React.useEffect(() => { void refresh(); }, [refresh]);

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
   * 批量上传（v12）：文件与文件夹共用。一文件一请求串行执行，单个失败不中断
   * 后续文件，失败项逐条列出；全部结束后刷新一次列表。
   * 2026-11-11：进度写模块级会话（跨页面切换存续）；结果摘要也入会话，切走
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
    for (const file of files) {
      const { name, relativePath } = uploadPathOf(file);
      publish(true);
      try {
        await management.uploadDocument(kbId, name, await fileBase64(file), metadata, relativePath);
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
      setNotice('已删除文档；资料库源文件若无其他知识库引用，已一并删除。');
      setRemoveTarget(undefined);
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoveBusy(false);
      await refresh();
    }
  };

  /**
   * 下载一份文档的原件（M2 优化一）。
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
      const binary = atob(file.base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const url = URL.createObjectURL(new Blob([bytes], { type: file.media_type }));
      const link = window.document.createElement('a');
      link.href = url;
      link.download = file.file_name;
      window.document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setNotice(`已下载原件「${file.file_name}」。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDownloadBusy(undefined);
    }
  };

  /**
   * 导出文件清单（M2 优化一）。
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
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        const link = window.document.createElement('a');
        link.href = url;
        link.download = manifestFileName(title);
        window.document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setNotice(`已导出 ${all.length} 条文件记录。`);
      });
  };

  return (
    <div>
      <div className="wd-kb-form">
        <select value={status} onChange={(event) => setStatus(event.currentTarget.value as KbIngestStatus | '')} aria-label="按状态过滤">
          {DOCUMENT_STATUSES.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
        <button type="button" onClick={() => { void refreshRule(); void refresh(); }}>刷新</button>
        {/* 文件清单导出（M2 优化一）：拿这份 CSV 和本地文件夹逐一比对有没有漏传。 */}
        <button
          type="button"
          disabled={(documents ?? []).length === 0}
          title="导出本库全部文件的相对路径与状态，便于和本地文件夹对照"
          onClick={() => exportManifest()}
        >
          导出文件清单
        </button>
        <button type="button" disabled={archived || uploadBusy} onClick={() => { setNotice(''); setError(''); fileInputRef.current?.click(); }}>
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
        <button type="button" disabled={archived || uploadBusy} onClick={() => { setNotice(''); setError(''); folderInputRef.current?.click(); }}>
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
          <button type="button" disabled={archived} onClick={() => { setNotice(''); setPickerOpen(true); }}>从资料库登记</button>
        )}
        {/* 填写元数据（2026-11-11 v39 用户指令）：与登记按钮同行；仅当规则开启元数据键时显示。
            打开前刷新规则键值（v41），确保弹窗内容与最新规则一致。 */}
        {(ruleMetadataKeys.length > 0 || requiredMetadataKeys.length > 0) && (
          <button
            type="button"
            disabled={archived}
            onClick={() => { setNotice(''); setError(''); void refreshRule().then(() => setMetaModalOpen(true)); }}
          >
            填写元数据
          </button>
        )}
        {archived && <span className="wd-kb-muted">知识库已归档，不能登记新文档。</span>}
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
      {/* 目录统计与筛选（M2 优化一）：每个目录一行，显示「共 N 篇」与失败数徽标；
          点一行只看该目录（含子目录），再点一次取消。树是 documents 的实时投影。 */}
      {directorySummary.length > 1 || (directorySummary[0]?.directory ?? '') !== '' ? (
        <div className="wd-kb-dirtree" aria-label="目录统计">
          <style>{`
.wd-kb-dirtree{margin:8px 0 4px;display:flex;flex-wrap:wrap;gap:6px}
.wd-kb-dirtree button{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;padding:2px 8px;border-radius:999px;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-kb-dirtree button[data-active]{border-color:var(--dsw-alias-label-tertiary);color:var(--dsw-alias-label-primary)}
.wd-kb-dirtree i{font-style:normal;color:var(--dsw-alias-label-tertiary);margin-left:6px}
.wd-kb-dirtree i.wd-kb-bad{color:var(--wd-kb-danger-color,#d33)}
          `}</style>
          <button
            type="button"
            data-active={directoryFilter === null ? '' : undefined}
            onClick={() => setDirectoryFilter(null)}
          >
            全部<i>{documents?.length ?? 0}</i>
          </button>
          {directorySummary.map((row) => (
            <button
              key={row.directory === '' ? '\u0000root' : row.directory}
              type="button"
              data-active={directoryFilter === row.directory ? '' : undefined}
              title={`${row.directory === '' ? '根目录' : row.directory} · 共 ${row.total} 篇${row.failed > 0 ? ` · ${row.failed} 篇失败` : ''}`}
              onClick={() => setDirectoryFilter((current) => (current === row.directory ? null : row.directory))}
            >
              {row.directory === '' ? '根目录' : row.directory}
              <i>共 {row.total} 篇</i>
              {row.failed > 0 ? <i className="wd-kb-bad">{row.failed} 失败</i> : null}
            </button>
          ))}
        </div>
      ) : null}
      {uploadProgress !== undefined && (
        <div className="wd-kb-progress" role="status" aria-live="polite">
          <div className="wd-kb-progress-bar">
            <i style={{ width: `${uploadProgress.total === 0 ? 0 : Math.round((uploadProgress.done / uploadProgress.total) * 100)}%` }} />
          </div>
          <span>
            {uploadProgress.done}/{uploadProgress.total} 份 · {Math.round((uploadProgress.total === 0 ? 0 : uploadProgress.done / uploadProgress.total) * 100)}%
            {uploadProgress.current !== '' ? ` · 正在上传「${displayDocumentName(uploadProgress.current)}」` : ''}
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
      {(filteredDocuments ?? []).map((document) => (
        <article key={document.id} className="wd-kb-doc">
          <header>
            <strong title={document.name}>{displayDocumentName(document.name)}</strong>
            <i className={`wd-kb-status ${document.status}`}>{STATUS_LABELS[document.status]}</i>
            {/* 元数据标签（2026-11-11 需求 ②）：登记的键值随文档展示，chip 样式与状态徽标同语言。 */}
            {Object.entries(document.metadata ?? {}).map(([key, value]) => (
              <i key={key} className="wd-kb-meta-tag" title={`${key}: ${value}`}>
                {key}: {displayDocumentName(value)}
              </i>
            ))}
            <button
              type="button"
              className="wd-kb-preview-toggle"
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
              className="wd-kb-preview-toggle"
              disabled={downloadBusy === document.id}
              title="下载这份文档上传时的原始文件"
              onClick={() => void downloadOne(document)}
            >
              {downloadBusy === document.id ? '下载中…' : '下载原件'}
            </button>
            <button
              type="button"
              className="wd-kb-preview-toggle wd-kb-danger"
              disabled={archived || removeBusy}
              onClick={() => { setRemoveError(''); setRemoveTarget(document); }}
            >
              删除
            </button>
          </header>
          <small>
            {document.chunkCount} 块 · 尝试 {document.attempts} · 更新于 {formatDate(document.updatedAt)}
            {document.status === 'failed' && document.failure !== undefined && ` · ${document.failure.code}`}
          </small>
          {document.failure !== undefined && <span className="wd-kb-failure">失败：{document.failure.message}</span>}
          {document.warnings.length > 0 && <span className="wd-kb-warning">警告：{document.warnings.join('；')}</span>}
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
      {documents !== undefined && documents.length === 0 && (
        <div className="wd-kb-state">{libraryAvailable ? '该知识库还没有文档。用上方「上传文档」「上传文件夹」或「从资料库登记」选择资料，或让模型用 kb_upload 工具上传。' : '该知识库还没有文档。用上方「上传文档」「上传文件夹」添加 markdown/纯文本资料，或让模型用 kb_upload 工具上传。'}</div>
      )}
      {documents === undefined && <div className="wd-kb-state">正在加载…</div>}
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
 * 「从资料库登记」picker (v10). Walks the actor-scoped library tree through the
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
        <p className="wd-kb-muted">勾选一份或多份资料库资料登记进该知识库；勾选文件夹可批量选中其下全部文件。登记不复制正文，入库会按该库规则解析与切分。</p>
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
 * 新建知识库弹框（UI-DESIGN §6）：名称 + 可选描述，明确取消/创建。建库走服务端
 * `createBase`——和模型 `kb_create` 工具完全同一条路径，规则取服务端默认值，
 * 之后可在「入库规则」页调整；失败留在弹框内展示，绝不静默成功。
 */
function CreateBaseModal({ management, onClose, onCreated }: {
  management: KnowledgeClient;
  onClose: () => void;
  onCreated: (base: KnowledgeBase) => void;
}) {
  const [title, setTitle] = React.useState('');
  // 描述（v11 补）：可选，空串表示不填；回车只在名称框提交，描述框是换行输入。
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
 * 知识库「设置」弹框（v11 补，UI-DESIGN §6）：改名称与描述，落到服务端
 * `updateBase`——与模型工具同一条路径；改名时服务端同步重命名映射的资料库
 * 文件夹。无变化时保存直接关闭；失败留在弹框内展示。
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
        <p className="wd-kb-muted">修改名称会同步重命名资料库中对应的文件夹；描述只影响本页展示，不参与检索。</p>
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
        <McpTokenSection management={management} />
        <div className="wd-kb-modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" disabled={busy || !title.trim() || !dirty} onClick={() => void submit()}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </dialog>
    </div>
  );
}

/**
 * 账号级对外 MCP 令牌（ADR-0039）：页面显示指纹与真实可调用端点（服务端从请求
 * origin 推导）。令牌即当前登录账号的身份——MCP 可见范围与本账号一致；明文在
 * 「生成/重新生成」时经官方 authorization flow 回给页面并自动复制进剪贴板，
 * 2026-11-18 修订后记录内另存密文副本，可在本页「复制 Token」再次取回（仅本人、
 * 仅当次响应）。提供方缺能力、旧版服务端或查询失败时整节降级为一行诊断提示。
 */
function McpTokenSection({ management }: { management: KnowledgeClient }) {
  // mcpStatus: loading=查询中；ok=对外 MCP 可用（服务端已回端点）；single=单人
  // 模式（免令牌，2026-11-18 用户定案：端点回环直连，令牌 UI 全部去除）；
  // unavailable=不可用（提供方缺能力、旧版服务端无端点信息或查询失败）——
  // 此时整节降级为一行提示，不显示鉴权/工具/Token/轮换（alpha.18 用户指令）。
  const [mcpStatus, setMcpStatus] = React.useState<'loading' | 'ok' | 'single' | 'unavailable'>('loading');
  const [diagnostic, setDiagnostic] = React.useState('');
  const [fingerprint, setFingerprint] = React.useState<string>();
  const [createdAt, setCreatedAt] = React.useState<string>();
  // 2026-11-18 修订：记录内既有 sha256 也有密文副本，签发后可随时再复制。
  // `copyable=false` 表示该令牌签发于本修订之前（只有哈希），只能重新生成。
  const [copyable, setCopyable] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [revealing, setRevealing] = React.useState(false);
  const [revoking, setRevoking] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  // 端点由服务端从 HTTP 请求 origin 推导返回（桌面壳 window.location.origin 是
  // dsh-app:// 伪协议，不可调用）。
  const [endpoint, setEndpoint] = React.useState('');
  const mcpTools = ['kb_create', 'kb_list', 'kb_status', 'kb_retry', 'kb_search', 'kb_ask'] as const;

  const refresh = React.useCallback(() => {
    setMcpStatus('loading');
    void management.mcpTokenStatus().then((status) => {
      // 单人模式（2026-11-18 用户定案）：免令牌，只展示端点与工具。
      if ((status as { mode?: string }).mode === 'single-user' && typeof status.endpoint === 'string' && status.endpoint !== '') {
        setEndpoint(status.endpoint);
        setMcpStatus('single');
        return;
      }
      // 版本容忍：仅当服务端回齐端点才认为可用（旧版 status 无 endpoint）。
      if (status.applicable && typeof status.endpoint === 'string' && status.endpoint !== '') {
        setFingerprint(status.token?.fingerprint);
        setCreatedAt(status.token?.createdAt);
        setCopyable(status.token?.copyable === true);
        setEndpoint(status.endpoint);
        setMcpStatus('ok');
      } else {
        setDiagnostic(status.applicable ? '状态查询未返回端点。' : (status as { diagnostic?: string }).diagnostic ?? '当前环境无法使用对外 MCP 端点。');
        setMcpStatus('unavailable');
      }
    }).catch((cause) => {
      setDiagnostic(cause instanceof Error ? cause.message : String(cause));
      setMcpStatus('unavailable');
    });
  }, [management]);

  React.useEffect(() => { refresh(); }, [refresh]);

  const rotate = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      // ADR-0039 修订（2026-11-18）：明文已写入密文副本，之后仍可「复制 Token」。
      const result = await management.mcpTokenRotate();
      try {
        await writeClipboard(result.token);
        setNotice('新 Token 已生成并复制到剪贴板。旧 Token 立即失效，使用旧 Token 的连接需更新后重连。');
        setError('');
      } catch {
        setError(`新 Token：${result.token}`);
        setNotice('新 Token 已生成；剪贴板写入失败，请手动复制上方 Token。旧 Token 已立即失效。');
      }
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 再次取回本人既有令牌并复制（2026-11-18 修订）：旧条目无密文时提示重新生成。 */
  const reveal = async (): Promise<void> => {
    if (revealing) return;
    setRevealing(true); setError(''); setNotice('');
    try {
      const result = await management.mcpTokenReveal();
      if (result.token === undefined) {
        setError('该令牌签发于支持「复制」之前，服务端只保留了哈希，无法再取回；请重新生成。');
        return;
      }
      await writeClipboard(result.token);
      setNotice('已复制当前 Token 到剪贴板。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRevealing(false);
    }
  };

  /** 吊销本人令牌（他人不受影响）：删除后旧 Token 立即 401，需重新生成。 */
  const revoke = async (): Promise<void> => {
    if (revoking) return;
    setRevoking(true); setError(''); setNotice('');
    try {
      await management.mcpTokenRevoke();
      setNotice('当前账号的 Token 已吊销，使用该 Token 的连接立即失效。');
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRevoking(false);
    }
  };

  /** 剪贴板写入：优先异步 API，内网 HTTP（非安全上下文）或桌面壳不支持时退回 execCommand。 */
  const writeClipboard = async (text: string): Promise<void> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch {
      /* 权限被拒或非安全上下文：走下面的兼容路径 */
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    try {
      if (!document.execCommand('copy')) throw new Error('浏览器拒绝写入剪贴板，请手动选中内容复制。');
    } finally {
      area.remove();
    }
  };

  const copy = async (text: string, what: string): Promise<void> => {
    setError(''); setNotice('');
    try {
      await writeClipboard(text);
      setNotice(`已复制${what}到剪贴板。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (mcpStatus === 'single') {
    return (
      <section className="wd-kb-field wd-kb-mcp-token" aria-label="对外 MCP 接入（单人模式）">
        <span>对外 MCP 接入</span>
        <dl className="wd-kb-mcp-info">
          <div className="wd-kb-mcp-row">
            <dt>端点</dt>
            <dd className="wd-kb-mcp-copyable">
              <code className="wd-kb-mcp-endpoint">{endpoint}</code>
              <button type="button" className="wd-kb-mcp-copy" onClick={() => void copy(endpoint, '端点')}>复制</button>
            </dd>
          </div>
          <div className="wd-kb-mcp-row">
            <dt>可用工具</dt>
            <dd className="wd-kb-mcp-tools">
              {mcpTools.map((tool) => <code key={tool}>{tool}</code>)}
            </dd>
          </div>
        </dl>
      </section>
    );
  }

  if (mcpStatus !== 'ok') {
    return (
      <section className="wd-kb-field wd-kb-mcp-token" aria-label="对外 MCP 接入（我的账号）">
        <span>对外 MCP 接入（我的账号）</span>
        {mcpStatus === 'loading'
          ? <p className="wd-kb-muted">正在查询对外 MCP 可用状态…</p>
          : <p className="wd-kb-muted">当前环境无法使用对外 MCP 端点：{diagnostic} 知识库在应用内的检索与 kb_* 工具不受影响。</p>}
      </section>
    );
  }

  return (
    <section className="wd-kb-field wd-kb-mcp-token" aria-label="对外 MCP 接入（我的账号）">
      <span>对外 MCP 接入（我的账号）</span>
      <dl className="wd-kb-mcp-info">
        <div className="wd-kb-mcp-row">
          <dt>端点</dt>
          <dd className="wd-kb-mcp-copyable">
            <code className="wd-kb-mcp-endpoint">{endpoint}</code>
            <button type="button" className="wd-kb-mcp-copy" onClick={() => void copy(endpoint, '端点')}>复制</button>
          </dd>
        </div>
        <div className="wd-kb-mcp-row">
          <dt>鉴权</dt>
          <dd className="wd-kb-muted">请求头 <code>Authorization: Bearer &lt;Token&gt;</code>。令牌即本账号身份：MCP 只能看到本账号可见的知识库。Token 可在本机设置页随时再次复制。</dd>
        </div>
        <div className="wd-kb-mcp-row">
          <dt>可用工具</dt>
          <dd className="wd-kb-mcp-tools">
            {mcpTools.map((tool) => <code key={tool}>{tool}</code>)}
          </dd>
        </div>
        <div className="wd-kb-mcp-row">
          <dt>当前 Token</dt>
          <dd className="wd-kb-muted">
            {fingerprint ? <code>{fingerprint}…</code> : <span>尚未生成</span>}
            {createdAt !== undefined && <span className="wd-kb-muted">（生成于 {createdAt.replace('T', ' ').slice(0, 19)}）</span>}
            {fingerprint !== undefined && copyable && (
              <button type="button" className="wd-kb-mcp-copy" disabled={revealing} onClick={() => void reveal()}>
                {revealing ? '读取中…' : '复制 Token'}
              </button>
            )}
          </dd>
        </div>
      </dl>
      <div className="wd-kb-mcp-actions">
        <button type="button" className="wd-kb-mcp-rotate" disabled={busy} onClick={() => void rotate()}>
          {busy ? '正在生成…' : fingerprint ? '重新生成 Token' : '生成 Token'}
        </button>
        {fingerprint !== undefined && (
          <button type="button" className="wd-kb-mcp-revoke" disabled={revoking} onClick={() => void revoke()}>
            {revoking ? '吊销中…' : '吊销 Token'}
          </button>
        )}
      </div>
      <p className="wd-kb-muted">重新生成后旧 Token 立即失效，已建立的旧连接会断开，需更新 Token 后重连。</p>
      {fingerprint !== undefined && !copyable && <p className="wd-kb-muted">该 Token 签发于支持「复制」之前，仅保留了哈希指纹，需重新生成才能再取明文。</p>}
      {notice !== '' && <Notice tone="ok" onClose={() => setNotice('')}>{notice}</Notice>}
      {error !== '' && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
    </section>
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
          将把「{target.title}」标记为已归档：库内文档、分块与资料库源文件全部保留，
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
 * 知识库「彻底删除」确认弹框（2026-11-09 用户指令）：仅出现在「已归档」分组
 * 行内（恢复按钮旁）。破坏性：库 + 全部文档（分块/向量/standalone 正文）+
 * 资料库对应目录与其下文档（library 在场时）一并删除，不可恢复。写明目标
 * 与影响，失败留在弹框内展示。
 */
function ConfirmPurgeModal({ target, busy, libraryAvailable, error, onDismissError, onCancel, onConfirm }: {
  target: KnowledgeBase;
  busy: boolean;
  libraryAvailable: boolean;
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
          将不可恢复地删除知识库「{target.title}」及其全部文档（含分块与索引数据）。
          {libraryAvailable ? '资料库中该知识库对应的目录及其下文档将一并删除。' : ''}
          此操作不可撤销。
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
 * 删除确认弹框（UI-DESIGN §6）：标题、右上关闭、明确取消/确认、Escape/遮罩关闭；
 * 危险操作写明目标与影响（库内分块与索引一并移除、资料库源文件级联规则、不可撤销），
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
          将从该知识库删除文档「{target.name}」，其 {target.chunkCount} 个分块与索引数据一并移除，此操作不可撤销；
          资料库中对应的源文件若没有被其他知识库引用，将一并删除。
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
  /** 元数据键单框（2026-11-11 用户指令）：`键*` 必填、`键` 选填，空格分隔。 */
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
        // 入库规则大小上限 UI 以 MB 展示/输入（2026-11-05 用户指令），内部仍是字节。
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
      // 元数据键单框解析（2026-11-11 用户指令）：`键*` → 必填，`键` → 选填；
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

