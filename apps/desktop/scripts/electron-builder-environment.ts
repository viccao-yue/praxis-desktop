/** Dependency-collection policy shared by Electron Builder entry points. */

/**
 * Keep the Desktop package on Electron Builder's bounded physical traversal.
 *
 * Its package-manager-aware collector runs the project's own tool (Yarn delegates to
 * `npm list --all`, pnpm to `pnpm list`), and in this one workspace either expands the
 * whole root instead of the selected app's runtime graph. The flag selects the
 * traversal collector alone — see `patches/app-builder-lib@26.15.7.patch`.
 */
export function electronBuilderEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    DSH_ELECTRON_BUILDER_TRAVERSAL_ONLY: '1',
  }
}
