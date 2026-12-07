---
name: official-norm
description: 公文语言规范化的检索入口与业务语义说明：何时执行规范化检查、如何读 NormReport（error/warn/info 与定位）、如何用 ow_normalize 修复、导出为何被拒绝。用户要求检查或规范化公文语言格式、询问报告含义/问题修复/导出阻断原因时使用。
when-to-use: 检查、规范化公文语言格式；解读规范化报告；自动修复规则问题；导出被 ow/export-blocked 拒绝后的处置。
---

# 公文规范化（official-norm）

本技能是**检索入口与业务语义说明**。规则条文的唯一真源是插件 `src/rules/`
（规则 ID、文案与依据以工具返回的报告为准，同一规则 ID 可在 `src/rules/` 反查来源）；
本文件不复述任何规则条文，不维护第二份提示词。

## 何时检查

- 每次保存（初稿/续写/改写）服务层已自动复检一次，无需手工重复。
- 需要以**当前规则集**重新出具报告（例如规则库升级后、对历史草稿复核）时，
  调用 `ow_normalize` 只传 `draft_id`：正文不变，落新修订并返回绑定该修订的最新报告。

## 如何读报告（NormReport）

- `severity`：error（P0，阻断导出）／warn（P1，不阻断）／info（P2）。
- 每条问题含 `rule`（规则 ID，可反查来源）、`message`（问题与依据）、
  `location`（块 ID/段落/区间至少其一）、`fixable`（能否自动修复）。
- `summary` 由 issues 聚合（errors/warnings/infos），不手工维护；
  报告绑定 `draft_revision`，旧修订的报告不代表现状。
- 文种未覆盖专属规则时返回 `doc_type_notice`（「该类文种专属规则未覆盖」）：
  报告仍有真实结果，但不是完全合规的证明，向用户如实转述。

## 如何修复

- 一键修复：`ow_normalize` 传 `rule_ids`（取自报告 `fixable: true` 的规则）
  + `expected_revision`（当前修订号，过期会被拒绝）；只应用可自动修复的规则，
  落新修订并复检，应用/未应用明细如实返回。
- 不可自动修复（`fixable: false`）的问题：按 `message` 与 `location` 用
  `ow_rewrite` 定位修改；不要编造规则 ID，不要对不可修复项反复调用修复。
- 导出前置：error 清零方可导出。P0 未清零时导出被结构化拒绝
  （`ow/export-blocked`，含原因码与报告）；向用户说明剩余问题，不要绕过或谎报合规。
