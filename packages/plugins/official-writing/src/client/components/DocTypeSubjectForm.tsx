/**
 * OW-04 类型选择 + 主题（事由）输入表单（issue-004，方案 §9 页面入口）。
 * 2026-10-27 第九轮需求⑨：不再有独立「创建写作会话」按钮——表单改为受控组件，
 * 文种/主题值由宿主面板持有；点「生成初稿」等动作时由宿主按表单值自动创建会话
 * （每一个会话独立，历史内容不会带入新会话）。选项来自领域静态登记表（同一份
 * `OFFICIAL_DOC_TYPES`），即时校验复用同一份 `validateSubject`/`resolveDocType`，
 * 组件自身不缓存会话对象、不持有第二套执行状态。
 */
// 直接从子模块导入（不经 domain barrel）：浏览器端打包不得卷入 Host 侧对象模块
// （draft/outline/citation 依赖 node:crypto），本组件只需要静态文种登记表与主题校验。
import { OFFICIAL_DOC_TYPES, resolveDocType, type OfficialDocTypeSpec } from "../../domain/doc-type.js";
import { SUBJECT_MAX_LENGTH, SUBJECT_DETAIL_MAX_LENGTH, validateSubject } from "../../domain/subject.js";
import { mutedStyle } from "../ui.js";

export interface DocTypeSubjectFormProps {
  /** 受控：文种（登记键）。 */
  readonly docType: string;
  readonly onDocTypeChange: (value: string) => void;
  /** 受控：主题（事由）原文。 */
  readonly subject: string;
  readonly onSubjectChange: (value: string) => void;
  /** 受控：详细内容（事由，2026-11-04）——主题装不下的完整背景说明；空 = 不注入提示词。 */
  readonly subjectDetail: string;
  readonly onSubjectDetailChange: (value: string) => void;
  /** 选项来源；缺省 = 领域静态登记表（不允许调用方注入第二套文种表）。 */
  readonly docTypes?: readonly OfficialDocTypeSpec[];
  /** 宿主侧禁用（如运行中）。 */
  readonly disabled?: boolean;
}

export function DocTypeSubjectForm({
  docType,
  onDocTypeChange,
  subject,
  onSubjectChange,
  subjectDetail,
  onSubjectDetailChange,
  docTypes = OFFICIAL_DOC_TYPES,
  disabled = false,
}: DocTypeSubjectFormProps) {
  const trimmed = subject.trim();
  // 即时反馈复用同一份领域校验；服务端 createWritingSession 仍是权威判定。
  const subjectCheck = subject === "" ? undefined : validateSubject(subject);
  const docTypeResolved = docType === "" ? undefined : resolveDocType(docType);
  const localProblem =
    docTypeResolved?.status === "unmapped"
      ? "请选择已登记的文种。"
      : subjectCheck && !subjectCheck.ok
        ? subjectCheck.message
        : "";

  return (
    <section style={styles.root}>
      <label style={styles.label} className="wd-ow-field">
        文种
        <select value={docType} disabled={disabled} onChange={(event) => onDocTypeChange(event.target.value)}>
          {docTypes.map((spec) => (
            <option key={spec.key} value={spec.key} title={spec.scenario}>
              {spec.name}（{spec.key}）
            </option>
          ))}
        </select>
      </label>
      <p style={mutedStyle}>{docTypes.find((spec) => spec.key === docType)?.scenario ?? ""}</p>

      <label style={styles.label} className="wd-ow-field">
        主题（事由）
        <textarea
          value={subject}
          maxLength={SUBJECT_MAX_LENGTH + 20}
          rows={3}
          placeholder="例如：2026年度安全生产专项检查工作安排"
          disabled={disabled}
          onChange={(event) => onSubjectChange(event.target.value)}
        />
      </label>
      <p style={mutedStyle}>
        {[...trimmed].length}/{SUBJECT_MAX_LENGTH} 字
      </p>

      {/* 详细内容（事由，2026-11-04）：主题 ≤120 字装不下的完整背景说明；随输入快照实时保存。 */}
      <label style={styles.label} className="wd-ow-field">
        详细内容（事由，可选）
        <textarea
          value={subjectDetail}
          rows={5}
          maxLength={SUBJECT_DETAIL_MAX_LENGTH + 20}
          placeholder="补充主题装不下的背景、时间范围、重点要求等，生成时会优先落实（例如：领导批示要求、涉及科室与完成时限）"
          disabled={disabled}
          onChange={(event) => onSubjectDetailChange(event.target.value)}
        />
      </label>
      <p style={{ ...mutedStyle, ...([...subjectDetail.trim()].length > SUBJECT_DETAIL_MAX_LENGTH ? { color: "#e05555" } : {}) }}>
        {[...subjectDetail.trim()].length}/{SUBJECT_DETAIL_MAX_LENGTH} 字{[...subjectDetail.trim()].length > SUBJECT_DETAIL_MAX_LENGTH ? "（超出上限，无法生成）" : ""}
      </p>

      {localProblem !== "" ? <p role="alert" style={styles.error}>{localProblem}</p> : null}
    </section>
  );
}

const styles = {
  root: { display: "flex", flexDirection: "column", gap: 8 } as const,
  label: { display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 500 } as const,
  error: { margin: 0, fontSize: 12, color: "#e05555" } as const,
};
