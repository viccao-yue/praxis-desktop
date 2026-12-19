/**
 * A kaiwu workbench declares itself in the product namespace of its package
 * manifest. Shipped business plugins declare `kaiwu.workbench`; the development
 * scaffolding and development sources write `workdsh.workbench`. Both are the
 * same declaration, so every reader has to accept either spelling — reading only
 * one of them silently rejects real installed packages.
 *
 * Precedence follows the rename direction: `workdsh` wins when both appear.
 */
const NAMESPACE_KEYS = ['workdsh', 'kaiwu'] as const;

export type WorkbenchDeclarationRead =
  | { readonly status: 'absent' }
  | { readonly status: 'invalid' }
  | { readonly status: 'declared'; readonly declaration: unknown };

/** Read the workbench declaration from a parsed manifest, accepting either namespace. */
export function readWorkbenchDeclaration(value: unknown): WorkbenchDeclarationRead {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'invalid' };
  const manifest = value as Record<string, unknown>;
  let declared = false;
  let declaration: unknown;
  for (const key of NAMESPACE_KEYS) {
    const namespace = manifest[key];
    if (namespace === undefined) continue;
    if (!namespace || typeof namespace !== 'object' || Array.isArray(namespace)) return { status: 'invalid' };
    const candidate = (namespace as Record<string, unknown>).workbench;
    if (candidate === undefined) continue;
    if (!declared) {
      declared = true;
      declaration = candidate;
    }
  }
  return declared ? { status: 'declared', declaration } : { status: 'absent' };
}

/** The workbench declaration as a plain object, or undefined when absent or not an object. */
export function workbenchObjectOf(value: unknown): Record<string, unknown> | undefined {
  const read = readWorkbenchDeclaration(value);
  if (read.status !== 'declared') return undefined;
  return read.declaration && typeof read.declaration === 'object' && !Array.isArray(read.declaration)
    ? (read.declaration as Record<string, unknown>)
    : undefined;
}
