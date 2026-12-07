import * as React from 'react';
import type { KnowledgeClient, KbGrantAction, KbGrantMemberView, KbGrantView, KbGrantsSnapshot } from '../management.js';
import { Notice } from './Notice.js';

/** 三级权限层级（2026-10-24）：查看 ⊂ 编辑/入库 ⊂ 管理授权；检索/问答并入「查看」。 */
const ACTIONS: readonly { readonly value: KbGrantAction; readonly label: string; readonly title: string }[] = [
  { value: 'read', label: '查看', title: '能看到该知识库，可检索与问答' },
  { value: 'edit', label: '编辑 / 入库', title: '在查看之上，能上传、登记与删除该知识库的文档' },
  { value: 'manage', label: '管理授权', title: '在编辑之上，能管理该知识库的成员授权' },
] as const;

const ROLE_LABELS: Readonly<Record<KbGrantMemberView['role'], string>> = {
  owner: '组织所有者',
  admin: '组织管理员',
  member: '成员',
};

const ACTION_RANK: Readonly<Record<KbGrantAction, number>> = { read: 0, edit: 1, manage: 2 };

/** 授权记录只保存一个最高级动作；历史多动作记录按最高级展示。 */
const grantedLevel = (existing: KbGrantView | undefined): KbGrantAction | undefined => {
  const actions = existing?.actions ?? [];
  return [...actions].sort((left, right) => ACTION_RANK[right] - ACTION_RANK[left])[0];
};

/**
 * 成员授权面板（IA-09）。快照驱动：`grants.list` 的结果原样呈现；勾选即调用
 * 官方 `workdshAccess` grant 方法（put/revoke 带 `expectedRevision` 冲突检测），
 * 成功或失败后都 `onRefresh` 重同步——页面绝不持有与真实授权状态分叉的本地视图。
 *
 * 行为约定（对应验收 A3/A5）：
 *  - 仅 `manage` 持有者能看到本面板（可见性由 KnowledgePanel 的探测决定）；
 *  - `manageable=false` 时呈现宿主诊断，而不是伪装成空表；
 *  - 组织 scope 下 owner/admin 角色按 ADR-0035 §5 天然全权，勾选禁用并说明；
 *  - 成员目录不可用时响亮呈现 `membersError`，已存在的授权记录仍可调整或撤权；
 *  - 目录外主体的孤儿授权（成员移除/停用后残留）仅提供撤权。
 */
export function GrantPanel({ management, snapshot, onRefresh }: {
  management: KnowledgeClient;
  snapshot: KbGrantsSnapshot;
  onRefresh: () => void;
}) {
  const [busySubject, setBusySubject] = React.useState('');
  const [error, setError] = React.useState('');
  const [membersErrorDismissed, setMembersErrorDismissed] = React.useState(false);

  const { base, manageable } = snapshot;

  const applyToggle = async (subject: string, action: KbGrantAction, existing: KbGrantView | undefined): Promise<void> => {
    if (busySubject !== '') return;
    // 层级模型：点已授予的同级 = 撤权；点其他级 = 授予该级（覆盖原级）。
    // 层级包含（edit 含查看、manage 含编辑+查看）由服务端 authorize 判定。
    const revoking = existing !== undefined && grantedLevel(existing) === action;
    setBusySubject(subject); setError('');
    try {
      if (revoking && existing !== undefined) {
        await management.revokeGrant(base.id, existing.id, existing.revision);
      } else {
        await management.putGrant(base.id, subject, [action], existing?.revision);
      }
      onRefresh();
    } catch (cause) {
      // 失败即重同步：revision 冲突、主体已停用等以快照的最新状态为准。
      setError(cause instanceof Error ? cause.message : String(cause));
      onRefresh();
    } finally {
      setBusySubject('');
    }
  };

  const revokeOrphan = async (grant: KbGrantView): Promise<void> => {
    if (busySubject !== '') return;
    setBusySubject(grant.subjectPrincipalId); setError('');
    try {
      await management.revokeGrant(base.id, grant.id, grant.revision);
      onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      onRefresh();
    } finally {
      setBusySubject('');
    }
  };

  if (!manageable) {
    return (
      <div className="wd-kb-grants">
        <p className="wd-kb-muted">当前宿主未开放授权管理：{snapshot.diagnostic ?? '缺少授权枚举能力。'}</p>
      </div>
    );
  }

  const members = snapshot.members;
  const grantsBySubject = new Map(snapshot.grants.map((grant) => [grant.subjectPrincipalId, grant]));
  const memberRows = (members ?? []).filter((member) => member.principalId !== base.ownerPrincipalId);
  const inDirectory = new Set((members ?? []).map((member) => member.principalId));
  inDirectory.add(base.ownerPrincipalId);
  // 目录可用时只有目录外主体才是孤儿；目录不可用时无法判定归属，把已有授权全部
  // 作为可撤权的记录行呈现——否则「仅呈现已存在的授权记录」是一句空话。
  const orphanRows = members === undefined
    ? snapshot.grants
    : snapshot.grants.filter((grant) => !inDirectory.has(grant.subjectPrincipalId));

  return (
    <div className="wd-kb-grants">
      <p className="wd-kb-muted">为成员配置对该知识库的权限（查看 ⊂ 编辑/入库 ⊂ 管理授权，高级别包含低级别），点击立即生效；点击已授予的级别即撤权。授权由服务端检查，页面不是授权边界。</p>
      {snapshot.membersError !== undefined && !membersErrorDismissed && (
        <Notice tone="error" onClose={() => setMembersErrorDismissed(true)}>
          成员目录不可用：{snapshot.membersError}。下方仅呈现已存在的授权记录。
        </Notice>
      )}
      {error !== '' && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
      {memberRows.length === 0 && snapshot.membersError === undefined && (
        <p className="wd-kb-muted">该组织没有除你之外的可授权成员。</p>
      )}
      {memberRows.map((member) => {
        const roleDerived = base.scope === 'organization' && (member.role === 'owner' || member.role === 'admin');
        const existing = grantsBySubject.get(member.principalId);
        return (
          <div key={member.principalId} className="wd-kb-grants-row">
            <span className="wd-kb-grants-name">
              {member.principalId}
              <small>{ROLE_LABELS[member.role]}</small>
            </span>
            {ACTIONS.map(({ value, label, title }) => (
              <label key={value} title={title}>
                <input
                  type="checkbox"
                  disabled={busySubject !== '' || roleDerived}
                  checked={roleDerived || grantedLevel(existing) === value}
                  onChange={() => void applyToggle(member.principalId, value, existing)}
                />
                {label}
              </label>
            ))}
            {roleDerived && <span className="wd-kb-grants-note">默认拥有全部权限（{ROLE_LABELS[member.role]}）</span>}
          </div>
        );
      })}
      {orphanRows.map((grant) => (
        <div key={grant.id} className="wd-kb-grants-row">
          <span className="wd-kb-grants-name">
            {grant.subjectPrincipalId}
            <small>{members === undefined ? '已有授权记录' : '残留授权记录（主体不在当前成员目录中）'}</small>
          </span>
          {grant.actions.map((action) => (
            <i key={action} className="wd-kb-grants-badge">{ACTIONS.find((row) => row.value === action)?.label ?? action}</i>
          ))}
          <button
            type="button"
            className="wd-kb-restore"
            disabled={busySubject !== ''}
            onClick={() => void revokeOrphan(grant)}
          >
            {busySubject === grant.subjectPrincipalId ? '撤权中…' : '撤权'}
          </button>
        </div>
      ))}
    </div>
  );
}
