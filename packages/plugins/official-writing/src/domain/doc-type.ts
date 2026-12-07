/**
 * OW-04 公文类型登记表（issue-004，方案 §3/§7）。
 * 静态登记表是文种取值的**唯一真源**：契约 `OfficialDocType` 的已知子集必须与登记键
 * 一一对应（单测固定）；中文别名映射表把参考映射的输入（文种中文名/登记键）归一到
 * 登记键。未登记键不进入契约子集，也不被服务静默接受——新增文种必须先在此登记并
 * 更新文档（README「新增文种」节）。
 * 不依赖运行时外部查询：不读 YAML、不查第三方包、无 IO。
 */
import type { OfficialDocType } from "workdsh-contracts/official-writing";

/** 默认骨架的一节（方案 §7 `Outline.sections` 同形：节标题 + 要点）。 */
export interface OfficialDocSkeletonSection {
  readonly title: string;
  readonly points: readonly string[];
}

/** 单个文种的登记项：键、中文名、适用场景与默认骨架。 */
export interface OfficialDocTypeSpec {
  /** 登记键（= 契约 `OfficialDocType` 已知子集成员；全小写英文）。 */
  readonly key: OfficialDocType;
  /** 中文名（文种名，如「通知」）。 */
  readonly name: string;
  /** 适用场景（何时使用该文种，一句话）。 */
  readonly scenario: string;
  /** 默认骨架（提纲/初稿的起始结构建议）。 */
  readonly skeleton: readonly OfficialDocSkeletonSection[];
  /**
   * 模板指引（2026-10-27 第七轮需求⑤，可选）：依据客户范文（粤疫控系统公文模板，
   * 2026-10-22 批次 14 份）提炼的结构与固定句式要求，注入初稿生成提示词。
   * 仅覆盖有客户模板的文种；未覆盖文种不声明该字段（不虚构模板）。
   */
  readonly templateGuide?: string;
}

/**
 * 首版登记表（方案 §7 子集：通知/报告/请示/批复/纪要/简报 + 总结/函/回复）。
 * 骨架为通用建议结构，交由 OW-06 提纲生成与模型编排细化；此处只声明结构起点。
 */
export const OFFICIAL_DOC_TYPES: readonly OfficialDocTypeSpec[] = Object.freeze([
  {
    key: "notice",
    name: "通知",
    scenario: "发布、传达要求，批转/转发公文，任免或聘用人员时使用。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的通知"] },
      { title: "主送机关", points: ["受文机关，顶格加全角冒号"] },
      { title: "通知缘由", points: ["背景与目的"] },
      { title: "通知事项", points: ["分条列明要求与安排"] },
      { title: "执行要求", points: ["落实与反馈要求"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
    templateGuide: [
      "标题「关于{事由}的通知」；主送顶格加冒号（对下级用「你单位」，泛发用「各地级以上市……机构：」）。",
      "首段写「根据……的有关要求」+ 目的 + 「我中心拟于／定于……」，续「现将有关事项通知如下」。",
      "正文按「一、二、三」分列内容/时间地点/对象/相关要求，条下用（一）（二）；",
      "要求中列明回执报送时限与渠道、费用负担、廉洁纪律（中央八项规定精神）、联系人；有名单/回执时列「附件：」。",
      "右下落款单位与日期，日期下括注「（联系人：XX，联系电话：XXX）」。",
    ].join(""),
  },
  {
    key: "report",
    name: "报告",
    scenario: "向上级机关汇报工作、反映情况、回复询问时使用（不得夹带请示事项）。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的报告"] },
      { title: "主送机关", points: ["受文机关，顶格加全角冒号"] },
      { title: "报告缘由", points: ["依据与背景"] },
      { title: "主要情况", points: ["工作进展、做法与成效"] },
      { title: "问题与下一步", points: ["存在问题", "下一步安排"] },
      { title: "结语", points: ["特此报告"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
  },
  {
    key: "request",
    name: "请示",
    scenario: "向上级机关请求指示、批准时使用（一文一事，主送机关仅一个）。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的请示"] },
      { title: "主送机关", points: ["仅一个直接上级机关，顶格加全角冒号"] },
      { title: "请示缘由", points: ["背景、必要性与依据"] },
      { title: "请示事项", points: ["请求批准或指示的具体内容"] },
      { title: "结语", points: ["妥否，请批示"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
  },
  {
    key: "reply",
    name: "批复",
    scenario: "答复下级机关请示事项时使用。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的批复"] },
      { title: "主送机关", points: ["请示机关，顶格加全角冒号"] },
      { title: "引叙来文", points: ["引述请示标题与文号"] },
      { title: "批复意见", points: ["同意/不同意的明确意见及理由"] },
      { title: "执行要求", points: ["执行与反馈要求"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
  },
  {
    key: "minutes",
    name: "纪要",
    scenario: "记载会议主要情况和议定事项时使用。",
    skeleton: [
      { title: "标题", points: ["{会议名称}纪要"] },
      { title: "会议基本情况", points: ["时间、地点、主持人、出席与列席人员"] },
      { title: "会议主要情况", points: ["议题与讨论要点"] },
      { title: "议定事项", points: ["分条列明决定与责任安排"] },
      { title: "其他事项", points: ["需要说明或另行通知的内容"] },
    ],
    templateGuide: [
      "标题居中「办公会议纪要」，标题下居中文号「粤疫控纪〔2026〕X号」（六角括号〔〕）；无主送单位。",
      "首段「X年X月X日上午，XXX（职务）主持召开办公会议，专题研究了……相关事项，纪要如下」。",
      "正文一至两段按「背景经过→审议/比选→决定→经费列支」推进，不设分层序号；决定用「经集体研究，决定」「会议审议通过了……」；经费注明「所需经费在'……项目'列支」。",
      "敏感数据（家数、得分、金额）以 X／XX 占位；文末「参会人员：」逐名列出（两字姓名中空一格）；右下落款单位（可两行）与日期。",
    ].join(""),
  },
  {
    key: "briefing",
    name: "简报",
    scenario: "机关内部反映情况、交流信息的简短刊物时使用。",
    skeleton: [
      { title: "报头", points: ["简报名称与期号", "编发单位与编发日期"] },
      { title: "导语", points: ["一句话概括本期核心内容"] },
      { title: "正文", points: ["情况、做法与数据"] },
      { title: "报尾", points: ["报送与抄送范围"] },
    ],
  },
  {
    key: "summary",
    name: "总结",
    scenario: "对一定时期或专项工作进行回顾、梳理成效与不足时使用。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的总结（或「{事由}工作总结」）"] },
      { title: "工作回顾", points: ["背景、任务与总体情况"] },
      { title: "主要做法与成效", points: ["分条列明做法、举措与量化成效"] },
      { title: "存在问题", points: ["客观分析短板与不足"] },
      { title: "下一步打算", points: ["改进方向与工作安排"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
    templateGuide: [
      "年度合写标题「XXXX年……工作总结和（暨）XXXX年工作计划」；无主送；数据全篇以 XX／X 占位。",
      "导语段「XXXX年，在厅党组的坚强领导下，深入贯彻……精神，全面落实省委'1310'具体部署……有力促进……高质量发展」。",
      "一、本年度工作按（一）（二）分条，每条对仗导语句（如「以'防'为基」「应免尽免、不留空档」）+ 量化成效，条内可用「一是二是」；二、存在的问题；三、下年计划先指导思想导语再分任务。",
      "月度变体标题「……X月份工作完成情况及X月份工作安排」：一、完成情况按（一）（二）逐条动宾标题+量化结果；二、安排按主题分块、块下 1.2.3.；多用「扎实开展」「稳步推进」「抓实」，篇幅精短。",
      "用规范政府语体：第一人称「我中心／全省」，总结过去时、计划将来时。",
    ].join(""),
  },
  {
    key: "letter",
    name: "函",
    scenario: "不相隶属机关之间商洽工作、询问和答复问题、请求批准时使用。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的函（发文机关 + 事由 + 文种）"] },
      { title: "主送机关", points: ["受文机关，顶格加全角冒号"] },
      { title: "发函缘由", points: ["背景、目的与依据"] },
      { title: "商洽事项", points: ["分条列明商洽、询问或请求的具体内容"] },
      { title: "结语", points: ["如「特此函达」「盼复」「盼予函复」"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
    templateGuide: [
      "标题「关于……的函」「询价函」「邀请函」「感谢信」；主送顶格加冒号（具体单位全称，泛发用「各有关单位：」）；不相隶属单位间商洽语气，称「你市／你单位／贵单位（企业）」。",
      "商洽函首句「为……，我中心（拟于／将组织）……于X月X日赴你市开展……」，结尾「请协助做好相关工作」或「请予支持为盼。」；询价函变体：先写费用上限（「总费用不高于XX万元」），续「具体要求如下」分条，再「根据有关规定，采取询价方式选定承接单位。现邀请各有关单位进行报价」+ 报价材料、截止日期、寄件地址。",
      "邀请函单段成文：「为……，我中心定于X月X-X日在X地举办……，现诚邀你公司XXX作为……」，结尾「请予支持为盼。」；感谢信两段式：首段叙述时间事件并颂扬对方支持，次段「在此，我中心向贵单位全体工作人员致以衷心的感谢和崇高的敬意！」+ 祝愿与协作展望（多用四字格与感叹号）。",
      "右下落款单位（可两行）与日期，日期下括注「（联系人：XX，联系电话：XXX）」，必要时列「抄送：」。",
    ].join(""),
  },
  {
    key: "response",
    name: "回复",
    scenario: "答复来函、询问或意见建议时使用（区别于答复请示的「批复」）。",
    skeleton: [
      { title: "标题", points: ["关于{事由}的回复"] },
      { title: "主送机关", points: ["来文机关或提问方，顶格加全角冒号"] },
      { title: "引叙来文", points: ["引述来文标题、文号或问题"] },
      { title: "答复意见", points: ["分条列明答复内容与依据"] },
      { title: "结语", points: ["如「特此回复」"] },
      { title: "落款", points: ["发文机关署名", "成文日期（YYYY年M月D日）"] },
    ],
  },
]);

/** 登记键集合（顺序稳定，供 UI 下拉与未知键提示复用）。 */
export const OFFICIAL_DOC_TYPE_KEYS: readonly OfficialDocType[] = Object.freeze(
  OFFICIAL_DOC_TYPES.map((t) => t.key),
);

const REGISTRY_BY_KEY: ReadonlyMap<string, OfficialDocTypeSpec> = new Map(
  OFFICIAL_DOC_TYPES.map((t) => [t.key, t]),
);

/**
 * 参考映射表：把参考映射的输入（文种中文名）归一到登记键。
 * 参考实现（gongwen-skill）的英文键与本插件登记键一致的（notice/report/request 等）
 * 即为键本身，无需别名；此处只登记**中文别名**，且必须与登记键一一对应（单测固定）。
 * 用 Map 而非 Record：索引查找的类型与运行时一致（不存在 undefined 盲区）。
 */
const REFERENCE_ALIASES: ReadonlyMap<string, OfficialDocType> = new Map([
  ["通知", "notice"],
  ["报告", "report"],
  ["请示", "request"],
  ["批复", "reply"],
  ["纪要", "minutes"],
  ["简报", "briefing"],
  ["总结", "summary"],
  ["函", "letter"],
  ["回复", "response"],
]);

/** 类型解析结果：registered（含命中间）或 unmapped（含明确提示，绝不静默接受）。 */
export type ResolvedDocType =
  | {
      readonly status: "registered";
      readonly spec: OfficialDocTypeSpec;
      /** 命中途径：key = 登记键直查；alias = 中文别名映射。 */
      readonly via: "key" | "alias";
      readonly input: string;
    }
  | {
      readonly status: "unmapped";
      readonly input: string;
      /** 明确提示：当前支持的文种与新增文种的登记方式。 */
      readonly message: string;
    };

/** unmapped 提示的静态部分：支持列表与登记方式（模块级构建一次，错误路径不重复 join）。 */
const SUPPORTED_KEYS_HINT = `${OFFICIAL_DOC_TYPE_KEYS.join("、")}（键）与对应中文名`;

function unmappedMessage(input: string): string {
  return `该文种未登记：${input}。当前支持：${SUPPORTED_KEYS_HINT}。新增文种须先在 official-writing 的 src/domain/doc-type.ts 登记表登记并更新文档。`;
}

/**
 * 解析文种输入：先按登记键直查，再按中文别名映射；空白与未登记键返回
 * `unmapped`（附明确提示），不抛异常、不返回模糊成功。
 */
export function resolveDocType(input: string): ResolvedDocType {
  const key = input.trim();
  if (key !== "") {
    const byKey = REGISTRY_BY_KEY.get(key);
    if (byKey !== undefined) return { status: "registered", spec: byKey, via: "key", input };
    const alias = REFERENCE_ALIASES.get(key);
    if (alias !== undefined) {
      const spec = REGISTRY_BY_KEY.get(alias);
      if (spec !== undefined) return { status: "registered", spec, via: "alias", input };
    }
  }
  return { status: "unmapped", input, message: unmappedMessage(input.trim() === "" ? "(空)" : input) };
}

/** 登记键直查（不做别名归一）；未登记返回 undefined。 */
export function getDocTypeSpec(key: string): OfficialDocTypeSpec | undefined {
  return REGISTRY_BY_KEY.get(key);
}
