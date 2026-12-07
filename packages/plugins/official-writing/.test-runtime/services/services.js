// src/services/writing-service.ts
import { randomUUID } from "node:crypto";

// ../../contracts/dist/governance.js
var GovernanceContractError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "GovernanceContractError";
  }
};
function required(value, field, code = "governance/invalid-context") {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\u0000-\u001f]/.test(value)) {
    throw new GovernanceContractError(code, `Invalid ${field}.`);
  }
}
function assertResourceOwner(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GovernanceContractError("governance/invalid-owner", "Resource owner must be a record.");
  }
  const owner = value;
  required(owner.organizationId, "organizationId", "governance/invalid-owner");
  required(owner.ownerPrincipalId, "ownerPrincipalId", "governance/invalid-owner");
  if (!["personal", "organization", "project"].includes(owner.scope ?? "")) {
    throw new GovernanceContractError("governance/invalid-owner", "Invalid resource scope.");
  }
  if (owner.scope === "project")
    required(owner.projectId, "projectId", "governance/invalid-owner");
  if (owner.scope !== "project" && owner.projectId !== void 0) {
    throw new GovernanceContractError("governance/invalid-owner", "projectId requires project scope.");
  }
}

// src/domain/doc-type.ts
var OFFICIAL_DOC_TYPES = Object.freeze([
  {
    key: "notice",
    name: "\u901A\u77E5",
    scenario: "\u53D1\u5E03\u3001\u4F20\u8FBE\u8981\u6C42\uFF0C\u6279\u8F6C/\u8F6C\u53D1\u516C\u6587\uFF0C\u4EFB\u514D\u6216\u8058\u7528\u4EBA\u5458\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u901A\u77E5"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u53D7\u6587\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u901A\u77E5\u7F18\u7531", points: ["\u80CC\u666F\u4E0E\u76EE\u7684"] },
      { title: "\u901A\u77E5\u4E8B\u9879", points: ["\u5206\u6761\u5217\u660E\u8981\u6C42\u4E0E\u5B89\u6392"] },
      { title: "\u6267\u884C\u8981\u6C42", points: ["\u843D\u5B9E\u4E0E\u53CD\u9988\u8981\u6C42"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ],
    templateGuide: [
      "\u6807\u9898\u300C\u5173\u4E8E{\u4E8B\u7531}\u7684\u901A\u77E5\u300D\uFF1B\u4E3B\u9001\u9876\u683C\u52A0\u5192\u53F7\uFF08\u5BF9\u4E0B\u7EA7\u7528\u300C\u4F60\u5355\u4F4D\u300D\uFF0C\u6CDB\u53D1\u7528\u300C\u5404\u5730\u7EA7\u4EE5\u4E0A\u5E02\u2026\u2026\u673A\u6784\uFF1A\u300D\uFF09\u3002",
      "\u9996\u6BB5\u5199\u300C\u6839\u636E\u2026\u2026\u7684\u6709\u5173\u8981\u6C42\u300D+ \u76EE\u7684 + \u300C\u6211\u4E2D\u5FC3\u62DF\u4E8E\uFF0F\u5B9A\u4E8E\u2026\u2026\u300D\uFF0C\u7EED\u300C\u73B0\u5C06\u6709\u5173\u4E8B\u9879\u901A\u77E5\u5982\u4E0B\u300D\u3002",
      "\u6B63\u6587\u6309\u300C\u4E00\u3001\u4E8C\u3001\u4E09\u300D\u5206\u5217\u5185\u5BB9/\u65F6\u95F4\u5730\u70B9/\u5BF9\u8C61/\u76F8\u5173\u8981\u6C42\uFF0C\u6761\u4E0B\u7528\uFF08\u4E00\uFF09\uFF08\u4E8C\uFF09\uFF1B",
      "\u8981\u6C42\u4E2D\u5217\u660E\u56DE\u6267\u62A5\u9001\u65F6\u9650\u4E0E\u6E20\u9053\u3001\u8D39\u7528\u8D1F\u62C5\u3001\u5EC9\u6D01\u7EAA\u5F8B\uFF08\u4E2D\u592E\u516B\u9879\u89C4\u5B9A\u7CBE\u795E\uFF09\u3001\u8054\u7CFB\u4EBA\uFF1B\u6709\u540D\u5355/\u56DE\u6267\u65F6\u5217\u300C\u9644\u4EF6\uFF1A\u300D\u3002",
      "\u53F3\u4E0B\u843D\u6B3E\u5355\u4F4D\u4E0E\u65E5\u671F\uFF0C\u65E5\u671F\u4E0B\u62EC\u6CE8\u300C\uFF08\u8054\u7CFB\u4EBA\uFF1AXX\uFF0C\u8054\u7CFB\u7535\u8BDD\uFF1AXXX\uFF09\u300D\u3002"
    ].join("")
  },
  {
    key: "report",
    name: "\u62A5\u544A",
    scenario: "\u5411\u4E0A\u7EA7\u673A\u5173\u6C47\u62A5\u5DE5\u4F5C\u3001\u53CD\u6620\u60C5\u51B5\u3001\u56DE\u590D\u8BE2\u95EE\u65F6\u4F7F\u7528\uFF08\u4E0D\u5F97\u5939\u5E26\u8BF7\u793A\u4E8B\u9879\uFF09\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u62A5\u544A"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u53D7\u6587\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u62A5\u544A\u7F18\u7531", points: ["\u4F9D\u636E\u4E0E\u80CC\u666F"] },
      { title: "\u4E3B\u8981\u60C5\u51B5", points: ["\u5DE5\u4F5C\u8FDB\u5C55\u3001\u505A\u6CD5\u4E0E\u6210\u6548"] },
      { title: "\u95EE\u9898\u4E0E\u4E0B\u4E00\u6B65", points: ["\u5B58\u5728\u95EE\u9898", "\u4E0B\u4E00\u6B65\u5B89\u6392"] },
      { title: "\u7ED3\u8BED", points: ["\u7279\u6B64\u62A5\u544A"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  },
  {
    key: "request",
    name: "\u8BF7\u793A",
    scenario: "\u5411\u4E0A\u7EA7\u673A\u5173\u8BF7\u6C42\u6307\u793A\u3001\u6279\u51C6\u65F6\u4F7F\u7528\uFF08\u4E00\u6587\u4E00\u4E8B\uFF0C\u4E3B\u9001\u673A\u5173\u4EC5\u4E00\u4E2A\uFF09\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u8BF7\u793A"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u4EC5\u4E00\u4E2A\u76F4\u63A5\u4E0A\u7EA7\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u8BF7\u793A\u7F18\u7531", points: ["\u80CC\u666F\u3001\u5FC5\u8981\u6027\u4E0E\u4F9D\u636E"] },
      { title: "\u8BF7\u793A\u4E8B\u9879", points: ["\u8BF7\u6C42\u6279\u51C6\u6216\u6307\u793A\u7684\u5177\u4F53\u5185\u5BB9"] },
      { title: "\u7ED3\u8BED", points: ["\u59A5\u5426\uFF0C\u8BF7\u6279\u793A"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  },
  {
    key: "reply",
    name: "\u6279\u590D",
    scenario: "\u7B54\u590D\u4E0B\u7EA7\u673A\u5173\u8BF7\u793A\u4E8B\u9879\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u6279\u590D"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u8BF7\u793A\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u5F15\u53D9\u6765\u6587", points: ["\u5F15\u8FF0\u8BF7\u793A\u6807\u9898\u4E0E\u6587\u53F7"] },
      { title: "\u6279\u590D\u610F\u89C1", points: ["\u540C\u610F/\u4E0D\u540C\u610F\u7684\u660E\u786E\u610F\u89C1\u53CA\u7406\u7531"] },
      { title: "\u6267\u884C\u8981\u6C42", points: ["\u6267\u884C\u4E0E\u53CD\u9988\u8981\u6C42"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  },
  {
    key: "minutes",
    name: "\u7EAA\u8981",
    scenario: "\u8BB0\u8F7D\u4F1A\u8BAE\u4E3B\u8981\u60C5\u51B5\u548C\u8BAE\u5B9A\u4E8B\u9879\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["{\u4F1A\u8BAE\u540D\u79F0}\u7EAA\u8981"] },
      { title: "\u4F1A\u8BAE\u57FA\u672C\u60C5\u51B5", points: ["\u65F6\u95F4\u3001\u5730\u70B9\u3001\u4E3B\u6301\u4EBA\u3001\u51FA\u5E2D\u4E0E\u5217\u5E2D\u4EBA\u5458"] },
      { title: "\u4F1A\u8BAE\u4E3B\u8981\u60C5\u51B5", points: ["\u8BAE\u9898\u4E0E\u8BA8\u8BBA\u8981\u70B9"] },
      { title: "\u8BAE\u5B9A\u4E8B\u9879", points: ["\u5206\u6761\u5217\u660E\u51B3\u5B9A\u4E0E\u8D23\u4EFB\u5B89\u6392"] },
      { title: "\u5176\u4ED6\u4E8B\u9879", points: ["\u9700\u8981\u8BF4\u660E\u6216\u53E6\u884C\u901A\u77E5\u7684\u5185\u5BB9"] }
    ],
    templateGuide: [
      "\u6807\u9898\u5C45\u4E2D\u300C\u529E\u516C\u4F1A\u8BAE\u7EAA\u8981\u300D\uFF0C\u6807\u9898\u4E0B\u5C45\u4E2D\u6587\u53F7\u300C\u7CA4\u75AB\u63A7\u7EAA\u30142026\u3015X\u53F7\u300D\uFF08\u516D\u89D2\u62EC\u53F7\u3014\u3015\uFF09\uFF1B\u65E0\u4E3B\u9001\u5355\u4F4D\u3002",
      "\u9996\u6BB5\u300CX\u5E74X\u6708X\u65E5\u4E0A\u5348\uFF0CXXX\uFF08\u804C\u52A1\uFF09\u4E3B\u6301\u53EC\u5F00\u529E\u516C\u4F1A\u8BAE\uFF0C\u4E13\u9898\u7814\u7A76\u4E86\u2026\u2026\u76F8\u5173\u4E8B\u9879\uFF0C\u7EAA\u8981\u5982\u4E0B\u300D\u3002",
      "\u6B63\u6587\u4E00\u81F3\u4E24\u6BB5\u6309\u300C\u80CC\u666F\u7ECF\u8FC7\u2192\u5BA1\u8BAE/\u6BD4\u9009\u2192\u51B3\u5B9A\u2192\u7ECF\u8D39\u5217\u652F\u300D\u63A8\u8FDB\uFF0C\u4E0D\u8BBE\u5206\u5C42\u5E8F\u53F7\uFF1B\u51B3\u5B9A\u7528\u300C\u7ECF\u96C6\u4F53\u7814\u7A76\uFF0C\u51B3\u5B9A\u300D\u300C\u4F1A\u8BAE\u5BA1\u8BAE\u901A\u8FC7\u4E86\u2026\u2026\u300D\uFF1B\u7ECF\u8D39\u6CE8\u660E\u300C\u6240\u9700\u7ECF\u8D39\u5728'\u2026\u2026\u9879\u76EE'\u5217\u652F\u300D\u3002",
      "\u654F\u611F\u6570\u636E\uFF08\u5BB6\u6570\u3001\u5F97\u5206\u3001\u91D1\u989D\uFF09\u4EE5 X\uFF0FXX \u5360\u4F4D\uFF1B\u6587\u672B\u300C\u53C2\u4F1A\u4EBA\u5458\uFF1A\u300D\u9010\u540D\u5217\u51FA\uFF08\u4E24\u5B57\u59D3\u540D\u4E2D\u7A7A\u4E00\u683C\uFF09\uFF1B\u53F3\u4E0B\u843D\u6B3E\u5355\u4F4D\uFF08\u53EF\u4E24\u884C\uFF09\u4E0E\u65E5\u671F\u3002"
    ].join("")
  },
  {
    key: "briefing",
    name: "\u7B80\u62A5",
    scenario: "\u673A\u5173\u5185\u90E8\u53CD\u6620\u60C5\u51B5\u3001\u4EA4\u6D41\u4FE1\u606F\u7684\u7B80\u77ED\u520A\u7269\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u62A5\u5934", points: ["\u7B80\u62A5\u540D\u79F0\u4E0E\u671F\u53F7", "\u7F16\u53D1\u5355\u4F4D\u4E0E\u7F16\u53D1\u65E5\u671F"] },
      { title: "\u5BFC\u8BED", points: ["\u4E00\u53E5\u8BDD\u6982\u62EC\u672C\u671F\u6838\u5FC3\u5185\u5BB9"] },
      { title: "\u6B63\u6587", points: ["\u60C5\u51B5\u3001\u505A\u6CD5\u4E0E\u6570\u636E"] },
      { title: "\u62A5\u5C3E", points: ["\u62A5\u9001\u4E0E\u6284\u9001\u8303\u56F4"] }
    ]
  },
  {
    key: "summary",
    name: "\u603B\u7ED3",
    scenario: "\u5BF9\u4E00\u5B9A\u65F6\u671F\u6216\u4E13\u9879\u5DE5\u4F5C\u8FDB\u884C\u56DE\u987E\u3001\u68B3\u7406\u6210\u6548\u4E0E\u4E0D\u8DB3\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u603B\u7ED3\uFF08\u6216\u300C{\u4E8B\u7531}\u5DE5\u4F5C\u603B\u7ED3\u300D\uFF09"] },
      { title: "\u5DE5\u4F5C\u56DE\u987E", points: ["\u80CC\u666F\u3001\u4EFB\u52A1\u4E0E\u603B\u4F53\u60C5\u51B5"] },
      { title: "\u4E3B\u8981\u505A\u6CD5\u4E0E\u6210\u6548", points: ["\u5206\u6761\u5217\u660E\u505A\u6CD5\u3001\u4E3E\u63AA\u4E0E\u91CF\u5316\u6210\u6548"] },
      { title: "\u5B58\u5728\u95EE\u9898", points: ["\u5BA2\u89C2\u5206\u6790\u77ED\u677F\u4E0E\u4E0D\u8DB3"] },
      { title: "\u4E0B\u4E00\u6B65\u6253\u7B97", points: ["\u6539\u8FDB\u65B9\u5411\u4E0E\u5DE5\u4F5C\u5B89\u6392"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ],
    templateGuide: [
      "\u5E74\u5EA6\u5408\u5199\u6807\u9898\u300CXXXX\u5E74\u2026\u2026\u5DE5\u4F5C\u603B\u7ED3\u548C\uFF08\u66A8\uFF09XXXX\u5E74\u5DE5\u4F5C\u8BA1\u5212\u300D\uFF1B\u65E0\u4E3B\u9001\uFF1B\u6570\u636E\u5168\u7BC7\u4EE5 XX\uFF0FX \u5360\u4F4D\u3002",
      "\u5BFC\u8BED\u6BB5\u300CXXXX\u5E74\uFF0C\u5728\u5385\u515A\u7EC4\u7684\u575A\u5F3A\u9886\u5BFC\u4E0B\uFF0C\u6DF1\u5165\u8D2F\u5F7B\u2026\u2026\u7CBE\u795E\uFF0C\u5168\u9762\u843D\u5B9E\u7701\u59D4'1310'\u5177\u4F53\u90E8\u7F72\u2026\u2026\u6709\u529B\u4FC3\u8FDB\u2026\u2026\u9AD8\u8D28\u91CF\u53D1\u5C55\u300D\u3002",
      "\u4E00\u3001\u672C\u5E74\u5EA6\u5DE5\u4F5C\u6309\uFF08\u4E00\uFF09\uFF08\u4E8C\uFF09\u5206\u6761\uFF0C\u6BCF\u6761\u5BF9\u4ED7\u5BFC\u8BED\u53E5\uFF08\u5982\u300C\u4EE5'\u9632'\u4E3A\u57FA\u300D\u300C\u5E94\u514D\u5C3D\u514D\u3001\u4E0D\u7559\u7A7A\u6863\u300D\uFF09+ \u91CF\u5316\u6210\u6548\uFF0C\u6761\u5185\u53EF\u7528\u300C\u4E00\u662F\u4E8C\u662F\u300D\uFF1B\u4E8C\u3001\u5B58\u5728\u7684\u95EE\u9898\uFF1B\u4E09\u3001\u4E0B\u5E74\u8BA1\u5212\u5148\u6307\u5BFC\u601D\u60F3\u5BFC\u8BED\u518D\u5206\u4EFB\u52A1\u3002",
      "\u6708\u5EA6\u53D8\u4F53\u6807\u9898\u300C\u2026\u2026X\u6708\u4EFD\u5DE5\u4F5C\u5B8C\u6210\u60C5\u51B5\u53CAX\u6708\u4EFD\u5DE5\u4F5C\u5B89\u6392\u300D\uFF1A\u4E00\u3001\u5B8C\u6210\u60C5\u51B5\u6309\uFF08\u4E00\uFF09\uFF08\u4E8C\uFF09\u9010\u6761\u52A8\u5BBE\u6807\u9898+\u91CF\u5316\u7ED3\u679C\uFF1B\u4E8C\u3001\u5B89\u6392\u6309\u4E3B\u9898\u5206\u5757\u3001\u5757\u4E0B 1.2.3.\uFF1B\u591A\u7528\u300C\u624E\u5B9E\u5F00\u5C55\u300D\u300C\u7A33\u6B65\u63A8\u8FDB\u300D\u300C\u6293\u5B9E\u300D\uFF0C\u7BC7\u5E45\u7CBE\u77ED\u3002",
      "\u7528\u89C4\u8303\u653F\u5E9C\u8BED\u4F53\uFF1A\u7B2C\u4E00\u4EBA\u79F0\u300C\u6211\u4E2D\u5FC3\uFF0F\u5168\u7701\u300D\uFF0C\u603B\u7ED3\u8FC7\u53BB\u65F6\u3001\u8BA1\u5212\u5C06\u6765\u65F6\u3002"
    ].join("")
  },
  {
    key: "letter",
    name: "\u51FD",
    scenario: "\u4E0D\u76F8\u96B6\u5C5E\u673A\u5173\u4E4B\u95F4\u5546\u6D3D\u5DE5\u4F5C\u3001\u8BE2\u95EE\u548C\u7B54\u590D\u95EE\u9898\u3001\u8BF7\u6C42\u6279\u51C6\u65F6\u4F7F\u7528\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u51FD\uFF08\u53D1\u6587\u673A\u5173 + \u4E8B\u7531 + \u6587\u79CD\uFF09"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u53D7\u6587\u673A\u5173\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u53D1\u51FD\u7F18\u7531", points: ["\u80CC\u666F\u3001\u76EE\u7684\u4E0E\u4F9D\u636E"] },
      { title: "\u5546\u6D3D\u4E8B\u9879", points: ["\u5206\u6761\u5217\u660E\u5546\u6D3D\u3001\u8BE2\u95EE\u6216\u8BF7\u6C42\u7684\u5177\u4F53\u5185\u5BB9"] },
      { title: "\u7ED3\u8BED", points: ["\u5982\u300C\u7279\u6B64\u51FD\u8FBE\u300D\u300C\u76FC\u590D\u300D\u300C\u76FC\u4E88\u51FD\u590D\u300D"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ],
    templateGuide: [
      "\u6807\u9898\u300C\u5173\u4E8E\u2026\u2026\u7684\u51FD\u300D\u300C\u8BE2\u4EF7\u51FD\u300D\u300C\u9080\u8BF7\u51FD\u300D\u300C\u611F\u8C22\u4FE1\u300D\uFF1B\u4E3B\u9001\u9876\u683C\u52A0\u5192\u53F7\uFF08\u5177\u4F53\u5355\u4F4D\u5168\u79F0\uFF0C\u6CDB\u53D1\u7528\u300C\u5404\u6709\u5173\u5355\u4F4D\uFF1A\u300D\uFF09\uFF1B\u4E0D\u76F8\u96B6\u5C5E\u5355\u4F4D\u95F4\u5546\u6D3D\u8BED\u6C14\uFF0C\u79F0\u300C\u4F60\u5E02\uFF0F\u4F60\u5355\u4F4D\uFF0F\u8D35\u5355\u4F4D\uFF08\u4F01\u4E1A\uFF09\u300D\u3002",
      "\u5546\u6D3D\u51FD\u9996\u53E5\u300C\u4E3A\u2026\u2026\uFF0C\u6211\u4E2D\u5FC3\uFF08\u62DF\u4E8E\uFF0F\u5C06\u7EC4\u7EC7\uFF09\u2026\u2026\u4E8EX\u6708X\u65E5\u8D74\u4F60\u5E02\u5F00\u5C55\u2026\u2026\u300D\uFF0C\u7ED3\u5C3E\u300C\u8BF7\u534F\u52A9\u505A\u597D\u76F8\u5173\u5DE5\u4F5C\u300D\u6216\u300C\u8BF7\u4E88\u652F\u6301\u4E3A\u76FC\u3002\u300D\uFF1B\u8BE2\u4EF7\u51FD\u53D8\u4F53\uFF1A\u5148\u5199\u8D39\u7528\u4E0A\u9650\uFF08\u300C\u603B\u8D39\u7528\u4E0D\u9AD8\u4E8EXX\u4E07\u5143\u300D\uFF09\uFF0C\u7EED\u300C\u5177\u4F53\u8981\u6C42\u5982\u4E0B\u300D\u5206\u6761\uFF0C\u518D\u300C\u6839\u636E\u6709\u5173\u89C4\u5B9A\uFF0C\u91C7\u53D6\u8BE2\u4EF7\u65B9\u5F0F\u9009\u5B9A\u627F\u63A5\u5355\u4F4D\u3002\u73B0\u9080\u8BF7\u5404\u6709\u5173\u5355\u4F4D\u8FDB\u884C\u62A5\u4EF7\u300D+ \u62A5\u4EF7\u6750\u6599\u3001\u622A\u6B62\u65E5\u671F\u3001\u5BC4\u4EF6\u5730\u5740\u3002",
      "\u9080\u8BF7\u51FD\u5355\u6BB5\u6210\u6587\uFF1A\u300C\u4E3A\u2026\u2026\uFF0C\u6211\u4E2D\u5FC3\u5B9A\u4E8EX\u6708X-X\u65E5\u5728X\u5730\u4E3E\u529E\u2026\u2026\uFF0C\u73B0\u8BDA\u9080\u4F60\u516C\u53F8XXX\u4F5C\u4E3A\u2026\u2026\u300D\uFF0C\u7ED3\u5C3E\u300C\u8BF7\u4E88\u652F\u6301\u4E3A\u76FC\u3002\u300D\uFF1B\u611F\u8C22\u4FE1\u4E24\u6BB5\u5F0F\uFF1A\u9996\u6BB5\u53D9\u8FF0\u65F6\u95F4\u4E8B\u4EF6\u5E76\u9882\u626C\u5BF9\u65B9\u652F\u6301\uFF0C\u6B21\u6BB5\u300C\u5728\u6B64\uFF0C\u6211\u4E2D\u5FC3\u5411\u8D35\u5355\u4F4D\u5168\u4F53\u5DE5\u4F5C\u4EBA\u5458\u81F4\u4EE5\u8877\u5FC3\u7684\u611F\u8C22\u548C\u5D07\u9AD8\u7684\u656C\u610F\uFF01\u300D+ \u795D\u613F\u4E0E\u534F\u4F5C\u5C55\u671B\uFF08\u591A\u7528\u56DB\u5B57\u683C\u4E0E\u611F\u53F9\u53F7\uFF09\u3002",
      "\u53F3\u4E0B\u843D\u6B3E\u5355\u4F4D\uFF08\u53EF\u4E24\u884C\uFF09\u4E0E\u65E5\u671F\uFF0C\u65E5\u671F\u4E0B\u62EC\u6CE8\u300C\uFF08\u8054\u7CFB\u4EBA\uFF1AXX\uFF0C\u8054\u7CFB\u7535\u8BDD\uFF1AXXX\uFF09\u300D\uFF0C\u5FC5\u8981\u65F6\u5217\u300C\u6284\u9001\uFF1A\u300D\u3002"
    ].join("")
  },
  {
    key: "response",
    name: "\u56DE\u590D",
    scenario: "\u7B54\u590D\u6765\u51FD\u3001\u8BE2\u95EE\u6216\u610F\u89C1\u5EFA\u8BAE\u65F6\u4F7F\u7528\uFF08\u533A\u522B\u4E8E\u7B54\u590D\u8BF7\u793A\u7684\u300C\u6279\u590D\u300D\uFF09\u3002",
    skeleton: [
      { title: "\u6807\u9898", points: ["\u5173\u4E8E{\u4E8B\u7531}\u7684\u56DE\u590D"] },
      { title: "\u4E3B\u9001\u673A\u5173", points: ["\u6765\u6587\u673A\u5173\u6216\u63D0\u95EE\u65B9\uFF0C\u9876\u683C\u52A0\u5168\u89D2\u5192\u53F7"] },
      { title: "\u5F15\u53D9\u6765\u6587", points: ["\u5F15\u8FF0\u6765\u6587\u6807\u9898\u3001\u6587\u53F7\u6216\u95EE\u9898"] },
      { title: "\u7B54\u590D\u610F\u89C1", points: ["\u5206\u6761\u5217\u660E\u7B54\u590D\u5185\u5BB9\u4E0E\u4F9D\u636E"] },
      { title: "\u7ED3\u8BED", points: ["\u5982\u300C\u7279\u6B64\u56DE\u590D\u300D"] },
      { title: "\u843D\u6B3E", points: ["\u53D1\u6587\u673A\u5173\u7F72\u540D", "\u6210\u6587\u65E5\u671F\uFF08YYYY\u5E74M\u6708D\u65E5\uFF09"] }
    ]
  }
]);
var OFFICIAL_DOC_TYPE_KEYS = Object.freeze(
  OFFICIAL_DOC_TYPES.map((t) => t.key)
);
var REGISTRY_BY_KEY = new Map(
  OFFICIAL_DOC_TYPES.map((t) => [t.key, t])
);
var REFERENCE_ALIASES = /* @__PURE__ */ new Map([
  ["\u901A\u77E5", "notice"],
  ["\u62A5\u544A", "report"],
  ["\u8BF7\u793A", "request"],
  ["\u6279\u590D", "reply"],
  ["\u7EAA\u8981", "minutes"],
  ["\u7B80\u62A5", "briefing"],
  ["\u603B\u7ED3", "summary"],
  ["\u51FD", "letter"],
  ["\u56DE\u590D", "response"]
]);
var SUPPORTED_KEYS_HINT = `${OFFICIAL_DOC_TYPE_KEYS.join("\u3001")}\uFF08\u952E\uFF09\u4E0E\u5BF9\u5E94\u4E2D\u6587\u540D`;
function unmappedMessage(input) {
  return `\u8BE5\u6587\u79CD\u672A\u767B\u8BB0\uFF1A${input}\u3002\u5F53\u524D\u652F\u6301\uFF1A${SUPPORTED_KEYS_HINT}\u3002\u65B0\u589E\u6587\u79CD\u987B\u5148\u5728 official-writing \u7684 src/domain/doc-type.ts \u767B\u8BB0\u8868\u767B\u8BB0\u5E76\u66F4\u65B0\u6587\u6863\u3002`;
}
function resolveDocType(input) {
  const key = input.trim();
  if (key !== "") {
    const byKey = REGISTRY_BY_KEY.get(key);
    if (byKey !== void 0) return { status: "registered", spec: byKey, via: "key", input };
    const alias = REFERENCE_ALIASES.get(key);
    if (alias !== void 0) {
      const spec = REGISTRY_BY_KEY.get(alias);
      if (spec !== void 0) return { status: "registered", spec, via: "alias", input };
    }
  }
  return { status: "unmapped", input, message: unmappedMessage(input.trim() === "" ? "(\u7A7A)" : input) };
}

// src/domain/subject.ts
var SUBJECT_MAX_LENGTH = 120;
function validateSubject(input) {
  if (typeof input !== "string") {
    return { ok: false, code: "ow/subject-empty", message: "\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002" };
  }
  const subject = input.trim();
  if (subject === "") {
    return { ok: false, code: "ow/subject-empty", message: "\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002" };
  }
  if (subject.length <= SUBJECT_MAX_LENGTH) {
    return { ok: true, subject };
  }
  const length = [...subject].length;
  if (length > SUBJECT_MAX_LENGTH) {
    return {
      ok: false,
      code: "ow/subject-too-long",
      message: `\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\u8FC7\u957F\uFF1A${length} \u5B57\uFF0C\u4E0A\u9650 ${SUBJECT_MAX_LENGTH} \u5B57\u3002`
    };
  }
  return { ok: true, subject };
}

// src/layout/gb9704.ts
var DEFAULT_GB9704_PARAMS = {
  // GB/T 9704-2012 §5.1：公文用纸采用 A4（210mm × 297mm）。
  paper: { widthMm: 210, heightMm: 297 },
  // §5.2.1：天头（上白边）37mm、订口（左白边）28mm；版心 156×225 反推下白边 35mm、右白边 26mm。
  marginMm: { top: 37, right: 26, bottom: 35, left: 28 },
  // §5.2.1：版心 156mm × 225mm。
  textAreaMm: { widthMm: 156, heightMm: 225 },
  // §5.2.3：一般每面排 22 行，每行排 28 个字，撑满版心。
  linesPerPage: 22,
  charsPerLine: 28,
  // §5.2.2：正文用 3 号仿宋体字；§5.2.4：字色为黑色（由渲染方保证，参数只管字体字号）。
  bodyFont: { eastAsia: "\u4EFF\u5B8B_GB2312", latin: "Times New Roman", sizePt: 16 },
  // §7.3.1：标题用 2 号小标宋体字（方案按惯例取方正小标宋简体 22pt，居中）。
  titleFont: { eastAsia: "\u65B9\u6B63\u5C0F\u6807\u5B8B\u7B80\u4F53", latin: "Times New Roman", sizePt: 22 },
  // §5.2.2 / 公文排版惯例：一级标题 3 号黑体、二级 3 号楷体_GB2312、三/四级 3 号仿宋
  // （标准未要求加粗；加粗会把「1.……」类编号正文整句加粗，故 bold 为 false）。
  headingFonts: {
    level1: { eastAsia: "\u9ED1\u4F53", latin: "Times New Roman", sizePt: 16 },
    level2: { eastAsia: "\u6977\u4F53_GB2312", latin: "Times New Roman", sizePt: 16 },
    level3: { eastAsia: "\u4EFF\u5B8B_GB2312", latin: "Times New Roman", sizePt: 16, bold: false }
  },
  // §5.2.3 推导：225mm ÷ 22 行 ≈ 10.23mm/行 ≈ 固定值 29pt（方案 §4.2；33pt 使 22 行溢出版心，不采纳）。
  lineSpacingPt: 29,
  // §5.2.3：每段首行缩进 2 字。
  firstLineIndentChars: 2,
  // §7.5：页码用 4 号半角宋体阿拉伯数字，置于版心下边缘之下；一字线上距版心下边缘 7mm；
  // 数字左右各放一条一字线；单页码居右空一字，双页码居左空一字。
  pageNumber: {
    format: "decimal",
    fontEastAsia: "\u5B8B\u4F53",
    sizePt: 14,
    alignment: "outside",
    decorator: "\u4E00\u5B57\u7EBF",
    distanceFromBodyMm: 7,
    edgeBlankChars: 1
  }
};
function resolveGb9704Params(overrides) {
  const o = overrides;
  if (!o) return DEFAULT_GB9704_PARAMS;
  return {
    paper: { ...DEFAULT_GB9704_PARAMS.paper, ...o.paper },
    marginMm: { ...DEFAULT_GB9704_PARAMS.marginMm, ...o.marginMm },
    textAreaMm: { ...DEFAULT_GB9704_PARAMS.textAreaMm, ...o.textAreaMm },
    linesPerPage: o.linesPerPage ?? DEFAULT_GB9704_PARAMS.linesPerPage,
    charsPerLine: o.charsPerLine ?? DEFAULT_GB9704_PARAMS.charsPerLine,
    bodyFont: { ...DEFAULT_GB9704_PARAMS.bodyFont, ...o.bodyFont },
    titleFont: { ...DEFAULT_GB9704_PARAMS.titleFont, ...o.titleFont },
    headingFonts: {
      level1: { ...DEFAULT_GB9704_PARAMS.headingFonts.level1, ...o.headingFonts?.level1 },
      level2: { ...DEFAULT_GB9704_PARAMS.headingFonts.level2, ...o.headingFonts?.level2 },
      level3: { ...DEFAULT_GB9704_PARAMS.headingFonts.level3, ...o.headingFonts?.level3 }
    },
    lineSpacingPt: o.lineSpacingPt ?? DEFAULT_GB9704_PARAMS.lineSpacingPt,
    firstLineIndentChars: o.firstLineIndentChars ?? DEFAULT_GB9704_PARAMS.firstLineIndentChars,
    pageNumber: { ...DEFAULT_GB9704_PARAMS.pageNumber, ...o.pageNumber }
  };
}

// src/layout/units.ts
var ptToMm = (pt) => pt * 25.4 / 72;

// src/layout/validate.ts
var TEXT_AREA_TOLERANCE_MM = 1;
var LINE_COVERAGE_TOLERANCE_MM = 2;
var PAPER_EPS_MM = 1e-6;
var finite = (...nums) => nums.every((n) => Number.isFinite(n));
var fmt = (mm) => Number.isFinite(mm) ? String(Math.round(mm * 10) / 10) : String(mm);
function validateGb9704(params) {
  const violations = [];
  const { widthMm, heightMm } = params.paper;
  if (!finite(widthMm, heightMm) || Math.abs(widthMm - DEFAULT_GB9704_PARAMS.paper.widthMm) > PAPER_EPS_MM || Math.abs(heightMm - DEFAULT_GB9704_PARAMS.paper.heightMm) > PAPER_EPS_MM) {
    violations.push({
      rule: "paper-a4",
      message: `\u7EB8\u5F20\u5FC5\u987B\u4E3A A4\uFF08210mm \xD7 297mm\uFF0CGB/T 9704-2012 \xA75.1\uFF09\uFF0C\u58F0\u660E\u4E3A ${fmt(widthMm)}mm \xD7 ${fmt(heightMm)}mm`
    });
  }
  const derivedWidthMm = params.paper.widthMm - params.marginMm.left - params.marginMm.right;
  if (!finite(derivedWidthMm, params.textAreaMm.widthMm) || Math.abs(derivedWidthMm - params.textAreaMm.widthMm) > TEXT_AREA_TOLERANCE_MM) {
    violations.push({
      rule: "text-area-width",
      message: `\u7248\u5FC3\u5BBD\u53CD\u7B97\u4E0D\u7B26\uFF1A\u7EB8\u5BBD ${fmt(params.paper.widthMm)}mm \u2212 \u5DE6 ${fmt(params.marginMm.left)}mm \u2212 \u53F3 ${fmt(
        params.marginMm.right
      )}mm = ${fmt(derivedWidthMm)}mm\uFF0C\u4E0E\u58F0\u660E\u7248\u5FC3\u5BBD ${fmt(params.textAreaMm.widthMm)}mm \u76F8\u5DEE ${fmt(
        Math.abs(derivedWidthMm - params.textAreaMm.widthMm)
      )}mm\uFF08\u5BB9\u5DEE \xB1${TEXT_AREA_TOLERANCE_MM}mm\uFF09`
    });
  }
  const derivedHeightMm = params.paper.heightMm - params.marginMm.top - params.marginMm.bottom;
  if (!finite(derivedHeightMm, params.textAreaMm.heightMm) || Math.abs(derivedHeightMm - params.textAreaMm.heightMm) > TEXT_AREA_TOLERANCE_MM) {
    violations.push({
      rule: "text-area-height",
      message: `\u7248\u5FC3\u9AD8\u53CD\u7B97\u4E0D\u7B26\uFF1A\u7EB8\u9AD8 ${fmt(params.paper.heightMm)}mm \u2212 \u4E0A ${fmt(params.marginMm.top)}mm \u2212 \u4E0B ${fmt(
        params.marginMm.bottom
      )}mm = ${fmt(derivedHeightMm)}mm\uFF0C\u4E0E\u58F0\u660E\u7248\u5FC3\u9AD8 ${fmt(params.textAreaMm.heightMm)}mm \u76F8\u5DEE ${fmt(
        Math.abs(derivedHeightMm - params.textAreaMm.heightMm)
      )}mm\uFF08\u5BB9\u5DEE \xB1${TEXT_AREA_TOLERANCE_MM}mm\uFF09`
    });
  }
  const coveredHeightMm = ptToMm(params.linesPerPage * params.lineSpacingPt);
  if (!finite(coveredHeightMm, params.textAreaMm.heightMm) || Math.abs(coveredHeightMm - params.textAreaMm.heightMm) > LINE_COVERAGE_TOLERANCE_MM) {
    violations.push({
      rule: "line-count-coverage",
      message: `\u884C\u6570 \xD7 \u884C\u8DDD\u672A\u8986\u76D6\u7248\u5FC3\u9AD8\uFF1A${fmt(params.linesPerPage)} \u884C \xD7 ${fmt(params.lineSpacingPt)}pt = ${fmt(
        coveredHeightMm
      )}mm\uFF0C\u4E0E\u7248\u5FC3\u9AD8 ${fmt(params.textAreaMm.heightMm)}mm \u76F8\u5DEE ${fmt(
        Math.abs(coveredHeightMm - params.textAreaMm.heightMm)
      )}mm\uFF08\u5BB9\u5DEE \xB1${LINE_COVERAGE_TOLERANCE_MM}mm\uFF09`
    });
  }
  return violations;
}

// src/layout/toOfficeLayout.ts
function toOfficeLayout(params) {
  return {
    paper: { widthMm: params.paper.widthMm, heightMm: params.paper.heightMm },
    marginMm: {
      top: params.marginMm.top,
      right: params.marginMm.right,
      bottom: params.marginMm.bottom,
      left: params.marginMm.left
    },
    lineSpacingPt: params.lineSpacingPt,
    firstLineIndentChars: params.firstLineIndentChars,
    defaultFont: {
      eastAsia: params.bodyFont.eastAsia,
      latin: params.bodyFont.latin,
      sizePt: params.bodyFont.sizePt
    },
    pageNumber: {
      format: params.pageNumber.format,
      fontEastAsia: params.pageNumber.fontEastAsia,
      sizePt: params.pageNumber.sizePt,
      alignment: params.pageNumber.alignment,
      decorator: params.pageNumber.decorator,
      distanceFromBodyMm: params.pageNumber.distanceFromBodyMm
    }
  };
}

// src/layout/index.ts
function checkLayout(overrides) {
  const params = resolveGb9704Params(overrides);
  const violations = validateGb9704(params);
  return { ok: violations.length === 0, params: toOfficeLayout(params), violations };
}

// src/services/writing-service.ts
var WritingSessionError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "WritingSessionError";
  }
};
function createWritingSession(input) {
  const resolved = resolveDocType(input.docType);
  if (resolved.status === "unmapped") {
    throw new WritingSessionError("ow/doc-type-unknown", resolved.message);
  }
  const subject = validateSubject(input.subject);
  if (!subject.ok) throw new WritingSessionError(subject.code, subject.message);
  try {
    assertResourceOwner(input.owner);
  } catch (error) {
    const message = error instanceof GovernanceContractError ? `${error.code}: ${error.message}` : String(error);
    throw new WritingSessionError("ow/owner-invalid", `\u6240\u6709\u6743\u8BB0\u5F55\u4E0D\u5408\u6CD5\uFF08${message}\uFF09\u3002`);
  }
  const now = input.now ?? (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: input.id ?? `ow-session-${randomUUID()}`,
    docType: resolved.spec.key,
    subject: subject.subject,
    // 浅拷贝所有权：契约 readonly 仅编译期，防调用方后续原地修改污染已构造会话。
    owner: { ...input.owner },
    createdAt: now,
    updatedAt: now
  };
}
function sessionLayoutCheck(overrides) {
  return checkLayout(overrides);
}
export {
  WritingSessionError,
  createWritingSession,
  sessionLayoutCheck
};
