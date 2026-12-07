import type { KbDocument } from 'workdsh-contracts/knowledge';

/**
 * 码点比较：清单要拿去和本地文件夹逐一对比，排序必须与语言/区域设置无关。
 * `localeCompare` 会按 ICU 排序规则把中文按拼音/笔画排，换个环境就变一个顺序。
 */
const byCodePoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/**
 * 文件清单与目录统计（M2 优化一）。
 *
 * 用户要拿这份清单去和本地原始文件夹逐一比对「有没有漏传」。所以它是**纯函数**：
 * 输入文档列表，输出可下载的 CSV 与按目录聚合的统计，不碰 DOM、不查服务。
 */

/** 目录聚合的一行：某个目录下的文件数与失败数。 */
export interface DirectorySummary {
  /** `/` 分隔的目录；根目录为空字符串。 */
  readonly directory: string;
  readonly total: number;
  readonly failed: number;
  readonly ready: number;
  /** 该目录下的文件（已按名字排序）。 */
  readonly documents: readonly KbDocument[];
}

/** 一份文档在清单里的完整相对路径（目录 + 文件名）。 */
export function documentPath(document: KbDocument): string {
  const directory = (document.relativePath ?? '').trim();
  return directory === '' ? document.name : `${directory}/${document.name}`;
}

/**
 * 按目录聚合文档。
 *
 * 目录本身按字典序，根目录（`''`）**永远排第一**——清单是用来对照的，根目录
 * 散在中间会让人一眼找不到。目录内按文件名字典序。
 *
 * @param documents 该库全部文档（顺序不限）。
 * @returns 每个目录一行，含 total / failed / ready 计数。
 */
export function summarizeDirectories(documents: readonly KbDocument[]): DirectorySummary[] {
  const buckets = new Map<string, KbDocument[]>();
  for (const document of documents) {
    const directory = (document.relativePath ?? '').trim();
    const bucket = buckets.get(directory) ?? [];
    bucket.push(document);
    buckets.set(directory, bucket);
  }
  return [...buckets.entries()]
    .map(([directory, bucket]) => ({
      directory,
      total: bucket.length,
      failed: bucket.filter((document) => document.status === 'failed').length,
      ready: bucket.filter((document) => document.status === 'ready').length,
      documents: [...bucket].sort((left, right) => byCodePoint(left.name, right.name)),
    }))
    .sort((left, right) => {
      if (left.directory === right.directory) return 0;
      if (left.directory === '') return -1;
      if (right.directory === '') return 1;
      return byCodePoint(left.directory, right.directory);
    });
}

/** CSV 的一格：含逗号/引号/换行时按 RFC 4180 加引号转义。 */
const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** 清单的列（顺序即契约，页面提示与测试都按它断言）。 */
export const MANIFEST_COLUMNS = ['相对路径', '目录', '文件名', '状态', '分块数', '失败码', '更新时间'] as const;

/**
 * 生成文件清单 CSV。
 *
 * 列固定（见 {@link MANIFEST_COLUMNS}），行按**完整相对路径**排序——这样和本地
 * 文件夹导出的清单并排就能看出差异。带 UTF-8 BOM，Excel 直接双击不乱码。
 *
 * @param documents 该库全部文档。
 * @returns CSV 文本（含 BOM 与结尾换行）。
 */
export function buildManifestCsv(documents: readonly KbDocument[]): string {
  const rows = [...documents]
    .sort((left, right) => byCodePoint(documentPath(left), documentPath(right)))
    .map((document) => [
      documentPath(document),
      document.relativePath ?? '',
      document.name,
      document.status,
      document.chunkCount,
      document.failure?.code ?? '',
      document.updatedAt,
    ]);
  const lines = [MANIFEST_COLUMNS.map(csvCell).join(','), ...rows.map((row) => row.map(csvCell).join(','))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** 清单的文件名：库标题 + 时间戳，落到本机也不会互相覆盖。 */
export function manifestFileName(title: string, now: Date = new Date()): string {
  const safe = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 60) || '知识库';
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    + `-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  return `${safe}-文件清单-${stamp}.csv`;
}
