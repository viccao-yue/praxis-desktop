// src/tools/ow-tools.ts
import { defineTool } from "@deepseek-ai/dsh-tools";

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
var SUPPORTED_KEYS_HINT = `${OFFICIAL_DOC_TYPE_KEYS.join("\u3001")}\uFF08\u952E\uFF09\u4E0E\u5BF9\u5E94\u4E2D\u6587\u540D`;
function getDocTypeSpec(key) {
  return REGISTRY_BY_KEY.get(key);
}

// src/domain/errors.ts
var OfficialWritingError = class extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "OfficialWritingError";
  }
};

// src/tools/ow-tools.ts
var OW_TOOL_NAMES = Object.freeze([
  "ow_outline",
  "ow_draft",
  "ow_continue",
  "ow_rewrite",
  "ow_normalize",
  "ow_cite",
  "ow_export"
]);
var REWRITE_SCOPES = ["sentence", "paragraph", "section"];
var outlineValue = (outline) => ({
  outline_id: outline.id,
  session_id: outline.sessionId,
  revision: outline.revision,
  sections: outline.sections.map((section) => ({ title: section.title, points: [...section.points] }))
});
var draftValue = (draft) => {
  const report = draft.normReport;
  return {
    draft_id: draft.id,
    session_id: draft.sessionId,
    number: draft.number,
    revision: draft.revision,
    content: draft.content,
    citation_count: draft.citations.length,
    ...report === void 0 ? {} : {
      norm_report: {
        draft_revision: report.draftRevision,
        errors: report.summary.errors,
        warnings: report.summary.warnings,
        infos: report.summary.infos,
        issues: report.issues.map((issue) => ({
          rule: issue.rule,
          severity: issue.severity,
          message: issue.message,
          ...issue.location?.blockId ? { block_id: issue.location.blockId } : {},
          fixable: issue.fixable
        }))
      }
    }
  };
};
var blockValue = (block) => ({
  id: block.id,
  kind: block.kind,
  ...block.level === void 0 ? {} : { level: block.level },
  text: block.text,
  ...block.paragraph === void 0 ? {} : { paragraph: block.paragraph }
});
var SECTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", required: true },
    points: { type: "array", required: true, items: { type: "string" } }
  }
};
var OUTLINE_VALUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    outline_id: { type: "string", required: true },
    session_id: { type: "string", required: true },
    revision: { type: "integer", required: true },
    sections: { type: "array", required: true, items: SECTION_SCHEMA }
  }
};
var DRAFT_VALUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    draft_id: { type: "string", required: true },
    session_id: { type: "string", required: true },
    number: { type: "integer", required: true },
    revision: { type: "integer", required: true },
    content: { type: "string", required: true },
    citation_count: { type: "integer", required: true },
    norm_report: {
      type: "object",
      additionalProperties: false,
      properties: {
        draft_revision: { type: "integer", required: true },
        errors: { type: "integer", required: true },
        warnings: { type: "integer", required: true },
        infos: { type: "integer", required: true },
        issues: {
          type: "array",
          required: true,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              rule: { type: "string", required: true },
              severity: { type: "string", required: true },
              message: { type: "string", required: true },
              block_id: { type: "string" },
              fixable: { type: "boolean", required: true }
            }
          }
        }
      }
    }
  }
};
var OUTLINE_DOC_TYPE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", required: true },
    name: { type: "string", required: true },
    scenario: { type: "string", required: true }
  }
};
var GUIDE_BLOCK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", required: true },
    kind: { type: "string", required: true },
    level: { type: "integer" },
    text: { type: "string", required: true },
    paragraph: { type: "integer" }
  }
};
var text = (body) => [{ type: "text", text: body }];
var joinLines = (...lines) => lines.filter((line) => typeof line === "string" && line !== "").join("\n");
var describeBlocks = (blocks) => blocks.map(
  (block) => `${block.id} [${block.kind}${block.level === void 0 ? "" : `@${block.level}`}] ${block.text}`
);
var presentValue = (title, render) => (_args, result) => {
  if (result.isError || result.meta === void 0) return void 0;
  const value = result.meta;
  return { card: "generic", title, content: text(render(value)) };
};
var renderOutlineGuide = (value) => {
  const skeleton = value.skeleton ?? [];
  const docType = value.doc_type;
  return joinLines(
    `\u63D0\u7EB2\u751F\u6210\u6307\u5F15\uFF08\u4F1A\u8BDD ${String(value.session_id)}\uFF0C\u6587\u79CD\uFF1A${docType?.name ?? "\u672A\u77E5"}\uFF09\u3002`,
    "\u9ED8\u8BA4\u9AA8\u67B6\uFF08\u6587\u79CD\u767B\u8BB0\u8868\u6765\u6E90\uFF0C\u53EF\u6309\u4E3B\u9898\u8C03\u6574\uFF0C\u4F46\u9700\u4FDD\u7559\u5FC5\u8981\u73AF\u8282\uFF09\uFF1A",
    ...skeleton.map((section, index) => `${index + 1}. ${section.title} \u2014 ${section.points.join("\uFF1B")}`),
    value.hints === void 0 ? "\u65E0\u7528\u6237\u8865\u5145\u63D0\u793A\u3002" : `\u7528\u6237\u8865\u5145\u63D0\u793A\uFF1A${String(value.hints)}`,
    "\u4E0B\u4E00\u6B65\uFF1A\u6309\u9AA8\u67B6\u8D77\u8349\u63D0\u7EB2\uFF0C\u518D\u6B21\u8C03\u7528 ow_outline \u5E76\u4F20\u5165 sections\uFF08\u6BCF\u8282 { title, points }\uFF09\u4FDD\u5B58\u3002"
  );
};
var renderOutlineSaved = (value) => {
  const outline = value.outline;
  return `\u5DF2\u4FDD\u5B58\u63D0\u7EB2 ${outline.outline_id}\uFF08revision ${outline.revision}\uFF0C\u5171 ${outline.sections.length} \u8282\uFF09\u3002\u4E0B\u4E00\u6B65\uFF1A\u8C03\u7528 ow_draft\uFF08\u4F20 session_id \u4E0E outline_id\uFF09\u5148\u53D6\u5F97\u521D\u7A3F\u5757\u89C4\u8303\uFF0C\u518D\u63D0\u4EA4\u7ED3\u6784\u5316\u5757\u3002`;
};
var renderDraftGuide = (value) => {
  const outline = value.outline;
  const kinds = value.block_kinds ?? [];
  return joinLines(
    `\u521D\u7A3F\u751F\u6210\u6307\u5F15\uFF08\u63D0\u7EB2 ${outline.outline_id}\uFF09\u3002\u6309\u63D0\u7EB2\u5C55\u5F00\u4E3A\u7ED3\u6784\u5316\u5757\uFF0C\u89C4\u8303\u5982\u4E0B\uFF1A`,
    ...kinds.map((entry) => `- ${entry.kind}\uFF1A${entry.usage}`),
    "\u5168\u6587\u6309\u300C\u6807\u9898 \u2192 \u79F0\u8C13 \u2192 \u6B63\u6587\uFF08\u6807\u9898\u5C42\u7EA7 + \u6BB5\u843D\uFF09\u2192 \u843D\u6B3E\uFF08\u7F72\u540D + \u6210\u6587\u65E5\u671F\uFF09\u2192 \u9644\u4EF6\u300D\u6392\u5E8F\uFF1B",
    "\u8D44\u6599\u51FA\u5904\uFF1Acitations \u4F20\u5165\u5BF9\u5E94\u6765\u6E90\uFF08N \u4E0E\u6570\u7EC4\u5E8F\u53F7\u4E00\u81F4\uFF09\uFF0C\u4F5C\u4E3A\u6750\u6599\u5F15\u7528\u5143\u6570\u636E\u4FDD\u5B58\uFF1B\u6B63\u6587\u4E2D\u4E0D\u5199\u300C\u3010\u5F15\u75281\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002",
    "\u4E0B\u4E00\u6B65\uFF1A\u751F\u6210\u5168\u90E8\u5757\u540E\uFF0C\u518D\u6B21\u8C03\u7528 ow_draft \u5E76\u4F20\u5165 blocks\uFF08\u53EF\u5E26 citations\uFF09\u4FDD\u5B58\u521D\u7A3F\u3002"
  );
};
var renderDraftSaved = (value) => {
  const draft = value.draft;
  const summary = draft.norm_report ? `\u89C4\u8303\u590D\u68C0\uFF1A\u9519\u8BEF ${draft.norm_report.errors}\u3001\u8B66\u544A ${draft.norm_report.warnings}\u3001\u63D0\u793A ${draft.norm_report.infos}\u3002` : "";
  return joinLines(
    `\u5DF2\u4FDD\u5B58\u521D\u7A3F ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\u3002${summary}`,
    "\u4E0B\u4E00\u6B65\uFF1A\u53EF\u7528 ow_continue \u7EED\u5199\u6216 ow_rewrite \u6539\u5199\uFF08\u5148 prepare \u53D6\u5757 ID \u4E0E\u4FEE\u8BA2\u53F7\uFF09\u3002"
  );
};
var renderRevisionGuide = (value, header) => {
  const draft = value.draft;
  const blocks = value.blocks ?? [];
  return joinLines(
    header,
    `\u5F53\u524D revision ${draft.revision}\uFF0C\u73B0\u6709\u5757\uFF08ID \u5373\u5B9A\u4F4D\u76EE\u6807\uFF09\uFF1A`,
    ...describeBlocks(blocks)
  );
};
var renderContinueGuide = (value) => joinLines(
  renderRevisionGuide(value, "\u7EED\u5199\u6307\u5F15\uFF08\u8349\u7A3F\u5F53\u524D\u5757\u5982\u4E0B\uFF09\uFF1A"),
  "\u7EED\u5199\u8981\u6C42\uFF1A\u65B0\u5757\u63A5\u5728\u951A\u70B9\u5757\u4E4B\u540E\uFF08after_block_id\uFF0C\u7F3A\u7701\u6587\u672B\uFF09\uFF1B\u53EA\u63D2\u5165\uFF0C\u4E0D\u8986\u76D6\u65E2\u6709\u6BB5\u843D\u3002",
  "\u4E0B\u4E00\u6B65\uFF1A\u751F\u6210\u7EED\u5199\u5757\u540E\uFF0C\u518D\u6B21\u8C03\u7528 ow_continue \u5E76\u4F20 blocks + expected_revision\uFF08\u5F53\u524D revision\uFF09\u3002"
);
var renderContinued = (value) => {
  const draft = value.draft;
  return `\u5DF2\u7EED\u5199\u5E76\u4FDD\u5B58\u65B0\u4FEE\u8BA2 ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\u3002\u65E2\u6709\u6BB5\u843D\u672A\u88AB\u8986\u76D6\uFF0C\u5386\u53F2\u4FEE\u8BA2\u53EA\u8BFB\u3002`;
};
var renderRewriteGuide = (value) => {
  const scopes = value.scopes ?? [];
  return joinLines(
    renderRevisionGuide(value, `\u6539\u5199\u6307\u5F15\uFF08\u652F\u6301\u8303\u56F4\uFF1A${scopes.join("\u3001")}\uFF09\uFF1A`),
    "\u8BED\u4E49\uFF1Asentence/paragraph \u66FF\u6362\u5355\u4E2A\u5757\uFF08\u8FD4\u56DE\u6574\u5757\u65B0\u6587\u672C\uFF0Ckind \u4E0D\u53D8\uFF09\uFF1Bsection \u66FF\u6362\u6807\u9898\u53CA\u5176\u5C5E\u5757\uFF08\u9996\u5757\u4E3A\u540C\u5C42\u7EA7\u6807\u9898\uFF09\u3002",
    "\u4E0B\u4E00\u6B65\uFF1A\u751F\u6210\u66FF\u6362\u5757\u540E\uFF0C\u518D\u6B21\u8C03\u7528 ow_rewrite \u5E76\u4F20 scope + blocks + expected_revision\uFF08\u53EF\u5E26 block_id \u6216 section_title \u5B9A\u4F4D\uFF09\u3002"
  );
};
var renderRewritten = (value) => {
  const draft = value.draft;
  return `\u5DF2\u5B8C\u6210\u6539\u5199\u5E76\u4FDD\u5B58\u65B0\u4FEE\u8BA2 ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\u3002\u76EE\u6807\u4E4B\u5916\u7684\u6BB5\u843D\u4FDD\u6301\u539F\u6587\u3002`;
};
var renderReportSummary = (report) => joinLines(
  `\u590D\u68C0\u7ED3\u679C\uFF1A\u9519\u8BEF ${report.errors}\u3001\u8B66\u544A ${report.warnings}\u3001\u63D0\u793A ${report.infos}\u3002`,
  report.errors > 0 ? "\u5B58\u5728 error\uFF08P0\uFF09\u7EA7\u95EE\u9898\uFF1A\u5BFC\u51FA\u4F1A\u88AB\u7ED3\u6784\u5316\u62D2\u7EDD\uFF08ow/export-blocked\uFF09\uFF0C\u9700\u5148\u4FEE\u590D\u81F3 0\uFF1Bwarn/info \u4E0D\u963B\u65AD\u5BFC\u51FA\u3002" : false
);
var renderNormalized = (value) => {
  const draft = value.draft;
  const report = draft.norm_report;
  if (report === void 0) {
    return `\u5DF2\u5B8C\u6210\u89C4\u8303\u5316\u68C0\u67E5 ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\uFF0C\u4F46\u65E0\u62A5\u544A\u6570\u636E\u3002`;
  }
  const fixableRules = [...new Set(report.issues.filter((issue) => issue.fixable).map((issue) => issue.rule))];
  return joinLines(
    `\u5DF2\u5B8C\u6210\u89C4\u8303\u5316\u68C0\u67E5\u5E76\u843D\u65B0\u4FEE\u8BA2 ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\uFF1B\u672C\u6B21\u53EA\u68C0\u67E5\u4E0D\u6539\u52A8\u6B63\u6587\uFF0C\u5386\u53F2\u4FEE\u8BA2\u53EA\u8BFB\u3002`,
    `\u5269\u4F59\u95EE\u9898\uFF1A\u9519\u8BEF ${report.errors}\u3001\u8B66\u544A ${report.warnings}\u3001\u63D0\u793A ${report.infos}\u3002`,
    value.doc_type_notice === void 0 ? false : `\u6587\u79CD\u89C4\u5219\u8986\u76D6\u63D0\u793A\uFF1A${String(value.doc_type_notice)}`,
    renderReportSummary(report),
    fixableRules.length > 0 ? `\u53EF\u81EA\u52A8\u4FEE\u590D\u7684\u89C4\u5219\uFF1A${fixableRules.join("\u3001")}\u3002\u4E0B\u4E00\u6B65\uFF1A\u518D\u6B21\u8C03\u7528 ow_normalize \u5E76\u4F20 rule_ids\uFF08\u9009\u4E2D\u4E0A\u8FF0\u89C4\u5219\uFF09+ expected_revision\uFF08\u5F53\u524D revision ${draft.revision}\uFF09\u6267\u884C\u9009\u62E9\u6027\u4FEE\u590D\uFF1B\u4E0D\u53EF\u81EA\u52A8\u4FEE\u590D\u7684\u95EE\u9898\u7528 ow_rewrite \u5B9A\u4F4D\u4FEE\u6539\u3002` : report.issues.length > 0 ? "\u5269\u4F59\u95EE\u9898\u5747\u4E0D\u53EF\u81EA\u52A8\u4FEE\u590D\uFF1B\u9700\u8981\u4FEE\u6539\u65F6\u7528 ow_rewrite \u5B9A\u4F4D\u4FEE\u6539\uFF08prepare \u53D6\u5757 ID \u4E0E\u4FEE\u8BA2\u53F7\uFF09\u3002" : "\u65E0\u89C4\u8303\u5316\u95EE\u9898\u3002"
  );
};
var renderFixed = (value) => {
  const draft = value.draft;
  const applied = value.applied ?? [];
  const notApplied = value.not_applied ?? [];
  const report = draft.norm_report;
  return joinLines(
    `\u5DF2\u5B8C\u6210\u4FEE\u590D\u5E76\u843D\u65B0\u4FEE\u8BA2 ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\u3002`,
    `\u5DF2\u5E94\u7528\u89C4\u5219\uFF1A${applied.length > 0 ? applied.join("\u3001") : "\uFF08\u65E0\uFF09"}\u3002`,
    notApplied.length > 0 ? `\u672A\u5E94\u7528\u89C4\u5219\uFF1A${notApplied.join("\u3001")}\uFF08\u4E0D\u53EF\u81EA\u52A8\u4FEE\u590D\u6216\u5F53\u524D\u65E0\u8FDD\u89C4\uFF0C\u672A\u8C0E\u62A5\u5E94\u7528\uFF09\u3002` : false,
    report === void 0 ? false : renderReportSummary(report),
    report === void 0 ? false : `\u4E0B\u4E00\u6B65\uFF1A\u9700\u8981\u7EE7\u7EED\u4FEE\u6539\u7528 ow_rewrite \u5B9A\u4F4D\u4FEE\u6539\uFF1B\u786E\u8BA4\u65E0\u8BEF\u540E\u53EF\u8D70\u5BFC\u51FA\u6D41\u7A0B\uFF08P0 \u6E05\u96F6\u65B9\u53EF\u5BFC\u51FA\uFF09\u3002`
  );
};
var owOutline = defineTool({
  name: "ow_outline",
  description: "\u516C\u6587\u5199\u4F5C\u63D0\u7EB2\u5DE5\u5177\u3002\u4E24\u6B21\u8C03\u7528\uFF1A\u5148\u53EA\u4F20 session_id\uFF08\u53EF\u5E26 hints\uFF09\u53D6\u5F97\u6587\u79CD\u9ED8\u8BA4\u9AA8\u67B6\u4E0E\u751F\u6210\u6307\u5F15\uFF1B\u751F\u6210\u63D0\u7EB2\u540E\u518D\u6B21\u8C03\u7528\u5E76\u4F20 sections \u4FDD\u5B58\u3002\u6BCF\u6B21\u4FDD\u5B58\u90FD\u4F1A\u4EA7\u751F\u65B0\u7684\u63D0\u7EB2\u8BB0\u5F55\u3002",
  parameters: {
    session_id: { type: "string", required: true, description: "\u5199\u4F5C\u4F1A\u8BDD ID\u3002" },
    hints: { type: "string", description: "\u7528\u6237\u5BF9\u63D0\u7EB2\u7684\u8865\u5145\u8981\u6C42\uFF08\u91CD\u70B9/\u7BC7\u5E45/\u7ED3\u6784\u504F\u597D\uFF09\uFF0C\u4EC5\u751F\u6210\u6307\u5F15\u9636\u6BB5\u4F7F\u7528\u3002" },
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          title: { type: "string", required: true },
          points: { type: "array", required: true, items: { type: "string" } }
        }
      },
      description: "\u63D0\u7EB2\u8282\u6570\u7EC4\uFF0C\u6BCF\u8282 { title, points: string[] }\u3002\u7F3A\u7701\u65F6\u8FD4\u56DE\u751F\u6210\u6307\u5F15\uFF08prepare\uFF09\u3002"
    }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        session_id: { type: "string", required: true },
        doc_type: OUTLINE_DOC_TYPE_SCHEMA,
        skeleton: { type: "array", items: SECTION_SCHEMA },
        hints: { type: "string" },
        outline: OUTLINE_VALUE_SCHEMA
      }
    },
    render: (_args, value) => text(value.mode === "guide" ? renderOutlineGuide(value) : renderOutlineSaved(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.sections === void 0) {
      const guide = await service.outlineGuide(actor, args.session_id, args.hints);
      return {
        mode: "guide",
        session_id: guide.session.id,
        doc_type: guide.docType,
        skeleton: guide.skeleton.map((section) => ({ title: section.title, points: [...section.points] })),
        ...guide.hints === void 0 ? {} : { hints: guide.hints }
      };
    }
    const outline = await service.proposeOutline(actor, args.session_id, args.sections);
    return { mode: "proposed", session_id: outline.sessionId, outline: outlineValue(outline) };
  },
  presentResult: presentValue("\u516C\u6587\u63D0\u7EB2", (value) => value.mode === "guide" ? renderOutlineGuide(value) : renderOutlineSaved(value))
});
var owDraft = defineTool({
  name: "ow_draft",
  description: "\u516C\u6587\u5199\u4F5C\u521D\u7A3F\u5DE5\u5177\u3002\u4E24\u6B21\u8C03\u7528\uFF1A\u5148\u4F20 session_id + outline_id \u53D6\u5F97\u63D0\u7EB2\u4E0E\u5757\u89C4\u8303\uFF08prepare\uFF09\uFF1B\u751F\u6210\u7ED3\u6784\u5316\u5757\uFF08\u6807\u9898/\u79F0\u8C13/\u6807\u9898\u5C42\u7EA7/\u6BB5\u843D/\u7F72\u540D/\u65E5\u671F/\u9644\u4EF6\uFF09\u540E\u518D\u6B21\u8C03\u7528\u5E76\u4F20 blocks \u4FDD\u5B58\u3002\u6B63\u6587\u4E0D\u5199\u300C\u3010\u5F15\u75281\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\uFF0C\u8D44\u6599\u51FA\u5904\u4EE5 citations \u6570\u7EC4\u4F5C\u4E3A\u6750\u6599\u5F15\u7528\u5143\u6570\u636E\u4F20\u5165\u3002\u4FDD\u5B58\u540E\u81EA\u52A8\u6267\u884C\u89C4\u8303\u590D\u68C0\u3002",
  parameters: {
    session_id: { type: "string", required: true, description: "\u5199\u4F5C\u4F1A\u8BDD ID\u3002" },
    outline_id: { type: "string", required: true, description: "\u63D0\u7EB2 ID\uFF08ow_outline \u4FDD\u5B58\u540E\u8FD4\u56DE\uFF09\u3002" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          kind: { type: "string", required: true },
          text: { type: "string", required: true },
          level: { type: "integer" }
        }
      },
      description: "\u7ED3\u6784\u5316\u5757\u6570\u7EC4\uFF0C\u6BCF\u5757 { kind, text, level? }\uFF1Bkind \u2208 title/salutation/heading/paragraph/signature/date/attachment\uFF0Cheading \u5FC5\u987B\u5E26 level\uFF081-4\uFF09\u3002\u7F3A\u7701\u65F6\u8FD4\u56DE\u5757\u89C4\u8303\uFF08prepare\uFF09\u3002"
    },
    citations: {
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: "\u53EF\u9009\u5F15\u7528\u6570\u7EC4\uFF08knowledge \u8D44\u6599\u6765\u6E90\uFF09\uFF0C\u4F5C\u4E3A\u6750\u6599\u5F15\u7528\u5143\u6570\u636E\u968F\u8349\u7A3F\u4FDD\u5B58\uFF1B\u6B63\u6587\u4E0D\u5199\u5F15\u7528\u6807\u8BB0\u3002"
    }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        session_id: { type: "string", required: true },
        outline: OUTLINE_VALUE_SCHEMA,
        doc_type: {
          type: "object",
          additionalProperties: false,
          properties: { key: { type: "string", required: true }, name: { type: "string", required: true } }
        },
        block_kinds: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { kind: { type: "string", required: true }, usage: { type: "string", required: true } }
          }
        },
        citation_placeholder: { type: "string" },
        draft: DRAFT_VALUE_SCHEMA
      }
    },
    render: (_args, value) => text(value.mode === "guide" ? renderDraftGuide(value) : renderDraftSaved(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.blocks === void 0) {
      const guide = await service.draftGuide(actor, args.session_id, args.outline_id);
      const spec = getDocTypeSpec(guide.session.docType);
      return {
        mode: "guide",
        session_id: guide.session.id,
        outline: outlineValue(guide.outline),
        doc_type: { key: guide.session.docType, name: spec?.name ?? guide.session.docType },
        block_kinds: guide.blockKinds.map((entry) => ({ kind: entry.kind, usage: entry.usage })),
        citation_placeholder: guide.citationPlaceholder
      };
    }
    const draft = await service.generateDraft(
      actor,
      args.session_id,
      args.outline_id,
      args.blocks,
      args.citations === void 0 ? void 0 : args.citations
    );
    return { mode: "drafted", session_id: draft.sessionId, draft: draftValue(draft) };
  },
  presentResult: presentValue("\u516C\u6587\u521D\u7A3F", (value) => value.mode === "guide" ? renderDraftGuide(value) : renderDraftSaved(value))
});
var owContinue = defineTool({
  name: "ow_continue",
  description: "\u516C\u6587\u7EED\u5199\u5DE5\u5177\u3002\u4E24\u6B21\u8C03\u7528\uFF1A\u5148\u4F20 draft_id \u53D6\u5F97\u5F53\u524D\u8349\u7A3F\u5757\u4E0E\u5404\u5757 ID\uFF08prepare\uFF09\uFF1B\u751F\u6210\u7EED\u5199\u5757\u540E\u518D\u6B21\u8C03\u7528\u5E76\u4F20 blocks + expected_revision \u4FDD\u5B58\uFF08after_block_id \u6307\u5B9A\u63D2\u5165\u4F4D\u7F6E\uFF0C\u7F3A\u7701\u8FFD\u52A0\u5230\u6587\u672B\uFF09\u3002\u65E2\u6709\u6BB5\u843D\u4E0D\u4F1A\u88AB\u8986\u76D6\uFF1B\u4FDD\u5B58\u540E\u81EA\u52A8\u590D\u68C0\u3002",
  parameters: {
    draft_id: { type: "string", required: true, description: "\u8349\u7A3F ID\u3002" },
    expected_revision: { type: "integer", description: "\u4FDD\u5B58\u65F6\u5FC5\u586B\uFF1A\u6240\u57FA\u4E8E\u7684\u5F53\u524D\u4FEE\u8BA2\u53F7\uFF08\u4E50\u89C2\u5E76\u53D1\uFF1B\u8FC7\u671F\u4F1A\u88AB\u62D2\u7EDD\uFF09\u3002" },
    after_block_id: { type: "string", description: "\u7EED\u5199\u951A\u70B9\u5757 ID\uFF08prepare \u8FD4\u56DE\uFF09\uFF1B\u7F3A\u7701\u8FFD\u52A0\u5230\u6587\u672B\u3002" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          kind: { type: "string", required: true },
          text: { type: "string", required: true },
          level: { type: "integer" }
        }
      },
      description: "\u7EED\u5199\u5185\u5BB9\u5757\uFF08\u5F62\u6001\u540C ow_draft \u7684 blocks\uFF09\u3002\u7F3A\u7701\u65F6\u8FD4\u56DE\u5F53\u524D\u8349\u7A3F\u5757\uFF08prepare\uFF09\u3002"
    },
    citations: { type: "array", items: { type: "object", additionalProperties: true }, description: "\u53EF\u9009\u65B0\u589E\u5F15\u7528\uFF1B\u65E2\u6709\u5F15\u7528\u81EA\u52A8\u6CBF\u7528\u3002" }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        draft: DRAFT_VALUE_SCHEMA,
        blocks: { type: "array", items: GUIDE_BLOCK_SCHEMA },
        citation_placeholder: { type: "string" }
      }
    },
    render: (_args, value) => text(value.mode === "guide" ? renderContinueGuide(value) : renderContinued(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.blocks === void 0) {
      const guide = await service.revisionGuide(actor, args.draft_id);
      return {
        mode: "guide",
        draft_id: guide.draft.id,
        draft: draftValue(guide.draft),
        blocks: guide.blocks.map(blockValue),
        citation_placeholder: guide.citationPlaceholder
      };
    }
    if (typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/revision-required: \u4FDD\u5B58\u7EED\u5199\u5FC5\u987B\u63D0\u4F9B\u5F53\u524D\u4FEE\u8BA2\u53F7 expected_revision\uFF08prepare \u8FD4\u56DE draft.revision\uFF09\u3002");
    }
    const input = {
      expectedRevision: args.expected_revision,
      blocks: args.blocks,
      ...args.after_block_id === void 0 ? {} : { afterBlockId: args.after_block_id },
      ...args.citations === void 0 ? {} : { citations: args.citations }
    };
    const draft = await service.continueDraft(actor, args.draft_id, input);
    return { mode: "continued", draft_id: draft.id, draft: draftValue(draft) };
  },
  presentResult: presentValue("\u516C\u6587\u7EED\u5199", (value) => value.mode === "guide" ? renderContinueGuide(value) : renderContinued(value))
});
var owRewrite = defineTool({
  name: "ow_rewrite",
  description: "\u516C\u6587\u6539\u5199\u5DE5\u5177\u3002\u4E24\u6B21\u8C03\u7528\uFF1A\u5148\u4F20 draft_id \u53D6\u5F97\u5F53\u524D\u8349\u7A3F\u5757\u4E0E\u5404\u5757 ID\uFF08prepare\uFF09\uFF1B\u6309 scope \u6539\u5199\u540E\u518D\u6B21\u8C03\u7528\u4F20 blocks + scope + expected_revision \u4FDD\u5B58\u3002sentence/paragraph\uFF1A\u5B9A\u4F4D\u5355\u5757\uFF08block_id\uFF09\uFF0C\u66FF\u6362\u5185\u5BB9\u6070\u597D 1 \u5757\u4E14 kind \u4E0D\u53D8\uFF1Bsection\uFF1A\u5B9A\u4F4D\u6807\u9898\u5757\uFF08block_id \u6216 section_title\uFF09\uFF0C\u66FF\u6362\u300C\u6807\u9898 + \u5C5E\u5757\u300D\uFF0C\u9996\u5757\u5FC5\u987B\u662F\u540C\u5C42\u7EA7\u6807\u9898\u3002",
  parameters: {
    draft_id: { type: "string", required: true, description: "\u8349\u7A3F ID\u3002" },
    scope: {
      type: "string",
      enum: [...REWRITE_SCOPES],
      description: "\u6539\u5199\u8303\u56F4\uFF1B\u4FDD\u5B58\u65F6\u5FC5\u586B\u3002"
    },
    block_id: { type: "string", description: "sentence/paragraph \u5FC5\u586B\uFF08\u76EE\u6807\u5757 ID\uFF09\uFF1Bsection \u53EF\u7528\uFF08\u5FC5\u987B\u662F\u6807\u9898\u5757\uFF09\u3002" },
    section_title: { type: "string", description: "section \u5B9A\u4F4D\uFF1A\u6807\u9898\u6587\u672C\uFF08\u9996\u4E2A\u5305\u542B\u8BE5\u6587\u672C\u7684\u6807\u9898\u5757\uFF09\u3002" },
    expected_revision: { type: "integer", description: "\u4FDD\u5B58\u65F6\u5FC5\u586B\uFF1A\u6240\u57FA\u4E8E\u7684\u5F53\u524D\u4FEE\u8BA2\u53F7\uFF08\u8FC7\u671F\u4F1A\u88AB\u62D2\u7EDD\uFF09\u3002" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: true,
        properties: {
          kind: { type: "string", required: true },
          text: { type: "string", required: true },
          level: { type: "integer" }
        }
      },
      description: "\u6539\u5199\u7ED3\u679C\u5757\uFF08\u5F62\u6001\u540C ow_draft \u7684 blocks\uFF09\u3002\u7F3A\u7701\u65F6\u8FD4\u56DE\u5F53\u524D\u8349\u7A3F\u5757\uFF08prepare\uFF09\u3002"
    }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        draft: DRAFT_VALUE_SCHEMA,
        blocks: { type: "array", items: GUIDE_BLOCK_SCHEMA },
        scopes: { type: "array", items: { type: "string" } }
      }
    },
    render: (_args, value) => text(value.mode === "guide" ? renderRewriteGuide(value) : renderRewritten(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.blocks === void 0) {
      const guide = await service.revisionGuide(actor, args.draft_id);
      return {
        mode: "guide",
        draft_id: guide.draft.id,
        draft: draftValue(guide.draft),
        blocks: guide.blocks.map(blockValue),
        scopes: [...REWRITE_SCOPES]
      };
    }
    if (typeof args.scope !== "string" || !REWRITE_SCOPES.includes(args.scope)) {
      throw new Error(`ow/scope-invalid: \u6539\u5199\u8303\u56F4\u5FC5\u987B\u662F ${REWRITE_SCOPES.join("\u3001")} \u4E4B\u4E00\u3002`);
    }
    if (typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/revision-required: \u4FDD\u5B58\u6539\u5199\u5FC5\u987B\u63D0\u4F9B\u5F53\u524D\u4FEE\u8BA2\u53F7 expected_revision\uFF08prepare \u8FD4\u56DE draft.revision\uFF09\u3002");
    }
    const input = {
      expectedRevision: args.expected_revision,
      scope: args.scope,
      ...args.block_id === void 0 ? {} : { blockId: args.block_id },
      ...args.section_title === void 0 ? {} : { sectionTitle: args.section_title },
      blocks: args.blocks
    };
    const draft = await service.rewriteDraft(actor, args.draft_id, input);
    return { mode: "rewritten", draft_id: draft.id, draft: draftValue(draft) };
  },
  presentResult: presentValue("\u516C\u6587\u6539\u5199", (value) => value.mode === "guide" ? renderRewriteGuide(value) : renderRewritten(value))
});
var owNormalize = defineTool({
  name: "ow_normalize",
  description: "\u516C\u6587\u89C4\u8303\u5316\u5DE5\u5177\u3002\u4E24\u79CD\u7528\u6CD5\uFF1A\u53EA\u4F20 draft_id \u2192 \u4EE5\u5F53\u524D\u89C4\u5219\u96C6\u6267\u884C\u4E00\u6B21\u89C4\u8303\u5316\u68C0\u67E5\uFF0C\u843D\u65B0\u4FEE\u8BA2\uFF08\u6B63\u6587\u4E0D\u53D8\uFF09\u5E76\u8FD4\u56DE\u6700\u65B0\u62A5\u544A\uFF08severity\uFF1Aerror=\u963B\u65AD\u5BFC\u51FA/warn/info\uFF0C\u9644\u89C4\u5219\u3001\u5B9A\u4F4D\u4E0E fixable\uFF09\uFF1B\u4F20 rule_ids + expected_revision \u2192 \u53EA\u4FEE\u590D\u6307\u5B9A\u89C4\u5219\u4E2D\u53EF\u81EA\u52A8\u4FEE\u590D\uFF08fixable: true\uFF09\u4E14\u5F53\u524D\u6709\u8FDD\u89C4\u7684\uFF0C\u843D\u65B0\u4FEE\u8BA2\u5E76\u590D\u68C0\u3002\u89C4\u5219 ID \u6765\u81EA\u62A5\u544A issues[].rule\uFF1B\u4E0D\u53EF\u81EA\u52A8\u4FEE\u590D\u7684\u95EE\u9898\u7528 ow_rewrite \u6309\u5B9A\u4F4D\u4FEE\u6539\u3002",
  parameters: {
    draft_id: { type: "string", required: true, description: "\u8349\u7A3F ID\u3002" },
    rule_ids: {
      type: "array",
      items: { type: "string" },
      description: "\u9009\u62E9\u6027\u4FEE\u590D\uFF1A\u8981\u5E94\u7528\u7684\u89C4\u5219 ID\uFF08\u6765\u81EA\u62A5\u544A issues[].rule\uFF09\uFF1B\u987B\u4E0E expected_revision \u540C\u65F6\u63D0\u4F9B\u3002"
    },
    expected_revision: {
      type: "integer",
      description: "\u9009\u62E9\u6027\u4FEE\u590D\uFF1A\u6240\u57FA\u4E8E\u7684\u5F53\u524D\u4FEE\u8BA2\u53F7\uFF08\u4E50\u89C2\u5E76\u53D1\uFF1B\u8FC7\u671F\u4F1A\u88AB\u62D2\u7EDD\uFF09\u3002"
    }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        draft: DRAFT_VALUE_SCHEMA,
        applied: { type: "array", items: { type: "string" } },
        not_applied: { type: "array", items: { type: "string" } },
        doc_type_notice: { type: "string" }
      }
    },
    render: (_args, value) => text(value.mode === "normalized" ? renderNormalized(value) : renderFixed(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.rule_ids === void 0 && args.expected_revision === void 0) {
      const result2 = await service.normalize(actor, args.draft_id);
      return {
        mode: "normalized",
        draft_id: result2.draft.id,
        draft: draftValue(result2.draft),
        ...result2.docTypeNotice === void 0 ? {} : { doc_type_notice: result2.docTypeNotice }
      };
    }
    if (!Array.isArray(args.rule_ids) || typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/fix-args-required: \u9009\u62E9\u6027\u4FEE\u590D\u5FC5\u987B\u540C\u65F6\u63D0\u4F9B rule_ids\uFF08\u89C4\u5219 ID \u6570\u7EC4\uFF09\u4E0E expected_revision\uFF08\u5F53\u524D\u4FEE\u8BA2\u53F7\uFF09\u3002");
    }
    const result = await service.applyFixes(actor, args.draft_id, args.expected_revision, args.rule_ids);
    return {
      mode: "fixed",
      draft_id: result.draft.id,
      draft: draftValue(result.draft),
      applied: [...result.applied],
      not_applied: [...result.notApplied],
      ...result.docTypeNotice === void 0 ? {} : { doc_type_notice: result.docTypeNotice }
    };
  },
  presentResult: presentValue("\u516C\u6587\u89C4\u8303\u5316", (value) => value.mode === "normalized" ? renderNormalized(value) : renderFixed(value))
});
var citationNumber = (existingCount, candidateIndex) => existingCount + candidateIndex + 1;
var renderCiteCandidates = (value) => {
  const candidates = value.candidates ?? [];
  const existing = value.existing_count;
  return joinLines(
    `\u5F15\u7528\u5019\u9009\uFF08\u77E5\u8BC6\u5E93 ${value.kb_ids?.join("\u3001") ?? String(value.kb_id)}\uFF0C\u68C0\u7D22\u300C${String(value.query)}\u300D\uFF1B\u8349\u7A3F ${String(value.draft_id)} \u73B0\u6709 ${existing} \u6761\u5F15\u7528\uFF09\uFF1A`,
    ...(value.failures ?? []).map(
      (failure) => `\u26A0 \u77E5\u8BC6\u5E93 ${failure.title ?? failure.kbId} \u68C0\u7D22\u5931\u8D25\uFF0C\u672A\u7EB3\u5165\u672C\u6B21\u5019\u9009\uFF1A${failure.message}`
    ),
    ...candidates.map(
      (candidate) => `\u3010\u5F15\u7528${candidate.number}\u3011${candidate.name}${candidate.location === void 0 ? "" : `\uFF08${candidate.location}\uFF09`}\uFF1A${candidate.excerpt}`
    ),
    `\u4EE5\u4E0A\u4E3A\u5019\u9009\uFF0C\u5C1A\u672A\u7ED1\u5B9A\uFF1B\u5E8F\u53F7\u6309\u5168\u9009\u987A\u5E8F\u9884\u6392\uFF0C\u5B9E\u9645\u5E8F\u53F7\u4EE5\u7ED1\u5B9A\u56DE\u6267\u4E3A\u51C6\u3002\u9009\u5B9A\u540E\u518D\u6B21\u8C03\u7528 ow_cite \u5E76\u4F20 citations\uFF08\u539F\u6837\u56DE\u4F20\u6240\u9009\u5019\u9009\u5BF9\u8C61\uFF09+expected_revision\uFF08\u5F53\u524D revision ${String(value.revision)}\uFF09\u4FDD\u5B58\u7ED1\u5B9A\uFF1B\u4E0D\u9700\u8981\u7684\u5019\u9009\u4E0D\u8981\u7ED1\u5B9A\u3002`
  );
};
var renderCiteBound = (value) => {
  const draft = value.draft;
  const added = value.added ?? [];
  const duplicateCount = value.duplicate_count;
  return joinLines(
    `\u5DF2\u7ED1\u5B9A ${added.length} \u6761\u65B0\u5F15\u7528\u5E76\u843D\u65B0\u4FEE\u8BA2 ${draft.draft_id}\uFF08revision ${draft.revision}\uFF09\u3002`,
    ...added.map((citation) => `\u65B0\u589E\u5E8F\u53F7 ${citation.number}\uFF1A${citation.name}`),
    duplicateCount > 0 ? `${duplicateCount} \u6761\u5019\u9009\u4E0E\u65E2\u6709\u5F15\u7528\u91CD\u590D\uFF0C\u672A\u91CD\u590D\u7ED1\u5B9A\u3002` : false,
    "\u5F15\u7528\u5DF2\u4F5C\u4E3A\u6750\u6599\u5F15\u7528\u5143\u6570\u636E\u4FDD\u5B58\uFF0C\u6B63\u6587\u4E2D\u4E0D\u8981\u5199\u300C\u3010\u5F15\u75281\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\uFF1B\u5982\u9700\u8BA9\u6750\u6599\u53C2\u4E0E\u6B63\u6587\u8868\u8FF0\uFF0C\u7528 ow_continue \u6216 ow_rewrite \u4FEE\u6539\u6B63\u6587\u5373\u53EF\u3002"
  );
};
var owCite = defineTool({
  name: "ow_cite",
  description: "\u516C\u6587\u77E5\u8BC6\u5E93\u5F15\u7528\u5DE5\u5177\u3002\u4E24\u79CD\u7528\u6CD5\uFF1A\u4F20 draft_id + kb_id + query \u68C0\u7D22\u77E5\u8BC6\u5E93\u6750\u6599\u5019\u9009\uFF08\u53EA\u8BFB\uFF0C\u8FD4\u56DE\u5019\u9009\u6E05\u5355\u4E0E\u5E8F\u53F7\uFF0C\u4E0D\u7ED1\u5B9A\uFF09\uFF1B\u4F20 draft_id + citations\uFF08\u539F\u6837\u56DE\u4F20\u6240\u9009\u5019\u9009\uFF09+expected_revision \u4FDD\u5B58\u7ED1\u5B9A\uFF08\u843D\u65B0\u4FEE\u8BA2\uFF0C\u6B63\u6587\u4E0D\u53D8\uFF1B\u6B63\u6587\u4E0D\u5199\u5F15\u7528\u6807\u8BB0\uFF09\u3002\u68C0\u7D22\u8BCD\u6765\u81EA\u7528\u6237\u95EE\u9898\u6216\u9700\u5F15\u7528\u7684\u8BBA\u70B9\uFF1B\u65E0\u6388\u6743\u3001\u5E93\u4E0D\u5B58\u5728\u3001\u77E5\u8BC6\u5E93\u4E0D\u53EF\u7528\u4F1A\u660E\u786E\u62A5\u9519\uFF0C\u4E0D\u8981\u7F16\u9020\u5F15\u7528\u6765\u6E90\u3002",
  parameters: {
    draft_id: { type: "string", required: true, description: "\u8349\u7A3F ID\u3002" },
    kb_ids: { type: "array", items: { type: "string" }, description: "\u77E5\u8BC6\u5E93 ID \u5217\u8868\uFF08\u591A\u5E93\u5408\u5E76\u68C0\u7D22\uFF0CM2 \u4F18\u5316\u4E8C\uFF09\uFF1B\u68C0\u7D22\u5019\u9009\u6A21\u5F0F\u5FC5\u586B\u5176\u4E00\u3002" },
    kb_id: { type: "string", description: "\u5355\u77E5\u8BC6\u5E93 ID\uFF08\u65E7\u53C2\u6570\uFF0C\u4E0E kb_ids \u4E8C\u9009\u4E00\uFF09\u3002" },
    query: { type: "string", description: "\u68C0\u7D22\u8BCD\uFF1B\u68C0\u7D22\u5019\u9009\u6A21\u5F0F\u5FC5\u586B\u3002" },
    top_k: { type: "integer", description: "\u5019\u9009\u6570\u91CF\u4E0A\u9650\uFF08\u53EF\u9009\uFF0C\u900F\u4F20\u77E5\u8BC6\u5E93\uFF1B\u7F3A\u7701\u6309\u77E5\u8BC6\u5E93\u9ED8\u8BA4\uFF09\u3002" },
    citations: {
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: "\u7ED1\u5B9A\u6A21\u5F0F\uFF1A\u8981\u7ED1\u5B9A\u7684\u5019\u9009\u5F15\u7528\u5BF9\u8C61\uFF08\u6765\u81EA\u68C0\u7D22\u5019\u9009\u56DE\u6267\uFF0C\u539F\u6837\u56DE\u4F20\uFF09\u3002"
    },
    expected_revision: { type: "integer", description: "\u7ED1\u5B9A\u6A21\u5F0F\u5FC5\u586B\uFF1A\u6240\u57FA\u4E8E\u7684\u5F53\u524D\u4FEE\u8BA2\u53F7\uFF08\u4E50\u89C2\u5E76\u53D1\uFF1B\u8FC7\u671F\u4F1A\u88AB\u62D2\u7EDD\uFF09\u3002" }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", required: true },
        draft_id: { type: "string", required: true },
        kb_id: { type: "string" },
        query: { type: "string" },
        revision: { type: "integer", required: true },
        existing_count: { type: "integer", required: true },
        candidates: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              number: { type: "integer", required: true },
              documentId: { type: "string", required: true },
              assetId: { type: "string", required: true },
              revisionId: { type: "string", required: true },
              chunkId: { type: "string", required: true },
              name: { type: "string", required: true },
              location: { type: "string" },
              excerpt: { type: "string", required: true },
              score: { type: "number", required: true }
            }
          }
        },
        draft: DRAFT_VALUE_SCHEMA,
        added: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { number: { type: "integer", required: true }, name: { type: "string", required: true } }
          }
        },
        duplicate_count: { type: "integer" }
      }
    },
    render: (_args, value) => text(value.mode === "candidates" ? renderCiteCandidates(value) : renderCiteBound(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    if (args.citations === void 0) {
      const requested = Array.isArray(args.kb_ids) ? args.kb_ids.filter((id) => typeof id === "string" && id.trim() !== "") : [];
      const kbIds = requested.length > 0 ? requested : typeof args.kb_id === "string" ? [args.kb_id] : [];
      if (kbIds.length === 0 || typeof args.query !== "string") {
        throw new Error("ow/cite-args-required: \u68C0\u7D22\u5019\u9009\u5FC5\u987B\u63D0\u4F9B kb_ids\uFF08\u6216 kb_id\uFF09\u4E0E query\uFF1B\u7ED1\u5B9A\u5219\u63D0\u4F9B citations \u4E0E expected_revision\u3002");
      }
      const head = await service.getDraft(actor, args.draft_id);
      const search = await service.searchMaterialsAcross(actor, kbIds, args.query, {
        ...args.top_k === void 0 ? {} : { topK: args.top_k },
        signal: exec.signal
      });
      const candidates = search.citations;
      return {
        mode: "candidates",
        draft_id: head.id,
        kb_id: kbIds[0] ?? "",
        kb_ids: kbIds,
        ...search.failures.length === 0 ? {} : { failures: search.failures },
        query: args.query,
        revision: head.revision,
        existing_count: head.citations.length,
        candidates: candidates.map((citation, index) => ({
          number: citationNumber(head.citations.length, index),
          documentId: citation.documentId,
          assetId: citation.assetId,
          revisionId: citation.revisionId,
          chunkId: citation.chunkId,
          name: citation.name,
          ...citation.location === void 0 ? {} : { location: citation.location },
          excerpt: citation.excerpt,
          score: citation.score
        }))
      };
    }
    if (typeof args.expected_revision !== "number" || !Number.isInteger(args.expected_revision)) {
      throw new Error("ow/revision-required: \u4FDD\u5B58\u5F15\u7528\u7ED1\u5B9A\u5FC5\u987B\u63D0\u4F9B\u5F53\u524D\u4FEE\u8BA2\u53F7 expected_revision\uFF08prepare \u8FD4\u56DE revision\uFF09\u3002");
    }
    const result = await service.bindCitations(
      actor,
      args.draft_id,
      args.expected_revision,
      args.citations
    );
    const duplicateCount = args.citations.length - result.added.length;
    const existingCount = result.draft.citations.length - result.added.length;
    return {
      mode: "bound",
      draft_id: result.draft.id,
      revision: result.draft.revision,
      existing_count: existingCount,
      draft: draftValue(result.draft),
      added: result.added.map((citation, index) => ({
        number: citationNumber(existingCount, index),
        name: citation.name
      })),
      ...duplicateCount > 0 ? { duplicate_count: duplicateCount } : {}
    };
  },
  presentResult: presentValue("\u516C\u6587\u5F15\u7528", (value) => value.mode === "candidates" ? renderCiteCandidates(value) : renderCiteBound(value))
});
var renderExported = (value) => joinLines(
  `\u8349\u7A3F ${String(value.draft_id)}\uFF08revision ${String(value.draft_revision)}\uFF09\u5DF2\u5BFC\u51FA\u4E3A\u516C\u6587\u7248\u5F0F docx\uFF1A${String(value.file_name)}\uFF08${String(value.blocks)} \u5757\uFF0C${String(value.mime_type)}\uFF09\u3002`,
  value.asset_id === void 0 ? "\u672A\u5F52\u6863\uFF1A\u8D44\u6599\u5E93\u63D2\u4EF6\u672A\u542F\u7528\uFF0C\u5B57\u8282\u4EC5\u7ECF\u9875\u9762\u5BFC\u51FA\u4EA4\u4ED8\u3002" : `\u5F52\u6863\uFF1A\u8D44\u6599\u5E93\u8D44\u4EA7 ${String(value.asset_id)}\uFF08${String(value.asset_name)}\uFF09\uFF0Cowner \u4E0E\u7EC4\u7EC7\u5F52\u5C5E\u968F\u5F52\u6863\u8BB0\u5F55\u3002`,
  "\u8349\u7A3F\u4E0E\u5386\u53F2\u4FEE\u8BA2\u53EA\u8BFB\u4FDD\u7559\uFF1B\u7EE7\u7EED\u4FEE\u6539\u4E0D\u5F71\u54CD\u5DF2\u5BFC\u51FA\u4E0E\u5F52\u6863\u7684\u6587\u4EF6\u3002"
);
function describeExportBlocked(cause) {
  const blocked = cause;
  if (blocked?.name !== "NormExportBlockedError") return cause;
  const issues = blocked.issues ?? [];
  const violations = blocked.violations ?? [];
  const listedIssues = issues.slice(0, 10);
  return new OfficialWritingError(
    "ow/export-blocked",
    joinLines(
      `ow/export-blocked\uFF08${String(blocked.reason)}\uFF09\uFF1A${String(blocked.message)}`,
      listedIssues.length > 0 ? `\u89C4\u8303\u5316\u95EE\u9898\uFF08\u4FEE\u590D\u81F3 error=0 \u65B9\u53EF\u5BFC\u51FA\uFF09\uFF1A` : false,
      ...listedIssues.map((issue) => `- [${String(issue.severity)}] ${String(issue.rule)}\uFF1A${String(issue.message)}`),
      issues.length > listedIssues.length ? `\u2026\uFF08\u5176\u4F59 ${issues.length - listedIssues.length} \u9879\u89C1 ow_normalize \u62A5\u544A\uFF09` : false,
      violations.length > 0 ? `\u7248\u5F0F\u8FDD\u89C4\uFF1A` : false,
      ...violations.map((violation) => `- ${String(violation.rule)}\uFF1A${String(violation.message)}`)
    ),
    { reason: blocked.reason ?? "norm-errors", issues, violations }
  );
}
var owExport = defineTool({
  name: "ow_export",
  description: "\u516C\u6587\u5BFC\u51FA\u5DE5\u5177\u3002\u5BF9\u8349\u7A3F\u6267\u884C\u5BFC\u51FA\uFF1A\u5148\u590D\u68C0\u89C4\u8303\u5316\u62A5\u544A\u4E0E GB/T 9704 \u7248\u5F0F\uFF08P0\uFF08error\uFF09\u672A\u6E05\u96F6\u6216\u7248\u5F0F\u8FDD\u89C4\u4F1A\u7ED3\u6784\u5316\u62D2\u7EDD\u5E76\u9010\u6761\u5217\u51FA\u95EE\u9898\uFF09\uFF0C\u901A\u8FC7\u540E\u7531 office \u63D2\u4EF6\u751F\u6210\u516C\u6587\u7248\u5F0F docx\uFF08\u56FD\u6807\u7248\u5FC3\u4E0E\u9875\u8FB9\u8DDD\uFF09\uFF0C\u7ECF present \u5361\u7247\u4EA4\u4ED8\u5E76\u81EA\u52A8\u5F52\u6863\u5230\u8D44\u6599\u5E93\u3002format \u5F53\u524D\u4EC5\u652F\u6301 docx\u3002\u5BFC\u51FA\u524D\u5148\u7528 ow_normalize \u786E\u8BA4 error \u5DF2\u6E05\u96F6\u3002",
  parameters: {
    draft_id: { type: "string", required: true, description: "\u8349\u7A3F ID\u3002" },
    format: { type: "string", description: "\u5BFC\u51FA\u683C\u5F0F\uFF0C\u7F3A\u7701 docx\uFF08\u5F53\u524D\u4EC5\u652F\u6301 docx\uFF09\u3002" }
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        draft_id: { type: "string", required: true },
        draft_revision: { type: "integer", required: true },
        file_name: { type: "string", required: true },
        mime_type: { type: "string", required: true },
        blocks: { type: "integer", required: true },
        asset_id: { type: "string" },
        asset_name: { type: "string" }
      }
    },
    render: (_args, value) => text(renderExported(value)),
    presentationMeta: (_args, value) => value
  },
  async execute(args, exec) {
    exec.signal.throwIfAborted();
    const actor = await resolveSessionActor(exec);
    const service = writing();
    const format = args.format === void 0 ? "docx" : args.format;
    try {
      const result = await service.export(actor, args.draft_id, format, exec);
      return {
        draft_id: result.draftId,
        draft_revision: result.draftRevision,
        file_name: result.fileName,
        mime_type: result.mimeType,
        blocks: result.blocks,
        ...result.assetId === void 0 ? {} : { asset_id: result.assetId },
        ...result.assetName === void 0 ? {} : { asset_name: result.assetName }
      };
    } catch (cause) {
      throw describeExportBlocked(cause);
    }
  },
  presentResult: presentValue("\u516C\u6587\u5BFC\u51FA", renderExported)
});
var toolContext;
function mountContext() {
  if (toolContext === void 0) {
    throw new Error("ow/tools-not-mounted: official-writing \u5DE5\u5177\u5C1A\u672A\u6302\u8F7D\uFF08\u7F3A\u5C11 registerOwTools \u88C5\u914D\uFF09\u3002");
  }
  return toolContext;
}
function writing() {
  const ctx = mountContext();
  let service;
  try {
    service = ctx.workdshOfficialWriting;
  } catch {
    service = void 0;
  }
  if (service === void 0) {
    throw new Error("ow/service-missing: workdshOfficialWriting \u672A\u88C5\u914D\uFF08\u7F3A\u5C11 OfficialWritingService\uFF09\u3002");
  }
  return service;
}
async function resolveSessionActor(exec) {
  exec.signal.throwIfAborted();
  const service = writing();
  const evidence = exec.agent === void 0 ? void 0 : { sessionId: String(exec.agent.id) };
  const current = await service.governance.resolveActor(evidence, exec.signal);
  const sessionId = current.sessionId ?? (exec.agent === void 0 ? void 0 : String(exec.agent.id));
  if (sessionId === void 0) {
    throw new Error("ow/session-required: \u65E0\u6CD5\u786E\u5B9A\u8C03\u7528\u4F1A\u8BDD\u8EAB\u4EFD\uFF08\u53D7\u4FE1\u89E3\u6790\u5931\u8D25\u4E14\u65E0 agent \u4E0A\u4E0B\u6587\uFF09\u3002");
  }
  return current;
}
function registerOwTools(context) {
  if (toolContext !== void 0 && toolContext !== context) {
    throw new Error("ow/tools-already-mounted: official-writing \u5DE5\u5177\u53EA\u80FD\u6302\u8F7D\u5230\u4E00\u4E2A\u63D2\u4EF6\u5B9E\u4F8B\u3002");
  }
  for (const name of OW_TOOL_NAMES) {
    if (context.tools.get(name) !== void 0) {
      throw new Error(`ow/tool-name-conflict: official-writing tool name already registered: ${name}`);
    }
  }
  toolContext = context;
  context.effect(() => () => {
    if (toolContext === context) toolContext = void 0;
  });
  context.effect(() => context.tools.register(owOutline));
  context.effect(() => context.tools.register(owDraft));
  context.effect(() => context.tools.register(owContinue));
  context.effect(() => context.tools.register(owRewrite));
  context.effect(() => context.tools.register(owNormalize));
  context.effect(() => context.tools.register(owCite));
  context.effect(() => context.tools.register(owExport));
  return [...OW_TOOL_NAMES];
}
export {
  OW_TOOL_NAMES,
  registerOwTools
};
