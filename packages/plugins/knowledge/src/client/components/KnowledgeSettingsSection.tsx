import * as React from 'react';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { KnowledgeClient, KbCredentialInfo } from '../management.js';
import { kbCss } from '../styles.js';
import { Notice } from './Notice.js';
import {
  isEmbeddingModelRequired,
  KB_EMBEDDING_CREDENTIAL_REF_FALLBACK,
  KB_EMBEDDING_PROTOCOL_OPTIONS,
  KB_RERANK_CREDENTIAL_REF_FALLBACK,
  readCountInput,
  validateKbSettingsInput,
  type KbSettingsForm,
  type KbSettingsFormValues,
  type KbSettingsPathOp,
} from './form-state.js';

/**
 * Knowledge settings section (KB-06, plan §9): the retrieval configuration
 * form in the `settings.section` entry, following the OCR-08 precedent — one
 * form, two engine groups (embedding / rerank), each with a write-only API Key
 * stored under its fixed CredentialRef.
 *
 * Data paths stay single-sourced: settings field reads/writes ride the
 * official `ctx.configForms` form injected by `client.tsx` (the Host projects
 * the volatile `Config` schema; writes are path-addressed set/unset), and the
 * API Keys go through the plugin credential bridge onto the official
 * `ctx.credentials` domain — the page receives `describe().configured` only
 * and never renders a stored Key (the password input is write-only).
 */
type Props = PropsRuntime<'settings.section'> & InjectFace<{ form: KbSettingsForm; management: KnowledgeClient }>;

const DEFAULT_DRAFT: KbSettingsFormValues = {
  embeddingProtocol: 'custom',
  embeddingEndpoint: '',
  embeddingModel: '',
  embeddingTimeoutMs: 30_000,
  embeddingAllowSelfSignedTls: false,
  rerankEndpoint: '',
  rerankTimeoutMs: 30_000,
  rerankAllowSelfSignedTls: false,
};

export function KnowledgeSettingsSection({ form, management }: Props) {
  const [draft, setDraft] = React.useState<KbSettingsFormValues>(DEFAULT_DRAFT);
  const [embeddingCredential, setEmbeddingCredential] = React.useState<KbCredentialInfo>();
  const [rerankCredential, setRerankCredential] = React.useState<KbCredentialInfo>();
  const [embeddingKeyDraft, setEmbeddingKeyDraft] = React.useState('');
  const [rerankKeyDraft, setRerankKeyDraft] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [probing, setProbing] = React.useState(false);
  const [probeMessage, setProbeMessage] = React.useState('');
  const [clearing, setClearing] = React.useState<'embedding' | 'rerank' | undefined>(undefined);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState('');
  const [writable, setWritable] = React.useState(true);

  // Adopt the mirrored snapshot: once on first readiness, then whenever the
  // user has no unsaved edits. `writable` tracks the Host unconditionally.
  React.useEffect(() => {
    const adopt = (): void => {
      const snapshot = form.getSnapshot();
      setWritable(snapshot.writable);
      if (snapshot.value && (!dirty || saving)) setDraft({ ...DEFAULT_DRAFT, ...snapshot.value });
    };
    adopt();
    return form.subscribe(adopt);
  }, [form, dirty, saving]);

  const refreshCredentials = React.useCallback(async () => {
    try {
      const [embedding, rerank] = await Promise.all([management.credentialDescribe('embedding'), management.credentialDescribe('rerank')]);
      setEmbeddingCredential(embedding);
      setRerankCredential(rerank);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [management]);

  React.useEffect(() => { void refreshCredentials(); }, [refreshCredentials]);

  const edit = (patch: Partial<KbSettingsFormValues>): void => {
    setDirty(true);
    setSaved(false);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const save = async (): Promise<void> => {
    const message = validateKbSettingsInput(draft);
    if (message) {
      setError(message);
      return;
    }
    if (!writable) {
      setError('设置当前不可写入（本进程本地模式或该命名空间未开放），保存被拒绝。');
      return;
    }
    setSaving(true);
    setSaved(false);
    setError('');
    setProbeMessage('');
    try {
      // Save-time reachability gate (KB-06 补，"保存即校验"): each engine the
      // form actually configures is measured against its REAL endpoint before
      // a single field is written. A probe the Host cannot complete aborts the
      // whole save, so a saved section is always a section the engines
      // answered for. A blank endpoint is the legitimate "not configured"
      // state and is not probed. The draft Keys travel in this probe call
      // only — nothing is stored here, and a failed probe leaves both the
      // settings document and the credential store untouched.
      const embeddingKey = embeddingKeyDraft.trim();
      const rerankKey = rerankKeyDraft.trim();
      const verdicts: string[] = [];
      setProbing(true);
      try {
        if (draft.embeddingEndpoint.trim()) {
          const verdict = await management.probeSettings({
            engine: 'embedding',
            endpoint: draft.embeddingEndpoint.trim(),
            protocol: draft.embeddingProtocol,
            model: draft.embeddingModel.trim(),
            allowSelfSignedTls: draft.embeddingAllowSelfSignedTls,
            ...(embeddingKey ? { bearer: embeddingKey } : {}),
          });
          verdicts.push(verdict.message);
        }
        if (draft.rerankEndpoint.trim()) {
          const verdict = await management.probeSettings({
            engine: 'rerank',
            endpoint: draft.rerankEndpoint.trim(),
            allowSelfSignedTls: draft.rerankAllowSelfSignedTls,
            ...(rerankKey ? { bearer: rerankKey } : {}),
          });
          verdicts.push(verdict.message);
        }
      } catch (cause) {
        const failure = cause instanceof Error ? cause.message : String(cause);
        setError(`连通性校验失败，未保存任何更改：${failure}`);
        return;
      } finally {
        setProbing(false);
      }
      // One atomic namespace mutation over all fields the page edits. The
      // official contract returns false when the Host refuses the write; a
      // false here fails the save loud (no fake success).
      const ops: KbSettingsPathOp[] = [
        { op: 'set', path: ['embeddingProtocol'], value: draft.embeddingProtocol },
        { op: 'set', path: ['embeddingEndpoint'], value: draft.embeddingEndpoint.trim() },
        ...(draft.embeddingModel.trim()
          ? [{ op: 'set', path: ['embeddingModel'], value: draft.embeddingModel.trim() } satisfies KbSettingsPathOp]
          : [{ op: 'unset', path: ['embeddingModel'] } satisfies KbSettingsPathOp]),
        { op: 'set', path: ['embeddingTimeoutMs'], value: draft.embeddingTimeoutMs === '' ? 0 : draft.embeddingTimeoutMs },
        { op: 'set', path: ['embeddingAllowSelfSignedTls'], value: draft.embeddingAllowSelfSignedTls },
        { op: 'set', path: ['rerankEndpoint'], value: draft.rerankEndpoint.trim() },
        { op: 'set', path: ['rerankTimeoutMs'], value: draft.rerankTimeoutMs === '' ? 0 : draft.rerankTimeoutMs },
        { op: 'set', path: ['rerankAllowSelfSignedTls'], value: draft.rerankAllowSelfSignedTls },
      ];
      const accepted = await form.mutate(ops);
      if (!accepted) {
        setError('宿主拒绝了本次保存（字段校验失败或设置不可写），未做任何更改生效。');
        return;
      }
      // Write-only Keys: each secret lands under its fixed credential ref
      // first, the ref name is recorded in the section only after the write
      // was accepted — a refused write must not leave a ref pointing at
      // nothing. The plaintext is never written into the settings document.
      if (embeddingKey) {
        await management.credentialSet('embedding', embeddingKey);
        if (!await form.set('embeddingCredentialRef', KB_EMBEDDING_CREDENTIAL_REF_FALLBACK)) {
          setError('embedding API Key 已写入凭据库，但凭据引用名写入设置失败，请重试保存。');
          return;
        }
        setEmbeddingKeyDraft('');
      }
      if (rerankKey) {
        await management.credentialSet('rerank', rerankKey);
        if (!await form.set('rerankCredentialRef', KB_RERANK_CREDENTIAL_REF_FALLBACK)) {
          setError('rerank API Key 已写入凭据库，但凭据引用名写入设置失败，请重试保存。');
          return;
        }
        setRerankKeyDraft('');
      }
      setDirty(false);
      setSaved(true);
      if (verdicts.length > 0) setProbeMessage(verdicts.join(' '));
      await refreshCredentials();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const clearCredential = async (engine: 'embedding' | 'rerank'): Promise<void> => {
    setClearing(engine);
    setError('');
    try {
      await management.credentialUnset(engine);
      const field = engine === 'embedding' ? 'embeddingCredentialRef' : 'rerankCredentialRef';
      if (!await form.unset(field)) {
        setError('凭据已清除，但凭据引用名的清空被宿主拒绝，请重试。');
        return;
      }
      setSaved(false);
      await refreshCredentials();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setClearing(undefined);
    }
  };

  const embeddingConfigured = embeddingCredential?.configured === true;
  const rerankConfigured = rerankCredential?.configured === true;
  const modelRequired = isEmbeddingModelRequired(draft.embeddingProtocol);

  return (
    <div className="wd-kb-card">
      <style>{kbCss}</style>
      <h2>知识库检索配置</h2>
      <p>
        知识库的 BM25 检索开箱即用；配置<b>自托管 embedding</b> 后可开启向量检索，配置
        <b>自托管 rerank</b> 后检索结果自动重排。插件不内置模型，模型由运维在服务器本地部署。
      </p>

      <h3>Embedding（向量检索必需）</h3>
      <label className="wd-kb-field">
        <span>协议</span>
        <select
          value={draft.embeddingProtocol}
          disabled={saving}
          onChange={(event) => edit({ embeddingProtocol: event.currentTarget.value as KbSettingsFormValues['embeddingProtocol'] })}
        >
          {KB_EMBEDDING_PROTOCOL_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <label className="wd-kb-field">
        <span>自托管端点（留空表示未配置向量检索）</span>
        <input
          type="text"
          value={draft.embeddingEndpoint}
          placeholder="http://127.0.0.1:8080"
          disabled={saving}
          onChange={(event) => edit({ embeddingEndpoint: event.currentTarget.value })}
        />
      </label>
      {modelRequired && (
        <label className="wd-kb-field">
          <span>模型名（该协议必填）</span>
          <input
            type="text"
            value={draft.embeddingModel}
            placeholder="例如 bge-m3"
            disabled={saving}
            onChange={(event) => edit({ embeddingModel: event.currentTarget.value })}
          />
        </label>
      )}
      <label className="wd-kb-field">
        <span>API Key（写入凭据库，保存后不回显）</span>
        <input
          type="password"
          value={embeddingKeyDraft}
          placeholder={embeddingConfigured ? '已配置——输入新值可替换' : '内网免鉴权可留空'}
          disabled={saving || clearing !== undefined}
          onChange={(event) => { setEmbeddingKeyDraft(event.currentTarget.value); setSaved(false); }}
        />
      </label>
      <p className="wd-kb-muted">
        凭据状态：{embeddingConfigured ? '已配置' : '未配置'}（仅回显是否已配置，不显示内容）
        {embeddingCredential && embeddingCredential.writable && embeddingConfigured && (
          <> · <button type="button" className="wd-kb-link" disabled={clearing !== undefined || saving} onClick={() => void clearCredential('embedding')}>清除凭据</button></>
        )}
      </p>
      <label className="wd-kb-field">
        <span>单请求超时（毫秒）</span>
        <input
          type="number"
          min={1}
          step={1}
          value={draft.embeddingTimeoutMs}
          disabled={saving}
          onChange={(event) => edit({ embeddingTimeoutMs: readCountInput(event.currentTarget.value) })}
        />
      </label>
      <label className="wd-kb-switch">
        <input
          type="checkbox"
          role="switch"
          checked={draft.embeddingAllowSelfSignedTls}
          disabled={saving}
          onChange={(event) => edit({ embeddingAllowSelfSignedTls: event.currentTarget.checked })}
        />
        <span>允许自签名 TLS 证书</span>
      </label>

      <h3>Rerank（可选重排）</h3>
      <label className="wd-kb-field">
        <span>自托管端点（POST /rerank；留空表示不重排）</span>
        <input
          type="text"
          value={draft.rerankEndpoint}
          placeholder="http://127.0.0.1:8081"
          disabled={saving}
          onChange={(event) => edit({ rerankEndpoint: event.currentTarget.value })}
        />
      </label>
      <label className="wd-kb-field">
        <span>API Key（写入凭据库，保存后不回显）</span>
        <input
          type="password"
          value={rerankKeyDraft}
          placeholder={rerankConfigured ? '已配置——输入新值可替换' : '内网免鉴权可留空'}
          disabled={saving || clearing !== undefined}
          onChange={(event) => { setRerankKeyDraft(event.currentTarget.value); setSaved(false); }}
        />
      </label>
      <p className="wd-kb-muted">
        凭据状态：{rerankConfigured ? '已配置' : '未配置'}（仅回显是否已配置，不显示内容）
        {rerankCredential && rerankCredential.writable && rerankConfigured && (
          <> · <button type="button" className="wd-kb-link" disabled={clearing !== undefined || saving} onClick={() => void clearCredential('rerank')}>清除凭据</button></>
        )}
      </p>
      <label className="wd-kb-field">
        <span>单请求超时（毫秒）</span>
        <input
          type="number"
          min={1}
          step={1}
          value={draft.rerankTimeoutMs}
          disabled={saving}
          onChange={(event) => edit({ rerankTimeoutMs: readCountInput(event.currentTarget.value) })}
        />
      </label>
      <label className="wd-kb-switch">
        <input
          type="checkbox"
          role="switch"
          checked={draft.rerankAllowSelfSignedTls}
          disabled={saving}
          onChange={(event) => edit({ rerankAllowSelfSignedTls: event.currentTarget.checked })}
        />
        <span>允许自签名 TLS 证书</span>
      </label>

      {(draft.embeddingAllowSelfSignedTls || draft.rerankAllowSelfSignedTls) && (
        <p className="wd-kb-hint">
          开启后将跳过 TLS 证书链校验，连接可能被中间人窃听或篡改；仅限受控内网的自签部署，公网端点不要开启。
        </p>
      )}
      <div className="wd-kb-actions">
        <button type="button" className="wd-kb-save" disabled={saving || clearing !== undefined || !writable} onClick={() => void save()}>
          {probing ? '正在探测连通性…' : saving ? '保存中…' : '保存'}
        </button>
        {saved && <span className="wd-kb-ok">已保存，立即生效</span>}
        {!writable && <span className="wd-kb-error">设置当前只读（本进程本地模式或命名空间未开放），无法保存。</span>}
      </div>
      {probeMessage && <Notice tone="ok" onClose={() => setProbeMessage('')}>{probeMessage}</Notice>}
      {error && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
      <div className="wd-kb-hint">
        <div>设置保存后立即生效（live 配置）：进行中的请求不受影响，下一次检索即用新端点。</div>
        <div>保存前会用草稿端点实测 embedding / rerank（留空表示未配置，不探测）；探测不通过则整次保存被拒绝，配置与凭据都不写入。</div>
        <div>API Key 保存在凭据库中，设置文档与页面响应均不包含其明文；每次请求现取，不缓存。</div>
        <div>开启向量检索的知识库在 embedding 不可用时会明确失败（KB_RETRIEVAL_UNAVAILABLE），无 BM25 回退。</div>
      </div>
    </div>
  );
}
