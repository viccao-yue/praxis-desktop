import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, symlink, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('independent Projects Host entry imports without an unpublished contracts package', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-project-package-'));
  const packageRoot = fileURLToPath(new URL('../', import.meta.url));
  try {
    await mkdir(join(root, 'dist'));
    await mkdir(join(root, 'node_modules/@deepseek-ai'), { recursive: true });
    await copyFile(join(packageRoot, 'package.json'), join(root, 'package.json'));
    await copyFile(join(packageRoot, 'dist/index.js'), join(root, 'dist/index.js'));
    // Only the peers the packed entry actually imports are visible to it; the
    // build-only `workdsh-contracts` must stay unreachable. `workdsh-plugin-access`
    // is a shipped release package (RELEASE_PACKAGES), so it is a legitimate runtime
    // dependency of this entry even though it is private to the workspace. The
    // workspace installs with nodeLinker: hoisted, so these live in the repository
    // root rather than beside this package — resolve them the way Node will.
    const resolveDependency = createRequire(import.meta.url);
    for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-storage-domain', 'workdsh-plugin-access', 'zod']) {
      const manifest = resolveDependency.resolve(`${name}/package.json`);
      await symlink(dirname(manifest), join(root, 'node_modules', name), 'dir');
    }
    const entry = await import(pathToFileURL(join(root, 'dist/index.js')).href);
    assert.equal(typeof entry.apply, 'function');
    assert.equal(typeof entry.ProjectManager, 'function');
    assert.equal(entry.name, 'workdsh-plugin-projects');
  } finally { await rm(root, { recursive: true, force: true }); }
});
