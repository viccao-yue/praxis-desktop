import { build } from 'esbuild';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pdfjsNodeBanner } from './pdfjs-node-banner.mjs';

const entry = new URL('../../../packages/plugins/assets/', import.meta.url);
const resolve = specifier => fileURLToPath(import.meta.resolve(specifier, new URL('package.json', entry)));

const pdfjs = resolve('pdfjs-dist/legacy/build/pdf.mjs');
const pdfjsWorker = resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');

const sharedExternals = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-attachment',
  '@deepseek-ai/dsh-attachment-local',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/schemastery',
  'node:sqlite',
];

const nodeBanner =
  "import { createRequire as __assetsCreateRequire } from 'node:module';\nconst require = __assetsCreateRequire(import.meta.url);\n"
  + pdfjsNodeBanner;

// Main plugin entry (`workdsh-plugin-assets`)
await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', entry))],
  outfile: fileURLToPath(new URL('dist/index.js', entry)),
  bundle: true,
  sourcemap: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  external: sharedExternals,
  alias: {
    'pdfjs-dist': pdfjs,
    'pdfjs-dist/legacy/build/pdf.mjs': pdfjs,
    'pdfjs-dist/legacy/build/pdf.worker.mjs': pdfjsWorker,
    'workdsh-asset-core': resolve('workdsh-asset-core'),
    'workdsh-asset-core/formats': resolve('workdsh-asset-core/formats'),
    'workdsh-asset-core/tabular': resolve('workdsh-asset-core/tabular'),
    jszip: resolve('jszip'),
  },
  legalComments: 'none',
  banner: { js: nodeBanner },
});

// `attachment-local` override entry (`workdsh-plugin-assets/attachment`)
await build({
  entryPoints: [fileURLToPath(new URL('src/attachment.ts', entry))],
  outfile: fileURLToPath(new URL('dist/attachment.js', entry)),
  bundle: true,
  sourcemap: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  external: sharedExternals,
  alias: {
    'pdfjs-dist': pdfjs,
    'pdfjs-dist/legacy/build/pdf.mjs': pdfjs,
    'pdfjs-dist/legacy/build/pdf.worker.mjs': pdfjsWorker,
    'workdsh-asset-core': resolve('workdsh-asset-core'),
    'workdsh-asset-core/formats': resolve('workdsh-asset-core/formats'),
    'workdsh-asset-core/tabular': resolve('workdsh-asset-core/tabular'),
    jszip: resolve('jszip'),
  },
  legalComments: 'none',
  banner: { js: nodeBanner },
});

// Isolated JS/TS table execution child worker (`node --permission`)
await build({
  entryPoints: [fileURLToPath(new URL('src/table-exec-worker.ts', entry))],
  outfile: fileURLToPath(new URL('dist/table-exec-worker.mjs', entry)),
  bundle: true,
  sourcemap: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  external: [],
  legalComments: 'none',
});

// Dedicated read-only SQLite Worker Thread
await build({
  entryPoints: [fileURLToPath(new URL('src/table-sql-worker.ts', entry))],
  outfile: fileURLToPath(new URL('dist/table-sql-worker.mjs', entry)),
  bundle: true,
  sourcemap: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  external: ['node:sqlite'],
  legalComments: 'none',
});

// Web client bundle loaded by DSH ModuleLoader (`workdsh-plugin-assets/client`)
const clientResult = await build({
  entryPoints: [fileURLToPath(new URL('src/client.tsx', entry))],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  external: ['react', 'react/jsx-runtime'],
  alias: {
    'workdsh-asset-core/formats': resolve('workdsh-asset-core/formats'),
  },
  legalComments: 'none',
});
await writeFile(
  new URL('dist/client.browser.js', entry),
  `window.__ModuleLoader__.load({id: "workdsh-plugin-assets", factory: function(require) { const module = {exports:{}};\n${clientResult.outputFiles[0].text}\nreturn module.exports; }});\n`,
);
