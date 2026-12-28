#!/usr/bin/env node
/**
 * Standalone, one-shot, idempotent M6 -> M7 unified asset space migrator (B5-001).
 *
 * Strictly READ-ONLY against `--source`:
 *   - `<source>/shared/knowledge/`  (bases, rules, folders, documents, chunks, vectors, objects)
 *   - `<source>/members/<id>/home/storages/workdsh_library/` (+ legacy `library/*.json` & `library/objects/`)
 *   - Instance core files (`instance.json`, `models.yml`, `credentials.yaml`, `audit.jsonl`, `profile/`,
 *     member `sessions`, `documents`, `agents`, `official-docs`, other `storages`, etc.)
 *
 * Writes into `--target` (producing a directly bootable M7 instance):
 *   - `<target>/shared/assets/`              (M7 unified `team` space + preserved `chunks/` & `vectors/`)
 *   - `<target>/members/<id>/home/assets/`   (M7 unified `my` space + `drafts.json`)
 *   - `<target>/.m6-to-m7-manifest.json`     (idempotency marker & checksum ledger)
 *   - `<target>/migration-report.json`       (explicit reconciliation report)
 *
 * CLI flags:
 *   --source <dir>   M6 instance directory (read-only)
 *   --target <dir>   M7 instance directory (must be empty, or created by this migrator for idempotent rerun)
 *   --dry-run        Inspect and print reconciliation report without writing any files
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { extensionToSpec } from '../packages/asset-core/dist/formats.js';
import { repairInstanceWorkspacePaths } from './migration/repair-workspace-paths.mjs';

const MANIFEST_FILE = '.m6-to-m7-manifest.json';
const REPORT_FILE = 'migration-report.json';
const REMOVED_M6_BUNDLES = new Set(['workdsh-plugin-knowledge', 'workdsh-plugin-library']);

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return undefined;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

function unwrapEnvelope(parsed) {
  if (parsed && typeof parsed === 'object' && 'key' in parsed && 'value' in parsed) {
    return { key: String(parsed.key), value: parsed.value };
  }
  return undefined;
}

function readJsonTable(tableFileOrDir) {
  const records = [];
  if (existsSync(`${tableFileOrDir}.json`)) {
    const obj = readJsonSafe(`${tableFileOrDir}.json`);
    if (obj && typeof obj === 'object') {
      for (const [key, raw] of Object.entries(obj)) {
        const env = unwrapEnvelope(raw);
        records.push(env ?? { key, value: raw });
      }
    }
  }
  if (existsSync(tableFileOrDir) && statSync(tableFileOrDir).isDirectory()) {
    for (const entry of readdirSync(tableFileOrDir)) {
      if (!entry.endsWith('.json')) continue;
      const raw = readJsonSafe(join(tableFileOrDir, entry));
      if (raw !== undefined) {
        const env = unwrapEnvelope(raw);
        records.push(env ?? { key: entry.slice(0, -5), value: raw });
      }
    }
  }
  return records;
}

/** Single-source format inference delegated to `workdsh-asset-core/formats` (B5-001). */
function inferCategoryAndKind(fileName) {
  const spec = extensionToSpec(fileName, { enableTabular: true });
  if (!spec) return { category: 'document', assetKind: 'text', mediaType: 'application/octet-stream' };
  return { category: spec.category, assetKind: spec.kind, mediaType: spec.mediaType };
}

function storeObject(spaceRoot, srcPath, dryRun) {
  const buf = readFileSync(srcPath);
  const sha = sha256Buffer(buf);
  const objDir = join(spaceRoot, 'objects', sha.slice(0, 2));
  const dest = join(objDir, sha);
  if (!dryRun && !existsSync(dest)) {
    mkdirSync(objDir, { recursive: true });
    const tmp = `${dest}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    copyFileSync(srcPath, tmp);
    renameSync(tmp, dest);
  }
  return { sha256: sha, bytes: buf.byteLength };
}

function resolveKnowledgeOriginal(kbRoot, doc) {
  if (doc.originalPath && typeof doc.originalPath === 'string') {
    const abs = doc.originalPath.startsWith('/') || /^[a-z]:/i.test(doc.originalPath)
      ? doc.originalPath
      : join(kbRoot, doc.originalPath);
    if (existsSync(abs)) return abs;
  }
  const objDir = join(kbRoot, 'objects', String(doc.id ?? ''));
  if (existsSync(objDir) && statSync(objDir).isDirectory()) {
    for (const rev of readdirSync(objDir)) {
      const revDir = join(objDir, rev);
      if (!statSync(revDir).isDirectory()) continue;
      for (const file of readdirSync(revDir)) {
        if (file.startsWith('original')) return join(revDir, file);
      }
    }
  }
  return undefined;
}

function findLibraryOriginal(libRoot, assetId, revision) {
  if (revision?.originalRelativePath && typeof revision.originalRelativePath === 'string') {
    const rel = join(libRoot, revision.originalRelativePath);
    if (existsSync(rel) && statSync(rel).isFile()) return rel;
  }
  if (revision?.originalPath && typeof revision.originalPath === 'string') {
    const abs = revision.originalPath.startsWith('/') || /^[a-z]:/i.test(revision.originalPath)
      ? revision.originalPath
      : join(libRoot, revision.originalPath);
    if (existsSync(abs) && statSync(abs).isFile()) return abs;
  }
  if (!assetId || !revision?.id) return undefined;
  const candidates = [
    join(libRoot, 'objects', assetId, revision.id),
    join(libRoot, 'originals', assetId, revision.id),
    join(libRoot, 'assets', assetId, revision.id),
  ];
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    if (statSync(dir).isFile()) return dir;
    if (statSync(dir).isDirectory()) {
      const files = readdirSync(dir);
      const hit = files.find((f) => f.startsWith('original')) ?? files[0];
      if (hit) return join(dir, hit);
    }
  }
  return undefined;
}

/**
 * Load real M6 `LibraryState` records from DSH `storage-json`:
 *   1. `<memberHome>/storages/workdsh_library/states/*.json` (`per-record` layout: `{ version, record }` or `{ version, value }`)
 *   2. `<memberHome>/storages/workdsh_library.json` (legacy whole-unit layout)
 *   3. Fallback flat fixture `<memberHome>/library/{nodes,assets,revisions}.json`
 */
function loadMemberLibraryStates(memberHome) {
  const states = [];
  const perRecordDir = join(memberHome, 'storages', 'workdsh_library', 'states');
  if (existsSync(perRecordDir) && statSync(perRecordDir).isDirectory()) {
    for (const file of readdirSync(perRecordDir)) {
      if (!file.endsWith('.json')) continue;
      const parsed = readJsonSafe(join(perRecordDir, file));
      if (!parsed || typeof parsed !== 'object') continue;
      const value =
        'record' in parsed && parsed.record && typeof parsed.record === 'object'
          ? parsed.record
          : 'value' in parsed && parsed.value && typeof parsed.value === 'object'
            ? parsed.value
            : parsed;
      if (value && typeof value === 'object' && value.nodes && typeof value.nodes === 'object') {
        states.push(value);
      }
    }
  }

  const wholeUnitPath = join(memberHome, 'storages', 'workdsh_library.json');
  if (states.length === 0 && existsSync(wholeUnitPath)) {
    const doc = readJsonSafe(wholeUnitPath);
    const table = doc?.tables?.states;
    if (table && typeof table === 'object') {
      for (const state of Object.values(table)) {
        if (state && typeof state === 'object' && state.nodes) states.push(state);
      }
    }
  }

  // Fallback for legacy flat JSON fixtures under `<memberHome>/library/`
  const libRoot = join(memberHome, 'library');
  if (states.length === 0 && existsSync(libRoot) && statSync(libRoot).isDirectory()) {
    const nodesRaw =
      readJsonSafe(join(libRoot, 'nodes.json')) ??
      readJsonSafe(join(libRoot, 'index.json')) ??
      readJsonSafe(join(libRoot, 'storage', 'workdsh-library-nodes.json'));
    const assetsRaw =
      readJsonSafe(join(libRoot, 'assets.json')) ??
      readJsonSafe(join(libRoot, 'storage', 'workdsh-library-assets.json'));
    const revisionsRaw =
      readJsonSafe(join(libRoot, 'revisions.json')) ??
      readJsonSafe(join(libRoot, 'storage', 'workdsh-library-revisions.json'));
    if (nodesRaw) {
      const toMap = (raw) => {
        if (!raw || typeof raw !== 'object') return {};
        if (Array.isArray(raw)) return Object.fromEntries(raw.filter((x) => x?.id).map((x) => [x.id, x]));
        return raw;
      };
      states.push({
        nodes: toMap(nodesRaw),
        assets: toMap(assetsRaw),
        revisions: toMap(revisionsRaw),
        drafts: {},
      });
    }
  }

  return states;
}

/**
 * Determine whether a source-relative POSIX path belongs to legacy M6 knowledge/library
 * stores that are replaced by M7 unified asset migration (so we don't duplicate them).
 */
function isReplacedLegacyPath(relPosix) {
  if (relPosix === 'shared/knowledge' || relPosix.startsWith('shared/knowledge/')) return true;
  if (relPosix === 'shared/assets' || relPosix.startsWith('shared/assets/')) return true;
  if (relPosix === MANIFEST_FILE || relPosix === REPORT_FILE) return true;
  if (/^members\/[^/]+\/home\/library(?:\/|$)/.test(relPosix)) return true;
  if (/^members\/[^/]+\/home\/storages\/workdsh_library(?:\.json|\/|$)/.test(relPosix)) return true;
  return false;
}

/**
 * Copy all remaining M6 instance files (`instance.json`, `models.yml`, `credentials.yaml`,
 * `audit.jsonl`, `profile/`, member sessions/documents/agents/official-docs/other storages)
 * into `--target` so the output directory is directly bootable as an M7 instance.
 */
function extractAndStripLegacyCordisPatch(rawYaml) {
  let docs;
  try {
    docs = YAML.parse(rawYaml);
  } catch {
    return { strippedYaml: rawYaml, retrievalConfig: undefined };
  }
  if (!Array.isArray(docs)) return { strippedYaml: rawYaml, retrievalConfig: undefined };
  let retrievalConfig;
  const kept = [];
  for (const entry of docs) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    const pkgName = typeof entry?.name === 'string' ? entry.name : '';
    if (REMOVED_M6_BUNDLES.has(pkgName) || id === 'workdsh-knowledge' || id === 'workdsh-library') {
      const cfg = entry?.config;
      if (cfg && typeof cfg === 'object') {
        const next = {};
        const embEndpoint = typeof cfg.embeddingEndpoint === 'string' ? cfg.embeddingEndpoint.trim() : '';
        if (embEndpoint) {
          next.embedding = {
            protocol: cfg.embeddingProtocol === 'custom' ? 'custom' : 'openai-compatible',
            endpoint: embEndpoint,
            ...(typeof cfg.embeddingModel === 'string' && cfg.embeddingModel.trim() ? { model: cfg.embeddingModel.trim() } : {}),
            ...(typeof cfg.embeddingCredentialRef === 'string' && cfg.embeddingCredentialRef.trim() ? { credentialRef: cfg.embeddingCredentialRef.trim() } : {}),
            ...(typeof cfg.embeddingTimeoutMs === 'number' && cfg.embeddingTimeoutMs > 0 ? { timeoutMs: cfg.embeddingTimeoutMs } : {}),
            ...(cfg.embeddingAllowSelfSignedTls === true ? { allowSelfSignedTls: true } : {}),
          };
        }
        const rerankEndpoint = typeof cfg.rerankEndpoint === 'string' ? cfg.rerankEndpoint.trim() : '';
        if (rerankEndpoint) {
          next.rerank = {
            protocol: cfg.rerankProtocol === 'cohere-compatible' ? 'cohere-compatible' : 'custom',
            endpoint: rerankEndpoint,
            ...(typeof cfg.rerankModel === 'string' && cfg.rerankModel.trim() ? { model: cfg.rerankModel.trim() } : {}),
            ...(typeof cfg.rerankCredentialRef === 'string' && cfg.rerankCredentialRef.trim() ? { credentialRef: cfg.rerankCredentialRef.trim() } : {}),
            ...(typeof cfg.rerankTimeoutMs === 'number' && cfg.rerankTimeoutMs > 0 ? { timeoutMs: cfg.rerankTimeoutMs } : {}),
            ...(cfg.rerankAllowSelfSignedTls === true ? { allowSelfSignedTls: true } : {}),
          };
        }
        if (next.embedding || next.rerank) retrievalConfig = next;
      }
      continue;
    }
    kept.push(entry);
  }
  return {
    strippedYaml: kept.length > 0 ? YAML.stringify(kept) : '[]\n',
    retrievalConfig,
  };
}

function copyInstanceCoreFiles(srcRoot, dstRoot, dryRun) {
  let copied = 0;
  let migratedRetrievalConfig;
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const srcPath = join(dir, entry);
      const relPosix = relative(srcRoot, srcPath).replace(/\\/g, '/');
      if (isReplacedLegacyPath(relPosix)) continue;
      const st = lstatSync(srcPath);
      if (st.isSymbolicLink()) continue;
      const dstPath = join(dstRoot, relative(srcRoot, srcPath));
      if (st.isDirectory()) {
        if (!dryRun) mkdirSync(dstPath, { recursive: true });
        walk(srcPath);
        continue;
      }
      if (!st.isFile()) continue;
      if (existsSync(dstPath)) continue; // idempotent rerun preserves existing target files
      if (relPosix === 'profile/cordis.patch.yml') {
        const raw = readFileSync(srcPath, 'utf8');
        const { strippedYaml, retrievalConfig } = extractAndStripLegacyCordisPatch(raw);
        if (retrievalConfig) migratedRetrievalConfig = retrievalConfig;
        if (!dryRun) {
          mkdirSync(dirname(dstPath), { recursive: true });
          writeAtomic(dstPath, strippedYaml);
        }
        copied += 1;
        continue;
      }
      if (!dryRun) {
        mkdirSync(dirname(dstPath), { recursive: true });
        if (relPosix === 'profile/package.json') {
          const pkg = readJsonSafe(srcPath);
          if (pkg?.dsh?.profile && Array.isArray(pkg.dsh.profile.bundles)) {
            const filtered = pkg.dsh.profile.bundles.filter((b) => !REMOVED_M6_BUNDLES.has(b));
            if (!filtered.includes('workdsh-plugin-assets')) filtered.push('workdsh-plugin-assets');
            pkg.dsh.profile.bundles = filtered;
            writeAtomic(dstPath, JSON.stringify(pkg, null, 2) + '\n');
            copied += 1;
            continue;
          }
        }
        copyFileSync(srcPath, dstPath);
      }
      copied += 1;
    }
  };
  walk(srcRoot);
  if (migratedRetrievalConfig && !dryRun) {
    const cfgPath = join(dstRoot, 'shared', 'assets', 'index', 'retrieval-config.json');
    if (!existsSync(cfgPath)) {
      writeAtomic(cfgPath, JSON.stringify(migratedRetrievalConfig, null, 2));
    }
  }
  return { copied, retrievalConfigMigrated: Boolean(migratedRetrievalConfig) };
}

function parseCliArgs(argv) {
  let source;
  let target;
  let runtimeRoot;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') source = argv[++i];
    else if (arg === '--target') target = argv[++i];
    else if (arg === '--runtime-root') runtimeRoot = argv[++i];
    else if (arg === '--dry-run') dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!source || !target) {
    throw new Error('Usage: node scripts/migrate-m6-to-m7.mjs --source <m6-instance-dir> --target <m7-instance-dir> [--runtime-root <dir>] [--dry-run]');
  }
  return { source: resolve(source), target: resolve(target), runtimeRoot, dryRun };
}

export function migrateM6ToM7({ source, target, runtimeRoot, dryRun = false }) {
  const srcRoot = resolve(source);
  const dstRoot = resolve(target);
  if (!existsSync(srcRoot)) {
    throw new Error(`SOURCE_NOT_FOUND: ${srcRoot}`);
  }
  if (srcRoot === dstRoot) {
    throw new Error('TARGET_EQUALS_SOURCE: in-place overwrite of source is refused; migrate to a separate target directory.');
  }

  // Non-empty target protection + idempotent rerun check
  const manifestPath = join(dstRoot, MANIFEST_FILE);
  let previousManifest;
  if (existsSync(dstRoot)) {
    const entries = readdirSync(dstRoot);
    if (entries.length > 0) {
      previousManifest = readJsonSafe(manifestPath);
      if (!previousManifest || previousManifest.version !== 1 || previousManifest.source !== srcRoot) {
        throw new Error(`TARGET_NOT_EMPTY: ${dstRoot} already contains unrelated files. Choose an empty directory.`);
      }
    }
  }

  const migratedIds = new Set(previousManifest?.migratedNodeIds ?? []);
  const report = {
    version: 2,
    dryRun,
    source: srcRoot,
    target: dstRoot,
    startedAt: new Date().toISOString(),
    instanceFilesCopied: 0,
    teamAssets: 0,
    myAssets: 0,
    foldersMigrated: 0,
    draftsMigrated: 0,
    originalBytes: 0,
    indexedDocuments: 0,
    vectorsMigrated: 0,
    vectorGenerations: [],
    missingOriginals: [],
    skippedExisting: 0,
  };

  // ── 0. Copy remaining M6 instance files so `--target` is directly bootable ─
  const coreCopy = copyInstanceCoreFiles(srcRoot, dstRoot, dryRun);
  report.instanceFilesCopied = coreCopy.copied;
  report.retrievalConfigMigrated = coreCopy.retrievalConfigMigrated;

  const vectorGenSet = new Set();
  const teamRoot = join(dstRoot, 'shared', 'assets');
  const teamNodes = new Map();
  if (existsSync(join(teamRoot, 'index', 'nodes.json'))) {
    const existing = readJsonSafe(join(teamRoot, 'index', 'nodes.json'));
    if (existing && typeof existing === 'object') {
      for (const [k, v] of Object.entries(existing)) teamNodes.set(k, v);
    }
  }

  // ── 1. Migrate M6 shared/knowledge -> M7 team space (with intact vectors!) ─
  const kbRoot = join(srcRoot, 'shared', 'knowledge');
  const kbIndexRoot = join(kbRoot, 'index');
  if (existsSync(kbIndexRoot)) {
    const bases = readJsonTable(join(kbIndexRoot, 'bases'));
    const rules = new Map(readJsonTable(join(kbIndexRoot, 'rules')).map((r) => [r.value?.id ?? r.key, r.value]));
    const folders = readJsonTable(join(kbIndexRoot, 'folders'));
    const docs = readJsonTable(join(kbIndexRoot, 'documents'));
    const chunks = readJsonTable(join(kbIndexRoot, 'chunks'));
    const vectors = readJsonTable(join(kbIndexRoot, 'vectors'));

    // Group vectors per document preserving real M6 `modelFingerprint` + `dims` + `vector` array
    const vectorGenByDoc = new Map();
    const vectorsByDoc = new Map();
    for (const { value } of vectors) {
      if (!value || typeof value !== 'object') continue;
      const fp = value.modelFingerprint ?? value.generation ?? value.model ?? value.embeddingModel;
      if (fp) vectorGenSet.add(String(fp));
      if (value.documentId && fp) vectorGenByDoc.set(value.documentId, String(fp));
      if (value.documentId && Array.isArray(value.vector) && value.vector.length > 0) {
        let list = vectorsByDoc.get(value.documentId);
        if (!list) {
          list = [];
          vectorsByDoc.set(value.documentId, list);
        }
        list.push({
          chunkId: String(value.chunkId ?? value.id ?? ''),
          dims: typeof value.dims === 'number' ? value.dims : value.vector.length,
          modelFingerprint: String(fp ?? ''),
          vector: value.vector,
          createdAt: value.createdAt ?? new Date().toISOString(),
        });
      }
    }

    // Group chunks per document
    const chunksByDoc = new Map();
    for (const { value } of chunks) {
      if (!value?.documentId) continue;
      let list = chunksByDoc.get(value.documentId);
      if (!list) {
        list = [];
        chunksByDoc.set(value.documentId, list);
      }
      list.push(value);
    }

    // Base -> top-level team collection folder with orthogonal knowledgeIndex config
    for (const { value: base } of bases) {
      if (!base?.id) continue;
      const nodeId = `kb-base-${base.id}`;
      if (migratedIds.has(nodeId)) {
        report.skippedExisting += 1;
        continue;
      }
      const rule = rules.get(base.ingestRuleId) ?? {};
      const now = new Date().toISOString();
      teamNodes.set(nodeId, {
        id: nodeId,
        space: 'team',
        kind: 'folder',
        name: base.title ?? base.id,
        ownerPrincipalId: base.owner?.ownerPrincipalId ?? 'owner',
        organizationId: base.owner?.organizationId ?? 'default',
        grants: [],
        knowledgeIndex: {
          enabled: true,
          metadataRequired: Array.isArray(rule.metadataRequired) ? rule.metadataRequired : [],
          metadataKeys: Array.isArray(rule.metadataKeys) ? rule.metadataKeys : [],
          dedup: rule.dedup ?? 'sha256',
          chunkSize: rule.chunk?.size ?? 512,
          chunkOverlap: rule.chunk?.overlap ?? 80,
          maxChunks: rule.chunk?.maxChunks ?? 5000,
          vectorEnabled: rule.indexing?.vector === true,
          archived: base.status === 'archived',
        },
        status: base.status === 'archived' ? 'archived' : 'active',
        createdAt: base.createdAt ?? now,
        updatedAt: base.updatedAt ?? now,
      });
      migratedIds.add(nodeId);
      report.foldersMigrated += 1;
    }

    // KB folders -> child folders preserving parentId chains
    for (const { value: folder } of folders) {
      if (!folder?.id) continue;
      const nodeId = `kb-folder-${folder.id}`;
      if (migratedIds.has(nodeId)) {
        report.skippedExisting += 1;
        continue;
      }
      const parentId = folder.parentId ? `kb-folder-${folder.parentId}` : `kb-base-${folder.kbId}`;
      const now = new Date().toISOString();
      teamNodes.set(nodeId, {
        id: nodeId,
        space: 'team',
        kind: 'folder',
        name: folder.name ?? folder.id,
        parentId,
        ownerPrincipalId: 'owner',
        organizationId: 'default',
        grants: [],
        status: 'active',
        createdAt: folder.createdAt ?? now,
        updatedAt: folder.updatedAt ?? now,
      });
      migratedIds.add(nodeId);
      report.foldersMigrated += 1;
    }

    // KB documents -> team asset nodes + content-addressed originals + chunks + vectors
    for (const { value: doc } of docs) {
      if (!doc?.id) continue;
      const nodeId = `kb-doc-${doc.id}`;
      if (migratedIds.has(nodeId)) {
        report.skippedExisting += 1;
        continue;
      }
      const parentId = doc.folderId ? `kb-folder-${doc.folderId}` : `kb-base-${doc.kbId}`;
      const { category, assetKind, mediaType } = inferCategoryAndKind(doc.name ?? '');
      const originalFile = resolveKnowledgeOriginal(kbRoot, doc);
      let sha256;
      let byteLength = 0;
      let missingOriginal = false;

      if (originalFile) {
        const stored = storeObject(teamRoot, originalFile, dryRun);
        sha256 = stored.sha256;
        byteLength = stored.bytes;
        report.originalBytes += byteLength;
      } else {
        missingOriginal = true;
        report.missingOriginals.push({
          space: 'team',
          nodeId,
          legacyId: doc.id,
          name: doc.name ?? doc.id,
          reason: 'M6 知识库原件缺失（迁移已保留元信息与已有分块，请重新上传原件）',
        });
      }

      const docChunks = chunksByDoc.get(doc.id) ?? [];
      if (!dryRun && docChunks.length > 0) {
        const chunkPayload = docChunks
          .sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
          .map((c, idx) => ({
            id: c.id ?? `${nodeId}:${idx}`,
            nodeId,
            space: 'team',
            folderId: parentId,
            documentName: doc.name ?? doc.id,
            ordinal: c.ordinal ?? idx,
            location: c.contextHeader ?? undefined,
            content: c.content ?? '',
            metadata: doc.metadata ?? undefined,
            tableOnlyMetadata: category === 'table',
          }));
        writeAtomic(join(teamRoot, 'chunks', `${nodeId}.json`), JSON.stringify(chunkPayload, null, 2));
      }

      // Preserve document vectors intact for zero-recompute upgrades (tables NEVER carry vectors).
      const docVectors = category === 'document' ? (vectorsByDoc.get(doc.id) ?? []) : [];
      if (docVectors.length > 0) {
        if (!dryRun) {
          const vecPayload = docVectors.map((v) => ({
            chunkId: v.chunkId,
            nodeId,
            dims: v.dims,
            modelFingerprint: v.modelFingerprint,
            vector: v.vector,
            createdAt: v.createdAt,
          }));
          writeAtomic(join(teamRoot, 'vectors', `${nodeId}.json`), JSON.stringify(vecPayload));
        }
        report.vectorsMigrated += docVectors.length;
      }

      const vectorGen = category === 'document' ? vectorGenByDoc.get(doc.id) : undefined;
      const now = new Date().toISOString();
      teamNodes.set(nodeId, {
        id: nodeId,
        space: 'team',
        kind: 'file',
        name: doc.name ?? doc.id,
        parentId,
        ownerPrincipalId: 'owner',
        organizationId: 'default',
        grants: [],
        metadata: doc.metadata ?? undefined,
        ...(sha256 ? { sha256 } : {}),
        assetId: doc.id,
        revisionId: 'm6-r1',
        revisionNumber: 1,
        mediaType,
        assetKind,
        category,
        byteLength,
        status: doc.status === 'archived' ? 'archived' : 'active',
        ingestStatus: doc.status === 'ready' ? 'ready' : doc.status === 'failed' ? 'failed' : 'pending',
        ...(missingOriginal ? { missingOriginal: true, ingestWarning: '原件缺失，请重新上传。' } : {}),
        ...(vectorGen ? { vectorGeneration: vectorGen } : {}),
        createdAt: doc.createdAt ?? now,
        updatedAt: doc.updatedAt ?? now,
      });

      migratedIds.add(nodeId);
      report.teamAssets += 1;
      if (doc.status === 'ready' || docChunks.length > 0) {
        report.indexedDocuments += 1;
      }
    }
  }

  if (!dryRun && teamNodes.size > 0) {
    writeAtomic(
      join(teamRoot, 'index', 'nodes.json'),
      JSON.stringify(Object.fromEntries(teamNodes.entries()), null, 2),
    );
  }

  // ── 2. Migrate M6 members/<id>/home/storages/workdsh_library + library/ -> my ─
  const membersDir = join(srcRoot, 'members');
  if (existsSync(membersDir) && statSync(membersDir).isDirectory()) {
    for (const memberId of readdirSync(membersDir)) {
      const memberHome = join(membersDir, memberId, 'home');
      if (!existsSync(memberHome) || !statSync(memberHome).isDirectory()) continue;
      const libStates = loadMemberLibraryStates(memberHome);
      if (libStates.length === 0) continue;

      const libRoot = join(memberHome, 'library');
      const myRoot = join(dstRoot, 'members', memberId, 'home', 'assets');
      const myNodes = new Map();
      if (existsSync(join(myRoot, 'index', 'nodes.json'))) {
        const existing = readJsonSafe(join(myRoot, 'index', 'nodes.json'));
        if (existing && typeof existing === 'object') {
          for (const [k, v] of Object.entries(existing)) myNodes.set(k, v);
        }
      }
      const myDrafts = readJsonSafe(join(myRoot, 'index', 'drafts.json')) ?? {};

      for (const state of libStates) {
        const nodeList = Object.values(state.nodes ?? {});
        const assetById = new Map(Object.values(state.assets ?? {}).filter((a) => a?.id).map((a) => [a.id, a]));
        const revById = new Map(Object.values(state.revisions ?? {}).filter((r) => r?.id).map((r) => [r.id, r]));
        const latestRevByAsset = new Map();
        for (const rev of revById.values()) {
          if (!rev?.assetId) continue;
          const prev = latestRevByAsset.get(rev.assetId);
          if (!prev || (rev.number ?? 0) >= (prev.number ?? 0)) latestRevByAsset.set(rev.assetId, rev);
        }

        for (const node of nodeList) {
          if (!node?.id) continue;
          const m7Id = `lib-${memberId}-${node.id}`;
          if (migratedIds.has(m7Id)) {
            report.skippedExisting += 1;
            continue;
          }
          const now = new Date().toISOString();
          if (node.kind === 'folder') {
            myNodes.set(m7Id, {
              id: m7Id,
              space: 'my',
              kind: 'folder',
              name: node.name ?? node.id,
              ...(node.parentId ? { parentId: `lib-${memberId}-${node.parentId}` } : {}),
              ownerPrincipalId: memberId,
              organizationId: state.space?.owner?.organizationId ?? 'default',
              grants: [],
              status: 'active',
              createdAt: node.createdAt ?? now,
              updatedAt: node.updatedAt ?? now,
            });
            report.foldersMigrated += 1;
            migratedIds.add(m7Id);
            continue;
          }

          const asset = node.assetId ? assetById.get(node.assetId) : undefined;
          const rev = (asset?.currentRevisionId ? revById.get(asset.currentRevisionId) : undefined)
            ?? (node.assetId ? latestRevByAsset.get(node.assetId) : undefined);
          const name = node.name ?? asset?.name ?? node.id;
          const { category, assetKind, mediaType } = inferCategoryAndKind(name);
          const origPath = findLibraryOriginal(libRoot, node.assetId ?? node.id, rev);

          let sha256;
          let byteLength = asset?.byteLength ?? rev?.originalByteLength ?? 0;
          let missingOriginal = false;
          if (origPath) {
            const stored = storeObject(myRoot, origPath, dryRun);
            sha256 = stored.sha256;
            byteLength = stored.bytes;
            report.originalBytes += byteLength;
          } else {
            missingOriginal = true;
            report.missingOriginals.push({
              space: 'my',
              memberId,
              nodeId: m7Id,
              legacyId: node.id,
              name,
              reason: 'M6 成员资料库原件缺失',
            });
          }

          myNodes.set(m7Id, {
            id: m7Id,
            space: 'my',
            kind: 'file',
            name,
            ...(node.parentId ? { parentId: `lib-${memberId}-${node.parentId}` } : {}),
            ownerPrincipalId: asset?.owner?.ownerPrincipalId ?? memberId,
            organizationId: asset?.owner?.organizationId ?? state.space?.owner?.organizationId ?? 'default',
            grants: [],
            ...(sha256 ? { sha256 } : {}),
            assetId: node.assetId ?? node.id,
            revisionId: rev?.id ?? 'm6-r1',
            revisionNumber: rev?.number ?? 1,
            mediaType: asset?.mediaType ?? mediaType,
            assetKind,
            category,
            byteLength,
            status: asset?.status === 'disabled' ? 'disabled' : 'active',
            ingestStatus: 'none',
            ...(missingOriginal ? { missingOriginal: true } : {}),
            createdAt: node.createdAt ?? now,
            updatedAt: node.updatedAt ?? now,
          });
          migratedIds.add(m7Id);
          report.myAssets += 1;
        }

        // Preserve member text drafts when present
        for (const draft of Object.values(state.drafts ?? {})) {
          if (!draft?.id || !draft.assetId) continue;
          const draftKey = `lib-draft-${memberId}-${draft.id}`;
          if (migratedIds.has(draftKey)) continue;
          myDrafts[draft.id] = {
            id: draft.id,
            space: 'my',
            nodeId: `lib-${memberId}-${assetById.get(draft.assetId)?.nodeId ?? draft.assetId}`,
            assetId: draft.assetId,
            baseRevisionId: draft.baseRevisionId ?? 'm6-r1',
            revision: draft.revision ?? 'm6-dr1',
            content: String(draft.content ?? ''),
            createdAt: draft.createdAt ?? new Date().toISOString(),
            updatedAt: draft.updatedAt ?? new Date().toISOString(),
          };
          migratedIds.add(draftKey);
          report.draftsMigrated += 1;
        }
      }

      if (!dryRun && myNodes.size > 0) {
        writeAtomic(
          join(myRoot, 'index', 'nodes.json'),
          JSON.stringify(Object.fromEntries(myNodes.entries()), null, 2),
        );
      }
      if (!dryRun && Object.keys(myDrafts).length > 0) {
        writeAtomic(join(myRoot, 'index', 'drafts.json'), JSON.stringify(myDrafts, null, 2));
      }
    }
  }

  // ── 3. Normalize stale member workspace & session cwd paths to target runtime root ─
  const effectiveRuntimeRoot = runtimeRoot ?? dstRoot;
  const pathRepair = repairInstanceWorkspacePaths({
    instanceDir: dryRun ? srcRoot : dstRoot,
    targetRoot: effectiveRuntimeRoot,
    dryRun,
  });
  report.workspacePathsRepaired = {
    targetRoot: pathRepair.targetRoot,
    membersChanged: pathRepair.membersChanged,
    workspaceFilesRewritten: pathRepair.workspaceFilesRewritten,
    sessionsRewritten: pathRepair.sessionsRewritten,
    sessionDirsMoved: pathRepair.sessionDirsMoved,
    projCacheRewritten: pathRepair.projCacheRewritten,
    expertBindingsRewritten: pathRepair.expertBindingsRewritten,
    defaultWorkspacesEnsured: pathRepair.defaultWorkspacesEnsured,
    warnings: pathRepair.warnings,
    errors: pathRepair.errors,
  };

  report.vectorGenerations = [...vectorGenSet].sort();
  report.finishedAt = new Date().toISOString();

  if (!dryRun) {
    mkdirSync(dstRoot, { recursive: true });
    writeAtomic(
      manifestPath,
      JSON.stringify(
        {
          version: 1,
          source: srcRoot,
          migratedAt: report.finishedAt,
          migratedNodeIds: [...migratedIds],
        },
        null,
        2,
      ),
    );
    writeAtomic(join(dstRoot, REPORT_FILE), JSON.stringify(report, null, 2));
  }

  return report;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const report = migrateM6ToM7(args);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(`[migrate-m6-to-m7] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
