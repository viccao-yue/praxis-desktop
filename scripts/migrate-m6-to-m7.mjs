#!/usr/bin/env node
/**
 * Standalone, one-shot, idempotent M6 -> M7 unified asset space migrator (B5-001).
 *
 * Strictly READ-ONLY against `--source`:
 *   - `<source>/shared/knowledge/`  (bases, rules, folders, documents, chunks, vectors, objects)
 *   - `<source>/members/<id>/home/library/`  (library nodes, assets, revisions, originals)
 *
 * Writes into `--target`:
 *   - `<target>/shared/assets/`              (M7 unified `team` space)
 *   - `<target>/members/<id>/home/assets/`   (M7 unified `my` space)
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
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MANIFEST_FILE = '.m6-to-m7-manifest.json';
const REPORT_FILE = 'migration-report.json';

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function writeAtomic(filePath, content) {
  mkdirSync(join(filePath, '..'), { recursive: true });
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

function inferCategoryAndKind(fileName) {
  const ext = extname(fileName).toLowerCase();
  const map = {
    '.md': ['document', 'markdown', 'text/markdown; charset=utf-8'],
    '.markdown': ['document', 'markdown', 'text/markdown; charset=utf-8'],
    '.txt': ['document', 'text', 'text/plain; charset=utf-8'],
    '.html': ['document', 'html', 'text/html; charset=utf-8'],
    '.htm': ['document', 'html', 'text/html; charset=utf-8'],
    '.pdf': ['document', 'pdf', 'application/pdf'],
    '.docx': ['document', 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    '.pptx': ['document', 'pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    '.csv': ['table', 'csv', 'text/csv; charset=utf-8'],
    '.xlsx': ['table', 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    '.png': ['media', 'image', 'image/png'],
    '.jpg': ['media', 'image', 'image/jpeg'],
    '.jpeg': ['media', 'image', 'image/jpeg'],
    '.webp': ['media', 'image', 'image/webp'],
    '.gif': ['media', 'image', 'image/gif'],
    '.mp3': ['media', 'audio', 'audio/mpeg'],
    '.wav': ['media', 'audio', 'audio/wav'],
    '.mp4': ['media', 'video', 'video/mp4'],
    '.webm': ['media', 'video', 'video/webm'],
  };
  const hit = map[ext];
  if (!hit) return { category: 'document', assetKind: 'text', mediaType: 'application/octet-stream' };
  return { category: hit[0], assetKind: hit[1], mediaType: hit[2] };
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

function findLibraryOriginal(libRoot, assetId, revisionId) {
  const candidates = [
    join(libRoot, 'originals', assetId, revisionId),
    join(libRoot, 'objects', assetId, revisionId),
    join(libRoot, 'assets', assetId, revisionId),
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

function parseCliArgs(argv) {
  let source;
  let target;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') source = argv[++i];
    else if (arg === '--target') target = argv[++i];
    else if (arg === '--dry-run') dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!source || !target) {
    throw new Error('Usage: node scripts/migrate-m6-to-m7.mjs --source <m6-instance-dir> --target <m7-instance-dir> [--dry-run]');
  }
  return { source: resolve(source), target: resolve(target), dryRun };
}

export function migrateM6ToM7({ source, target, dryRun = false }) {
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
    version: 1,
    dryRun,
    source: srcRoot,
    target: dstRoot,
    startedAt: new Date().toISOString(),
    teamAssets: 0,
    myAssets: 0,
    foldersMigrated: 0,
    originalBytes: 0,
    indexedDocuments: 0,
    vectorGenerations: [],
    missingOriginals: [],
    skippedExisting: 0,
  };

  const vectorGenSet = new Set();
  const teamRoot = join(dstRoot, 'shared', 'assets');
  const teamNodes = new Map();
  if (existsSync(join(teamRoot, 'index', 'nodes.json'))) {
    const existing = readJsonSafe(join(teamRoot, 'index', 'nodes.json'));
    if (existing && typeof existing === 'object') {
      for (const [k, v] of Object.entries(existing)) teamNodes.set(k, v);
    }
  }

  // ── 1. Migrate M6 shared/knowledge -> M7 team space ──────────────────────
  const kbRoot = join(srcRoot, 'shared', 'knowledge');
  const kbIndexRoot = join(kbRoot, 'index');
  if (existsSync(kbIndexRoot)) {
    const bases = readJsonTable(join(kbIndexRoot, 'bases'));
    const rules = new Map(readJsonTable(join(kbIndexRoot, 'rules')).map((r) => [r.value?.id ?? r.key, r.value]));
    const folders = readJsonTable(join(kbIndexRoot, 'folders'));
    const docs = readJsonTable(join(kbIndexRoot, 'documents'));
    const chunks = readJsonTable(join(kbIndexRoot, 'chunks'));
    const vectors = readJsonTable(join(kbIndexRoot, 'vectors'));

    // Map vector generations per document
    const vectorGenByDoc = new Map();
    for (const { value } of vectors) {
      const gen = value?.generation ?? value?.model ?? value?.embeddingModel;
      if (gen) vectorGenSet.add(String(gen));
      if (value?.documentId && gen) vectorGenByDoc.set(value.documentId, String(gen));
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
        status: 'active',
        createdAt: folder.createdAt ?? now,
        updatedAt: folder.updatedAt ?? now,
      });
      migratedIds.add(nodeId);
      report.foldersMigrated += 1;
    }

    // KB documents -> team asset nodes + content-addressed originals + chunks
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

      const vectorGen = vectorGenByDoc.get(doc.id);
      const now = new Date().toISOString();
      teamNodes.set(nodeId, {
        id: nodeId,
        space: 'team',
        kind: 'file',
        name: doc.name ?? doc.id,
        parentId,
        ownerPrincipalId: 'owner',
        organizationId: 'default',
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

  // ── 2. Migrate M6 members/<id>/home/library -> M7 my space ───────────────
  const membersDir = join(srcRoot, 'members');
  if (existsSync(membersDir) && statSync(membersDir).isDirectory()) {
    for (const memberId of readdirSync(membersDir)) {
      const libRoot = join(membersDir, memberId, 'home', 'library');
      if (!existsSync(libRoot) || !statSync(libRoot).isDirectory()) continue;

      const myRoot = join(dstRoot, 'members', memberId, 'home', 'assets');
      const myNodes = new Map();
      if (existsSync(join(myRoot, 'index', 'nodes.json'))) {
        const existing = readJsonSafe(join(myRoot, 'index', 'nodes.json'));
        if (existing && typeof existing === 'object') {
          for (const [k, v] of Object.entries(existing)) myNodes.set(k, v);
        }
      }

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

      const nodeList = Array.isArray(nodesRaw) ? nodesRaw : nodesRaw && typeof nodesRaw === 'object' ? Object.values(nodesRaw) : [];
      const assetById = new Map();
      if (assetsRaw && typeof assetsRaw === 'object') {
        const arr = Array.isArray(assetsRaw) ? assetsRaw : Object.values(assetsRaw);
        for (const a of arr) if (a?.id) assetById.set(a.id, a);
      }
      const latestRevByAsset = new Map();
      if (revisionsRaw && typeof revisionsRaw === 'object') {
        const arr = Array.isArray(revisionsRaw) ? revisionsRaw : Object.values(revisionsRaw);
        for (const r of arr) {
          if (!r?.assetId) continue;
          const prev = latestRevByAsset.get(r.assetId);
          if (!prev || (r.number ?? 0) >= (prev.number ?? 0)) latestRevByAsset.set(r.assetId, r);
        }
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
            organizationId: 'default',
            status: 'active',
            createdAt: node.createdAt ?? now,
            updatedAt: node.updatedAt ?? now,
          });
          report.foldersMigrated += 1;
          migratedIds.add(m7Id);
          continue;
        }

        const asset = node.assetId ? assetById.get(node.assetId) : undefined;
        const rev = node.assetId ? latestRevByAsset.get(node.assetId) : undefined;
        const name = node.name ?? asset?.name ?? node.id;
        const { category, assetKind, mediaType } = inferCategoryAndKind(name);
        const origPath =
          (rev?.originalPath && existsSync(rev.originalPath) ? rev.originalPath : undefined) ??
          (node.assetId && rev?.id ? findLibraryOriginal(libRoot, node.assetId, rev.id) : undefined);

        let sha256;
        let byteLength = asset?.byteLength ?? 0;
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
          ownerPrincipalId: memberId,
          organizationId: 'default',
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

      if (!dryRun && myNodes.size > 0) {
        writeAtomic(
          join(myRoot, 'index', 'nodes.json'),
          JSON.stringify(Object.fromEntries(myNodes.entries()), null, 2),
        );
      }
    }
  }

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
