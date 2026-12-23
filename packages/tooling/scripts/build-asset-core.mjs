import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const root = new URL('../../../packages/asset-core/', import.meta.url);
const require = createRequire(new URL('package.json', root));
const notices = [];
for (const name of ['papaparse', 'exceljs', 'jszip', 'saxes', 'pdfjs-dist']) {
  const pkgPath = require.resolve(`${name}/package.json`);
  const directory = dirname(pkgPath);
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  const licenseFile = name === 'jszip' ? 'LICENSE.markdown' : name === 'saxes' ? 'README.md' : 'LICENSE';
  let body = '';
  try {
    body = await readFile(join(directory, licenseFile), 'utf8');
  } catch {
    body = `See ${name}@${pkg.version} package metadata (license: ${pkg.license ?? 'unknown'}).`;
  }
  notices.push(`${name} ${pkg.version}\n${body}`);
}
await writeFile(new URL('dist/THIRD-PARTY-LICENSES.txt', root), notices.join('\n\n'));
