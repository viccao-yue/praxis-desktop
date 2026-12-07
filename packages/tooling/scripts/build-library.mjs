import { build } from 'esbuild';
import { writeFile,copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const entry = new URL('../../../packages/plugins/library/', import.meta.url);
const result = await build({ entryPoints: [fileURLToPath(new URL('src/client.tsx', entry))], bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022', external: ['@deepseek-ai/dsh-client-ui-primitives', 'react', 'react/jsx-runtime'] });
await writeFile(new URL('dist/client.browser.js', entry), `window.__ModuleLoader__.load({id: "workdsh-plugin-library", factory: function(require) { const module = {exports:{}};\n${result.outputFiles[0].text}\nreturn module.exports; }});\n`);

// Bundle the shared extraction module; no Office plugin is required or activated.
const requireTabular = createRequire(new URL('package.json', entry));
await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', entry))],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external',
  plugins: [{ name: 'shared-tabular-only', setup(builder) {
    builder.onResolve({ filter: /^workdsh-tabular$/ }, () => ({ path: requireTabular.resolve('workdsh-tabular') }));
    // `workdsh-converters` 内联进本包 dist（与 knowledge 打包同一策略）：转换逻辑
    // 只有一份源码，安装在磁盘上不新增运行时依赖。
    builder.onResolve({ filter: /^workdsh-converters$/ }, () => ({
      path: fileURLToPath(new URL('../../../packages/converters/src/index.ts', import.meta.url)),
    }));
  } }],
  outfile: fileURLToPath(new URL('dist/index.js', entry)),
});

await copyFile(requireTabular.resolve('workdsh-tabular/licenses'),new URL('dist/THIRD-PARTY-TABULAR-LICENSES.txt',entry));