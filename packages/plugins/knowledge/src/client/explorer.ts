import type { KbDocument, KbFolder } from 'workdsh-contracts/knowledge';

/**
 * 浏览视图的目录投影（M2ex）。
 *
 * 这一层是**纯函数**：输入服务端下发的 `folders`（实体）与 `documents`（带
 * `folderId`），输出「当前路径下有哪些文件夹、哪些文件」。不碰 DOM、不查服务、
 * 不持有第二份状态——界面每次渲染都从这两个数组现算，因此删除、移动、改名之后
 * 不需要任何本地同步逻辑。
 *
 * 为什么不用 `relativePath` 做前缀运算：那是投影的投影。文件夹是一等对象
 * （见 B2-004），`parentId` 才是关系真相。
 */

/** 面包屑的一段：`id` 缺省表示根目录。 */
export interface FolderCrumb {
  readonly id?: string;
  readonly name: string;
}

/** 列表里的一个文件夹行。 */
export interface FolderRow {
  readonly id: string;
  readonly name: string;
  /** 该文件夹下（含子文件夹）的文档总数。 */
  readonly total: number;
  /** 其中摄取失败的篇数（红色徽标）。 */
  readonly failed: number;
}

/**
 * 名字排序：中文按拼音、数字按数值。
 *
 * 固定 locale 的 `Intl.Collator` 而不是裸 `localeCompare`：后者跟随运行环境默认
 * 语言，换台机器顺序就变。`numeric` 让「2月」排在「10月」前面——码点序（清单 CSV
 * 用的那套）在屏幕上看着像坏了。
 */
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

export const compareNames = (left: string, right: string): number =>
  collator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);

/** `folders` 按 id 建索引（界面一次渲染只建一次）。 */
export function indexFolders(folders: readonly KbFolder[]): ReadonlyMap<string, KbFolder> {
  return new Map(folders.map((folder) => [folder.id, folder]));
}

/**
 * 从根到当前路径的面包屑。父链断裂（历史数据/并发删除）时截断到能走通的那一段，
 * 绝不让界面白屏。
 */
export function breadcrumbOf(folders: readonly KbFolder[], pathId?: string): readonly FolderCrumb[] {
  const byId = indexFolders(folders);
  const crumbs: FolderCrumb[] = [];
  const guard = new Set<string>();
  let cursor = pathId;
  while (cursor !== undefined) {
    const folder = byId.get(cursor);
    if (folder === undefined || guard.has(folder.id)) break;
    guard.add(folder.id);
    crumbs.unshift({ id: folder.id, name: folder.name });
    cursor = folder.parentId;
  }
  return crumbs;
}

/**
 * 当前路径是否还有效（整条父链都在）。
 *
 * 无效时返回 `undefined`（= 退回根目录）：父链断裂说明这条路径已经不可达，
 * 停在半截路径上比退回根目录更糟。调用方拿到 `undefined` 就直接渲染根目录。
 */
export function ensureExistingPath(folders: readonly KbFolder[], pathId?: string): string | undefined {
  if (pathId === undefined) return undefined;
  const byId = indexFolders(folders);
  const guard = new Set<string>();
  let cursor: string | undefined = pathId;
  while (cursor !== undefined) {
    const folder = byId.get(cursor);
    if (folder === undefined || guard.has(folder.id)) return undefined;
    guard.add(folder.id);
    cursor = folder.parentId;
  }
  return pathId;
}

/** 某个文件夹下（含全部子文件夹）的文档数与失败数。 */
export function summarizeFolder(
  documents: readonly KbDocument[],
  folders: readonly KbFolder[],
  folderId: string,
): { readonly total: number; readonly failed: number } {
  const subtree = subtreeOf(folders, folderId);
  let total = 0;
  let failed = 0;
  for (const document of documents) {
    if (document.folderId === undefined || !subtree.has(document.folderId)) continue;
    total += 1;
    if (document.status === 'failed') failed += 1;
  }
  return { total, failed };
}

/** 文件夹子树（含自身）的 id 集合。 */
export function subtreeOf(folders: readonly KbFolder[], folderId: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.parentId === undefined) continue;
    const bucket = children.get(folder.parentId) ?? [];
    bucket.push(folder.id);
    children.set(folder.parentId, bucket);
  }
  const set = new Set<string>([folderId]);
  const queue = [folderId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of children.get(current) ?? []) {
      if (set.has(child)) continue;
      set.add(child);
      queue.push(child);
    }
  }
  return set;
}

/** 当前路径的列表内容：子文件夹（带计数）在前，文件在后，各自按名字排序。 */
export interface DirectoryListing {
  readonly path: string;
  readonly breadcrumb: readonly FolderCrumb[];
  readonly folders: readonly FolderRow[];
  readonly files: readonly KbDocument[];
}

export function listDirectory(
  documents: readonly KbDocument[],
  folders: readonly KbFolder[],
  pathId?: string,
): DirectoryListing {
  const current = pathId !== undefined && folders.some((folder) => folder.id === pathId) ? pathId : undefined;
  const rows: FolderRow[] = [];
  for (const folder of folders) {
    if ((folder.parentId ?? undefined) !== current) continue;
    rows.push({ id: folder.id, name: folder.name, ...summarizeFolder(documents, folders, folder.id) });
  }
  const files = documents
    .filter((document) => (document.folderId ?? undefined) === current)
    .sort((left, right) => compareNames(left.name, right.name));
  return {
    path: current === undefined ? '' : folders.find((folder) => folder.id === current)?.path ?? '',
    breadcrumb: breadcrumbOf(folders, current),
    folders: rows.sort((left, right) => compareNames(left.name, right.name)),
    files,
  };
}

/**
 * 目标文件夹选择器可选项：从根出发的整棵树，但**排除给定子树**——
 * 移动文件夹时不能把它移进自己或自己的后代（服务端也会拒，界面先灰掉才不误导）。
 */
export function folderTreeRows(
  folders: readonly KbFolder[],
  excludeSubtreeOf?: string,
): readonly (KbFolder & { readonly blocked: boolean })[] {
  const blocked = excludeSubtreeOf === undefined ? undefined : subtreeOf(folders, excludeSubtreeOf);
  const sortByPath = (left: KbFolder, right: KbFolder): number =>
    compareNames(left.path, right.path);
  return [...folders]
    .sort(sortByPath)
    .map((folder) => ({ ...folder, blocked: blocked?.has(folder.id) === true }));
}

/** 与本地遍历顺序一致的稳定排序：深度优先、同级按名字。仅用于选择器展示。 */
export function orderedFolders(folders: readonly KbFolder[]): readonly KbFolder[] {
  const children = new Map<string, KbFolder[]>();
  for (const folder of folders) {
    const key = folder.parentId ?? '';
    const bucket = children.get(key) ?? [];
    bucket.push(folder);
    children.set(key, bucket);
  }
  for (const bucket of children.values()) bucket.sort((left, right) => compareNames(left.name, right.name));
  const out: KbFolder[] = [];
  const walk = (parent: string): void => {
    for (const folder of children.get(parent) ?? []) {
      out.push(folder);
      walk(folder.id);
    }
  };
  walk('');
  return out;
}
