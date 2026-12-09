import * as React from 'react';
import { useState } from 'react';
import type { KbFolder, KbNameConflict } from 'workdsh-contracts/knowledge';
import { orderedFolders } from './explorer.js';

/**
 * 浏览视图的三个对话框（M2ex）：命名、移动目标、重名三选一。
 *
 * 都是**受控的展示组件**：不持有业务状态、不发请求，把用户的选择交给调用方。
 * 这样冲突重试的逻辑只有一处（`DocumentsTab` 里的 `settle`），弹窗只负责问清楚。
 */

export const folderDialogCss = `
.wd-kb-dialog-mask{position:fixed;inset:0;background:rgba(0,0,0,.38);display:flex;align-items:center;justify-content:center;z-index:60}
.wd-kb-dialog{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary);border-radius:12px;padding:16px 18px;width:min(440px,92vw);box-shadow:0 12px 40px rgba(0,0,0,.22);font:inherit}
.wd-kb-dialog h3{margin:0 0 8px;font-size:15px}
.wd-kb-dialog p{margin:6px 0;line-height:1.6;font-size:13px;color:var(--dsw-alias-label-secondary)}
.wd-kb-dialog input[type=text]{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:inherit;font:inherit}
.wd-kb-dialog-tree{max-height:46vh;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;margin:8px 0;padding:4px}
.wd-kb-dialog-tree label{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:6px;font-size:13px;cursor:pointer}
.wd-kb-dialog-tree label[data-current]{background:var(--dsw-alias-fill-l2,rgba(0,0,0,.05))}
.wd-kb-dialog-tree label[data-blocked]{opacity:.45;cursor:not-allowed}
.wd-kb-dialog-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap}
.wd-kb-dialog-actions button{padding:5px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;font:inherit;cursor:pointer}
.wd-kb-dialog-actions button[data-primary]{border-color:var(--dsw-alias-label-tertiary);font-weight:600}
.wd-kb-dialog-actions button[data-danger]{color:var(--wd-kb-danger-color,#d33)}
.wd-kb-dialog-actions button[data-danger][data-primary]{border-color:var(--wd-kb-danger-color,#d33)}
`;

/** 输入一个名字（新建 / 重命名共用）。 */
export function FolderNameDialog({ title, initial = '', busy, error, confirmLabel, onCancel, onConfirm }: {
  readonly title: string;
  readonly initial?: string;
  readonly busy: boolean;
  readonly error: string;
  readonly confirmLabel: string;
  readonly onCancel: () => void;
  readonly onConfirm: (name: string) => void;
}): React.ReactElement {
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  return (
    <div className="wd-kb-dialog-mask" role="dialog" aria-modal="true" aria-label={title}>
      <style>{folderDialogCss}</style>
      <form
        className="wd-kb-dialog"
        onSubmit={(event) => { event.preventDefault(); if (trimmed !== '' && !busy) onConfirm(trimmed); }}
      >
        <h3>{title}</h3>
        <input
          type="text"
          autoFocus
          value={value}
          maxLength={128}
          placeholder="文件夹名"
          onChange={(event) => setValue(event.currentTarget.value)}
        />
        {error !== '' && <p style={{ color: 'var(--wd-kb-danger-color,#d33)' }}>{error}</p>}
        <div className="wd-kb-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>取消</button>
          <button type="submit" data-primary disabled={busy || trimmed === ''}>{busy ? '处理中…' : confirmLabel}</button>
        </div>
      </form>
    </div>
  );
}

/**
 * 文件夹树选择器（M2ex）：`KbFolder[]` 的通用展示组件。
 *
 * 只做"把一棵文件夹树画成可选项"，不含业务：谁调用谁决定 `blocked` 与选中语义。
 * 移动弹窗用它；将来别处要选文件夹也用它，不写第二套树。
 *
 * 与「从资料库登记」弹窗那棵树长得像但数据源不同（资料库树是 `LibraryTreeEntry`），
 * 两者共享视觉语言而不共享数据模型——把资料库树也塞进来会逼出一个两者都不像的
 * 联合类型。
 */
export function FolderTreePicker({ folders, blocked, selected, onSelect, rootLabel = '全部文件（根目录）' }: {
  readonly folders: readonly KbFolder[];
  /** 不可选的文件夹 id（移动时=自身与后代）。 */
  readonly blocked?: ReadonlySet<string>;
  readonly selected: string | undefined;
  readonly onSelect: (folderId: string | undefined) => void;
  readonly rootLabel?: string;
}): React.ReactElement {
  const rows = React.useMemo(() => orderedFolders(folders), [folders]);
  return (
    <div className="wd-kb-dialog-tree">
      <label data-current={selected === undefined ? '' : undefined}>
        <input type="radio" name="kb-folder-tree" checked={selected === undefined} onChange={() => onSelect(undefined)} />
        <span>{rootLabel}</span>
      </label>
      {rows.map((folder) => {
        const isBlocked = blocked?.has(folder.id) === true;
        return (
          <label
            key={folder.id}
            data-current={selected === folder.id ? '' : undefined}
            data-blocked={isBlocked ? '' : undefined}
            style={{ paddingLeft: 6 + Math.max(0, folder.depth - 1) * 16 }}
            title={isBlocked ? '不能移动到它自己或它的子文件夹里' : folder.path}
          >
            <input
              type="radio"
              name="kb-folder-tree"
              disabled={isBlocked}
              checked={selected === folder.id}
              onChange={() => onSelect(folder.id)}
            />
            <span>{folder.name}</span>
          </label>
        );
      })}
    </div>
  );
}

/**
 * 移动目标选择器：整棵树（含根目录），自身与后代置灰。
 */
export function MoveDialog({ folders, count, blockedFor, busy, error, onCancel, onMove }: {
  readonly folders: readonly KbFolder[];
  readonly count: number;
  /** 被移动的文件夹：它与它的后代理应不可选。 */
  readonly blockedFor?: readonly string[];
  readonly busy: boolean;
  readonly error: string;
  readonly onCancel: () => void;
  readonly onMove: (targetFolderId: string | undefined) => void;
}): React.ReactElement {
  const [target, setTarget] = useState<string | undefined>(undefined);
  const blocked = React.useMemo(() => {
    const set = new Set<string>();
    for (const id of blockedFor ?? []) set.add(id);
    // 后代按路径前缀判定（`path` 是投影，命中前缀即后代）。
    for (const folder of folders) {
      for (const id of blockedFor ?? []) {
        const root = folders.find((item) => item.id === id);
        if (root !== undefined && folder.id !== root.id && folder.path.startsWith(`${root.path}/`)) set.add(folder.id);
      }
    }
    return set;
  }, [folders, blockedFor]);
  return (
    <div className="wd-kb-dialog-mask" role="dialog" aria-modal="true" aria-label="移动到">
      <style>{folderDialogCss}</style>
      <div className="wd-kb-dialog">
        <h3>移动 {count} 项到…</h3>
        <FolderTreePicker folders={folders} blocked={blocked} selected={target} onSelect={setTarget} />
        {error !== '' && <p style={{ color: 'var(--wd-kb-danger-color,#d33)' }}>{error}</p>}
        <div className="wd-kb-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>取消</button>
          <button type="button" data-primary disabled={busy} onClick={() => onMove(target)}>{busy ? '移动中…' : '移动到这里'}</button>
        </div>
      </div>
    </div>
  );
}

/** 用户的三选一（弹窗按钮顺序即风险递增顺序：丢弃最少选项在前）。 */
export type ConflictChoice = 'abort' | 'replace' | 'suffix';

/**
 * 重名三选一。
 *
 * 文案必须写清**会发生什么**：`replace` 会归档旧文档 / 删除旧文件夹（其中文档一并
 * 归档），这是不可撤销动作里最容易被误点的一个，所以它排最后并标红。
 * `applyToAll` 只出现在批量场景（上传一批文件、移动多项），勾上即"其余同类冲突同样处理"。
 */
export function ConflictDialog({ conflict, batch, busy, onChoose }: {
  readonly conflict: KbNameConflict;
  readonly batch: boolean;
  readonly busy: boolean;
  readonly onChoose: (choice: ConflictChoice, applyToAll: boolean) => void;
}): React.ReactElement {
  const [applyToAll, setApplyToAll] = useState(false);
  const existing = conflict.existingKind === 'folder' ? '文件夹' : '文件';
  const incoming = conflict.kind === 'folder' ? '文件夹' : '文件';
  return (
    <div className="wd-kb-dialog-mask" role="dialog" aria-modal="true" aria-label="重名处理">
      <style>{folderDialogCss}</style>
      <div className="wd-kb-dialog">
        <h3>这个位置已经有同名的{existing}</h3>
        <p>
          新来的{incoming}：<strong>{conflict.name}</strong>
          <br />
          已有的{existing}：<strong>{conflict.existingName}</strong>
          {conflict.existingStatus !== undefined && `（${conflict.existingStatus === 'ready' ? '已就绪' : conflict.existingStatus}）`}
          {conflict.existingArchived === true && '（已归档）'}
        </p>
        {batch && (
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={applyToAll} onChange={(event) => setApplyToAll(event.currentTarget.checked)} />
            其余同类冲突同样处理
          </label>
        )}
        <div className="wd-kb-dialog-actions">
          <button type="button" disabled={busy} onClick={() => onChoose('abort', applyToAll)}>使用已有的</button>
          <button type="button" data-primary disabled={busy} onClick={() => onChoose('suffix', applyToAll)}>共存（加序号）</button>
          <button type="button" data-danger disabled={busy} onClick={() => onChoose('replace', applyToAll)}>
            使用新的
          </button>
        </div>
        <p style={{ fontSize: 12 }}>
          「使用新的」会把旧的{existing === '文件夹' ? '文件夹删除，其中的文档一并归档' : '文档归档'}；「使用已有的」会撤销本次操作。
        </p>
      </div>
    </div>
  );
}
