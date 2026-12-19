/**
 * Knowledge retrieval settings, following the official
 * live-configuration cookbook and the OCR-08 precedent: every field of the
 * exported `Config` schema is declared `.volatile()`, the loader projects them
 * into the `workdsh-knowledge` namespace and hands `apply` a live `Volatile<T>`
 * reference that is re-read when an operation starts — never captured at boot.
 *
 * Storage split (OCR-08 decision carried over): the API-Key plaintext NEVER
 * lives in the settings document. `embeddingCredentialRef`/`rerankCredentialRef`
 * store only the CredentialRef *name* (read-only echo on the page); the secrets
 * are written to the official `ctx.credentials` domain through the plugin's
 * credential bridge (src/remote/index.ts). No settings response can carry a
 * plaintext because the document structurally contains none.
 *
 * Validation stays in the engine adapters (`resolveEmbeddingConfig` /
 * `resolveRerankConfig`, KB-05): an unconfigured endpoint simply yields no
 * embedding/rerank entry, and a malformed one fails loud at the engine path —
 * nothing here silently defaults a broken config into a run.
 */
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import Schema from '@deepseek-ai/schemastery';
import type { RetrievalConfig } from '../services/retrieval.js';
import type { EmbeddingSettings } from '../services/engines/embedding.js';
import type { RerankSettings } from '../services/engines/rerank.js';

/** CredentialRef the settings page writes the embedding API Key under (fixed; the page exposes no ref input). */
export const KB_EMBEDDING_CREDENTIAL_REF_DEFAULT = 'WORKDSH_KB_EMBEDDING_API_KEY';
/** CredentialRef the settings page writes the rerank API Key under (fixed; the page exposes no ref input). */
export const KB_RERANK_CREDENTIAL_REF_DEFAULT = 'WORKDSH_KB_RERANK_API_KEY';

/**
 * 管理页维护的一条 embedding 连接（ADR-0038 扩展）：清单只保存每条连接自己
 * 的字段，运行期真源仍是下面的扁平字段——这样官方设置卡、检索链路与既有安装
 * 的语义都不变，清单只是可切换的配置快照。
 */
export interface KbEmbeddingProfileValues {
  protocol: 'custom' | 'openai-compatible';
  endpoint: string;
  model: string;
  credentialRef: string;
  timeoutMs: number;
  allowSelfSignedTls: boolean;
}

/** 管理页维护的一条 rerank 连接（字段与 embedding 连接对称，协议集合不同）。 */
export interface KbRerankProfileValues {
  protocol: 'custom' | 'cohere-compatible';
  endpoint: string;
  model: string;
  credentialRef: string;
  timeoutMs: number;
  allowSelfSignedTls: boolean;
}

const EmbeddingProfile = Schema.object({
  protocol: Schema.union(['custom', 'openai-compatible']).default('custom'),
  endpoint: Schema.string().default(''),
  model: Schema.string().default(''),
  credentialRef: Schema.string().default(''),
  timeoutMs: Schema.number().step(1).min(1).default(30_000),
  allowSelfSignedTls: Schema.boolean().default(false),
});

const RerankProfile = Schema.object({
  protocol: Schema.union(['custom', 'cohere-compatible']).default('custom'),
  endpoint: Schema.string().default(''),
  model: Schema.string().default(''),
  credentialRef: Schema.string().default(''),
  timeoutMs: Schema.number().step(1).min(1).default(30_000),
  allowSelfSignedTls: Schema.boolean().default(false),
});

/**
 * 连接清单 schema。显式标注形状：`Schema.dict` 推导出的 `Dict` 来自
 * `@deepseek-ai/cosmokit`（本包未直接依赖），声明生成时无法命名会触发 TS2742；
 * 这里收窄成 `Record<string, XxxProfileValues>`，键值语义不变。
 */
const EmbeddingProfilesSchema = Schema.dict(EmbeddingProfile) as unknown as Schema<Record<string, KbEmbeddingProfileValues>>;
const RerankProfilesSchema = Schema.dict(RerankProfile) as unknown as Schema<Record<string, KbRerankProfileValues>>;

/**
 * The live settings schema for the plugin entry (`workdsh-knowledge` namespace):
 * embedding/rerank endpoint + protocol + credential refs + retrieval params
 * (per-request timeouts, TLS policy). Every field `.volatile()` per the
 * official live-configuration contract. Unannotated on purpose — the `Config`
 * type below is derived from this declaration so the two cannot drift.
 */
export const Config = Schema.object({
  /**
   * 共享知识库存储根。**非 volatile**：这是启动期路径，不是可热改的检索参数。
   * - Web 由前台门层通过环境变量 `WORKDSH_KNOWLEDGE_STORAGE_ROOT` 统一指到
   *   `<instance>/shared/knowledge`（避免 `door.patch.yml` 整块替换 `workdsh-knowledge` config
   *   而覆盖用户保存的 embedding/rerank 参数），同一实例内所有成员读写同一份库与原件；
   * - Desktop 缺省（留空）落本机 `DSH_HOME/knowledge`，开箱即用。
   */
  storageRoot: Schema.string().default('').description('共享知识库存储根（原件与索引）；留空 = WORKDSH_KNOWLEDGE_STORAGE_ROOT 或本机 DSH_HOME/knowledge'),
  embeddingProtocol: Schema.union(['custom', 'openai-compatible'])
    .default('custom')
    .description('embedding 协议：custom=POST {endpoint}/embed；openai-compatible=POST {endpoint}/embeddings')
    .volatile(),
  embeddingEndpoint: Schema.string().default('').description('自托管 embedding 服务端点，例如 http://127.0.0.1:8080；留空表示未配置（向量检索不可用）').volatile(),
  embeddingModel: Schema.string().default('').description('embedding 模型名；openai-compatible 协议必填').volatile(),
  embeddingCredentialRef: Schema.string().default(KB_EMBEDDING_CREDENTIAL_REF_DEFAULT).description('embedding API Key 的凭据引用名（CredentialRef）').volatile(),
  embeddingTimeoutMs: Schema.number().step(1).min(1).default(30_000).description('embedding 单请求超时（毫秒）').volatile(),
  embeddingAllowSelfSignedTls: Schema.boolean().default(false).description('embedding：跳过 TLS 证书链校验；仅限内网自签场景').volatile(),
  rerankEndpoint: Schema.string().default('').description('自托管 rerank 服务端点（POST {endpoint}/rerank）；留空表示不重排').volatile(),
  rerankCredentialRef: Schema.string().default(KB_RERANK_CREDENTIAL_REF_DEFAULT).description('rerank API Key 的凭据引用名（CredentialRef）').volatile(),
  rerankTimeoutMs: Schema.number().step(1).min(1).default(30_000).description('rerank 单请求超时（毫秒）').volatile(),
  rerankAllowSelfSignedTls: Schema.boolean().default(false).description('rerank：跳过 TLS 证书链校验；仅限内网自签场景').volatile(),
  rerankProtocol: Schema.union(['custom', 'cohere-compatible'])
    .default('custom')
    .description('rerank 协议：custom=POST {endpoint}/rerank；cohere-compatible=同路径且请求体带 model')
    .volatile(),
  rerankModel: Schema.string().default('').description('rerank 模型名；cohere-compatible 协议必填').volatile(),
  embeddingProfiles: EmbeddingProfilesSchema.default({})
    .description('管理页保存的多条 embedding 连接配置快照；生效配置仍是上面的扁平字段')
    .volatile(),
  embeddingActiveId: Schema.string().default('').description('当前生效的 embedding 连接 id（embeddingProfiles 的键）').volatile(),
  rerankProfiles: RerankProfilesSchema.default({})
    .description('管理页保存的多条 rerank 连接配置快照；生效配置仍是上面的扁平字段')
    .volatile(),
  rerankActiveId: Schema.string().default('').description('当前生效的 rerank 连接 id（rerankProfiles 的键）').volatile(),
});

/**
 * The live settings object handed to the plugin entry (`apply(ctx, config)`):
 * every declared field is a `Volatile<T>` reference, read via `.get()` when an
 * operation starts. `Pick` drops the `& Dict` index signature `TypeT` carries —
 * with it a misspelled field access would compile as `any`; without it only
 * these declared fields exist.
 */
export type Config = Pick<
  Schemastery.TypeT<typeof Config>,
  | 'storageRoot'
  | 'embeddingProtocol'
  | 'embeddingEndpoint'
  | 'embeddingModel'
  | 'embeddingCredentialRef'
  | 'embeddingTimeoutMs'
  | 'embeddingAllowSelfSignedTls'
  | 'rerankEndpoint'
  | 'rerankCredentialRef'
  | 'rerankTimeoutMs'
  | 'rerankAllowSelfSignedTls'
  | 'rerankProtocol'
  | 'rerankModel'
  | 'embeddingProfiles'
  | 'embeddingActiveId'
  | 'rerankProfiles'
  | 'rerankActiveId'
>;

const blankToUndefined = <T>(value: T): T | undefined =>
  value === undefined || (typeof value === 'string' && !value.trim()) ? undefined : value;

/** Embedding half of the live snapshot; `undefined` when the endpoint is blank (embedding unconfigured). */
export function readEmbeddingSettings(config: Config): EmbeddingSettings | undefined {
  const endpoint = blankToUndefined(config.embeddingEndpoint.get());
  if (endpoint === undefined) return undefined;
  const model = blankToUndefined(config.embeddingModel.get());
  const credentialRefName = blankToUndefined(config.embeddingCredentialRef.get());
  const timeoutMs = blankToUndefined(config.embeddingTimeoutMs.get());
  return {
    protocol: config.embeddingProtocol.get(),
    endpoint,
    ...(model === undefined ? {} : { model }),
    ...(credentialRefName === undefined ? {} : { credentialRef: credentialRefName }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    allowSelfSignedTls: config.embeddingAllowSelfSignedTls.get() === true,
  };
}

/** Rerank half of the live snapshot; `undefined` when the endpoint is blank (no rerank). */
export function readRerankSettings(config: Config): RerankSettings | undefined {
  const endpoint = blankToUndefined(config.rerankEndpoint.get());
  if (endpoint === undefined) return undefined;
  const credentialRefName = blankToUndefined(config.rerankCredentialRef.get());
  const timeoutMs = blankToUndefined(config.rerankTimeoutMs.get());
  const model = blankToUndefined(config.rerankModel.get());
  return {
    protocol: config.rerankProtocol.get(),
    endpoint,
    ...(model === undefined ? {} : { model }),
    ...(credentialRefName === undefined ? {} : { credentialRef: credentialRefName }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    allowSelfSignedTls: config.rerankAllowSelfSignedTls.get() === true,
  };
}

/**
 * Capture the live retrieval configuration (`RetrievalConfig`, re-read by the
 * retrieval service on EVERY use). Only ref NAMES cross here — never secrets;
 * the actual keys are resolved fresh per request through the credentials
 * domain wired by {@link installRetrievalSettings}.
 */
export function resolveRetrievalSettings(config: Config): RetrievalConfig {
  const embedding = readEmbeddingSettings(config);
  const rerank = readRerankSettings(config);
  return {
    ...(embedding === undefined ? {} : { embedding }),
    ...(rerank === undefined ? {} : { rerank }),
  };
}

/** Structural host slice for {@link installRetrievalSettings}; keeps the module Node-testable. */
export interface KnowledgeSettingsHost {
  credentials: { resolve(ref: unknown): Promise<{ value?: string } | undefined> };
}

/** Minimal manager face the wiring needs (satisfied by `KnowledgeManager`). */
export interface RetrievalConfigurable {
  configureRetrieval(config: RetrievalConfig): void;
  configureRetrievalSource(source: () => RetrievalConfig): void;
  attachCredentialResolver(resolve: (credentialRef: string) => Promise<string | undefined>): void;
}

/**
 * KB-06 settings/credentials wiring (the `workdsh-knowledge-retrieval`
 * integration scope): attach the official per-request credential resolver and
 * install a LIVE retrieval-config accessor that re-reads the `Volatile<T>`
 * references on EVERY retrieval/index use (the OCR dispatcher precedent:
 * "re-read per run, never captured").
 *
 * Why a pull accessor instead of a `loader/volatile-update` listener: the
 * official loader commits volatile values into the running references and then
 * dispatches `loader/volatile-update` to the OWNING fiber only
 * (cordis-plugin-loader `_commitVolatile` emits with the filter
 * `owner.fiber === fiber`). A listener registered inside this child scope never
 * satisfies that filter, so a snapshot push silently went stale after every
 * settings save. Reading the references directly has no event dependency: the
 * commit lands in the same objects this closure captured, so a save takes
 * effect on the next operation without a restart, and after a restart the
 * references are re-parsed from the persisted profile patch — both modes
 * (single-user / governed) mount through the same loader path.
 */
export function installRetrievalSettings(ctx: KnowledgeSettingsHost, manager: RetrievalConfigurable, config: Config): void {
  manager.attachCredentialResolver(async (ref) => (await ctx.credentials.resolve(credentialRef(ref)))?.value);
  manager.configureRetrievalSource(() => resolveRetrievalSettings(config));
}
