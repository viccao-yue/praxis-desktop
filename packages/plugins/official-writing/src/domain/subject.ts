/**
 * OW-04 主题（事由）校验（issue-004）：`WritingSession.subject` 的领域规则。
 * 空主题或超长主题明确拒绝；上限为本插件自有产品常量（单测固定），
 * 不依赖第三方配置。字符数按 Unicode 码点计（中文等宽场景更公平）。
 */

/** 主题最大长度（Unicode 码点，trim 后计）。 */
export const SUBJECT_MAX_LENGTH = 120;
/** 详细内容（事由）上限（码点，2026-11-04）：主题仅 120 字，完整背景说明落此字段，超限拒绝。 */
export const SUBJECT_DETAIL_MAX_LENGTH = 2000;

export type SubjectValidation =
  | { readonly ok: true; /** 规范化后的主题（trim）。 */ readonly subject: string }
  | { readonly ok: false; readonly code: "ow/subject-empty" | "ow/subject-too-long"; readonly message: string };

/** 校验主题（事由）：trim 后为空拒绝（ow/subject-empty），码点数超上限拒绝（ow/subject-too-long）。 */
export function validateSubject(input: string): SubjectValidation {
  if (typeof input !== "string") {
    return { ok: false, code: "ow/subject-empty", message: "主题（事由）不能为空。" };
  }
  const subject = input.trim();
  if (subject === "") {
    return { ok: false, code: "ow/subject-empty", message: "主题（事由）不能为空。" };
  }
  // 码点数 ≤ UTF-16 长度：UTF-16 长度未超上限时必然通过，先快判避免大输入展开数组；
  // 仅超限时才做精确码点计数（代理对不双计），供提示与最终判定。
  if (subject.length <= SUBJECT_MAX_LENGTH) {
    return { ok: true, subject };
  }
  const length = [...subject].length;
  if (length > SUBJECT_MAX_LENGTH) {
    return {
      ok: false,
      code: "ow/subject-too-long",
      message: `主题（事由）过长：${length} 字，上限 ${SUBJECT_MAX_LENGTH} 字。`,
    };
  }
  return { ok: true, subject };
}
