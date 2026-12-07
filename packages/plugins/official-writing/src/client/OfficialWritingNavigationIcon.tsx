/**
 * 公文写作导航图标（OW-10）：`sidebar.panellist` Slot 的 icon 呈现。
 *
 * 内联 SVG（24 视框、1.7 描边），随导航主题 `currentColor`；不引入 workdsh-ui 运行时依赖。
 * 语义：公文纸张 + 标题/正文行。
 */
export function OfficialWritingNavigationIcon(): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* 纸张 */}
      <path d="M6 3.5h8.5L19 8v12.5H6z" />
      {/* 折角 */}
      <path d="M14.5 3.5V8H19" />
      {/* 标题行（居中短行） */}
      <path d="M10 11.5h4" />
      {/* 正文行 */}
      <path d="M9 14.5h6M9 17.5h6" />
    </svg>
  );
}
