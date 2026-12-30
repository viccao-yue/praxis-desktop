import { build } from 'esbuild';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * `workdsh-plugin-official-writing` 构建：Host 单文件 + Web Client Loader bundle。
 *
 * Host 端全内联（`external: []`）：cordis / dsh-* / zod / workdsh-contracts / jszip
 * 全部打进 `dist/index.js`，tgz 解包安装后零依赖解析。内联安全性同
 * `build-knowledge.mjs`：cordis 符号走 `Symbol.for` 全局注册表，Service 基类可
 * 安全双拷贝；`defineDomain` / `domainTable` / `defineTool` 都是纯工厂。
 *
 * 这里**不再** alias `workdsh-plugin-office`：公文 docx 由本包
 * `src/export/docx.ts` 自己生成（见该文件顶部注释），因此打包结果不再携带整个
 * office 依赖树，也不会在 Host 里装配出第二个 office 插件实例。
 */
const entry = new URL('../../../packages/plugins/official-writing/', import.meta.url);

const client = await build({
  entryPoints: [fileURLToPath(new URL('src/client.tsx', entry))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-layout'],
});

await writeFile(
  new URL('dist/client.browser.js', entry),
  `window.__ModuleLoader__.load({id: "workdsh-plugin-official-writing", factory: function(require) { const module = {exports:{}};\n${client.outputFiles[0].text}\nreturn module.exports; }});\n`,
);

const server = await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', entry))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: false,
  legalComments: 'none',
  external: [],
  // 内联的 CJS 依赖（`workdsh-asset-core` → exceljs / jszip 等）在 ESM 产物里的动态 require 桥接到 createRequire。
  // 否则运行时抛 `Dynamic require of "crypto" is not supported`。
  banner: {
    js: "import { createRequire as __owCreateRequire } from 'node:module';\nconst require = __owCreateRequire(import.meta.url);",
  },
});

await writeFile(new URL('dist/index.js', entry), server.outputFiles[0].text);
console.log('official-writing: dist/index.js bundled self-contained, dist/client.browser.js bundled.');
