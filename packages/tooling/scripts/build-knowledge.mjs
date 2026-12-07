import { build } from 'esbuild';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pdfjsNodeBanner } from './pdfjs-node-banner.mjs';

/**
 * `workdsh-plugin-knowledge` 构建：服务端 dist 打单文件、客户端 dist 打 Loader bundle。
 *
 * 与服务端入口的语义约定一致（见 `src/index.ts` 顶部注释）：
 * - 服务端**全部依赖内联**（`external: []`），装好的安装根里不再解析任何第三方包；
 *   为此 `workdsh-converters`（工作区源码）、`pdfjs-dist`（含 worker）、`jszip`、
 *   MCP SDK 动态 require 的 `ajv` / `ajv-formats` 都以 alias 指向实体路径。
 * - Cordis / dsh-* 的符号全部走 `Symbol.for` 全局注册表，Service 基类可安全双拷，
 *   `defineDomain` / `domainTable` / `defineTool` 均为纯工厂函数，因此内联不会把
 *   服务实例也复制一份。
 * - pdfjs 内联需要 banner 预置 DOMMatrix/Path2D/ImageData stub 与
 *   `globalThis.pdfjsWorker` 钩子（fake worker 找不到 worker 文件）。
 */
const entry = new URL('../../../packages/plugins/knowledge/', import.meta.url);

const resolve = (specifier) => fileURLToPath(import.meta.resolve(specifier, new URL('package.json', entry)));

const pdfjs = resolve('pdfjs-dist/legacy/build/pdf.mjs');
const pdfjsWorker = resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');

await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', entry))],
  outfile: fileURLToPath(new URL('dist/index.js', entry)),
  bundle: true,
  sourcemap: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  external: [],
  alias: {
    'pdfjs-dist': pdfjs,
    'pdfjs-dist/legacy/build/pdf.mjs': pdfjs,
    'pdfjs-dist/legacy/build/pdf.worker.mjs': pdfjsWorker,
    'workdsh-converters': fileURLToPath(new URL('../../../packages/converters/src/index.ts', import.meta.url)),
    jszip: resolve('jszip'),
  },
  legalComments: 'none',
  // 内联的 CJS 依赖（`workdsh-tabular` → exceljs 等）在 ESM 产物里的动态 require
  // 必须桥接到 createRequire，否则运行时抛
  // `Dynamic require of "crypto" is not supported`（official-writing 同款 banner）。
  banner: {
    js: "import { createRequire as __kbCreateRequire } from 'node:module';\nconst require = __kbCreateRequire(import.meta.url);\n"
      + pdfjsNodeBanner,
  },
});

const client = await build({
  entryPoints: [fileURLToPath(new URL('src/client.tsx', entry))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: [
    '@deepseek-ai/dsh-client-ui-primitives',
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/dsh-client-ui-slots',
  ],
});

await writeFile(
  new URL('dist/client.browser.js', entry),
  `window.__ModuleLoader__.load({id: "workdsh-plugin-knowledge", factory: function(require) { const module = {exports:{}};\n${client.outputFiles[0].text}\nreturn module.exports; }});\n`,
);

