/**
 * Shared Host-instance layout for both praxis shells.
 *
 * The isolation unit is always "a process plus a `DSH_HOME`". Desktop runs
 * exactly one of them for its single user; Web runs one per member. Both shells
 * therefore need the same primitives and nothing more:
 *
 *   - materialize a profile (which bundles, which patch chain);
 *   - describe the organization's model projection, in the one representation
 *     the Loader and a settings form agree on;
 *   - describe what the deployment would write as one revision number.
 *
 * What the shells do *not* share — identity, lifecycle, transport — stays in
 * each shell, because those genuinely differ.
 */
export {
  ENTRY_FILE,
  MANIFEST_FILE,
  PATCH_FILE,
  materializeProfile,
  profileDirectoryOf,
  readProfileManifest,
  seedProfileDefaults,
  writeProfileEntryFile,
  writeProfileManifest,
  writeProfilePatch,
} from './profile.mjs'

export {
  CREDENTIALS_DOCUMENT_VERSION,
  CREDENTIALS_ENTRY_ID,
  CREDENTIALS_FILE,
  DEFAULT_MODEL_ENTRY,
  MODEL_ADAPTER_ENTRY,
  MODEL_POLICY_FILE,
  PROVIDER_APIS,
  credentialRefConfigured,
  credentialRefOf,
  credentialsPatchRow,
  emptyCredentials,
  emptyModelPolicy,
  instanceFilesOf,
  modelPatchRows,
  normalizeModelPolicy,
  readCredentials,
  readModelPolicy,
  setCredentialRef,
  unsetCredentialRef,
  writeCredentials,
  writeFileAtomic,
  writeModelPolicy,
} from './models.mjs'

export {
  DEFAULT_OCR_OPTIONS,
  OCR_DEFAULT_CREDENTIAL_REF,
  OCR_POLICY_FILE,
  OCR_PRIORITY_CHAT,
  OCR_PRIORITY_INGEST,
  OCR_PRIORITY_MANUAL,
  OCR_PROVIDERS,
  createPaddleOcrClient,
  createPriorityOcrQueue,
  emptyOcrPolicy,
  normalizeOcrPolicy,
  ocrPolicyFingerprint,
  readOcrPolicy,
  writeOcrPolicy,
} from './ocr.mjs'

export { REVISION_FILES, contentRevision, instanceRevision, profileRevision } from './revision.mjs'
