// src/services/official-writing-service.ts
import { Service } from "@deepseek-ai/cordis";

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
function getDocTypeSpec(key) {
  return REGISTRY_BY_KEY.get(key);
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

// src/domain/errors.ts
var OfficialWritingError = class extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "OfficialWritingError";
  }
};

// src/domain/outline.ts
import { randomUUID } from "node:crypto";
function validateOutlineSections(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw new OfficialWritingError("ow/outline-invalid", "\u63D0\u7EB2\u81F3\u5C11\u9700\u8981\u4E00\u8282\u3002");
  }
  return input.map((section, index) => {
    if (!section || typeof section !== "object" || Array.isArray(section)) {
      throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u5FC5\u987B\u662F\u5BF9\u8C61\u3002`);
    }
    const title = typeof section.title === "string" ? section.title.trim() : "";
    if (title === "") {
      throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u6807\u9898\u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
    if (!Array.isArray(section.points)) {
      throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u8981\u70B9\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4\u3002`);
    }
    const rawPoints = section.points;
    const points = rawPoints.map((point, pointIndex) => {
      if (typeof point !== "string" || point.trim() === "") {
        throw new OfficialWritingError("ow/outline-invalid", `\u7B2C ${index + 1} \u8282\u7B2C ${pointIndex + 1} \u4E2A\u8981\u70B9\u4E0D\u80FD\u4E3A\u7A7A\u3002`);
      }
      return point.trim();
    });
    return { title, points };
  });
}
function createOutline(input) {
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sessionId === "") {
    throw new OfficialWritingError("ow/outline-invalid", "\u63D0\u7EB2\u5FC5\u987B\u7ED1\u5B9A\u4F1A\u8BDD\uFF08sessionId \u4E0D\u80FD\u4E3A\u7A7A\uFF09\u3002");
  }
  const revision = input.revision ?? 1;
  if (!Number.isInteger(revision) || revision < 1) {
    throw new OfficialWritingError("ow/outline-invalid", `\u63D0\u7EB2\u4FEE\u8BA2\u53F7\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${revision}\u3002`);
  }
  return {
    id: input.id ?? `ow-outline-${randomUUID()}`,
    sessionId,
    revision,
    sections: validateOutlineSections(input.sections)
  };
}

// src/domain/draft.ts
import { randomUUID as randomUUID3 } from "node:crypto";

// src/domain/norm-report.ts
var SEVERITIES = ["info", "warn", "error"];
function requireIssueLocation(location, index) {
  if (location === void 0) return void 0;
  if (!location || typeof location !== "object" || Array.isArray(location)) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 location \u5FC5\u987B\u662F\u5BF9\u8C61\u3002`);
  }
  if (location.blockId !== void 0 && (typeof location.blockId !== "string" || location.blockId.trim() === "")) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 blockId \u4E0D\u80FD\u4E3A\u7A7A\u3002`);
  }
  if (location.paragraph !== void 0 && (!Number.isInteger(location.paragraph) || location.paragraph < 0)) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 paragraph \u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570\u3002`);
  }
  if (location.range !== void 0) {
    const range = location.range;
    if (!Array.isArray(range) || range.length !== 2 || !range.every((edge) => typeof edge === "number" && Number.isFinite(edge))) {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 range \u5FC5\u987B\u4E3A\u4E8C\u5143\u6570\u503C\u533A\u95F4\u3002`);
    }
  }
  return location;
}
function createNormReport(input) {
  const draftId = typeof input.draftId === "string" ? input.draftId.trim() : "";
  if (draftId === "") {
    throw new OfficialWritingError("ow/norm-report-invalid", "\u62A5\u544A\u5FC5\u987B\u7ED1\u5B9A\u8349\u7A3F\uFF08draftId \u4E0D\u80FD\u4E3A\u7A7A\uFF09\u3002");
  }
  if (!Number.isInteger(input.draftRevision) || input.draftRevision < 1) {
    throw new OfficialWritingError("ow/norm-report-invalid", `\u62A5\u544A\u7684\u8349\u7A3F\u4FEE\u8BA2\u53F7\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${input.draftRevision}\u3002`);
  }
  if (!Array.isArray(input.issues)) {
    throw new OfficialWritingError("ow/norm-report-invalid", "\u62A5\u544A\u7684 issues \u5FC5\u987B\u662F\u6570\u7EC4\u3002");
  }
  const issues = input.issues.map((issue, index) => {
    if (!issue || typeof issue !== "object") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u5FC5\u987B\u662F\u5BF9\u8C61\u3002`);
    }
    const rule = typeof issue.rule === "string" ? issue.rule.trim() : "";
    if (rule === "") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684\u89C4\u5219 ID \u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
    if (!SEVERITIES.includes(issue.severity)) {
      throw new OfficialWritingError(
        "ow/norm-report-invalid",
        `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 severity \u5FC5\u987B\u662F info/warn/error\uFF0C\u6536\u5230 ${String(issue.severity)}\u3002`
      );
    }
    const message = typeof issue.message === "string" ? issue.message.trim() : "";
    if (message === "") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 message \u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
    if (typeof issue.fixable !== "boolean") {
      throw new OfficialWritingError("ow/norm-report-invalid", `\u7B2C ${index + 1} \u6761\u95EE\u9898\u7684 fixable \u5FC5\u987B\u4E3A\u5E03\u5C14\u503C\u3002`);
    }
    return {
      rule,
      severity: issue.severity,
      message,
      location: requireIssueLocation(issue.location, index),
      fixable: issue.fixable
    };
  });
  const summary = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") summary.errors += 1;
    else if (issue.severity === "warn") summary.warnings += 1;
    else summary.infos += 1;
  }
  return { draftId, draftRevision: input.draftRevision, issues, summary };
}

// src/domain/citation.ts
import { randomUUID as randomUUID2 } from "node:crypto";
var CITATION_ID_FIELDS = [
  ["documentId", "\u6587\u6863 ID"],
  ["assetId", "\u8D44\u4EA7 ID"],
  ["revisionId", "\u4FEE\u8BA2 ID"],
  ["chunkId", "\u5757 ID"],
  ["name", "\u6587\u6863\u540D"]
];
function validateCitation(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u5FC5\u987B\u662F\u5BF9\u8C61\u3002");
  }
  const citation = input;
  for (const [field, label] of CITATION_ID_FIELDS) {
    const value = citation[field];
    if (typeof value !== "string" || value.trim() === "") {
      throw new OfficialWritingError("ow/citation-invalid", `\u5F15\u7528\u7684${label}\uFF08${field}\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002`);
    }
  }
  if (typeof citation.excerpt !== "string") {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7684 excerpt \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u3002");
  }
  if (typeof citation.score !== "number" || !Number.isFinite(citation.score) || citation.score < 0) {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7684 score \u5FC5\u987B\u4E3A\u975E\u8D1F\u6709\u9650\u6570\u3002");
  }
  if (citation.location !== void 0 && typeof citation.location !== "string") {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7684 location \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u3002");
  }
  const role = citation.role === "imitate" ? "imitate" : "cite";
  return {
    documentId: citation.documentId,
    assetId: citation.assetId,
    revisionId: citation.revisionId,
    chunkId: citation.chunkId,
    name: citation.name,
    location: citation.location,
    excerpt: citation.excerpt,
    score: citation.score,
    ...role === "imitate" ? { role } : {}
  };
}
function createCitationBinding(input) {
  const citation = validateCitation(input.citation);
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  const draftId = typeof input.draftId === "string" ? input.draftId.trim() : "";
  if (sessionId === "" || draftId === "") {
    throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7ED1\u5B9A\u5FC5\u987B\u643A\u5E26 sessionId \u4E0E draftId\u3002");
  }
  if (!Number.isInteger(input.draftRevision) || input.draftRevision < 1) {
    throw new OfficialWritingError("ow/citation-invalid", `\u5F15\u7528\u7ED1\u5B9A\u7684\u8349\u7A3F\u4FEE\u8BA2\u53F7\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${input.draftRevision}\u3002`);
  }
  return {
    id: input.id ?? `ow-cite-${randomUUID2()}`,
    sessionId,
    draftId,
    draftRevision: input.draftRevision,
    citation,
    boundAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/domain/draft.ts
var CITATION_MARK_RE = /【\s*引用\s*\d*\s*】/g;
function stripCitationMarks(content) {
  return content.split(/\r?\n/).map((line) => line.replace(CITATION_MARK_RE, "").trim()).filter((line) => line !== "").join("\n");
}
function validateDraftContent(content) {
  const normalized = stripCitationMarks(typeof content === "string" ? content : "");
  if (normalized === "") {
    throw new OfficialWritingError("ow/draft-invalid", "\u8349\u7A3F\u6B63\u6587\u4E0D\u80FD\u4E3A\u7A7A\u3002");
  }
  return normalized;
}
function requirePositiveInt(value, label) {
  if (!Number.isInteger(value) || value < 1) {
    throw new OfficialWritingError("ow/draft-invalid", `\u8349\u7A3F${label}\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${value}\u3002`);
  }
  return value;
}
function createDraft(input) {
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sessionId === "") {
    throw new OfficialWritingError("ow/draft-invalid", "\u8349\u7A3F\u5FC5\u987B\u7ED1\u5B9A\u4F1A\u8BDD\uFF08sessionId \u4E0D\u80FD\u4E3A\u7A7A\uFF09\u3002");
  }
  const number = requirePositiveInt(input.number, "\u7A3F\u53F7");
  const revision = requirePositiveInt(input.revision, "\u4FEE\u8BA2\u53F7");
  const content = validateDraftContent(input.content);
  const citations = (input.citations ?? []).map((citation) => validateCitation(citation));
  const id = input.id ?? `ow-draft-${randomUUID3()}`;
  let normReport;
  if (input.normReport !== void 0) {
    normReport = createNormReport({ draftId: id, draftRevision: revision, issues: input.normReport.issues });
  }
  return {
    id,
    sessionId,
    number,
    revision,
    content,
    citations,
    normReport,
    ...input.optimizedFrom === void 0 ? {} : { optimizedFrom: requirePositiveInt(input.optimizedFrom, "\u4F18\u5316\u6765\u6E90\u7A3F\u53F7") },
    createdAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/domain/record.ts
import { randomUUID as randomUUID4 } from "node:crypto";
function createWritingRecord(input) {
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  if (subject === "") {
    throw new OfficialWritingError("ow/record-invalid", "\u516C\u6587\u8BB0\u5F55\u6807\u9898\u4E0D\u80FD\u4E3A\u7A7A\u3002");
  }
  const warnings = (input.warnings ?? []).map((warning) => String(warning));
  if (input.kind === "rewrite") {
    const content = input.rewriteResult?.content ?? "";
    if (typeof content !== "string" || content.trim() === "") {
      throw new OfficialWritingError("ow/record-invalid", "\u6539\u5199\u8BB0\u5F55\u5FC5\u987B\u643A\u5E26\u975E\u7A7A\u6539\u5199\u7ED3\u679C\u3002");
    }
    if (input.checkResult !== void 0) {
      throw new OfficialWritingError("ow/record-invalid", "\u6539\u5199\u8BB0\u5F55\u4E0D\u5F97\u643A\u5E26\u68C0\u67E5\u7ED3\u679C\u3002");
    }
    return {
      id: input.id ?? `ow-rec-${randomUUID4()}`,
      kind: "rewrite",
      subject: subject.slice(0, 200),
      ...input.direction === void 0 ? {} : { direction: input.direction },
      ...input.sourceContent === void 0 || input.sourceContent.trim() === "" ? {} : { sourceContent: input.sourceContent },
      rewriteResult: { content },
      warnings,
      createdAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  if (input.kind !== "check") {
    throw new OfficialWritingError("ow/record-invalid", `\u672A\u77E5\u516C\u6587\u8BB0\u5F55\u7C7B\u578B\uFF1A${String(input.kind)}\u3002`);
  }
  const check = input.checkResult;
  if (check === void 0 || typeof check.review !== "string" || check.review.trim() === "") {
    throw new OfficialWritingError("ow/record-invalid", "\u68C0\u67E5\u8BB0\u5F55\u5FC5\u987B\u643A\u5E26\u975E\u7A7A\u6A21\u578B\u5BA1\u8BFB\u7ED3\u679C\u3002");
  }
  if (!Array.isArray(check.issues) || !check.summary || typeof check.summary.errors !== "number") {
    throw new OfficialWritingError("ow/record-invalid", "\u68C0\u67E5\u8BB0\u5F55\u5FC5\u987B\u643A\u5E26\u5B8C\u6574\u7684\u89C4\u8303\u68C0\u67E5\u7ED3\u679C\uFF08issues + summary\uFF09\u3002");
  }
  return {
    id: input.id ?? `ow-rec-${randomUUID4()}`,
    kind: "check",
    subject: subject.slice(0, 200),
    ...input.docType === void 0 ? {} : { docType: input.docType },
    ...input.sourceContent === void 0 || input.sourceContent.trim() === "" ? {} : { sourceContent: input.sourceContent },
    checkResult: {
      issues: check.issues.map((issue) => ({ ...issue })),
      summary: { ...check.summary },
      ...check.docTypeNotice === void 0 ? {} : { docTypeNotice: check.docTypeNotice },
      review: check.review
    },
    warnings,
    createdAt: input.now ?? (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/services/official-writing-service.ts
import { convertToMarkdown } from "workdsh-converters";

// src/export/docx.ts
import JSZip from "jszip";
var xml = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
var mmToTwips = (mm) => Math.round(mm * 1440 / 25.4);
var ptToHalfPoints = (pt) => Math.round(pt * 2);
var charsToTwips = (chars, sizePt) => Math.round(chars * sizePt * 20);
var DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
function docxFileName(title) {
  const stem = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").slice(0, 120);
  return `${stem || "\u516C\u6587"}.docx`;
}
async function renderOfficialDocx(input) {
  const zip = new JSZip();
  const layout = input.layout;
  const numbers = [];
  const listStack = [];
  function paragraphXml(block, firstLine, charTwips = 240) {
    const paragraph = [];
    if (block.type === "heading") paragraph.push(`<w:pStyle w:val="Heading${block.level ?? 1}"/>`);
    const style = block.style;
    if (style?.alignment) paragraph.push(`<w:jc w:val="${style.alignment === "justify" ? "both" : style.alignment}"/>`);
    if (style?.lineHeight) paragraph.push(`<w:spacing w:line="${Math.round(style.lineHeight * 240)}" w:lineRule="auto"/>`);
    const list = block.list;
    if (!list) listStack.length = 0;
    else {
      listStack.length = Math.min(listStack.length, list.depth + 1);
      const previous = listStack[list.depth];
      const start = list.start ?? 1;
      if (!previous || previous.type !== list.type || previous.start !== start) {
        listStack.length = list.depth;
        const numId = numbers.length + 1;
        const levels = Array.from({ length: 6 }, (_, level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${list.type === "bullet" ? "bullet" : "decimal"}"/><w:lvlText w:val="${list.type === "bullet" ? ["\u2022", "\u25E6", "\u25AA"][level % 3] : `%${level + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${720 * (level + 1)}"/></w:tabs><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join("");
        numbers.push({
          abstract: `<w:abstractNum w:abstractNumId="${numId}"><w:multiLevelType w:val="multilevel"/>${levels}</w:abstractNum>`,
          num: `<w:num w:numId="${numId}"><w:abstractNumId w:val="${numId}"/><w:lvlOverride w:ilvl="${list.depth}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`
        });
        listStack.push({ type: list.type, start, numId });
      }
      if (!list.continuation) paragraph.push(`<w:numPr><w:ilvl w:val="${list.depth}"/><w:numId w:val="${listStack[list.depth].numId}"/></w:numPr>`);
    }
    const left = (list ? 720 * (list.depth + 1) : 0) + (style?.indent ?? 0) * 360 + (style?.indentChars ? Math.round(style.indentChars * charTwips) : 0);
    const hanging = style?.hangingChars ? Math.round(style.hangingChars * charTwips) : 0;
    const indAttrs = [];
    const bodyLeft = hanging ? Math.max(left, hanging) : left;
    if (bodyLeft) indAttrs.push(`w:left="${bodyLeft}"`);
    if (hanging) indAttrs.push(`w:hanging="${hanging}"`);
    if (list && !list.continuation) indAttrs.push('w:hanging="360"');
    if (firstLine && !hanging && !style?.indentChars) {
      indAttrs.push(`w:firstLineChars="${firstLine.chars * 100}"`, `w:firstLine="${firstLine.twips}"`);
    }
    if (indAttrs.length) paragraph.push(`<w:ind ${indAttrs.join(" ")}/>`);
    const runs = block.runs.map((run) => {
      const marks = run.marks.map((mark) => ({ bold: "<w:b/>", italic: "<w:i/>", underline: '<w:u w:val="single"/>', strike: "<w:strike/>" })[mark]).join("");
      const runStyle = run.style;
      const props = marks + (runStyle?.fontFamily ? `<w:rFonts w:ascii="${xml(runStyle.fontFamily)}" w:hAnsi="${xml(runStyle.fontFamily)}" w:eastAsia="${xml(runStyle.fontFamily)}"/>` : "") + (runStyle?.fontSize ? `<w:sz w:val="${Math.round(runStyle.fontSize * 2)}"/><w:szCs w:val="${Math.round(runStyle.fontSize * 2)}"/>` : "") + (runStyle?.color ? `<w:color w:val="${runStyle.color.slice(1)}"/>` : "") + (runStyle?.backgroundColor ? `<w:shd w:val="clear" w:fill="${runStyle.backgroundColor.slice(1)}"/>` : "");
      const text = run.text.split(/\r\n|\r|\n/).map((line) => `<w:t xml:space="preserve">${xml(line)}</w:t>`).join("<w:br/>");
      return `<w:r><w:rPr>${props}</w:rPr>${text}</w:r>`;
    }).join("");
    return `<w:p>${paragraph.length ? `<w:pPr>${paragraph.join("")}</w:pPr>` : ""}${runs}</w:p>`;
  }
  function blockXml(block, firstLine, charTwips = 240) {
    if (!block) throw new Error("ow/export-failed: \u6587\u6863\u7ED3\u6784\u4E0D\u5B8C\u6574\uFF0C\u65E0\u6CD5\u5BFC\u51FA\u3002");
    if (block.type === "image" || block.type === "chart") {
      throw new Error(`ow/export-failed: \u516C\u6587\u5BFC\u51FA\u4E0D\u652F\u6301 ${block.type} \u5757\u3002`);
    }
    if (block.type !== "table") return paragraphXml(block, firstLine, charTwips);
    listStack.length = 0;
    const rows = block.table.rows;
    const grid = rows.map(() => []);
    rows.forEach((row, y) => {
      let x = 0;
      row.cells.forEach((cell) => {
        while (grid[y][x]) x += 1;
        for (let dy = 0; dy < cell.rowspan; dy += 1) for (let dx = 0; dx < cell.colspan; dx += 1) grid[y + dy][x + dx] = { cell, origin: dy === 0 };
        x += cell.colspan;
      });
    });
    const width = grid[0].length;
    const widths = Array.from({ length: width }, (_, x) => {
      for (const row of grid) {
        let col = 0;
        while (col < row.length) {
          const slot = row[col];
          if (x >= col && x < col + slot.cell.colspan && slot.cell.colwidth?.[x - col]) return slot.cell.colwidth[x - col] * 15;
          col += slot.cell.colspan;
        }
      }
      return Math.floor(9746 / width);
    });
    const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => `<w:${side} w:val="single" w:sz="4" w:color="C7CED8"/>`).join("");
    return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${grid.map((row) => {
      const cells = [];
      for (let x = 0; x < width; ) {
        const { cell, origin } = row[x];
        const props = `<w:tcW w:w="${widths.slice(x, x + cell.colspan).reduce((a, b) => a + b, 0)}" w:type="dxa"/>${cell.colspan > 1 ? `<w:gridSpan w:val="${cell.colspan}"/>` : ""}${cell.rowspan > 1 ? `<w:vMerge${origin ? ' w:val="restart"' : ""}/>` : ""}${cell.header ? '<w:shd w:fill="F0F3F8"/>' : ""}`;
        listStack.length = 0;
        cells.push(`<w:tc><w:tcPr>${props}</w:tcPr>${origin ? cell.paragraphs.map((p) => paragraphXml(p)).join("") : "<w:p/>"}</w:tc>`);
        x += cell.colspan;
      }
      return `<w:tr>${row.every((slot) => slot?.cell.header) ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`;
    }).join("")}</w:tbl>`;
  }
  const body = input.blocks.map((block) => {
    const firstLine = layout?.firstLineIndentChars != null && block.type === "paragraph" && !block.list && block.style?.alignment !== "center" && block.style?.indentChars == null && block.style?.hangingChars == null ? { chars: layout.firstLineIndentChars, twips: charsToTwips(layout.firstLineIndentChars, layout.defaultFont?.sizePt ?? 12) } : void 0;
    return blockXml(block, firstLine, (layout?.defaultFont?.sizePt ?? 12) * 20);
  }).join("");
  const WNS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const layoutOverrides = [];
  const layoutRels = [];
  const outside = layout?.pageNumber?.alignment === "outside";
  const pageFontRPr = (font, sizePt) => `<w:rPr><w:rFonts w:ascii="${xml(font)}" w:hAnsi="${xml(font)}" w:eastAsia="${xml(font)}"/><w:sz w:val="${ptToHalfPoints(sizePt)}"/><w:szCs w:val="${ptToHalfPoints(sizePt)}"/></w:rPr>`;
  const textRuns = (part) => part.text.split(/\r\n|\r|\n/).map((line) => `<w:r>${pageFontRPr(part.fontEastAsia, part.sizePt)}<w:t xml:space="preserve">${xml(line)}</w:t></w:r>`).join("<w:br/>");
  const pageNumberRuns = (pageNumber) => {
    const rPr = pageFontRPr(pageNumber.fontEastAsia, pageNumber.sizePt);
    const field = `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>1</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;
    return pageNumber.decorator === "\u4E00\u5B57\u7EBF" ? `<w:r>${rPr}<w:t xml:space="preserve">\u2014 </w:t></w:r>${field}<w:r>${rPr}<w:t xml:space="preserve"> \u2014</w:t></w:r>` : field;
  };
  if (layout?.header) {
    const part = `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${WNS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${textRuns(layout.header)}</w:p></w:hdr>`;
    zip.file("word/header1.xml", part);
    layoutOverrides.push('<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>');
    layoutRels.push('<Relationship Id="header1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>');
    if (outside) {
      zip.file("word/header2.xml", part);
      layoutOverrides.push('<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>');
      layoutRels.push('<Relationship Id="header2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>');
    }
  }
  if (layout?.footer || layout?.pageNumber) {
    const footer = layout.footer;
    const pageNumber = layout.pageNumber;
    const part = (jc) => `<?xml version="1.0" encoding="UTF-8"?><w:ftr ${WNS}><w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr>${footer ? textRuns(footer) : ""}${pageNumber ? pageNumberRuns(pageNumber) : ""}</w:p></w:ftr>`;
    zip.file("word/footer1.xml", part(pageNumber ? outside ? "right" : "center" : "center"));
    layoutOverrides.push('<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>');
    layoutRels.push('<Relationship Id="footer1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>');
    if (outside) {
      zip.file("word/footer2.xml", part("left"));
      layoutOverrides.push('<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>');
      layoutRels.push('<Relationship Id="footer2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>');
    }
  }
  if (outside) {
    zip.file("word/settings.xml", `<?xml version="1.0" encoding="UTF-8"?><w:settings ${WNS}><w:evenAndOddHeaders/></w:settings>`);
    layoutOverrides.push('<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>');
    layoutRels.push('<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>');
  }
  let sectPr;
  if (layout) {
    const refs = [];
    if (layout.header) refs.push('<w:headerReference w:type="default" r:id="header1"/>');
    if (layout.footer || layout.pageNumber) refs.push('<w:footerReference w:type="default" r:id="footer1"/>');
    if (outside) {
      if (layout.header) refs.push('<w:headerReference w:type="even" r:id="header2"/>');
      if (layout.footer || layout.pageNumber) refs.push('<w:footerReference w:type="even" r:id="footer2"/>');
    }
    const marginAttrs = [
      `w:top="${mmToTwips(layout.marginMm.top)}"`,
      `w:right="${mmToTwips(layout.marginMm.right)}"`,
      `w:bottom="${mmToTwips(layout.marginMm.bottom)}"`,
      `w:left="${mmToTwips(layout.marginMm.left)}"`
    ];
    if (layout.pageNumber?.distanceFromBodyMm != null) {
      marginAttrs.push(`w:footer="${Math.max(0, mmToTwips(layout.marginMm.bottom - layout.pageNumber.distanceFromBodyMm))}"`);
    }
    marginAttrs.push('w:gutter="0"');
    sectPr = `<w:sectPr>${refs.join("")}<w:pgSz w:w="${mmToTwips(layout.paper.widthMm)}" w:h="${mmToTwips(layout.paper.heightMm)}"/><w:pgMar ${marginAttrs.join(" ")}/>${layout.pageNumber ? '<w:pgNumType w:fmt="decimal"/>' : ""}</w:sectPr>`;
  } else {
    sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>';
  }
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${numbers.length ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ""}${layoutOverrides.join("")}</Types>`);
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/_rels/document.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${numbers.length ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' : ""}${layoutRels.join("")}</Relationships>`);
  if (numbers.length) {
    zip.file("word/numbering.xml", `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${numbers.map((n) => n.abstract).join("")}${numbers.map((n) => n.num).join("")}</w:numbering>`);
  }
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><w:body>${body}${sectPr}</w:body></w:document>`);
  const defaultFont = layout?.defaultFont;
  const rprDefault = defaultFont ? `<w:rPr><w:rFonts w:ascii="${xml(defaultFont.latin)}" w:hAnsi="${xml(defaultFont.latin)}" w:eastAsia="${xml(defaultFont.eastAsia)}"/><w:sz w:val="${ptToHalfPoints(defaultFont.sizePt)}"/><w:szCs w:val="${ptToHalfPoints(defaultFont.sizePt)}"/></w:rPr>` : '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="\u7B49\u7EBF"/><w:sz w:val="24"/></w:rPr>';
  const pprDefault = layout?.lineSpacingPt != null ? `<w:pPr><w:spacing w:before="0" w:after="0" w:line="${Math.round(layout.lineSpacingPt * 20)}" w:lineRule="exact"/></w:pPr>` : '<w:pPr><w:spacing w:after="160" w:line="360" w:lineRule="auto"/></w:pPr>';
  zip.file("word/styles.xml", `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault>${rprDefault}</w:rPrDefault><w:pPrDefault>${pprDefault}</w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3, 4, 5, 6].map((level) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="160"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[40, 32, 28, 26, 24, 24][level - 1]}"/></w:rPr></w:style>`).join("")}</w:styles>`);
  zip.forEach((_path, entry) => {
    entry.date = new Date(1980, 0, 1, 0, 0, 0);
  });
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", mimeType: DOCX_MIME_TYPE });
  return { bytes, fileName: docxFileName(input.title), mimeType: DOCX_MIME_TYPE };
}

// src/rules/common.ts
var COMMON_RULES = [
  // 标题必备（CHK-OW101）
  // 来源：GB/T 9704-2012 §7.3.1（标题为公文必备要素）；上游 _common.yaml 无对应 CHK 规则
  // （其 title 系列检查隐含标题存在），本条为导出闸门（P0 阻断）补配的断言。
  {
    id: "CHK-OW101",
    severity: "P0",
    field: "title",
    expected: { kind: "required" },
    message: "\u516C\u6587\u5E94\u6709\u6807\u9898\uFF08GB/T 9704-2012 \xA77.3.1\uFF09"
  },
  // 半角标点（CHK-OW001）
  // 来源：上游 FIX-C019 normalize_punctuation（target: all）。上游为无条件修复动作、无 CHK 断言，
  // 本条为其补配的检查断言；修复语义一致：中文语境半角标点转全角。
  // 口径（自定，保守）：仅当半角标点与汉字相邻时判定违规——「1.」序号（数字后句点）与小数点不受影响。
  // 引号类（""''）不在首版口径内（正文引用场景多，误报风险高）。
  {
    id: "CHK-OW001",
    severity: "P1",
    field: "all",
    expected: { kind: "fullWidthPunctuation" },
    message: "\u4E2D\u6587\u8BED\u5883\u5E94\u4F7F\u7528\u5168\u89D2\u6807\u70B9\uFF08\uFF0C\u3002\uFF1B\uFF1A\uFF1F\uFF01\uFF08\uFF09\uFF09\uFF0C\u4E0D\u5E94\u6DF7\u7528\u534A\u89D2\u6807\u70B9",
    fix: { kind: "normalizePunctuation" }
  },
  // 多余空白（CHK-OW002）
  // 来源：上游 FIX-C004 remove_extra_spaces（target: all）。本条为其补配的检查断言：
  // 结构化块中首行缩进是版式属性，文本层出现制表符/连续空格/全角空格/首尾空白即视为伪缩进残留。
  {
    id: "CHK-OW002",
    severity: "P2",
    field: "all",
    expected: { kind: "noExtraWhitespace" },
    message: "\u6B63\u6587\u4E0D\u5E94\u542B\u5236\u8868\u7B26\u3001\u8FDE\u7EED\u7A7A\u683C\u3001\u5168\u89D2\u7A7A\u683C\u6216\u9996\u5C3E\u7A7A\u767D\uFF08\u9996\u884C\u7F29\u8FDB\u7531\u7248\u5F0F\u53C2\u6570\u4FDD\u8BC1\uFF09",
    fix: { kind: "collapseWhitespace" }
  },
  // 标题序号体系（CHK-OW003）
  // 来源：上游 FIX-C020 normalize_headings + numbering_systems.chinese（法定公文：一、／（一）／1.／（1））。
  // 收窄说明：只矫正**已有**序号前缀的形状错误，不为无序号标题自动插入序号（无法区分有意省略）。
  {
    id: "CHK-OW003",
    severity: "P1",
    field: "heading",
    expected: { kind: "chineseNumbering" },
    message: "\u6807\u9898\u5E8F\u53F7\u5E94\u9075\u5FAA\u4E2D\u6587\u5E8F\u53F7\u4F53\u7CFB\uFF1A\u4E00\u3001\uFF0F\uFF08\u4E00\uFF09\uFF0F1.\uFF0F\uFF081\uFF09",
    fix: { kind: "renumberHeadings" }
  },
  // 空段落（CHK-OW004）
  // 来源：上游 FIX-C005 remove_extra_blank_lines（target: all）的文本层投影：
  // 结构化块模型中「空行」即空文本段落块；签名/日期等块间距由版式负责，不在文本层插空行。
  {
    id: "CHK-OW004",
    severity: "P2",
    field: "body",
    expected: { kind: "noEmptyParagraphs" },
    message: "\u6B63\u6587\u4E0D\u5E94\u4FDD\u7559\u7A7A\u6BB5\u843D\u6216\u591A\u4F59\u7A7A\u884C",
    fix: { kind: "removeEmptyParagraphs" }
  },
  // 称谓/主送机关格式（CHK-OW005）
  // 来源：上游 CHK-C041 称呼段格式检查（P2）的文本层投影——其对齐/缩进断言为版式属性不移植，
  // 「顶格」「冒号结尾」可表达为文本断言；修复对应上游 FIX-C041 fix_paragraph_type salutation。
  {
    id: "CHK-OW005",
    severity: "P2",
    field: "salutation",
    expected: { kind: "salutationFormat" },
    message: "\u79F0\u8C13\u6BB5\uFF08\u5982\u300C\u5C0A\u656C\u7684\u5404\u4F4D\u9886\u5BFC\u300D\u300C\u5404\u79D1\u5BA4\u300D\uFF09\u5E94\u9876\u683C\u7F16\u6392\u5E76\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E",
    fix: { kind: "normalizeSalutation" }
  },
  // 成文日期格式（CHK-OW006）
  // 来源：上游 date.format 模板数据（"YYYY年MM月DD日"）；GB/T 9704-2012 §7.3.6 成文日期用阿拉伯数字。
  // 上游对日期只有字体/对齐 CHK（版式，不移植），本条为格式断言补配；修复仅做分隔符归一（2026.10.25 → 2026年10月25日）。
  {
    id: "CHK-OW006",
    severity: "P1",
    field: "date",
    expected: { kind: "dateCn" },
    message: "\u6210\u6587\u65E5\u671F\u5E94\u91C7\u7528\u300CYYYY\u5E74M\u6708D\u65E5\u300D\u963F\u62C9\u4F2F\u6570\u5B57\u683C\u5F0F\uFF08GB/T 9704-2012 \xA77.3.6\uFF09",
    fix: { kind: "normalizeDate" }
  },
  // Markdown 残留（CHK-OW007）
  // 来源：上游 FIX-C030 convert_markdown（优先执行的修复动作）。本条为其补配的检查断言：
  // 行首 # 标题符、行首 -/*/+ 列表符、** 加粗。数字列表「1. 」与三级序号体系重合，不在判定范围。
  {
    id: "CHK-OW007",
    severity: "P2",
    field: "all",
    expected: { kind: "noMarkdownResidue" },
    message: "\u6B63\u6587\u4E0D\u5E94\u6B8B\u7559 Markdown \u6807\u8BB0\uFF08\u884C\u9996 #\u3001\u884C\u9996 - \u5217\u8868\u7B26\u3001** \u52A0\u7C97\uFF09",
    fix: { kind: "stripMarkdown" }
  }
  // ---------------------------------------------------------------------------
  // 未移植清单（_common.yaml 其余规则及原因）——与 NOTICE 汇总一致，此处逐条可对照：
  //
  // | 上游 ID | 内容 | 不移植原因 |
  // | --- | --- | --- |
  // | CHK-C001~C003, C011, C018 | 页边距 2.8/2.7cm、A4 纸张 | 版式属性归 OW-02 版式引擎；且上游默认值与 GB/T 9704-2012（天头 37mm/订口 28mm）不一致，方案 §3 明确不采纳其默认值 |
  // | CHK-C004~C005, C009~C010, C014~C015, C019~C020 | 正文字体/字号、各级标题字体/字号 | 字体/字号为版式属性（OW-02 参数表 + office 契约 defaultFont），块模型无字体属性 |
  // | CHK-C006, C032~C033, C035, C037, C049 | 行距 33pt | 版式属性；33pt 与「22 行撑满版心」不自洽，OW-02 取 29pt 并校验，不采纳上游值 |
  // | CHK-C012~C013, C021~C022, C025, C027, C036, C038, C050 | 缩进/对齐/加粗类 | 对齐、缩进、加粗均为版式属性，由 office 契约 layout 与 OW-02 负责 |
  // | CHK-C016~C017, C026, C028, C039~C041, C043~C046 | 署名/日期/主送/抄送/导语/过渡/会议日期段的字体对齐加粗 | 同上（其中 CHK-C041 的文本层投影已并入 CHK-OW005） |
  // | CHK-C023~C024, C029 | 页码字体/位置/字号 | 页码由 office 契约 pageNumber（OW-01）与 OW-02 参数拥有，块模型不可达 |
  // | CHK-C030 | 正文加粗范围 | 加粗为版式属性 |
  // | CHK-C042 | 导语段首句加粗 | 加粗为版式属性 |
  // | CHK-C047~C048 | 四级标题字体/字号 | 版式属性 |
  // | CHK-C051~C058 | 表格样式（表头/表体/单元格边距） | 块模型首版无表格块 |
  // | CHK-TBX001 | 文本框内容非空（红头/发文字号） | docx 结构层检查，结构化块模型不可达；版头属后置范围（方案 §14.1） |
  // | CHK-R002（request.yaml） | 一文一事 | 语义判断超出声明式断言能力，交由模型与人工审查 |
  // | title_spec / blank_line_rules / doc_title 等模板配置 | 标题字数上限、空行插入、字体字号配置 | 属模板配置与写作约束，非检查规则（标题生成由写作流程负责） |
  // | FIX 规则中 set_font/set_size/set_alignment/set_page_margins/set_page_number/set_table_style 等 | 版式修复 | 版式由 OW-02 参数表与 office 契约负责，不在语言层修 |
  // | FIX-N001（notice.yaml，ref CHK-N001 → normalize_headings） | 结语检查映射到标题归一 | 上游配置错误（动作与检查无关），不移植 |
  // ---------------------------------------------------------------------------
];

// src/rules/types/notice.ts
var NOTICE_RULES = [
  // 来源：notice.yaml CHK-N001（P2, ending.check, expected: 包含规范结语）
  {
    id: "CHK-N001",
    severity: "P2",
    field: "ending",
    expected: { kind: "containsAny", values: ["\u7279\u6B64\u901A\u77E5"] },
    message: "\u901A\u77E5\u5E94\u4EE5\u300C\u7279\u6B64\u901A\u77E5\u300D\u7B49\u89C4\u8303\u7ED3\u8BED\u7ED3\u5C3E"
  },
  // 来源：notice.yaml CHK-N002（P1, title.pattern, expected: 包含「关于」和「通知」）
  {
    id: "CHK-N002",
    severity: "P1",
    field: "title",
    expected: { kind: "containsAll", values: ["\u5173\u4E8E", "\u901A\u77E5"] },
    message: "\u901A\u77E5\u6807\u9898\u5E94\u4E3A\u300C\u5173\u4E8E\u2026\u2026\u7684\u901A\u77E5\u300D\u683C\u5F0F"
  },
  // 来源：notice.yaml CHK-N003（P1, content.notice_items, expected: 通知事项明确）
  // 要素完整性为声明式启发检查（关键词组），语义充分性最终由模型与人工把关。
  {
    id: "CHK-N003",
    severity: "P1",
    field: "body",
    expected: {
      kind: "keywordGroups",
      minGroups: 3,
      groups: [
        ["\u4E8B\u9879", "\u73B0\u5C06", "\u51B3\u5B9A", "\u5B89\u6392", "\u901A\u77E5\u5982\u4E0B"],
        // 事项
        ["\u65F6\u95F4", "\u5179\u5B9A\u4E8E", "\u81EA", "\u8D77", "\u53EC\u5F00", "\u4E3E\u884C", "\u5F00\u5C55", "\u4E3E\u529E"],
        // 时间
        ["\u5730\u70B9", "\u5728", "\u5730\u5740", "\u4F1A\u573A", "\u4F1A\u8BAE\u5BA4"],
        // 地点
        ["\u8981\u6C42", "\u8BF7", "\u52A1\u5FC5", "\u5E94\u5F53", "\u6309\u7167", "\u9075\u7167"]
        // 要求
      ]
    },
    message: "\u901A\u77E5\u5E94\u660E\u786E\u544A\u77E5\u4E8B\u9879\u3001\u65F6\u95F4\u3001\u5730\u70B9\u3001\u8981\u6C42\u7B49\u8981\u7D20"
  }
];

// src/rules/types/report.ts
var REPORT_RULES = [
  // 来源：report.yaml CHK-RPT001（P2, ending.check, expected: 包含规范结语）
  {
    id: "CHK-RPT001",
    severity: "P2",
    field: "ending",
    expected: { kind: "containsAny", values: ["\u7279\u6B64\u62A5\u544A"] },
    message: "\u62A5\u544A\u5E94\u4EE5\u300C\u7279\u6B64\u62A5\u544A\u300D\u7B49\u89C4\u8303\u7ED3\u8BED\u7ED3\u5C3E"
  },
  // 来源：report.yaml CHK-RPT002（P1, content.report_items, expected: 报告内容完整）
  // 要素完整性为声明式启发检查（关键词组），语义充分性最终由模型与人工把关。
  {
    id: "CHK-RPT002",
    severity: "P1",
    field: "body",
    expected: {
      kind: "keywordGroups",
      minGroups: 3,
      groups: [
        ["\u60C5\u51B5", "\u5B8C\u6210", "\u5F00\u5C55", "\u8FDB\u5C55", "\u603B\u7ED3", "\u63A8\u8FDB"],
        // 工作情况
        ["\u95EE\u9898", "\u4E0D\u8DB3", "\u6B20\u7F3A", "\u8584\u5F31", "\u5B58\u5728"],
        // 存在问题
        ["\u4E0B\u4E00\u6B65", "\u4E0B\u6B65", "\u6253\u7B97", "\u8BA1\u5212", "\u62DF", "\u5C06"]
        // 下步打算
      ]
    },
    message: "\u62A5\u544A\u5E94\u5305\u542B\u5DE5\u4F5C\u60C5\u51B5\u3001\u5B58\u5728\u95EE\u9898\u3001\u4E0B\u6B65\u6253\u7B97"
  },
  // 来源：report.yaml CHK-RPT003（P2, title.pattern, expected: 包含「报告」字样）
  {
    id: "CHK-RPT003",
    severity: "P2",
    field: "title",
    expected: { kind: "containsAll", values: ["\u62A5\u544A"] },
    message: "\u62A5\u544A\u6807\u9898\u5E94\u5305\u542B\u300C\u5173\u4E8E\u2026\u2026\u7684\u62A5\u544A\u300D\u683C\u5F0F"
  }
];

// src/rules/types/request.ts
var REQUEST_RULES = [
  // 来源：request.yaml CHK-R001（P0, ending.check, expected: 使用「妥否，请批示」等）
  // 上游 message 引用的两个结语原样移植；containsAny 为子串判定，结语带句号（「妥否，请批示。」）不影响命中。
  {
    id: "CHK-R001",
    severity: "P0",
    field: "ending",
    expected: { kind: "containsAny", values: ["\u59A5\u5426\uFF0C\u8BF7\u6279\u793A", "\u4EE5\u4E0A\u8BF7\u793A\uFF0C\u8BF7\u4E88\u6279\u590D"] },
    message: "\u8BF7\u793A\u5E94\u4EE5\u300C\u59A5\u5426\uFF0C\u8BF7\u6279\u793A\u300D\u300C\u4EE5\u4E0A\u8BF7\u793A\uFF0C\u8BF7\u4E88\u6279\u590D\u300D\u7B49\u7ED3\u8BED\u7ED3\u5C3E"
  },
  // 来源：request.yaml CHK-R003（P1, header.recipient, expected: 主送一个上级机关）
  // 文本层投影：主送机关（称谓块）数量 ≤ 1；保留哪个属语义选择，不可自动修复。
  // 上游字段 header.recipient 对应本引擎的 salutation 块。
  {
    id: "CHK-R003",
    severity: "P1",
    field: "salutation",
    expected: { kind: "blockCountMax", max: 1 },
    message: "\u8BF7\u793A\u4E00\u822C\u53EA\u5199\u4E00\u4E2A\u4E3B\u9001\u673A\u5173"
  }
  // CHK-R002（P1, content.single_topic, 一文一事）：未移植——「一事」的判定是语义层面，
  // 声明式断言无法可靠表达；交由模型与人工审查（未移植清单见 NOTICE 与 common.ts）。
];

// src/rules/severity.ts
var SEVERITY_TO_LEVEL = Object.freeze({
  P0: "error",
  P1: "warn",
  P2: "info"
});

// src/rules/engine.ts
var DOC_TYPE_RULES = Object.freeze({
  notice: NOTICE_RULES,
  report: REPORT_RULES,
  request: REQUEST_RULES
});
var SUPPORTED_DOC_TYPES = Object.freeze(Object.keys(DOC_TYPE_RULES));
var ALL_RULES = (() => {
  const all = [...COMMON_RULES, ...Object.values(DOC_TYPE_RULES).flat()];
  assertUniqueRuleIds(all);
  return all;
})();
var ALL_RULES_BY_ID = new Map(ALL_RULES.map((r) => [r.id, r]));
function assertUniqueRuleIds(rules) {
  const seen = /* @__PURE__ */ new Set();
  for (const rule of rules) {
    if (seen.has(rule.id)) throw new Error(`\u89C4\u8303\u5316\u89C4\u5219 ID \u91CD\u590D: ${rule.id}`);
    seen.add(rule.id);
  }
}
function getRulesForDocType(docType) {
  const docRules = DOC_TYPE_RULES[docType];
  if (docRules === void 0) {
    return {
      rules: COMMON_RULES,
      docTypeCovered: false,
      docTypeNotice: `\u8BE5\u7C7B\u6587\u79CD\u4E13\u5C5E\u89C4\u5219\u672A\u8986\u76D6\uFF1A${docType}\u3002\u672C\u6B21\u4EC5\u6267\u884C\u901A\u7528\u89C4\u5219\uFF0C\u672A\u8FD0\u884C\u6587\u79CD\u4E13\u5C5E\u68C0\u67E5\uFF0C\u672C\u62A5\u544A\u4E0D\u4EE3\u8868\u5B8C\u5168\u5408\u89C4\u3002`
    };
  }
  return { rules: [...COMMON_RULES, ...docRules], docTypeCovered: true };
}
var FIELD_KIND = {
  title: "title",
  body: "paragraph",
  heading: "heading",
  salutation: "salutation",
  signature: "signature",
  date: "date",
  attachment: "attachment"
};
function blocksForField(field, blocks) {
  if (field === "all") return blocks;
  if (field === "ending") {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind === "paragraph") return [blocks[i]];
    }
    return [];
  }
  const kind = FIELD_KIND[field];
  return blocks.filter((b) => b.kind === kind);
}
function makeIssue(rule, block, range) {
  const location = block ? {
    blockId: block.id,
    ...block.paragraph !== void 0 ? { paragraph: block.paragraph } : {},
    ...range !== void 0 ? { range } : {}
  } : (
    // 无对应块可定位（如缺少标题块）：blockId 为空串并在消息中说明。
    { blockId: "" }
  );
  return {
    rule: rule.id,
    severity: SEVERITY_TO_LEVEL[rule.severity],
    message: rule.message,
    location,
    fixable: rule.fix !== void 0
  };
}
var CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
function isCjk(ch) {
  return ch !== void 0 && ch !== "" && CJK_RE.test(ch);
}
function findPunctuationRange(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : void 0;
    const next = i < text.length - 1 ? text[i + 1] : void 0;
    let bad = false;
    if (ch === "," || ch === ";" || ch === ":" || ch === "?" || ch === "!") bad = isCjk(prev) || isCjk(next);
    else if (ch === ".") bad = isCjk(prev);
    else if (ch === "(") bad = isCjk(next);
    else if (ch === ")") bad = isCjk(prev);
    if (bad) return [i, i + 1];
  }
  return void 0;
}
function findWhitespaceRange(text) {
  if (text.length === 0) return void 0;
  const trimmed = text.trim();
  if (trimmed.length !== text.length) {
    const first = text.search(/\S/);
    if (first === -1) return [0, text.length];
    if (first > 0) return [0, first];
    return [text.trimEnd().length, text.length];
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "	" || ch === "\u3000") return [i, i + 1];
    if (ch === " " && text[i + 1] === " ") {
      let j = i;
      while (text[j] === " ") j++;
      return [i, j];
    }
  }
  return void 0;
}
var MARKDOWN_RESIDUES = [
  /(^|\n)[ \t]*#{1,6}[ \t]/,
  // 行首标题符（# 后须有空格，避免误伤「#1」类编号）
  /(^|\n)[ \t]*[-*+][ \t]/,
  // 行首列表符
  /\*\*/
  // 加粗标记（成对与否都视为残留）
];
function findMarkdownRange(text) {
  for (const re of MARKDOWN_RESIDUES) {
    const m = re.exec(text);
    if (m) return [m.index, m.index + m[0].length];
  }
  return void 0;
}
var CN_DIGITS = ["\u96F6", "\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u4E03", "\u516B", "\u4E5D"];
function formatCnNumber(n) {
  if (!Number.isInteger(n) || n < 1 || n > 99) return void 0;
  if (n < 10) return CN_DIGITS[n];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return (tens > 1 ? CN_DIGITS[tens] : "") + "\u5341" + (ones > 0 ? CN_DIGITS[ones] : "");
}
function parseCnNumber(s) {
  if (s.length === 1) {
    const i = CN_DIGITS.indexOf(s);
    return i >= 1 ? i : void 0;
  }
  if (s === "\u5341") return 10;
  const m = /^([一二三四五六七八九])十([一二三四五六七八九])?$/.exec(s);
  if (!m) return void 0;
  const tens = CN_DIGITS.indexOf(m[1]) * 10;
  return m[2] !== void 0 ? tens + CN_DIGITS.indexOf(m[2]) : tens;
}
function parseNumberToken(s) {
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isInteger(n) && n >= 1 ? n : void 0;
  }
  return parseCnNumber(s);
}
var NUM_TOKEN = String.raw`(?:\d{1,3}|[一二三四五六七八九十]{1,3})`;
var PAREN_SERIAL_RE = new RegExp(`^[\uFF08(](${NUM_TOKEN})[\uFF09)]`);
var BARE_SERIAL_RE = new RegExp(`^(${NUM_TOKEN})([\u3001.\uFF0E\uFF0C])`);
function expectedSerialPrefix(level, value) {
  switch (level) {
    case 1: {
      const cn = formatCnNumber(value);
      return cn === void 0 ? void 0 : `${cn}\u3001`;
    }
    case 2: {
      const cn = formatCnNumber(value);
      return cn === void 0 ? void 0 : `\uFF08${cn}\uFF09`;
    }
    case 3:
      return `${value}.`;
    case 4:
      return `\uFF08${value}\uFF09`;
    default:
      return void 0;
  }
}
function matchSerialPrefix(text) {
  const lead = /^[ \t　]*/.exec(text)[0].length;
  const rest = text.slice(lead);
  const paren = PAREN_SERIAL_RE.exec(rest);
  if (paren) {
    const value = parseNumberToken(paren[1]);
    if (value === void 0) return void 0;
    return { range: [lead, lead + paren[0].length], value, paren: true };
  }
  const bare = BARE_SERIAL_RE.exec(rest);
  if (bare) {
    const after = rest[bare[0].length];
    if ((bare[2] === "." || bare[2] === "\uFF0E") && after !== void 0 && /\d/.test(after)) return void 0;
    const value = parseNumberToken(bare[1]);
    if (value === void 0) return void 0;
    return { range: [lead, lead + bare[0].length], value, paren: false };
  }
  return void 0;
}
function checkHeadingNumbering(text, level) {
  const match = matchSerialPrefix(text);
  if (!match) return void 0;
  const expectedPrefix = expectedSerialPrefix(level, match.value);
  if (expectedPrefix === void 0) return void 0;
  if (text.slice(match.range[0]).startsWith(expectedPrefix)) return void 0;
  return {
    range: match.range,
    expectedPrefix,
    tail: text.slice(match.range[1]).replace(/^[ \t　]+/, "")
  };
}
var PUNCT_MAP = Object.freeze({
  ",": "\uFF0C",
  ";": "\uFF1B",
  ":": "\uFF1A",
  "?": "\uFF1F",
  "!": "\uFF01",
  ".": "\u3002",
  "(": "\uFF08",
  ")": "\uFF09"
});
function fixPunctuationText(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : void 0;
    const next = i < text.length - 1 ? text[i + 1] : void 0;
    const mapped = PUNCT_MAP[ch];
    let bad = false;
    if (mapped !== void 0) {
      if (ch === ".") bad = isCjk(prev);
      else if (ch === "(") bad = isCjk(next);
      else if (ch === ")") bad = isCjk(prev);
      else bad = isCjk(prev) || isCjk(next);
    }
    out += bad ? mapped : ch;
  }
  return out;
}
function fixWhitespaceText(text) {
  return text.replace(/[\t　]/g, " ").replace(/ {2,}/g, " ").replace(/^ +| +$/g, "");
}
function fixMarkdownText(text) {
  let t = text.replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, "$1");
  t = t.replace(/(^|\n)[ \t]*[-*+][ \t]+/g, "$1");
  t = t.split("**").join("");
  return t;
}
function fixSalutationText(text) {
  const t = text.replace(/^[ \t　]+/, "").replace(/[ \t　]+$/, "");
  if (t === "") return text;
  if (t.endsWith("\uFF1A")) return t;
  if (t.endsWith(":")) return `${t.slice(0, -1)}\uFF1A`;
  if (/[。；？！、，]$/.test(t)) return `${t.slice(0, -1)}\uFF1A`;
  return `${t}\uFF1A`;
}
function fixDateText(text) {
  const half = text.trim().replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 65248));
  const m = /^(\d{4})[年./－-](\d{1,2})[月./－-](\d{1,2})日?$/.exec(half);
  return m ? `${m[1]}\u5E74${m[2]}\u6708${m[3]}\u65E5` : text;
}
function mapBlockText(blocks, fn, kinds) {
  return blocks.map((b) => {
    if (kinds !== void 0 && !kinds.includes(b.kind)) return b;
    const text = fn(b.text);
    return text === b.text ? b : { ...b, text };
  });
}
function checkRule(rule, blocks) {
  const expected = rule.expected;
  const selected = blocksForField(rule.field, blocks);
  switch (expected.kind) {
    case "required": {
      if (selected.some((b) => b.text.trim() !== "")) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "regexMatch": {
      let re;
      try {
        re = new RegExp(expected.pattern, expected.flags ?? "");
      } catch (error) {
        throw new Error(`\u89C4\u5219 ${rule.id} \u7684\u6B63\u5219\u65E0\u6548: ${String(error)}`);
      }
      return selected.filter((b) => !re.test(b.text.trim())).map((b) => makeIssue(rule, b));
    }
    case "containsAny": {
      const joined = selected.map((b) => b.text).join("\n");
      if (expected.values.some((v) => joined.includes(v))) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "containsAll": {
      const joined = selected.map((b) => b.text).join("\n");
      if (expected.values.every((v) => joined.includes(v))) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "keywordGroups": {
      const joined = selected.map((b) => b.text).join("\n");
      const hit = expected.groups.filter((g) => g.some((k) => joined.includes(k))).length;
      if (hit >= expected.minGroups) return [];
      return [makeIssue(rule, selected[0])];
    }
    case "maxLength": {
      return selected.filter((b) => b.text.trim().length > expected.max).map((b) => makeIssue(rule, b));
    }
    case "blockCountMax": {
      return selected.slice(expected.max).map((b) => makeIssue(rule, b));
    }
    case "fullWidthPunctuation": {
      return selected.map((b) => ({ block: b, range: findPunctuationRange(b.text) })).filter((x) => x.range !== void 0).map((x) => makeIssue(rule, x.block, x.range));
    }
    case "noExtraWhitespace": {
      return selected.map((b) => ({ block: b, range: findWhitespaceRange(b.text) })).filter((x) => x.range !== void 0).map((x) => makeIssue(rule, x.block, x.range));
    }
    case "noMarkdownResidue": {
      return selected.map((b) => ({ block: b, range: findMarkdownRange(b.text) })).filter((x) => x.range !== void 0).map((x) => makeIssue(rule, x.block, x.range));
    }
    case "chineseNumbering": {
      const issues = [];
      for (const b of selected) {
        if (b.kind !== "heading" || b.level === void 0) continue;
        const violation = checkHeadingNumbering(b.text, b.level);
        if (violation) issues.push(makeIssue(rule, b, violation.range));
      }
      return issues;
    }
    case "salutationFormat": {
      const issues = [];
      for (const b of selected) {
        if (b.text.trim() === "") continue;
        const range = findWhitespaceRange(b.text) ?? (b.text.trim().endsWith("\uFF1A") ? void 0 : [0, b.text.length]);
        if (range) issues.push(makeIssue(rule, b, range));
      }
      return issues;
    }
    case "dateCn": {
      return selected.filter((b) => !/^\d{4}年\d{1,2}月\d{1,2}日$/.test(b.text.trim())).map((b) => makeIssue(rule, b));
    }
    case "noEmptyParagraphs": {
      return selected.filter((b) => b.text.trim() === "").map((b) => makeIssue(rule, b, [0, 0]));
    }
  }
}
function runNormalization(blocks, options) {
  const ruleSet = getRulesForDocType(options.docType);
  const issues = [];
  for (const rule of ruleSet.rules) issues.push(...checkRule(rule, blocks));
  const summary = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") summary.errors++;
    else if (issue.severity === "warn") summary.warnings++;
    else summary.infos++;
  }
  return {
    docType: options.docType,
    docTypeCovered: ruleSet.docTypeCovered,
    ...ruleSet.docTypeNotice !== void 0 ? { docTypeNotice: ruleSet.docTypeNotice } : {},
    issues,
    summary
  };
}
var FIX_PIPELINE = [
  "stripMarkdown",
  "collapseWhitespace",
  "normalizePunctuation",
  "renumberHeadings",
  "normalizeSalutation",
  "normalizeDate",
  "removeEmptyParagraphs"
];
var FIX_IMPLEMENTATIONS = Object.freeze({
  stripMarkdown: (blocks) => mapBlockText(blocks, fixMarkdownText),
  collapseWhitespace: (blocks) => mapBlockText(blocks, fixWhitespaceText),
  normalizePunctuation: (blocks) => mapBlockText(blocks, fixPunctuationText),
  renumberHeadings: (blocks) => blocks.map((b) => {
    if (b.kind !== "heading" || b.level === void 0) return b;
    const violation = checkHeadingNumbering(b.text, b.level);
    if (!violation) return b;
    const text = `${violation.expectedPrefix}${violation.tail}`;
    return { ...b, text };
  }),
  normalizeSalutation: (blocks) => mapBlockText(blocks, fixSalutationText, ["salutation"]),
  normalizeDate: (blocks) => mapBlockText(blocks, fixDateText, ["date"]),
  removeEmptyParagraphs: (blocks) => blocks.filter((b) => !(b.kind === "paragraph" && b.text.trim() === ""))
});
function applyFixes(blocks, report, ruleIds) {
  const limit = ruleIds === void 0 ? void 0 : new Set(ruleIds);
  const byKind = /* @__PURE__ */ new Map();
  for (const issue of report.issues) {
    if (limit !== void 0 && !limit.has(issue.rule)) continue;
    const rule = ALL_RULES_BY_ID.get(issue.rule);
    if (rule?.fix === void 0) continue;
    const ids = byKind.get(rule.fix.kind) ?? [];
    if (!ids.includes(rule.id)) ids.push(rule.id);
    byKind.set(rule.fix.kind, ids);
  }
  let out = blocks;
  for (const kind of FIX_PIPELINE) {
    if (!byKind.has(kind)) continue;
    out = FIX_IMPLEMENTATIONS[kind](out);
  }
  const applied = [];
  for (const kind of FIX_PIPELINE) {
    for (const id of byKind.get(kind) ?? []) applied.push(id);
  }
  return { blocks: out, applied };
}

// src/storage/domain.ts
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
var iso = z.string().min(1);
var bounded = z.string().min(1).max(512);
var resourceOwnerSchema = z.object({
  organizationId: bounded,
  ownerPrincipalId: bounded,
  scope: z.enum(["personal", "organization", "project"]),
  projectId: bounded.optional()
}).superRefine((owner, ctx) => {
  if (owner.scope === "project" && !owner.projectId) {
    ctx.addIssue({ code: "custom", message: "project scope \u5FC5\u987B\u643A\u5E26 projectId\u3002" });
  }
  if (owner.scope !== "project" && owner.projectId !== void 0) {
    ctx.addIssue({ code: "custom", message: "\u4EC5 project scope \u5141\u8BB8\u643A\u5E26 projectId\u3002" });
  }
});
var citationSchema = z.object({
  documentId: bounded,
  assetId: bounded,
  revisionId: bounded,
  chunkId: bounded,
  // Content fields follow the DOMAIN validation (validateCitation: non-empty string,
  // no length cap — KB document names are outside this plugin's control). A storage-side
  // cap here would let a valid-at-write record fail the OPEN boundary (invalidRecords
  // rejects) and take the whole domain down on restart.
  name: z.string().min(1),
  location: z.string().optional(),
  excerpt: z.string(),
  score: z.number().finite().nonnegative(),
  /** 材料角色（2026-11-04 双模式）：optional 兼容旧记录；缺省/非法按 cite 消费。 */
  role: z.enum(["cite", "imitate"]).optional()
});
var normReportSchema = z.object({
  draftId: bounded,
  draftRevision: z.number().int().positive(),
  issues: z.array(
    z.object({
      rule: bounded,
      severity: z.enum(["info", "warn", "error"]),
      message: z.string().min(1),
      location: z.object({
        blockId: z.string().min(1).optional(),
        paragraph: z.number().int().nonnegative().optional(),
        range: z.tuple([z.number().finite(), z.number().finite()]).optional()
      }).optional(),
      fixable: z.boolean()
    })
  ),
  summary: z.object({ errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(), infos: z.number().int().nonnegative() })
}).superRefine((report, ctx) => {
  const counted = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of report.issues) {
    if (issue.severity === "error") counted.errors += 1;
    else if (issue.severity === "warn") counted.warnings += 1;
    else counted.infos += 1;
  }
  if (report.summary.errors !== counted.errors || report.summary.warnings !== counted.warnings || report.summary.infos !== counted.infos) {
    ctx.addIssue({ code: "custom", message: "summary \u5FC5\u987B\u7B49\u4E8E issues \u6309 severity \u7684\u8BA1\u6570\uFF08\u73B0\u7B97\u6D3E\u751F\uFF09\u3002" });
  }
});
var writingSessionRecordSchema = z.object({
  id: bounded,
  docType: bounded,
  subject: z.string().min(1).max(256),
  owner: resourceOwnerSchema,
  currentDraftId: bounded.optional(),
  createdAt: iso,
  updatedAt: iso,
  /** Archive semantics (2026-10-27): deletion = archivedAt stamp; records and history stay on the medium. */
  archivedAt: iso.optional()
});
var outlineRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  revision: z.number().int().positive(),
  sections: z.array(z.object({ title: z.string().min(1), points: z.array(z.string().min(1)) })).min(1),
  owner: resourceOwnerSchema,
  createdAt: iso,
  /** Single-copy semantics: saving a new outline archives the session's previous active ones. */
  archivedAt: iso.optional()
});
var draftRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  number: z.number().int().positive(),
  revision: z.number().int().positive(),
  content: z.string().min(1),
  citations: z.array(citationSchema),
  normReport: normReportSchema.optional(),
  optimizedFrom: z.number().int().positive().optional(),
  owner: resourceOwnerSchema,
  createdAt: iso
}).superRefine((record, ctx) => {
  if (record.normReport !== void 0) {
    if (record.normReport.draftId !== record.id || record.normReport.draftRevision !== record.revision) {
      ctx.addIssue({ code: "custom", message: "normReport \u5FC5\u987B\u4E0E\u6240\u5C5E\u8349\u7A3F\u4FEE\u8BA2\u7ED1\u5B9A\uFF08draftId/draftRevision \u4E00\u81F4\uFF09\u3002" });
    }
  }
});
var citationBindingRecordSchema = z.object({
  id: bounded,
  sessionId: bounded,
  draftId: bounded,
  draftRevision: z.number().int().positive(),
  citation: citationSchema,
  owner: resourceOwnerSchema,
  boundAt: iso
});
var checkIssueSchema = z.object({
  rule: bounded,
  severity: z.enum(["info", "warn", "error"]),
  message: z.string().min(1),
  fixable: z.boolean()
});
var writingRecordSchema = z.object({
  id: bounded,
  kind: z.enum(["rewrite", "check"]),
  subject: z.string().min(1).max(256),
  docType: bounded.optional(),
  direction: z.string().min(1).max(512).optional(),
  rewriteResult: z.object({ content: z.string().min(1) }).optional(),
  // 原始输入正文（2026-10-27 第八轮需求②，可选）：旧记录无此字段；与草稿正文同形不限长。
  sourceContent: z.string().min(1).optional(),
  checkResult: z.object({
    issues: z.array(checkIssueSchema),
    summary: z.object({
      errors: z.number().int().nonnegative(),
      warnings: z.number().int().nonnegative(),
      infos: z.number().int().nonnegative()
    }),
    docTypeNotice: z.string().min(1).optional(),
    review: z.string().min(1)
  }).optional(),
  warnings: z.array(z.string()),
  owner: resourceOwnerSchema,
  createdAt: iso,
  // 删除 = 归档（2026-10-27 第九轮需求⑧）：加性可选字段，旧记录无此字段；与
  // sessions 表的 archiveSession 同款语义（stamp on the medium，不物理删）。
  archivedAt: iso.optional()
}).superRefine((record, ctx) => {
  if (record.kind === "rewrite") {
    if (record.rewriteResult === void 0 || record.checkResult !== void 0) {
      ctx.addIssue({ code: "custom", message: "rewrite \u8BB0\u5F55\u5FC5\u987B\u643A\u5E26 rewriteResult \u4E14\u4E0D\u5F97\u643A\u5E26 checkResult\u3002" });
    }
    return;
  }
  if (record.checkResult === void 0 || record.rewriteResult !== void 0) {
    ctx.addIssue({ code: "custom", message: "check \u8BB0\u5F55\u5FC5\u987B\u643A\u5E26 checkResult \u4E14\u4E0D\u5F97\u643A\u5E26 rewriteResult\u3002" });
  }
});
var inputSectionDraftSchema = z.object({
  title: z.string().max(200),
  points: z.string().max(2e4)
});
var sessionInputRecordSchema = z.object({
  /** 快照键（会话键或空白页键）：读取只按 key 命中，从不解回业务字段。 */
  id: bounded,
  /** 会话快照携带其会话；空白页快照（未绑定会话）缺省。 */
  sessionId: z.string().min(1).max(512).optional(),
  docType: z.string().max(128),
  subject: z.string().max(256),
  outlineEditing: z.boolean(),
  sections: z.array(inputSectionDraftSchema).max(64),
  materialInstruction: z.string().max(4e3),
  /** 详细内容（事由，2026-11-04）：主题装不下的完整背景说明；optional 兼容旧快照。 */
  subjectDetail: z.string().max(2e3).optional(),
  /** 仿写说明（2026-11-04 双模式）：作用于 role=imitate 范文材料；optional 兼容旧快照。 */
  imitateInstruction: z.string().max(4e3).optional(),
  selectedMaterials: z.array(citationSchema).max(64),
  materialSource: z.enum(["knowledge", "library"]),
  materialKbId: z.string().max(512),
  materialQuery: z.string().max(512),
  optimizeDirection: z.string().max(512),
  /** 深度思考开关（2026-11-03 耗时优化）：optional 兼容旧快照记录（缺省=关）。 */
  thinking: z.boolean().optional(),
  owner: resourceOwnerSchema,
  updatedAt: iso
});
var writingTaskRecordSchema = z.object({
  id: bounded,
  kind: z.enum(["compose", "optimize", "rewrite", "check"]),
  status: z.enum(["running", "succeeded", "failed", "cancelled"]),
  /** 页面展示用标签（生成初稿 / 优化方向 / 改写方向 / 文种名）。 */
  label: z.string().min(1).max(512),
  /** 写作任务（compose/optimize）绑定的会话；改写/检查无会话。 */
  sessionId: z.string().min(1).max(512).optional(),
  // ---- compose 输入 ----
  outlineId: z.string().min(1).max(512).optional(),
  citations: z.array(citationSchema).max(64).optional(),
  materialInstruction: z.string().max(4e3).optional(),
  /** 详细内容（事由，2026-11-04）：optional 兼容旧任务记录。 */
  subjectDetail: z.string().max(2e3).optional(),
  /** 仿写说明（2026-11-04 双模式）：optional 兼容旧任务记录。 */
  imitateInstruction: z.string().max(4e3).optional(),
  // ---- optimize 输入 ----
  draftId: z.string().min(1).max(512).optional(),
  expectedRevision: z.number().int().positive().optional(),
  direction: z.string().min(1).max(512).optional(),
  // ---- rewrite / check 输入（已解析正文；重跑时原地更新原记录） ----
  sourceText: z.string().min(1).optional(),
  /** docx 解析告警（转换丢样式等）：成功后随记录一起落库，不因任务化丢失。 */
  sourceWarnings: z.array(z.string()).max(32).optional(),
  docType: bounded.optional(),
  recordId: bounded.optional(),
  /** 深度思考开关（2026-11-03 耗时优化）：optional 兼容旧任务记录（缺省=关）。 */
  thinking: z.boolean().optional(),
  // ---- 结果回执 ----
  resultRecordId: bounded.optional(),
  resultDraftId: bounded.optional(),
  resultRevision: z.number().int().positive().optional(),
  // ---- 失败信息（失败时保留输入，页面可一键重试） ----
  errorCode: z.string().min(1).max(128).optional(),
  errorMessage: z.string().min(1).max(2e3).optional(),
  owner: resourceOwnerSchema,
  createdAt: iso,
  updatedAt: iso,
  finishedAt: iso.optional()
}).superRefine((task, ctx) => {
  const fail = (message) => ctx.addIssue({ code: "custom", message });
  if (task.kind === "compose") {
    if (task.sessionId === void 0 || task.outlineId === void 0) fail("compose \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 sessionId \u4E0E outlineId\u3002");
    if (task.sourceText !== void 0 || task.draftId !== void 0) fail("compose \u4EFB\u52A1\u4E0D\u5F97\u643A\u5E26 rewrite/optimize \u8F93\u5165\u3002");
  } else if (task.kind === "optimize") {
    if (task.sessionId === void 0 || task.draftId === void 0 || task.expectedRevision === void 0 || task.direction === void 0) {
      fail("optimize \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 sessionId/draftId/expectedRevision/direction\u3002");
    }
    if (task.sourceText !== void 0) fail("optimize \u4EFB\u52A1\u4E0D\u5F97\u643A\u5E26 sourceText\u3002");
  } else {
    if (task.sourceText === void 0) fail("rewrite/check \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 sourceText\u3002");
    if (task.kind === "rewrite" && task.direction === void 0) fail("rewrite \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 direction\u3002");
    if (task.sessionId !== void 0 || task.outlineId !== void 0) fail("rewrite/check \u4EFB\u52A1\u4E0D\u5F97\u643A\u5E26\u5199\u4F5C\u4F1A\u8BDD\u8F93\u5165\u3002");
  }
  if (task.status === "succeeded" && task.finishedAt === void 0) fail("succeeded \u4EFB\u52A1\u5FC5\u987B\u5E26 finishedAt\u3002");
  if (task.status === "failed" && (task.errorCode === void 0 || task.errorMessage === void 0)) {
    fail("failed \u4EFB\u52A1\u5FC5\u987B\u643A\u5E26 errorCode \u4E0E errorMessage\u3002");
  }
});
var officialWritingDomainSpec = defineDomain({
  name: "workdsh_official_writing",
  version: 1,
  layout: "per-record",
  tables: {
    sessions: domainTable(writingSessionRecordSchema),
    outlines: domainTable(outlineRecordSchema),
    drafts: domainTable(draftRecordSchema),
    citations: domainTable(citationBindingRecordSchema),
    // 公文记录（2026-10-27 第四轮需求④）：加性新增表，版本线不变（per-record 后端
    // 按 <unit>/<table>/<key>.json 存储，既有表数据与版本均不受影响）。
    records: domainTable(writingRecordSchema),
    // 页面输入快照（2026-11-02 第九轮需求）：同样是加性新增表，版本线不变。
    inputs: domainTable(sessionInputRecordSchema),
    // 模型生成任务（2026-11-02 第十轮需求）：同样是加性新增表，版本线不变。
    tasks: domainTable(writingTaskRecordSchema)
  }
});
var keyPart = (value) => {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]+/g, "-");
  if (sanitized && /[^_-]/.test(sanitized)) return sanitized;
  return `k-${fnv1a32hex(value)}`;
};
var fnv1a32hex = (value) => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};
var sessionKey = (sessionId) => keyPart(sessionId);
var outlineKey = (outlineId) => keyPart(outlineId);
var draftKey = (draftId, revision) => `${keyPart(draftId)}-r${revision}`;
var citationKey = (bindingId) => keyPart(bindingId);
var recordKey = (recordId) => keyPart(recordId);
var inputKey = (sessionId) => keyPart(`input-${sessionId}`);
var blankInputKey = (organizationId, principalId) => keyPart(`blank-${organizationId}-${principalId}`);
var taskKey = (taskId) => keyPart(taskId);

// src/storage/writing-store.ts
import { assertActorContext } from "workdsh-contracts";
import { randomUUID as randomUUID7 } from "node:crypto";

// src/governance/adapter.ts
import { randomUUID as randomUUID5 } from "node:crypto";
var SINGLE_USER_PRINCIPAL_ID = "local-owner";
var SINGLE_USER_ORGANIZATION_ID = "local";
function detectGovernance(ctx) {
  const identity = ctx.reflect.get("workdshIdentity", false);
  if (identity !== void 0) {
    return { adapter: new GovernedOwAdapter(identity), missing: [] };
  }
  return { adapter: void 0, missing: ["workdshIdentity"] };
}
var GovernedOwAdapter = class {
  constructor(identity) {
    this.identity = identity;
  }
  mode = "governed";
  async resolveActor(evidence, signal) {
    return this.identity.resolve(evidence, signal);
  }
  pageActor() {
    const profile = this.identity.profile();
    return {
      principalId: profile.principalId,
      organizationId: profile.organization.id,
      requestId: `ow-ui-${randomUUID5()}`,
      resolvedBy: profile.resolvedBy
    };
  }
};
var SingleUserOwAdapter = class {
  constructor(anchor, log) {
    this.anchor = anchor;
    this.log = log;
  }
  /** inject 桥解析到 identity 后原位切换 governed（attachGovernance 调用）；只升不降。 */
  upgraded;
  get mode() {
    return this.upgraded ? "governed" : "single-user";
  }
  /** 只升不降：宽限期轮询到 identity 后调用。 */
  upgradeTo(governed) {
    this.upgraded ??= governed;
  }
  actor(sessionId) {
    return {
      principalId: this.anchor.principalId,
      organizationId: this.anchor.organizationId,
      requestId: `ow-su-${randomUUID5()}`,
      resolvedBy: "single-user-fallback",
      ...sessionId === void 0 ? {} : { sessionId }
    };
  }
  async resolveActor(evidence) {
    if (this.upgraded) return this.upgraded.resolveActor(evidence);
    return this.actor(evidence?.sessionId);
  }
  pageActor() {
    return this.upgraded ? this.upgraded.pageActor() : { ...this.actor(), requestId: `ow-ui-${randomUUID5()}` };
  }
  /** 锚点声明（启动日志用，不含正文）。 */
  describeAnchor() {
    this.log(`single-user anchor: org=${this.anchor.organizationId} principal=${this.anchor.principalId}`);
    return `${this.anchor.organizationId}/${this.anchor.principalId}`;
  }
};

// src/services/writing-service.ts
import { randomUUID as randomUUID6 } from "node:crypto";
import { assertResourceOwner, GovernanceContractError } from "workdsh-contracts";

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
var ORG_GB9704_OVERRIDES = {
  marginMm: { top: 30, right: 27, bottom: 25, left: 29 },
  textAreaMm: { widthMm: 154, heightMm: 242 },
  lineSpacingPt: 30,
  linesPerPage: 23,
  charsPerLine: 27
};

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
    id: input.id ?? `ow-session-${randomUUID6()}`,
    docType: resolved.spec.key,
    subject: subject.subject,
    // 浅拷贝所有权：契约 readonly 仅编译期，防调用方后续原地修改污染已构造会话。
    owner: { ...input.owner },
    createdAt: now,
    updatedAt: now
  };
}

// src/storage/writing-store.ts
function materialKbIdsOf(source) {
  if (source.materialKbIds !== void 0) {
    return [...new Set(source.materialKbIds.map((id) => id.trim()).filter((id) => id !== ""))];
  }
  const single = (source.materialKbId ?? "").trim();
  return single === "" ? [] : [single];
}
var WritingStore = class {
  constructor(domain) {
    this.domain = domain;
  }
  headsCache;
  // ---- session surface ----------------------------------------------------
  /**
   * Create a writing session. The owner is established SERVER-SIDE from the
   * actor (`organizationId`/`principalId`, `personal` scope) — a caller cannot
   * mint or forge one. docType resolution and subject validation are the
   * OW-04 domain rules (`createWritingSession`); their `WritingSessionError`s
   * propagate unchanged (same plugin error surface since issue-004).
   */
  async createSession(actor, input) {
    this.requireActor(actor);
    const owner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: "personal"
    };
    const session = createWritingSession({ docType: input.docType, subject: input.subject, owner });
    const record = { ...session };
    await this.assertKeyFree(this.sessions(), sessionKey(session.id), "\u4F1A\u8BDD ID \u51B2\u7A81\u3002");
    await this.sessions().put(sessionKey(session.id), record);
    return this.toSessionDto(record);
  }
  /** Read one session; missing/archived → `ow/session-not-found` (existence never crosses organizations). */
  async getSession(actor, sessionId) {
    this.requireActor(actor);
    const record = this.requireActiveSession(sessionId);
    this.assertCanAccess(actor, record.owner);
    return this.toSessionDto(record);
  }
  /**
   * List the actor's visible sessions (own `personal` records inside its
   * organization). A visibility predicate FILTERS, never throws — records the
   * actor cannot access drop out instead of failing the enumeration.
   * Archived sessions (deletion = archive stamp) drop out of listings too.
   */
  async listSessions(actor) {
    this.requireActor(actor);
    const sessions = [];
    for (const [, record] of this.sessions().entries()) {
      if (record.archivedAt !== void 0) continue;
      if (!this.canAccess(actor, record.owner)) continue;
      sessions.push(this.toSessionDto(record));
    }
    return sessions.sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? -1 : 1);
  }
  /**
   * Delete = archive (2026-10-27): stamp `archivedAt` on the session record and
   * keep every outline/draft/citation record on the medium (history stays
   * auditable; nothing is physically removed). Missing/already-archived and
   * cross-principal access are the loud `ow/session-not-found` /
   * `ow/unauthorized` surfaces; archived sessions are masked from reads, so the
   * archive stamp is written at most once per session.
   */
  async archiveSession(actor, sessionId) {
    this.requireActor(actor);
    const key = sessionKey(sessionId);
    const record = this.sessions().get(key);
    if (record === void 0 || record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    await this.sessions().put(key, { ...record, archivedAt: this.now() });
  }
  // ---- outline surface ----------------------------------------------------
  /**
   * Store the session's outline. SINGLE-COPY semantics (2026-10-27): saving a
   * new outline first archives the session's previous active outline records
   * (stamp on the medium — history stays auditable), so a session holds at most
   * one active outline and the UI always edits/saves the latest one.
   */
  async createOutline(actor, sessionId, sections) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const archivedAt = this.now();
    for (const [key, record2] of this.outlines().entries()) {
      if (record2.sessionId === session.id && record2.archivedAt === void 0) {
        await this.outlines().put(key, { ...record2, archivedAt });
      }
    }
    const outline = createOutline({ sessionId: session.id, sections });
    const record = this.toOutlineRecord(outline, session.owner, this.now());
    await this.assertKeyFree(this.outlines(), outlineKey(outline.id), "\u63D0\u7EB2 ID \u51B2\u7A81\u3002");
    await this.outlines().put(outlineKey(outline.id), record);
    return this.toOutlineDto(record);
  }
  /** Read one active outline; missing/archived → `ow/outline-not-found` (ownership resolves through the record's own owner). */
  async getOutline(actor, outlineId) {
    this.requireActor(actor);
    const record = this.requireRecord(this.outlines(), outlineKey(outlineId), "ow/outline-not-found", "\u63D0\u7EB2\u4E0D\u5B58\u5728\u3002");
    if (record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/outline-not-found", "\u63D0\u7EB2\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    return this.toOutlineDto(record);
  }
  /** List the ACTIVE outlines of one accessible session (single-copy: 0 or 1 record), in stable id order. */
  async listOutlines(actor, sessionId) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const outlines = [];
    for (const [, record] of this.outlines().entries()) {
      if (record.sessionId !== session.id || record.archivedAt !== void 0) continue;
      outlines.push(this.toOutlineDto(record));
    }
    return outlines.sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  }
  // ---- draft surface ------------------------------------------------------
  /** Store the first revision (number = session 稿号头 + 1, revision = 1) and bind it as the session's current draft. */
  async createDraft(actor, sessionId, payload) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const number = this.nextDraftNumber(session.id);
    const draft = createDraft({ sessionId: session.id, number, revision: 1, ...payload });
    const record = this.toDraftRecord(draft, session.owner);
    await this.assertDraftRevisionFree(draft.id, draft.revision);
    await this.drafts().put(draftKey(draft.id, draft.revision), record);
    await this.writeBindings(record, payload.citations ?? []);
    await this.bindCurrentDraft(session.id, draft.id);
    this.touchHead(record);
    return draft;
  }
  /**
   * Append the next revision of an existing draft. Optimistic concurrency: the
   * caller states the revision it based on (`expectedRevision`); a stale value
   * rejects with `ow/revision-conflict` — the new revision is NEVER written
   * over an existing one (`ow/revision-exists` backstop) and the revision
   * number is always server-computed (head + 1).
   */
  async appendDraftRevision(actor, draftId, expectedRevision, payload) {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.latestRevision) {
      throw new OfficialWritingError("ow/revision-conflict", `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u524D\u8FDB\uFF1A\u5F53\u524D ${head.latestRevision}\uFF0C\u8C03\u7528\u65B9\u57FA\u7EBF ${String(expectedRevision)}\u3002`, {
        currentRevision: head.latestRevision,
        expectedRevision
      });
    }
    const revision = head.latestRevision + 1;
    const draft = createDraft({
      id: draftId,
      sessionId: head.sessionId,
      number: head.number,
      revision,
      ...payload,
      // 优化来源稿号是草稿（稿号）的固有属性：新修订沿用头修订的值，不让人工
      // 编辑修订丢失来源展示（2026-11-16）。
      ...payload.optimizedFrom === void 0 && head.optimizedFrom !== void 0 ? { optimizedFrom: head.optimizedFrom } : {}
    });
    const record = this.toDraftRecord(draft, head.owner);
    await this.assertDraftRevisionFree(draftId, revision);
    await this.drafts().put(draftKey(draftId, revision), record);
    await this.writeBindings(record, payload.citations ?? []);
    await this.bindCurrentDraft(head.sessionId, draftId);
    this.touchHead(record);
    return draft;
  }
  /** Read one revision of a draft (default: the head). */
  async getDraft(actor, draftId, revision) {
    this.requireActor(actor);
    const resolved = revision ?? this.requireHead(draftId).latestRevision;
    const record = this.requireRecord(this.drafts(), draftKey(draftId, resolved), "ow/draft-not-found", "\u8349\u7A3F\u4FEE\u8BA2\u4E0D\u5B58\u5728\u3002");
    this.assertCanAccess(actor, record.owner);
    return this.toDraftDto(record);
  }
  /** List the head revision of every draft in one accessible session, by 稿号. */
  async listDrafts(actor, sessionId) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const drafts = [];
    for (const head of this.draftHeads().values()) {
      if (head.sessionId !== session.id) continue;
      const record = this.drafts().get(draftKey(head.draftId, head.latestRevision));
      if (record) drafts.push(this.toDraftDto(record));
    }
    return drafts.sort((a, b) => a.number - b.number);
  }
  /** List EVERY revision of one draft (append-only history, by revision). */
  async listDraftRevisions(actor, draftId) {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    const drafts = [];
    for (const [, record] of this.drafts().entries()) {
      if (record.id !== draftId) continue;
      drafts.push(this.toDraftDto(record));
    }
    return drafts.sort((a, b) => a.revision - b.revision);
  }
  // ---- citation binding surface --------------------------------------------
  /** List the citation bindings of one draft across all its revisions, oldest first. */
  async listCitations(actor, draftId) {
    this.requireActor(actor);
    const head = this.requireHead(draftId);
    this.assertCanAccess(actor, head.owner);
    const bindings = [];
    for (const [, record] of this.citations().entries()) {
      if (record.draftId !== draftId) continue;
      bindings.push(this.toBindingDto(record));
    }
    return bindings.sort((a, b) => a.boundAt === b.boundAt ? a.id.localeCompare(b.id) : a.boundAt < b.boundAt ? -1 : 1);
  }
  // ---- binding consistency -------------------------------------------------
  /**
   * Verify the session→outline→draft binding consistency (issue AC:
   * 「可查、可校验一致性，sessionId 外键式约束」). Checks: the session's
   * `currentDraftId` (when set) points at an existing draft of THIS session;
   * draft 稿号 stay unique per session; every citation binding addressed at a
   * session draft points at an EXISTING revision of it and carries the same
   * session id. Broken structure throws `ow/binding-invalid`.
   */
  async checkSessionBinding(actor, sessionId) {
    this.requireActor(actor);
    const session = await this.requireSession(actor, sessionId);
    const sessionDrafts = /* @__PURE__ */ new Map();
    const numbers = /* @__PURE__ */ new Set();
    for (const head of this.draftHeads().values()) {
      if (head.sessionId !== sessionId) continue;
      if (numbers.has(head.number)) {
        throw new OfficialWritingError("ow/binding-invalid", `\u4F1A\u8BDD\u5185\u7A3F\u53F7\u91CD\u590D\uFF1A${head.number}\uFF08\u8349\u7A3F ${head.draftId}\uFF09\u3002`);
      }
      numbers.add(head.number);
      sessionDrafts.set(head.draftId, head);
    }
    if (session.currentDraftId !== void 0 && !sessionDrafts.has(session.currentDraftId)) {
      throw new OfficialWritingError("ow/binding-invalid", `\u4F1A\u8BDD\u5F53\u524D\u8349\u7A3F\u6307\u9488\u5931\u6548\uFF1A${session.currentDraftId}\u3002`, {
        currentDraftId: session.currentDraftId
      });
    }
    let citationCount = 0;
    for (const [, record] of this.citations().entries()) {
      if (record.sessionId !== sessionId) continue;
      citationCount += 1;
      const head = sessionDrafts.get(record.draftId);
      if (!head) {
        throw new OfficialWritingError("ow/binding-invalid", `\u5F15\u7528\u7ED1\u5B9A\u6307\u5411\u975E\u672C\u4F1A\u8BDD\u8349\u7A3F\uFF1A${record.draftId}\u3002`, { bindingId: record.id });
      }
      if (this.drafts().get(draftKey(record.draftId, record.draftRevision)) === void 0) {
        throw new OfficialWritingError("ow/binding-invalid", `\u5F15\u7528\u7ED1\u5B9A\u6307\u5411\u4E0D\u5B58\u5728\u7684\u4FEE\u8BA2\uFF1A${record.draftId}@r${record.draftRevision}\u3002`, {
          bindingId: record.id
        });
      }
    }
    let outlineCount = 0;
    for (const [, record] of this.outlines().entries()) {
      if (record.sessionId !== sessionId || record.archivedAt !== void 0) continue;
      outlineCount += 1;
    }
    return {
      sessionId: session.id,
      outlineCount,
      draftCount: sessionDrafts.size,
      citationCount,
      currentDraftId: session.currentDraftId
    };
  }
  // ---- record surface (公文记录, 2026-10-27 第四轮需求④) --------------------
  /** Persist one page-channel record (rewrite/check result). Owner derives SERVER-SIDE from the actor. */
  async createRecord(actor, input) {
    this.requireActor(actor);
    const record = createWritingRecord({ ...input, id: void 0, now: void 0 });
    const recordRecord = {
      id: record.id,
      kind: record.kind,
      subject: record.subject,
      ...record.docType === void 0 ? {} : { docType: record.docType },
      ...record.direction === void 0 ? {} : { direction: record.direction },
      ...record.rewriteResult === void 0 ? {} : { rewriteResult: { content: record.rewriteResult.content } },
      ...record.sourceContent === void 0 ? {} : { sourceContent: record.sourceContent },
      ...record.checkResult === void 0 ? {} : {
        checkResult: {
          issues: record.checkResult.issues.map((issue) => ({ ...issue })),
          summary: { ...record.checkResult.summary },
          ...record.checkResult.docTypeNotice === void 0 ? {} : { docTypeNotice: record.checkResult.docTypeNotice },
          review: record.checkResult.review
        }
      },
      warnings: [...record.warnings],
      owner: {
        organizationId: actor.organizationId,
        ownerPrincipalId: actor.principalId,
        scope: "personal"
      },
      createdAt: record.createdAt
    };
    await this.assertKeyFree(this.records(), recordKey(record.id), "\u516C\u6587\u8BB0\u5F55 ID \u51B2\u7A81\u3002");
    await this.records().put(recordKey(record.id), recordRecord);
    return recordRecord;
  }
  /** List the actor's own page-channel records, newest first (summary projection without result payloads). */
  async listRecords(actor) {
    this.requireActor(actor);
    const records = [];
    for (const [, record] of this.records().entries()) {
      if (record.archivedAt !== void 0) continue;
      if (!this.canAccess(actor, record.owner)) continue;
      records.push(record);
    }
    return records.sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? 1 : -1).map((record) => this.toRecordSummary(record));
  }
  /**
   * Delete = archive (2026-10-27 第九轮需求⑧): stamp `archivedAt` on the record
   * (nothing is physically removed; history stays auditable). Missing or
   * already-archived → `ow/record-not-found`; cross-principal → `ow/unauthorized`.
   */
  async archiveRecord(actor, recordId) {
    this.requireActor(actor);
    const key = recordKey(recordId);
    const record = this.records().get(key);
    if (record === void 0 || record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    await this.records().put(key, { ...record, archivedAt: this.now() });
  }
  /**
   * In-place record update (2026-10-27 第十轮需求④)：在原记录上重跑改写/检查时，
   * 用新结果整体替换该记录的结果字段（id/owner/createdAt 保持不变——同一份历史
   * 记录被修改而非另立新条目）。记录缺失/已归档或 kind 不符 → `ow/record-not-found`；
   * 跨主体 → `ow/unauthorized`。
   */
  async updateRecord(actor, recordId, kind, patch) {
    this.requireActor(actor);
    const key = recordKey(recordId);
    const record = this.records().get(key);
    if (record === void 0 || record.archivedAt !== void 0 || record.kind !== kind) {
      throw new OfficialWritingError("ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    const updated = {
      ...record,
      subject: patch.subject,
      sourceContent: patch.sourceContent,
      warnings: [...patch.warnings],
      ...kind === "rewrite" ? { direction: patch.direction ?? record.direction } : { docType: patch.docType ?? record.docType },
      ...patch.rewriteResult === void 0 ? {} : { rewriteResult: patch.rewriteResult },
      ...patch.checkResult === void 0 ? {} : { checkResult: patch.checkResult }
    };
    const parsed = writingRecordSchema.parse(updated);
    await this.records().put(key, parsed);
    return parsed;
  }
  /** Read one record (full result payload); missing → `ow/record-not-found`, cross-principal → `ow/unauthorized`. */
  async getRecord(actor, recordId) {
    this.requireActor(actor);
    const record = this.requireRecord(this.records(), recordKey(recordId), "ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    if (record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/record-not-found", "\u516C\u6587\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    }
    this.assertCanAccess(actor, record.owner);
    return record;
  }
  toRecordSummary(record) {
    return {
      id: record.id,
      kind: record.kind,
      subject: record.subject,
      ...record.docType === void 0 ? {} : { docType: record.docType },
      ...record.direction === void 0 ? {} : { direction: record.direction },
      createdAt: record.createdAt
    };
  }
  // ---- page input snapshot surface（2026-11-02 第九轮：用户输入实时保存）--------
  /**
   * 读页面输入快照。`sessionId` 缺省读「空白页」快照（按组织 + 主体隔离）。
   * 未保存过是常态而非错误——返回 `undefined`，页面按全新空白模板呈现。
   * 会话快照会先校验会话可访问（跨组织/跨主体 loud 拒绝），避免用别人的键
   * 读出内容；空白页快照只按服务端派生的属主过滤。
   */
  async getInputs(actor, sessionId) {
    this.requireActor(actor);
    if (sessionId !== void 0) await this.requireSession(actor, sessionId);
    const record = this.inputs().get(this.inputSnapshotKey(actor, sessionId));
    if (record === void 0) return void 0;
    this.assertCanAccess(actor, record.owner);
    return this.toInputSnapshotView(record);
  }
  /**
   * 写页面输入快照（覆盖式；同一键只有一份「最新编辑态」，不做修订）。
   * 属主由 actor 服务端派生，调用方无法伪造或指定他人快照。
   */
  async saveInputs(actor, sessionId, snapshot) {
    this.requireActor(actor);
    if (sessionId !== void 0) await this.requireSession(actor, sessionId);
    const key = this.inputSnapshotKey(actor, sessionId);
    const owner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: "personal"
    };
    const record = sessionInputRecordSchema.parse({
      id: key,
      ...sessionId === void 0 ? {} : { sessionId },
      docType: snapshot.docType,
      subject: snapshot.subject,
      outlineEditing: snapshot.outlineEditing,
      sections: snapshot.sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction: snapshot.materialInstruction,
      ...snapshot.subjectDetail === void 0 ? {} : { subjectDetail: snapshot.subjectDetail },
      ...snapshot.imitateInstruction === void 0 ? {} : { imitateInstruction: snapshot.imitateInstruction },
      selectedMaterials: snapshot.selectedMaterials.map((citation) => ({ ...citation })),
      materialSource: snapshot.materialSource,
      materialKbId: materialKbIdsOf(snapshot)[0] ?? "",
      materialKbIds: materialKbIdsOf(snapshot),
      materialQuery: snapshot.materialQuery,
      optimizeDirection: snapshot.optimizeDirection,
      ...snapshot.thinking === true ? { thinking: true } : {},
      owner,
      updatedAt: this.now()
    });
    await this.inputs().put(key, record);
    return this.toInputSnapshotView(record);
  }
  // ---- model generation task surface（2026-11-02 第十轮：生成中切换/退出不丢结果）----
  /**
   * 创建一条「生成中」任务。任务事实（状态/输入快照/结果回执）落 `tasks` 表，
   * 页面关闭或刷新后仍可经 `tasks.list`/`tasks.get` 恢复；模型结果本身仍写入
   * 既有对象（草稿修订 / `records`），本表不存第二份结果正文。
   *
   * 属主服务端派生；引用写作会话的任务先校验会话可访问（跨组织/跨主体 loud 拒绝）。
   */
  async createTask(actor, input) {
    this.requireActor(actor);
    if (input.sessionId !== void 0) await this.requireSession(actor, input.sessionId);
    const owner = {
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: "personal"
    };
    const now = this.now();
    const id = `owtask-${randomUUID7()}`;
    const record = writingTaskRecordSchema.parse({
      id,
      kind: input.kind,
      status: "running",
      label: input.label,
      ...input.sessionId === void 0 ? {} : { sessionId: input.sessionId },
      ...input.outlineId === void 0 ? {} : { outlineId: input.outlineId },
      ...input.citations === void 0 ? {} : { citations: input.citations.map((citation) => ({ ...citation })) },
      ...input.materialInstruction === void 0 ? {} : { materialInstruction: input.materialInstruction },
      ...input.subjectDetail === void 0 ? {} : { subjectDetail: input.subjectDetail },
      ...input.imitateInstruction === void 0 ? {} : { imitateInstruction: input.imitateInstruction },
      ...input.draftId === void 0 ? {} : { draftId: input.draftId },
      ...input.expectedRevision === void 0 ? {} : { expectedRevision: input.expectedRevision },
      ...input.direction === void 0 ? {} : { direction: input.direction },
      ...input.sourceText === void 0 ? {} : { sourceText: input.sourceText },
      ...input.sourceWarnings === void 0 ? {} : { sourceWarnings: [...input.sourceWarnings] },
      ...input.docType === void 0 ? {} : { docType: input.docType },
      ...input.recordId === void 0 ? {} : { recordId: input.recordId },
      ...input.thinking === true ? { thinking: true } : {},
      owner,
      createdAt: now,
      updatedAt: now
    });
    await this.tasks().put(taskKey(id), record);
    return this.toTaskView(record);
  }
  /** 读任务；不存在 → `ow/task-not-found`，跨组织/跨主体 → `ow/unauthorized`（不泄漏存在性）。 */
  async getTask(actor, taskId) {
    this.requireActor(actor);
    const record = this.tasks().get(taskKey(taskId));
    if (record === void 0) throw new OfficialWritingError("ow/task-not-found", "\u751F\u6210\u4EFB\u52A1\u4E0D\u5B58\u5728\u3002");
    this.assertCanAccess(actor, record.owner);
    return this.toTaskView(record);
  }
  /**
   * 列出可见任务（新→旧，上限 50）。可见性谓词 FILTER 而非抛错——列表不因他人
   * 或跨组织的任务存在而失败，也不会回传不可访问任务的任何字段。
   */
  async listTasks(actor) {
    this.requireActor(actor);
    const tasks = [];
    for (const [, record] of this.tasks().entries()) {
      if (!this.canAccess(actor, record.owner)) continue;
      tasks.push(record);
    }
    return tasks.sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? 1 : -1).slice(0, 50).map((record) => this.toTaskView(record));
  }
  /** 任务成功收尾：写入结果回执（recordId 或 draftId+revision），状态置 succeeded。 */
  async markTaskSucceeded(actor, taskId, result) {
    return this.patchTask(actor, taskId, (record) => ({
      ...record,
      status: "succeeded",
      ...result.recordId === void 0 ? {} : { resultRecordId: result.recordId },
      ...result.draftId === void 0 ? {} : { resultDraftId: result.draftId },
      ...result.revision === void 0 ? {} : { resultRevision: result.revision },
      finishedAt: this.now()
    }));
  }
  /**
   * 任务失败收尾：保留全部输入（快照仍在记录上）与错误码/文案，页面据此标红并
   * 提供「一键重试」——失败不删除任务，也不清空用户已填内容。
   */
  async markTaskFailed(actor, taskId, code, message) {
    return this.patchTask(actor, taskId, (record) => ({
      ...record,
      status: "failed",
      errorCode: code.slice(0, 128) || "ow/failed",
      errorMessage: message.slice(0, 2e3) || "\u751F\u6210\u5931\u8D25\u3002",
      finishedAt: this.now()
    }));
  }
  /** 任务取消收尾（用户点「停止」）：输入保留，可重新发起。 */
  async markTaskCancelled(actor, taskId) {
    return this.patchTask(actor, taskId, (record) => ({ ...record, status: "cancelled", finishedAt: this.now() }));
  }
  async patchTask(actor, taskId, patch) {
    this.requireActor(actor);
    const record = this.tasks().get(taskKey(taskId));
    if (record === void 0) throw new OfficialWritingError("ow/task-not-found", "\u751F\u6210\u4EFB\u52A1\u4E0D\u5B58\u5728\u3002");
    this.assertCanAccess(actor, record.owner);
    const next = writingTaskRecordSchema.parse({ ...patch(record), updatedAt: this.now() });
    await this.tasks().put(taskKey(taskId), next);
    return this.toTaskView(next);
  }
  toTaskView(record) {
    return {
      id: record.id,
      kind: record.kind,
      status: record.status,
      label: record.label,
      ...record.sessionId === void 0 ? {} : { sessionId: record.sessionId },
      ...record.outlineId === void 0 ? {} : { outlineId: record.outlineId },
      ...record.citations === void 0 ? {} : { citations: record.citations },
      ...record.materialInstruction === void 0 ? {} : { materialInstruction: record.materialInstruction },
      ...record.subjectDetail === void 0 ? {} : { subjectDetail: record.subjectDetail },
      ...record.imitateInstruction === void 0 ? {} : { imitateInstruction: record.imitateInstruction },
      ...record.draftId === void 0 ? {} : { draftId: record.draftId },
      ...record.expectedRevision === void 0 ? {} : { expectedRevision: record.expectedRevision },
      ...record.direction === void 0 ? {} : { direction: record.direction },
      ...record.sourceText === void 0 ? {} : { sourceText: record.sourceText },
      ...record.sourceWarnings === void 0 ? {} : { sourceWarnings: record.sourceWarnings },
      ...record.docType === void 0 ? {} : { docType: record.docType },
      ...record.recordId === void 0 ? {} : { recordId: record.recordId },
      ...record.thinking === true ? { thinking: true } : {},
      ...record.resultRecordId === void 0 ? {} : { resultRecordId: record.resultRecordId },
      ...record.resultDraftId === void 0 ? {} : { resultDraftId: record.resultDraftId },
      ...record.resultRevision === void 0 ? {} : { resultRevision: record.resultRevision },
      ...record.errorCode === void 0 ? {} : { errorCode: record.errorCode },
      ...record.errorMessage === void 0 ? {} : { errorMessage: record.errorMessage },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...record.finishedAt === void 0 ? {} : { finishedAt: record.finishedAt }
    };
  }
  // ---- internals -----------------------------------------------------------
  sessions() {
    return this.domain.table("sessions");
  }
  outlines() {
    return this.domain.table("outlines");
  }
  drafts() {
    return this.domain.table("drafts");
  }
  citations() {
    return this.domain.table("citations");
  }
  records() {
    return this.domain.table("records");
  }
  inputs() {
    return this.domain.table("inputs");
  }
  tasks() {
    return this.domain.table("tasks");
  }
  /** 快照键：会话快照按会话 id；空白页按组织 + 主体（服务端派生，不接受调用方键）。 */
  inputSnapshotKey(actor, sessionId) {
    return sessionId === void 0 ? blankInputKey(actor.organizationId, actor.principalId) : inputKey(sessionId);
  }
  /**
   * 单人模式 owner 锚点（母方案 §5 存量兼容，knowledge 同款推导）：从存量
   * 会话记录确定性推导——已有多条记录取最常见 owner（governed 时期数据沿用
   * 现存值）；空库（首次 single-user 启动）取固定 `local-owner`/`local`。
   * 免持久化：同 Profile 下记录集不变则推导结果确定。
   */
  singleUserAnchor() {
    const counts = /* @__PURE__ */ new Map();
    for (const [, record] of this.sessions().entries()) {
      const key = `${record.owner.organizationId}\0${record.owner.ownerPrincipalId}`;
      const current = counts.get(key) ?? { organizationId: record.owner.organizationId, principalId: record.owner.ownerPrincipalId, count: 0 };
      current.count += 1;
      counts.set(key, current);
    }
    let best;
    for (const candidate of counts.values()) {
      if (best === void 0 || candidate.count > best.count) best = candidate;
    }
    return best ? { organizationId: best.organizationId, principalId: best.principalId } : { organizationId: SINGLE_USER_ORGANIZATION_ID, principalId: SINGLE_USER_PRINCIPAL_ID };
  }
  now() {
    return (/* @__PURE__ */ new Date()).toISOString();
  }
  /** Structural actor guard: a forged client/model context fails loud (governance code). */
  requireActor(actor) {
    assertActorContext(actor);
  }
  /** Organization / principal isolation (FILTER variant for enumerations). */
  canAccess(actor, owner) {
    if (actor.organizationId !== owner.organizationId) return false;
    if (owner.scope === "personal" && actor.principalId !== owner.ownerPrincipalId) return false;
    return true;
  }
  /** Organization / principal isolation (LOUD variant for direct access). */
  assertCanAccess(actor, owner) {
    if (actor.organizationId !== owner.organizationId) {
      throw new OfficialWritingError("ow/unauthorized", "\u8DE8\u7EC4\u7EC7\u8BBF\u95EE\u88AB\u62D2\u7EDD\u3002", { requiredOrganizationId: owner.organizationId });
    }
    if (owner.scope === "personal" && actor.principalId !== owner.ownerPrincipalId) {
      throw new OfficialWritingError("ow/unauthorized", "\u8BE5\u5BF9\u8C61\u4E3A\u4E2A\u4EBA\u8303\u56F4\uFF0C\u4EC5\u5C5E\u4E3B\u4E3B\u4F53\u53EF\u8BBF\u95EE\u3002");
    }
  }
  requireRecord(table, key, code, message) {
    const record = table.get(key);
    if (record === void 0) throw new OfficialWritingError(code, message);
    return record;
  }
  async requireSession(actor, sessionId) {
    const record = this.requireActiveSession(sessionId);
    this.assertCanAccess(actor, record.owner);
    return record;
  }
  /** Session record by key; missing or ARCHIVED → `ow/session-not-found` (archived sessions are masked, not served). */
  requireActiveSession(sessionId) {
    const record = this.requireRecord(this.sessions(), sessionKey(sessionId), "ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    if (record.archivedAt !== void 0) {
      throw new OfficialWritingError("ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    }
    return record;
  }
  requireHead(draftId) {
    const head = this.draftHeads().get(draftId);
    if (!head) throw new OfficialWritingError("ow/draft-not-found", "\u8349\u7A3F\u4E0D\u5B58\u5728\u3002");
    return head;
  }
  /** Append-only defense: a revision key, once written, can never be written again. */
  async assertDraftRevisionFree(draftId, revision) {
    if (this.drafts().get(draftKey(draftId, revision)) !== void 0) {
      throw new OfficialWritingError("ow/revision-exists", `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u5B58\u5728\uFF0C\u53EA\u8FFD\u52A0\u4E0D\u6539\u5199\uFF1A${draftId}@r${revision}\u3002`, {
        draftId,
        revision
      });
    }
  }
  async assertKeyFree(table, key, message) {
    if (table.get(key) !== void 0) throw new OfficialWritingError("ow/id-exists", message);
  }
  nextDraftNumber(sessionId) {
    let max = 0;
    for (const head of this.draftHeads().values()) {
      if (head.sessionId === sessionId && head.number > max) max = head.number;
    }
    return max + 1;
  }
  draftHeads() {
    if (!this.headsCache) {
      const heads = /* @__PURE__ */ new Map();
      for (const [, record] of this.drafts().entries()) {
        const head = heads.get(record.id);
        if (!head || record.revision > head.latestRevision) {
          heads.set(record.id, {
            draftId: record.id,
            sessionId: record.sessionId,
            number: record.number,
            latestRevision: record.revision,
            owner: record.owner,
            ...record.optimizedFrom === void 0 ? {} : { optimizedFrom: record.optimizedFrom }
          });
        }
      }
      this.headsCache = heads;
    }
    return this.headsCache;
  }
  touchHead(record) {
    this.draftHeads().set(record.id, {
      draftId: record.id,
      sessionId: record.sessionId,
      number: record.number,
      latestRevision: record.revision,
      owner: record.owner,
      ...record.optimizedFrom === void 0 ? {} : { optimizedFrom: record.optimizedFrom }
    });
  }
  /** Materialize one CitationBinding per citation entering a draft revision (append-only). */
  async writeBindings(record, citations) {
    for (const citation of citations) {
      const binding = createCitationBinding({
        sessionId: record.sessionId,
        draftId: record.id,
        draftRevision: record.revision,
        citation,
        now: record.createdAt
      });
      await this.assertKeyFree(this.citations(), citationKey(binding.id), "\u5F15\u7528\u7ED1\u5B9A ID \u51B2\u7A81\u3002");
      const bindingRecord = { ...binding, owner: { ...record.owner } };
      await this.citations().put(citationKey(binding.id), bindingRecord);
    }
  }
  /** Bind a draft as the session's current draft (metadata pointer rewrite; docType/subject/owner immutable). */
  async bindCurrentDraft(sessionId, draftId) {
    const record = this.requireRecord(this.sessions(), sessionKey(sessionId), "ow/session-not-found", "\u5199\u4F5C\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3002");
    const updated = { ...record, currentDraftId: draftId, updatedAt: this.now() };
    await this.sessions().put(sessionKey(sessionId), updated);
  }
  toDraftRecord(draft, owner) {
    return {
      id: draft.id,
      sessionId: draft.sessionId,
      number: draft.number,
      revision: draft.revision,
      content: draft.content,
      citations: draft.citations.map((citation) => ({ ...citation })),
      normReport: draft.normReport ? this.toNormReportRecord(draft.normReport) : void 0,
      ...draft.optimizedFrom === void 0 ? {} : { optimizedFrom: draft.optimizedFrom },
      owner: { ...owner },
      createdAt: draft.createdAt
    };
  }
  toOutlineRecord(outline, owner, createdAt) {
    return {
      id: outline.id,
      sessionId: outline.sessionId,
      revision: outline.revision,
      sections: outline.sections.map((section) => ({ title: section.title, points: [...section.points] })),
      owner: { ...owner },
      createdAt
    };
  }
  toNormReportRecord(report) {
    return {
      draftId: report.draftId,
      draftRevision: report.draftRevision,
      issues: report.issues.map((issue) => ({
        rule: issue.rule,
        severity: issue.severity,
        message: issue.message,
        location: issue.location ? {
          blockId: issue.location.blockId,
          paragraph: issue.location.paragraph,
          range: issue.location.range ? [issue.location.range[0], issue.location.range[1]] : void 0
        } : void 0,
        fixable: issue.fixable
      })),
      summary: { ...report.summary }
    };
  }
  toSessionDto(record) {
    return { ...record, owner: { ...record.owner } };
  }
  toInputSnapshotView(record) {
    return {
      ...record.sessionId === void 0 ? {} : { sessionId: record.sessionId },
      docType: record.docType,
      subject: record.subject,
      outlineEditing: record.outlineEditing,
      sections: record.sections.map((section) => ({ title: section.title, points: section.points })),
      materialInstruction: record.materialInstruction,
      ...record.subjectDetail === void 0 ? {} : { subjectDetail: record.subjectDetail },
      ...record.imitateInstruction === void 0 ? {} : { imitateInstruction: record.imitateInstruction },
      selectedMaterials: record.selectedMaterials.map((citation) => ({ ...citation })),
      materialSource: record.materialSource,
      materialKbId: record.materialKbId,
      materialKbIds: materialKbIdsOf(record),
      materialQuery: record.materialQuery,
      optimizeDirection: record.optimizeDirection,
      ...record.thinking === true ? { thinking: true } : {},
      updatedAt: record.updatedAt
    };
  }
  toOutlineDto(record) {
    return {
      id: record.id,
      sessionId: record.sessionId,
      revision: record.revision,
      sections: record.sections.map((section) => ({ title: section.title, points: [...section.points] }))
    };
  }
  toDraftDto(record) {
    const dto = {
      id: record.id,
      sessionId: record.sessionId,
      number: record.number,
      revision: record.revision,
      // 2026-11-16：读取投影剥离引用标记——存量修订（写入层规范化前落库的）在
      // 展示/复制/人工编辑/导出全部读到无标记正文；存储保持只增不改。
      content: stripCitationMarks(record.content),
      citations: record.citations.map((citation) => ({ ...citation })),
      normReport: record.normReport ? this.toNormReportDto(record.normReport) : void 0,
      createdAt: record.createdAt
    };
    return record.optimizedFrom === void 0 ? dto : { ...dto, optimizedFrom: record.optimizedFrom };
  }
  toNormReportDto(report) {
    return {
      draftId: report.draftId,
      draftRevision: report.draftRevision,
      issues: report.issues.map((issue) => ({
        rule: issue.rule,
        severity: issue.severity,
        message: issue.message,
        location: issue.location ? { blockId: issue.location.blockId, paragraph: issue.location.paragraph, range: issue.location.range ? [...issue.location.range] : void 0 } : void 0,
        fixable: issue.fixable
      })),
      summary: { ...report.summary }
    };
  }
  toBindingDto(record) {
    return {
      id: record.id,
      sessionId: record.sessionId,
      draftId: record.draftId,
      draftRevision: record.draftRevision,
      citation: { ...record.citation },
      boundAt: record.boundAt
    };
  }
};

// src/storage/index.ts
async function openOfficialWritingDomain(ctx) {
  const domain = await ctx.storageDomain.open(officialWritingDomainSpec);
  ctx.effect(
    () => () => {
      void domain.close();
    },
    "workdshOfficialWriting.domainClose"
  );
  return domain;
}

// src/services/normalize-service.ts
function toIssueInputs(issues) {
  return issues.map((issue) => ({
    rule: issue.rule,
    severity: issue.severity,
    message: issue.message,
    location: issue.location.blockId === "" ? void 0 : {
      blockId: issue.location.blockId,
      ...issue.location.paragraph === void 0 ? {} : { paragraph: issue.location.paragraph },
      ...issue.location.range === void 0 ? {} : { range: [issue.location.range[0], issue.location.range[1]] }
    },
    fixable: issue.fixable
  }));
}
function docTypeNoticeOf(docType) {
  return getRulesForDocType(docType).docTypeNotice;
}
var NormExportBlockedError = class extends Error {
  constructor(message, reason, report, layout) {
    super(message);
    this.reason = reason;
    this.report = report;
    this.layout = layout;
    this.name = "NormExportBlockedError";
  }
  code = "ow/export-blocked";
  /** 规范化问题清单（AC4：结构化原因必须含 `issues`）。 */
  get issues() {
    return this.report?.issues ?? [];
  }
  /** 版式违规清单（AC4：结构化原因必须含 `violations`）。 */
  get violations() {
    return this.layout?.violations ?? [];
  }
  /** 可直接序列化给工具 `output` / 页面 props 的结构化原因。 */
  get details() {
    return { reason: this.reason, issues: this.issues, violations: this.violations };
  }
};
function assertExportAllowed(draft) {
  if (draft.normReport === void 0) {
    throw new NormExportBlockedError(
      `\u8349\u7A3F ${draft.id} \u672A\u7ED1\u5B9A\u89C4\u8303\u5316\u62A5\u544A\uFF0C\u4E0D\u80FD\u8BC1\u660E\u5DF2\u901A\u8FC7\u68C0\u67E5\uFF0C\u62D2\u7EDD\u5BFC\u51FA\u3002`,
      "norm-report-missing"
    );
  }
  if (draft.normReport.draftRevision !== draft.revision) {
    throw new NormExportBlockedError(
      `\u8349\u7A3F ${draft.id} \u7684\u89C4\u8303\u5316\u62A5\u544A\u7ED1\u5B9A\u4E8E\u4FEE\u8BA2 r${draft.normReport.draftRevision}\uFF0C\u5F53\u524D\u4FEE\u8BA2 r${draft.revision}\uFF1B\u65E7\u4FEE\u8BA2\u62A5\u544A\u4E0D\u4F5C\u4E3A\u73B0\u72B6\uFF0C\u62D2\u7EDD\u5BFC\u51FA\u3002`,
      "norm-report-stale",
      draft.normReport
    );
  }
  if (draft.normReport.summary.errors > 0) {
    throw new NormExportBlockedError(
      `\u8349\u7A3F ${draft.id} \u5B58\u5728 ${draft.normReport.summary.errors} \u4E2A error\uFF08P0\uFF09\u7EA7\u89C4\u8303\u5316\u95EE\u9898\uFF0C\u5BFC\u51FA\u88AB\u963B\u65AD\uFF1B\u8BF7\u5148\u4FEE\u590D\u540E\u91CD\u8BD5\u3002`,
      "norm-errors",
      draft.normReport
    );
  }
}
function assertExportReady(draft, layout) {
  assertExportAllowed(draft);
  if (!layout.ok) {
    throw new NormExportBlockedError(
      `\u8349\u7A3F ${draft.id} \u7684\u516C\u6587\u7248\u5F0F\u6821\u9A8C\u672A\u901A\u8FC7\uFF08${layout.violations.length} \u9879\u8FDD\u89C4\uFF09\uFF1A${layout.violations.map((violation) => violation.rule).join("\u3001")}\uFF1B\u5BFC\u51FA\u88AB\u963B\u65AD\u3002`,
      "layout-invalid",
      draft.normReport,
      layout
    );
  }
}

// src/services/structured-blocks.ts
var BLOCK_KINDS = Object.freeze([
  "title",
  "heading",
  "paragraph",
  "salutation",
  "date",
  "signature",
  "attachment"
]);
var CITATION_PLACEHOLDER = "\u3010\u5F15\u7528N\u3011";
var BLOCK_KIND_GUIDANCE = Object.freeze([
  { kind: "title", usage: "\u516C\u6587\u6807\u9898\uFF0C\u5168\u6587\u7B2C\u4E00\u5757\uFF0C\u5355\u72EC\u4E00\u884C\u3002" },
  { kind: "salutation", usage: "\u4E3B\u9001\u673A\u5173\uFF08\u79F0\u8C13\uFF09\uFF0C\u7D27\u968F\u6807\u9898\u3001\u9876\u683C\u3001\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E\uFF1B\u65E0\u4E3B\u9001\u673A\u5173\u65F6\u7701\u7565\u3002" },
  { kind: "heading", usage: "\u7ED3\u6784\u5C42\u7EA7\u6807\u9898\uFF0C\u5FC5\u987B\u643A\u5E26 level\uFF081=\u4E00\u3001 2=\uFF08\u4E00\uFF09 3=1. 4=\uFF081\uFF09\uFF09\uFF0C\u5355\u72EC\u6210\u884C\u3002" },
  { kind: "paragraph", usage: "\u6B63\u6587\u6BB5\u843D\uFF0C\u4E00\u6BB5\u4E00\u884C\uFF1B\u8D44\u6599\u6765\u6E90\u53EA\u4F5C\u4E3A\u5199\u4F5C\u4F9D\u636E\u81EA\u7136\u878D\u5165\u6B63\u6587\uFF0C\u4E0D\u5199\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002" },
  { kind: "signature", usage: "\u843D\u6B3E\u7F72\u540D\uFF08\u53D1\u6587\u673A\u5173\uFF09\uFF0C\u901A\u5E38\u4F4D\u4E8E\u6210\u6587\u65E5\u671F\u7684\u4E0A\u4E00\u884C\u3002" },
  { kind: "date", usage: "\u6210\u6587\u65E5\u671F\uFF0C\u683C\u5F0F YYYY\u5E74M\u6708D\u65E5\u3002" },
  { kind: "attachment", usage: "\u9644\u4EF6\u8BF4\u660E\u884C\uFF08\u5982\u300C\u9644\u4EF6\uFF1AXXX\u300D\uFF09\uFF0C\u4F4D\u4E8E\u6B63\u6587\u4E4B\u540E\u3001\u843D\u6B3E\uFF08\u7F72\u540D\u4E0E\u6210\u6587\u65E5\u671F\uFF09\u4E4B\u524D\u3002" }
]);
function invalid(message, details) {
  return new OfficialWritingError("ow/draft-invalid", message, details);
}
function normalizeGeneratedBlocks(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw invalid("\u7ED3\u6784\u5316\u5757\u4E0D\u80FD\u4E3A\u7A7A\uFF1A\u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u5185\u5BB9\u5757\u3002");
  }
  const shapes = [];
  input.forEach((entry, entryIndex) => {
    const label = `\u7B2C ${entryIndex + 1} \u5757`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw invalid(`${label}\u5FC5\u987B\u662F\u5BF9\u8C61\uFF08{ kind, text, level? }\uFF09\u3002`);
    }
    const kind = entry.kind;
    if (typeof kind !== "string" || !BLOCK_KINDS.includes(kind)) {
      throw invalid(`${label} kind \u975E\u6CD5\uFF1A${JSON.stringify(kind ?? null)}\u3002\u5408\u6CD5\u503C\uFF1A${BLOCK_KINDS.join("\u3001")}\u3002`);
    }
    const blockKind = kind;
    if (typeof entry.text !== "string") {
      throw invalid(`${label} text \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u3002`);
    }
    if (entry.level !== void 0 && (!Number.isInteger(entry.level) || entry.level < 1 || entry.level > 4)) {
      throw invalid(`${label} level \u5FC5\u987B\u4E3A 1-4 \u7684\u6574\u6570\uFF0C\u6536\u5230 ${JSON.stringify(entry.level)}\u3002`);
    }
    if (kind === "heading" && entry.level === void 0) {
      throw invalid(`${label}\uFF08heading\uFF09\u5FC5\u987B\u643A\u5E26 level\uFF081-4\uFF09\u3002`);
    }
    if (kind !== "heading" && entry.level !== void 0) {
      throw invalid(`${label}\uFF08${kind}\uFF09\u4E0D\u5F97\u643A\u5E26 level\uFF1A\u4EC5 heading \u5757\u58F0\u660E\u5C42\u7EA7\u3002`);
    }
    const lines = entry.text.split(/\r?\n/);
    for (const rawLine of lines) {
      const text = rawLine.trim();
      if (text === "") continue;
      shapes.push(entry.level === void 0 ? { kind: blockKind, text } : { kind: blockKind, text, level: entry.level });
    }
  });
  if (shapes.length === 0) {
    throw invalid("\u7ED3\u6784\u5316\u5757\u4E0D\u80FD\u4E3A\u7A7A\uFF1A\u6240\u6709\u5757\u6587\u672C\u5747\u4E3A\u7A7A\u767D\u3002");
  }
  return shapes;
}
function assignBlockIds(blocks) {
  let paragraph = 0;
  return blocks.map((block, index) => {
    if (block.kind === "paragraph") paragraph += 1;
    return {
      id: `b${index + 1}`,
      kind: block.kind,
      text: block.text,
      ...block.level === void 0 ? {} : { level: block.level },
      ...block.kind === "paragraph" ? { paragraph } : {}
    };
  });
}
function serializeBlocks(blocks) {
  return blocks.map((block) => block.text).join("\n");
}
var DATE_RE = /^\d{4}年\d{1,2}月\d{1,2}日$/;
var ATTACHMENT_RE = /^附件(?=[：:（(]|\d|[一二三四五六七八九十])/;
var CN_SERIAL_L1_RE = /^[一二三四五六七八九十]{1,3}、/;
var CN_SERIAL_L2_RE = /^[（(][一二三四五六七八九十]{1,3}[）)]/;
var CN_SERIAL_L4_RE = /^[（(]\d{1,3}[）)]/;
var NUM_L3_RE = /^\d{1,3}[.．、]/;
var TRAILING_PUNCT_RE = /[。？！，、；：!?,,;:]$/;
var L3_MAX_CHARS = 50;
var SIGNATURE_MAX_CHARS = 40;
function classifyLine(text, index, next) {
  if (index === 0) return { kind: "title", text };
  if (DATE_RE.test(text)) return { kind: "date", text };
  if (ATTACHMENT_RE.test(text)) return { kind: "attachment", text };
  if (CN_SERIAL_L1_RE.test(text)) return { kind: "heading", text, level: 1 };
  if (CN_SERIAL_L2_RE.test(text)) return { kind: "heading", text, level: 2 };
  if (CN_SERIAL_L4_RE.test(text)) return { kind: "heading", text, level: 4 };
  if (NUM_L3_RE.test(text) && text.length <= L3_MAX_CHARS) return { kind: "heading", text, level: 3 };
  if (index === 1 && /[：:]$/.test(text)) return { kind: "salutation", text };
  if (next !== void 0 && DATE_RE.test(next) && text.length <= SIGNATURE_MAX_CHARS && !TRAILING_PUNCT_RE.test(text)) {
    return { kind: "signature", text };
  }
  return { kind: "paragraph", text };
}
function parseBlocks(content) {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const shapes = [];
  for (let index = 0; index < lines.length; index += 1) {
    shapes.push(classifyLine(lines[index], index, lines[index + 1]));
  }
  return assignBlockIds(shapes);
}

// src/services/compose.ts
var EXCERPT_MAX_CODE_POINTS = 1200;
var POINTS_MAX = 8;
var DEFAULT_MATERIAL_BUDGET_CHARS = 24e3;
var MATERIAL_BUDGET_MIN_CHARS = 8e3;
var MATERIAL_BUDGET_MAX_CHARS = 64e3;
function materialBudgetChars(contextWindowTokens) {
  if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) return DEFAULT_MATERIAL_BUDGET_CHARS;
  const raw = Math.round(contextWindowTokens * 0.5 * 1.2);
  return Math.min(MATERIAL_BUDGET_MAX_CHARS, Math.max(MATERIAL_BUDGET_MIN_CHARS, raw));
}
var DEFAULT_CITE_INSTRUCTION = "\u8BF7\u4F18\u5148\u5F15\u7528\u6750\u6599\u4E2D\u7684\u539F\u6587\u6570\u636E\uFF0C\u628A\u6765\u6E90\u4FE1\u606F\u81EA\u7136\u878D\u5165\u6B63\u6587\u8868\u8FF0\uFF1B\u6B63\u6587\u4E2D\u4E0D\u8981\u51FA\u73B0\u3010\u5F15\u7528N\u3011\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002";
var DEFAULT_IMITATE_INSTRUCTION = "\u4EE5\u4E0B\u662F\u5F80\u671F\u8303\u6587\uFF0C\u53EA\u4EFF\u5176\u7ED3\u6784\u9AA8\u67B6\u3001\u6807\u9898\u5C42\u7EA7\u3001\u5F00\u5934\u7ED3\u5C3E\u3001\u6570\u5B57\u4E0E\u5957\u8BDD\u8868\u8FF0\u4E60\u60EF\uFF1B\u7981\u6B62\u6CBF\u7528\u8303\u6587\u4E2D\u7684\u5177\u4F53\u6570\u636E\u4E0E\u4E8B\u9879\u3002";
function outlineSectionLine(section) {
  const points = section.points.slice(0, POINTS_MAX);
  const omitted = section.points.length - points.length;
  const body = points.length > 0 ? `\uFF08${points.join("\uFF1B")}${omitted > 0 ? `\uFF1B\u7B49\u5171 ${section.points.length} \u6761` : ""}\uFF09` : "";
  return `- ${section.title}${body}`;
}
function materialLine(material, index) {
  const citation = material.citation;
  const where = citation.location === void 0 ? citation.name : `${citation.name}\xB7${citation.location}`;
  const tag = material.compressed === true ? "\uFF08\u8981\u70B9\u538B\u7F29\u7A3F\uFF09" : "";
  return `[\u6750\u6599${index + 1}] ${where}${tag}
${material.content}`;
}
function exemplarLine(material, index) {
  const tag = material.compressed === true ? "\uFF08\u98CE\u683C\u8981\u70B9\u603B\u7ED3\uFF09" : "";
  return `[\u8303\u6587${index + 1}] ${material.citation.name}${tag}
${material.content}`;
}
var COMPOSE_SYSTEM_PROMPT = [
  "\u4F60\u662F\u515A\u653F\u673A\u5173\u516C\u6587\u8D77\u8349\u52A9\u624B\u3002\u6839\u636E\u7ED9\u5B9A\u6587\u79CD\u3001\u4E3B\u9898\u3001\u63D0\u7EB2\u4E0E\u53C2\u8003\u8D44\u6599\u8D77\u8349\u4E00\u7BC7\u5B8C\u6574\u516C\u6587\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u53EA\u8F93\u51FA\u516C\u6587\u6B63\u6587\u672C\u8EAB\uFF0C\u4E0D\u8981\u8F93\u51FA\u4EFB\u4F55\u89E3\u91CA\u3001\u524D\u540E\u7F00\u6216 Markdown \u6807\u8BB0\uFF08\u4E0D\u8981 #\u3001*\u3001-\u3001``` \u7B49\uFF09\uFF1B",
  "2. \u6BCF\u4E2A\u81EA\u7136\u6BB5\u5355\u72EC\u4E00\u884C\uFF0C\u6BB5\u843D\u4E4B\u95F4\u4E0D\u8981\u7A7A\u884C\uFF1B",
  "3. \u7B2C\u4E00\u884C\u662F\u516C\u6587\u6807\u9898\uFF08\u4E0D\u52A0\u5E8F\u53F7\u524D\u7F00\uFF09\uFF1B",
  "4. \u6709\u4E3B\u9001\u673A\u5173\u65F6\uFF0C\u7B2C\u4E8C\u884C\u4E3A\u4E3B\u9001\u673A\u5173\u5E76\u4EE5\u5168\u89D2\u5192\u53F7\u7ED3\u5C3E\uFF1B",
  "5. \u7ED3\u6784\u5C42\u7EA7\u6807\u9898\u5355\u72EC\u6210\u884C\uFF0C\u4F7F\u7528\u300C\u4E00\u3001\u300D\u300C\uFF08\u4E00\uFF09\u300D\u300C1.\u300D\u300C\uFF081\uFF09\u300D\u5E8F\u53F7\u524D\u7F00\uFF0C\u4E0D\u8981\u81EA\u9020\u5C42\u7EA7\uFF1B",
  "6. \u7ED3\u5C3E\u4E3A\u843D\u6B3E\uFF1A\u5012\u6570\u7B2C\u4E8C\u884C\u662F\u53D1\u6587\u673A\u5173\u7F72\u540D\uFF08\u77ED\u884C\uFF09\uFF0C\u6700\u540E\u4E00\u884C\u662F\u6210\u6587\u65E5\u671F\uFF0C\u683C\u5F0F\u4E3A YYYY\u5E74M\u6708D\u65E5\uFF1B",
  "7. \u6B63\u6587\u4E00\u5F8B\u4E0D\u8981\u51FA\u73B0\u300C\u3010\u5F15\u75281\u3011\u300D\u300C\u5F15\u75281\u300D\u300C\u3010\u5F15\u7528\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u6216\u5F15\u7528\u7F16\u53F7\u5B57\u6837\uFF1B\u53C2\u8003\u8D44\u6599\u53EA\u4F5C\u4E3A\u4E8B\u5B9E\u4E0E\u8868\u8FF0\u4F9D\u636E\u81EA\u7136\u878D\u5165\u6B63\u6587\u3002"
].join("\n");
function buildComposePrompt(input) {
  const docName = input.session.docType;
  const sections = input.outline.sections;
  if (sections.length === 0) {
    throw new OfficialWritingError("ow/generation-invalid", "\u63D0\u7EB2\u4E3A\u7A7A\uFF0C\u65E0\u6CD5\u751F\u6210\u521D\u7A3F\uFF1A\u8BF7\u5148\u4FDD\u5B58\u63D0\u7EB2\u3002");
  }
  const allMaterials = input.materials;
  const exemplars = allMaterials.filter((material) => material.citation.role === "imitate");
  const materials = allMaterials.filter((material) => material.citation.role !== "imitate");
  const exemplarBlock = exemplars.length > 0 ? [
    "",
    `\u4EFF\u5199\u8303\u6587\uFF08${input.imitateInstruction?.trim() || DEFAULT_IMITATE_INSTRUCTION}\uFF09\uFF1A`,
    ...exemplars.map(exemplarLine)
  ].join("\n") : "";
  const materialBlock = materials.length > 0 ? ["", "\u53C2\u8003\u8D44\u6599\uFF08\u5F15\u7528\u5360\u4F4D\u4EE5\u5E8F\u53F7\u5BF9\u5E94\uFF09\uFF1A", ...materials.map((citation, index) => materialLine(citation, index))].join("\n") : "";
  const instruction = input.materialInstruction?.trim() || (materials.length > 0 ? DEFAULT_CITE_INSTRUCTION : void 0);
  const templateGuide = input.templateGuide?.trim();
  const subjectDetail = input.subjectDetail?.trim();
  const user = [
    `\u6587\u79CD\uFF1A${docName}`,
    `\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\uFF1A${input.session.subject}`,
    ...subjectDetail !== void 0 && subjectDetail !== "" ? [
      "",
      "\u8BE6\u7EC6\u5185\u5BB9\uFF08\u4E8B\u7531\u8865\u5145\u8BF4\u660E\uFF0C\u4E3B\u9898\u88C5\u4E0D\u4E0B\u7684\u5B8C\u6574\u80CC\u666F\u3001\u6570\u636E\u4E0E\u8981\u6C42\uFF09\uFF1A",
      subjectDetail
    ] : [],
    ...templateGuide !== void 0 && templateGuide !== "" ? ["", `\u6587\u79CD\u6A21\u677F\u8981\u6C42\uFF08\u4F9D\u636E\u5BA2\u6237\u8303\u6587\u63D0\u70BC\uFF0C\u7ED3\u6784\u4E0E\u56FA\u5B9A\u53E5\u5F0F\u5FC5\u987B\u9075\u5FAA\uFF09\uFF1A${templateGuide}`] : [],
    "",
    "\u63D0\u7EB2\uFF08\u6309\u6B64\u7ED3\u6784\u6210\u6587\uFF0C\u53EF\u5BF9\u6587\u5B57\u505A\u5FC5\u8981\u6DA6\u8272\uFF0C\u4E0D\u5F97\u9057\u6F0F\u7ED3\u6784\uFF09\uFF1A",
    ...sections.map(outlineSectionLine),
    materials.length > 0 ? "\u5199\u4F5C\u8981\u6C42\uFF1A\u8D34\u5408\u4E3B\u9898\u4E0E\u63D0\u7EB2\u5C55\u5F00\u6210\u6587\uFF1B\u4E8B\u5B9E\u6027\u8868\u8FF0\u4F18\u5148\u4F9D\u636E\u53C2\u8003\u8D44\u6599\uFF0C\u6B63\u6587\u4E2D\u4E0D\u8981\u51FA\u73B0\u3010\u5F15\u7528N\u3011\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u3002" : "\u5199\u4F5C\u8981\u6C42\uFF1A\u8D34\u5408\u4E3B\u9898\u4E0E\u63D0\u7EB2\u5C55\u5F00\u6210\u6587\uFF0C\u5185\u5BB9\u5177\u4F53\u3001\u6761\u7406\u6E05\u6670\u3002",
    // 详细内容优先级（2026-11-04）：用户给出的背景/数据/要求必须落实，与材料冲突时以详细内容为准。
    ...subjectDetail !== void 0 && subjectDetail !== "" ? ["\u8BE6\u7EC6\u5185\u5BB9\uFF08\u4E8B\u7531\u8865\u5145\u8BF4\u660E\uFF09\u4E2D\u7ED9\u51FA\u7684\u80CC\u666F\u3001\u6570\u636E\u4E0E\u8981\u6C42\u5FC5\u987B\u843D\u5B9E\uFF1B\u4E0E\u53C2\u8003\u8D44\u6599\u51B2\u7A81\u65F6\uFF0C\u4EE5\u8BE6\u7EC6\u5185\u5BB9\u4E3A\u51C6\u3002"] : [],
    // 材料引用说明（2026-11-04 双模式）：用户编辑值或引用材料存在时的默认值；与旧语义一致，用户自定义说明不受材料数限制。
    ...instruction !== void 0 && instruction !== "" ? [`\u6750\u6599\u4F7F\u7528\u8BF4\u660E\uFF08\u51B3\u5B9A\u53C2\u8003\u8D44\u6599\u5982\u4F55\u53C2\u4E0E\u5199\u4F5C\uFF0C\u4F18\u5148\u7EA7\u9AD8\u4E8E\u9ED8\u8BA4\u5F15\u7528\u89C4\u5219\uFF09\uFF1A${instruction}`] : [],
    ...exemplarBlock === "" ? [] : [exemplarBlock],
    ...materialBlock === "" ? [] : [materialBlock],
    ...input.omittedMaterials !== void 0 && input.omittedMaterials.length > 0 ? [`\u53E6\u6709 ${input.omittedMaterials.length} \u7BC7\u6750\u6599\u56E0\u603B\u7BC7\u5E45\u9884\u7B97\u672A\u7EB3\u5165\u672C\u6B21\u751F\u6210\uFF1A${input.omittedMaterials.join("\u3001")}\u3002\u672A\u7EB3\u5165\u7684\u6750\u6599\u4E0D\u4F5C\u4E3A\u4E8B\u5B9E\u4F9D\u636E\u3002`] : []
  ].join("\n");
  return { system: COMPOSE_SYSTEM_PROMPT, user };
}
function selectMaterialsByBudget(items, budgetChars) {
  const selected = [];
  const omitted = [];
  const oversized = [];
  let remaining = budgetChars;
  for (const item of items) {
    if (item.content.length > budgetChars) {
      oversized.push(item);
      continue;
    }
    if (item.content.length <= remaining) {
      selected.push(item);
      remaining -= item.content.length;
    } else {
      omitted.push(item.citation.name);
    }
  }
  return { selected, omitted, oversized };
}
var MATERIAL_COMPRESS_SYSTEM_PROMPT = [
  "\u4F60\u662F\u516C\u6587\u6750\u6599\u8981\u70B9\u63D0\u53D6\u52A9\u624B\u3002\u4ECE\u7ED9\u5B9A\u6750\u6599\u4E2D\u63D0\u53D6\u56DB\u7C7B\u8981\u70B9\uFF0C\u4F9B\u540E\u7EED\u516C\u6587\u8D77\u8349\u4F7F\u7528\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u4F9D\u6B21\u8F93\u51FA\u56DB\u4E2A\u5C0F\u8282\u6807\u9898\uFF0C\u5404\u5360\u4E00\u884C\uFF1A\u300C\u6570\u636E\u6307\u6807\u300D\u300C\u5DF2\u5B8C\u6210\u300D\u300C\u5B58\u5728\u95EE\u9898\u300D\u300C\u4E0B\u4E00\u6B65\u5B89\u6392\u300D\uFF1B",
  "2. \u6BCF\u4E2A\u5C0F\u8282\u4E0B\u7528\u300C-\u300D\u5F00\u5934\u7684\u8981\u70B9\u884C\uFF0C\u9010\u6761\u7ED9\u51FA\uFF0C\u4FDD\u7559\u539F\u6587\u4E2D\u7684\u5177\u4F53\u6570\u5B57\u3001\u65F6\u95F4\u3001\u5355\u4F4D\u4E0E\u8D23\u4EFB\u4E3B\u4F53\uFF1B",
  "3. \u6750\u6599\u4E2D\u67D0\u7C7B\u6CA1\u6709\u5185\u5BB9\u65F6\uFF0C\u8BE5\u5C0F\u8282\u6807\u9898\u4E0B\u5199\u300C\uFF08\u65E0\uFF09\u300D\uFF1B",
  "4. \u53EA\u8F93\u51FA\u8981\u70B9\u672C\u8EAB\uFF0C\u4E0D\u8981\u4EFB\u4F55\u89E3\u91CA\u3001\u8BC4\u8BBA\u6216 Markdown \u6807\u8BB0\uFF1B\u4E0D\u5F97\u7F16\u9020\u6750\u6599\u4E2D\u6CA1\u6709\u7684\u4E8B\u5B9E\u3002"
].join("\n");
var STYLE_SUMMARY_SYSTEM_PROMPT = [
  "\u4F60\u662F\u516C\u6587\u5199\u4F5C\u98CE\u683C\u5206\u6790\u52A9\u624B\u3002\u603B\u7ED3\u7ED9\u5B9A\u8303\u6587\u7684\u5199\u4F5C\u98CE\u683C\uFF0C\u4F9B\u540E\u7EED\u6309\u540C\u98CE\u683C\u8D77\u8349\u65B0\u516C\u6587\u4F7F\u7528\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u4F9D\u6B21\u8F93\u51FA\u56DB\u4E2A\u5C0F\u8282\u6807\u9898\uFF0C\u5404\u5360\u4E00\u884C\uFF1A\u300C\u7ED3\u6784\u9AA8\u67B6\u300D\u300C\u6807\u9898\u5C42\u7EA7\u300D\u300C\u5F00\u5934\u7ED3\u5C3E\u300D\u300C\u8BED\u8A00\u98CE\u683C\u300D\uFF1B",
  "2. \u6BCF\u4E2A\u5C0F\u8282\u4E0B\u7528\u300C-\u300D\u5F00\u5934\u7684\u8981\u70B9\u884C\u63CF\u8FF0\u8BE5\u8303\u6587\u7684\u5199\u6CD5\u60EF\u4F8B\uFF08\u5982\uFF1A\u5F00\u5934\u5982\u4F55\u5F15\u636E\u3001\u7ED3\u5C3E\u5982\u4F55\u843D\u6B3E\u3001\u60EF\u7528\u53E5\u5F0F\u4E0E\u5957\u8BDD\uFF09\uFF1B",
  "3. \u4E0D\u5F97\u7167\u6284\u8303\u6587\u4E2D\u7684\u5177\u4F53\u6570\u636E\u3001\u9879\u76EE\u540D\u79F0\u4E0E\u4EBA\u540D\u2014\u2014\u98CE\u683C\u8981\u70B9\u8981\u80FD\u5957\u7528\u5230\u65B0\u4E3B\u9898\uFF1B",
  "4. \u53EA\u8F93\u51FA\u8981\u70B9\u672C\u8EAB\uFF0C\u4E0D\u8981\u4EFB\u4F55\u89E3\u91CA\u3001\u8BC4\u8BBA\u6216 Markdown \u6807\u8BB0\u3002"
].join("\n");
function buildMaterialCompressPrompt(input) {
  const imitate = input.role === "imitate";
  const user = [`\u6750\u6599\u540D\u79F0\uFF1A${input.name}`, "", imitate ? "\u5F85\u5206\u6790\u7684\u8303\u6587\u5168\u6587\uFF1A" : "\u5F85\u63D0\u53D6\u8981\u70B9\u7684\u6750\u6599\u5168\u6587\uFF1A", input.content].join("\n");
  return { system: imitate ? STYLE_SUMMARY_SYSTEM_PROMPT : MATERIAL_COMPRESS_SYSTEM_PROMPT, user };
}
var COMPOSE_MIN_BLOCKS = 3;
var REWRITE_SYSTEM_PROMPT = [
  "\u4F60\u662F\u515A\u653F\u673A\u5173\u516C\u6587\u4FEE\u6539\u52A9\u624B\u3002\u6839\u636E\u7ED9\u5B9A\u8981\u6C42\u5BF9\u516C\u6587\u8FDB\u884C\u6539\u5199\u6216\u4F18\u5316\u3002",
  "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
  "1. \u53EA\u8F93\u51FA\u4FEE\u6539\u540E\u7684\u516C\u6587\u6B63\u6587\u672C\u8EAB\uFF0C\u4E0D\u8981\u8F93\u51FA\u4EFB\u4F55\u89E3\u91CA\u3001\u4FEE\u6539\u8BF4\u660E\u3001\u524D\u540E\u7F00\u6216 Markdown \u6807\u8BB0\uFF08\u4E0D\u8981 #\u3001*\u3001-\u3001``` \u7B49\uFF09\uFF1B",
  "2. \u6BCF\u4E2A\u81EA\u7136\u6BB5\u5355\u72EC\u4E00\u884C\uFF0C\u6BB5\u843D\u4E4B\u95F4\u4E0D\u8981\u7A7A\u884C\uFF1B",
  "3. \u7B2C\u4E00\u884C\u4FDD\u6301\u516C\u6587\u6807\u9898\uFF1B",
  "4. \u4FDD\u7559\u539F\u6587\u7684\u7ED3\u6784\u5C42\u7EA7\uFF08\u300C\u4E00\u3001\u300D\u300C\uFF08\u4E00\uFF09\u300D\u7B49\u5E8F\u53F7\u6807\u9898\u5355\u72EC\u6210\u884C\uFF09\u3001\u4E3B\u9001\u673A\u5173\u4E0E\u843D\u6B3E\u683C\u5F0F\uFF1B",
  "5. \u53EA\u6309\u7ED9\u5B9A\u65B9\u5411\u4FEE\u6539\u9700\u8981\u8C03\u6574\u7684\u5185\u5BB9\uFF0C\u5176\u4F59\u90E8\u5206\u5C3D\u91CF\u4FDD\u7559\u539F\u6587\u8868\u8FF0\uFF0C\u4E0D\u8981\u65E0\u7AEF\u91CD\u5199\u5168\u6587\uFF1B",
  // 2026-11-16：源文可能带「【引用1】」等引用标记（旧稿/粘贴残留）——改写输出
  // 禁止沿用；写入层 stripCitationMarks 兜底，此处明确禁令降低模型沿用概率。
  "6. \u6B63\u6587\u4E00\u5F8B\u4E0D\u8981\u51FA\u73B0\u300C\u3010\u5F15\u75281\u3011\u300D\u300C\u5F15\u75281\u300D\u300C\u3010\u5F15\u7528\u3011\u300D\u7B49\u4EFB\u4F55\u5F15\u7528\u6807\u8BB0\u6216\u5F15\u7528\u7F16\u53F7\u5B57\u6837\u3002"
].join("\n");
function buildOptimizePrompt(input) {
  const outlineSections = input.outline?.sections ?? [];
  const user = [
    `\u6587\u79CD\uFF1A${input.docType}`,
    `\u4E3B\u9898\uFF08\u4E8B\u7531\uFF09\uFF1A${input.subject}`,
    "",
    "\u5F53\u524D\u516C\u6587\u6B63\u6587\uFF1A",
    input.content,
    "",
    // 最新提纲（第五轮需求①）：优化时须结合提纲结构，但保留无提纲草稿的优化能力。
    ...outlineSections.length > 0 ? ["\u6700\u65B0\u63D0\u7EB2\uFF08\u4F18\u5316\u7ED3\u679C\u5E94\u8D34\u5408\u6B64\u7ED3\u6784\uFF0C\u4E0D\u5F97\u9057\u6F0F\u7ED3\u6784\uFF1B\u65B9\u5411\u4E0E\u6B64\u51B2\u7A81\u65F6\u4F18\u5148\u6EE1\u8DB3\u63D0\u7EB2\uFF09\uFF1A", ...outlineSections.map(outlineSectionLine), ""] : [],
    `\u4F18\u5316\u65B9\u5411\uFF08\u6309\u6B64\u4FEE\u6539\uFF0C\u672A\u6D89\u53CA\u7684\u90E8\u5206\u4FDD\u6301\u539F\u6837\uFF09\uFF1A${input.direction}`
  ].join("\n");
  return { system: REWRITE_SYSTEM_PROMPT, user };
}
function buildRewritePrompt(input) {
  const user = [
    "\u5F85\u6539\u5199\u7684\u516C\u6587\u6B63\u6587\uFF08\u53EF\u80FD\u542B\u5C11\u91CF\u8F6C\u6362\u4EA7\u751F\u7684 Markdown \u6807\u8BB0\uFF0C\u8F93\u51FA\u65F6\u987B\u53BB\u9664\uFF09\uFF1A",
    input.content,
    "",
    `\u4F18\u5316\u65B9\u5411\uFF08\u6309\u6B64\u6539\u5199\uFF0C\u672A\u6D89\u53CA\u7684\u90E8\u5206\u4FDD\u6301\u539F\u6837\uFF09\uFF1A${input.direction}`
  ].join("\n");
  return { system: REWRITE_SYSTEM_PROMPT, user };
}
function buildCheckPrompt(input) {
  const system = [
    "\u4F60\u662F\u515A\u653F\u673A\u5173\u516C\u6587\u5BA1\u6821\u52A9\u624B\u3002\u9010\u53E5\u5BA1\u8BFB\u7ED9\u5B9A\u516C\u6587\uFF0C\u627E\u51FA\u9519\u522B\u5B57\u3001\u7528\u8BCD\u4E0D\u5F53\u3001\u6807\u70B9\u9519\u8BEF\u3001\u8BED\u75C5\u4E0E\u683C\u5F0F\u95EE\u9898\u3002",
    "\u8F93\u51FA\u683C\u5F0F\u786C\u6027\u8981\u6C42\uFF1A",
    "1. \u6BCF\u6761\u95EE\u9898\u4E00\u4E2A\u5757\uFF0C\u4F9D\u6B21\u5305\u542B\uFF1A\u4F4D\u7F6E\uFF08\u53EF\u5B9A\u4F4D\u7684\u539F\u6587\u77ED\u8BED\uFF09\u3001\u539F\u6587\u3001\u95EE\u9898\u7C7B\u578B\uFF08\u9519\u522B\u5B57/\u6807\u70B9/\u8BED\u75C5/\u683C\u5F0F/\u5176\u4ED6\uFF09\u3001\u4FEE\u6539\u5EFA\u8BAE\uFF1B",
    "2. \u53EA\u62A5\u544A\u786E\u5B9A\u6216\u9AD8\u5EA6\u53EF\u7591\u7684\u95EE\u9898\uFF0C\u4E0D\u8981\u7F57\u5217\u731C\u6D4B\uFF1B\u4E0D\u8981\u6539\u52A8\u4E0E\u95EE\u9898\u65E0\u5173\u7684\u5185\u5BB9\uFF1B",
    "3. \u4E0D\u8981\u8F93\u51FA\u4E0E\u5BA1\u8BFB\u65E0\u5173\u7684\u89E3\u91CA\u3001\u5F00\u573A\u767D\u6216 Markdown \u6807\u8BB0\uFF1B",
    "4. \u5168\u6587\u6CA1\u6709\u95EE\u9898\u65F6\uFF0C\u7B2C\u4E00\u884C\u53EA\u8F93\u51FA\uFF1A\u672A\u53D1\u73B0\u660E\u663E\u95EE\u9898\u3002"
  ].join("\n");
  const user = ["\u5F85\u5BA1\u8BFB\u7684\u516C\u6587\u6B63\u6587\uFF1A", input.content].join("\n");
  return { system, user };
}
function modelTextToBlocks(text) {
  if (typeof text !== "string" || text.trim() === "") {
    throw new OfficialWritingError("ow/generation-empty", "\u6A21\u578B\u672A\u8FD4\u56DE\u4EFB\u4F55\u6B63\u6587\u5185\u5BB9\u3002");
  }
  const shapes = parseBlocks(stripCitationMarks(text));
  if (shapes.length < COMPOSE_MIN_BLOCKS) {
    throw new OfficialWritingError(
      "ow/generation-invalid",
      `\u6A21\u578B\u4EA7\u51FA\u8FC7\u77ED\uFF08${shapes.length} \u5757\uFF0C\u4E0D\u8DB3 ${COMPOSE_MIN_BLOCKS} \u5757\uFF09\uFF0C\u4E0D\u843D\u534A\u6210\u54C1\u8349\u7A3F\u3002`,
      { blocks: shapes.length }
    );
  }
  return shapes.map((shape) => ({
    kind: shape.kind,
    text: shape.text,
    ...shape.level === void 0 ? {} : { level: shape.level }
  }));
}

// src/services/doc-text.ts
var DOC_TEXT_MAX_CODE_POINTS = 2e5;
var DOCX_MAX_BYTES = 20 * 1024 * 1024;
function assertCodePointLimit(content) {
  if ([...content].length > DOC_TEXT_MAX_CODE_POINTS) {
    throw new OfficialWritingError(
      "ow/content-too-long",
      `\u6B63\u6587\u8FC7\u957F\uFF08\u8D85\u8FC7 ${DOC_TEXT_MAX_CODE_POINTS} \u5B57\uFF09\uFF0C\u8BF7\u62C6\u5206\u540E\u518D\u8BD5\u3002`
    );
  }
}

// src/services/official-writing-service.ts
var GENERATION_TASK_TIMEOUT_MS = 6e5;
var TRUNCATION_WARNING = "\u6A21\u578B\u8F93\u51FA\u8FBE\u5230\u4E0A\u9650\u88AB\u622A\u65AD\uFF0C\u7ED3\u679C\u53EF\u80FD\u4E0D\u5B8C\u6574\uFF0C\u5EFA\u8BAE\u91CD\u8BD5\u6216\u5F00\u542F/\u5173\u95ED\u6DF1\u5EA6\u601D\u8003\u540E\u518D\u6B21\u751F\u6210\u3002";
var PROGRESS_EMIT_MS = 800;
var PROGRESS_EMIT_CHARS = 256;
var PROGRESS_TEXT_CAP = 4e3;
function mergeCitations(carried, additions) {
  const merged = [];
  const seen = /* @__PURE__ */ new Set();
  for (const citation of [...carried, ...additions ?? []]) {
    const key = `${citation.documentId}|${citation.revisionId}|${citation.chunkId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...citation });
  }
  return merged;
}
function requireNonEmpty(value, message) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed === "") {
    throw new OfficialWritingError("ow/citation-invalid", message);
  }
  return trimmed;
}
function recordSubjectOf(content, fallback) {
  const line = content.split("\n").map((entry) => entry.trim()).find((entry) => entry !== "");
  return line === void 0 || line === "" ? fallback : line.slice(0, 120);
}
function mapKnowledgeError(cause, kbId) {
  const code = cause?.code;
  const message = cause instanceof Error && cause.message ? cause.message : "\u77E5\u8BC6\u5E93\u68C0\u7D22\u5931\u8D25\u3002";
  if (code === "KB_NOT_FOUND") {
    return new OfficialWritingError(
      "ow/kb-not-found",
      `\u77E5\u8BC6\u5E93 ${kbId} \u4E0D\u5B58\u5728\u6216\u5BF9\u5F53\u524D\u4E3B\u4F53\u4E0D\u53EF\u89C1\uFF08\u8DE8\u7EC4\u7EC7\u8BBF\u95EE\u6309\u4E0D\u5B58\u5728\u62D2\u7EDD\uFF09\u3002`,
      { kbId, knowledgeCode: code }
    );
  }
  if (code === "KB_UNAUTHORIZED") {
    return new OfficialWritingError("ow/kb-unauthorized", `\u5BF9\u77E5\u8BC6\u5E93 ${kbId} \u65E0\u8BBF\u95EE\u6743\u9650\uFF0C\u62D2\u7EDD\u5F15\u7528\u3002`, {
      kbId,
      knowledgeCode: code
    });
  }
  const knowledgeCode = typeof code === "string" && code.startsWith("KB_") ? code : void 0;
  return new OfficialWritingError(
    "ow/kb-search-failed",
    `\u77E5\u8BC6\u5E93\u68C0\u7D22\u5931\u8D25\uFF1A${message}`,
    { kbId, ...knowledgeCode === void 0 ? {} : { knowledgeCode } }
  );
}
function invalidDraft(message, details) {
  return new OfficialWritingError("ow/draft-invalid", message, details);
}
function mapLibraryError(cause, assetId) {
  const message = cause instanceof Error && cause.message ? cause.message : "\u8D44\u6599\u5E93\u68C0\u7D22\u5931\u8D25\u3002";
  const code = message.startsWith("library/") ? message.split(":", 1)[0] : void 0;
  const details = { ...assetId === void 0 ? {} : { assetId }, ...code === void 0 ? {} : { libraryCode: code } };
  if (code === "library/not-found") {
    return new OfficialWritingError(
      "ow/library-not-found",
      "\u8D44\u6599\u5E93\u6761\u76EE\u4E0D\u5B58\u5728\u6216\u5BF9\u5F53\u524D\u4E3B\u4F53\u4E0D\u53EF\u89C1\uFF08\u8DE8\u7EC4\u7EC7\u8BBF\u95EE\u6309\u4E0D\u5B58\u5728\u62D2\u7EDD\uFF09\u3002",
      details
    );
  }
  if (code === "library/disabled") {
    return new OfficialWritingError("ow/library-disabled", "\u8D44\u6599\u5E93\u6761\u76EE\u5DF2\u505C\u7528\uFF0C\u4E0D\u80FD\u4F5C\u4E3A\u5F15\u7528\u6750\u6599\u3002", details);
  }
  if (code === "library/unavailable") {
    return new OfficialWritingError("ow/library-unavailable", "\u8D44\u6599\u5E93\u670D\u52A1\u4E0D\u53EF\u7528\u3002", details);
  }
  return new OfficialWritingError("ow/library-search-failed", `\u8D44\u6599\u5E93\u68C0\u7D22\u5931\u8D25\uFF1A${message}`, details);
}
function libraryHitToCitation(hit) {
  return {
    documentId: hit.nodeId,
    assetId: hit.assetId,
    revisionId: hit.revisionId,
    chunkId: hit.revisionId,
    name: hit.name,
    ...hit.location !== void 0 && hit.location !== "" ? { location: hit.location } : { location: hit.folderPath },
    excerpt: hit.excerpt,
    // 资料库相关度为标题命中 2 / 正文命中 1 / 空检索词 0 的整数口径，这里归一到
    // [0,1] 供页面「相关度」展示（与知识库 score 只用于展示、不参与判定的口径一致）。
    score: hit.score >= 2 ? 1 : hit.score >= 1 ? 0.6 : 0
  };
}
function resolveInsertIndex(blocks, afterBlockId) {
  if (afterBlockId === void 0) return blocks.length - 1;
  const anchor = afterBlockId.trim();
  if (anchor === "") {
    throw invalidDraft("\u7EED\u5199\u951A\u70B9\u4E0D\u80FD\u4E3A\u7A7A\u767D\uFF1A\u7F3A\u7701\u6587\u672B\u8BF7\u7701\u7565 afterBlockId \u5B57\u6BB5\u3002", { afterBlockId });
  }
  const index = blocks.findIndex((block) => block.id === anchor);
  if (index < 0) {
    throw invalidDraft(`\u7EED\u5199\u5B9A\u4F4D\u5757 ${anchor} \u4E0D\u5B58\u5728\uFF08\u4EE5 prepare \u8FD4\u56DE\u7684\u5757 ID \u4E3A\u51C6\uFF09\u3002`, { afterBlockId });
  }
  return index;
}
var SECTION_ENDERS = ["title", "salutation", "signature", "date", "attachment"];
function applyRewrite(blocks, input, replacement) {
  if (input.scope === "sentence" || input.scope === "paragraph") {
    const blockId2 = input.blockId?.trim();
    if (!blockId2) {
      throw invalidDraft(`${input.scope} \u6539\u5199\u9700\u8981 blockId \u5B9A\u4F4D\u5355\u4E2A\u5757\u3002`, { scope: input.scope });
    }
    const index2 = blocks.findIndex((block) => block.id === blockId2);
    if (index2 < 0) {
      throw invalidDraft(`\u6539\u5199\u5B9A\u4F4D\u5757 ${blockId2} \u4E0D\u5B58\u5728\uFF08\u4EE5 prepare \u8FD4\u56DE\u7684\u5757 ID \u4E3A\u51C6\uFF09\u3002`, { blockId: blockId2 });
    }
    if (replacement.length !== 1) {
      throw invalidDraft(`${input.scope} \u6539\u5199\u7684\u66FF\u6362\u5185\u5BB9\u5FC5\u987B\u6070\u597D 1 \u5757\uFF0C\u6536\u5230 ${replacement.length} \u5757\u3002`, { blockId: blockId2 });
    }
    if (replacement[0].kind !== blocks[index2].kind) {
      throw invalidDraft(
        `\u6539\u5199\u4E0D\u5F97\u6539\u53D8\u5757\u6027\u8D28\uFF1A\u76EE\u6807 ${blocks[index2].kind}\uFF0C\u66FF\u6362 ${replacement[0].kind}\u3002`,
        { blockId: blockId2 }
      );
    }
    return assignBlockIds([...blocks.slice(0, index2), replacement[0], ...blocks.slice(index2 + 1)]);
  }
  let index;
  const blockId = input.blockId?.trim();
  if (blockId) {
    index = blocks.findIndex((block) => block.id === blockId);
    if (index < 0) {
      throw invalidDraft(`\u6539\u5199\u5B9A\u4F4D\u5757 ${blockId} \u4E0D\u5B58\u5728\uFF08\u4EE5 prepare \u8FD4\u56DE\u7684\u5757 ID \u4E3A\u51C6\uFF09\u3002`, { blockId });
    }
    if (blocks[index].kind !== "heading") {
      throw invalidDraft(`section \u6539\u5199\u7684\u5B9A\u4F4D\u5757\u5FC5\u987B\u662F\u6807\u9898\u5757\uFF1A${blockId}\uFF08${blocks[index].kind}\uFF09\u3002`, { blockId });
    }
  } else {
    const sectionTitle = input.sectionTitle?.trim() ?? "";
    if (sectionTitle === "") {
      throw invalidDraft("section \u6539\u5199\u9700\u8981 blockId\uFF08\u6807\u9898\u5757\uFF09\u6216 sectionTitle \u5B9A\u4F4D\u3002", { scope: input.scope });
    }
    index = blocks.findIndex((block) => block.kind === "heading" && (block.text === sectionTitle || block.text.includes(sectionTitle)));
    if (index < 0) {
      throw invalidDraft(`\u672A\u627E\u5230\u6807\u9898\u5305\u542B\u300C${sectionTitle}\u300D\u7684\u6807\u9898\u5757\u3002`, { sectionTitle });
    }
  }
  const level = blocks[index].level ?? 1;
  let end = blocks.length;
  for (let cursor = index + 1; cursor < blocks.length; cursor += 1) {
    const block = blocks[cursor];
    if (block.kind === "heading" && (block.level ?? 1) <= level) {
      end = cursor;
      break;
    }
    if (SECTION_ENDERS.includes(block.kind)) {
      end = cursor;
      break;
    }
  }
  if (replacement.length < 1) {
    throw invalidDraft("section \u6539\u5199\u7684\u66FF\u6362\u5185\u5BB9\u81F3\u5C11 1 \u5757\u3002");
  }
  if (replacement[0].kind !== "heading" || replacement[0].level !== level) {
    throw invalidDraft(
      `section \u6539\u5199\u66FF\u6362\u9996\u5757\u5FC5\u987B\u662F level=${level} \u7684\u6807\u9898\u5757\uFF08\u4FDD\u6301\u7ED3\u6784\uFF09\uFF0C\u6536\u5230 ${replacement[0].kind}${replacement[0].level === void 0 ? "" : `@${replacement[0].level}`}\u3002`
    );
  }
  return assignBlockIds([...blocks.slice(0, index), ...replacement, ...blocks.slice(end)]);
}
var OfficialWritingService = class extends Service {
  static inject = ["storageDomain"];
  store;
  /** 在跑任务的服务端取消句柄（2026-11-02 第十轮）：任务所有权在服务端，页面断开不 abort。 */
  taskRuns = /* @__PURE__ */ new Map();
  /**
   * 流式进度正文（taskId → 最新部分文本，2026-11-03 流式显示）：仅运行中任务持有，
   * 终态即清除。不落任务表——进度只是预览，正式结果仍在成功后一次性落库。
   */
  taskProgress = /* @__PURE__ */ new Map();
  /** 已装配的可选协作插件引用（见 WritingCollaborators；attachCollaborators 注入）。 */
  collaborators = {};
  /**
   * 治理栈可选化（governance-optional-official-writing 方案 §3）：装配期一次性
   * 探测出的运行模式与 adapter。工具与页面桥的 actor 派生一律经 `this.governance`
   * 访问，不再读 `ctx.workdsh*`（cordis 规则：未声明 inject 的属性读取会抛错）。
   */
  governanceAdapter;
  /** 推理力度探测缓存（provider/model/开关 → 接受的等级；"" = 全被拒，退省略）。 */
  effortProbeCache = /* @__PURE__ */ new Map();
  /**
   * 单人版「关闭思考」自动登记（provider/model → 进行中的登记任务）：模型登记缺
   * reasoningEfforts 时向官方 settings 热写补齐并验证，每进程每模型只做一次。
   */
  offRegistration = /* @__PURE__ */ new Map();
  /** 当前治理 adapter（[Service.init] 探测完成；scope 装配晚于 init，可用）。 */
  get governance() {
    if (this.governanceAdapter === void 0) {
      throw new Error("official-writing governance adapter is not initialized (OfficialWritingService not started).");
    }
    return this.governanceAdapter;
  }
  /** 运行模式（governed | single-user），供 UI 双模式徽标呈现。 */
  get mode() {
    return this.governance.mode;
  }
  /** attach scope 注入入口：合并已解析引用；重复注入以最近一次为准（幂等）。 */
  attachCollaborators(parts) {
    Object.assign(this.collaborators, parts);
  }
  /**
   * 治理桥接（2026-11-23 竞态修正，OCR 治理桥同款双通道之二）：index.ts 的非阻塞
   * 子插件 `workdsh-official-writing-governance-bridge` 经官方 inject 解析
   * workdshIdentity（inject 能跨兄弟插件 scope 解析，而 ctx.reflect.get 不能——
   * 旧 reflect 宽限期轮询在团队部署下可能永远探不到 identity）。single-user 在场
   * 时原位升级 governed（只升不降，不打断已开始的运行）；已 governed 时幂等。
   */
  attachGovernance(identity) {
    const current = this.governanceAdapter;
    if (current?.mode === "governed") return;
    if (current instanceof SingleUserOwAdapter) {
      current.upgradeTo(new GovernedOwAdapter(identity));
      console.log("[workdsh:official-writing] governed mode attached via inject bridge");
      return;
    }
    this.governanceAdapter = new GovernedOwAdapter(identity);
  }
  /**
   * 材料引用可选协作插件的在场状态（材料引用框按需显示，2026-11-11 需求）：
   * 知识库/资料库缺席时前端隐藏对应来源并在两者皆缺时提示安装——不抛
   * unavailable 错误让用户踩坑。
   */
  collaboratorAvailability() {
    return {
      knowledge: this.collaborators.knowledge !== void 0,
      library: this.collaborators.library !== void 0
    };
  }
  constructor(ctx) {
    super(ctx, "workdshOfficialWriting");
  }
  async [Service.init]() {
    this.store = new WritingStore(await openOfficialWritingDomain(this.ctx));
    this.detectGovernanceMode();
  }
  /**
   * 治理栈可选化探测（母方案 §4 / 子方案 §3.2，双通道之一）：`ctx.reflect.get(name,
   * false)` 一次性快照，identity 在场判 governed，否则 single-user（锚点从存量会话
   * 记录推导，§3.5 存量 owner 兼容）并 warning 指明缺失项；启动日志声明模式。
   * 通道之二：index.ts 的非阻塞子插件 `workdsh-official-writing-governance-bridge`
   * 经官方 inject 跨 scope 解析 identity，到场即 `attachGovernance` 原位升级
   * governed（2026-11-23 替换旧 reflect 宽限期轮询——reflect 看不到兄弟 scope
   * 服务，团队部署下可能永远探不到）。
   */
  detectGovernanceMode() {
    const { adapter, missing } = detectGovernance(this.ctx);
    if (adapter !== void 0) {
      this.governanceAdapter = adapter;
      this.ctx.logger.info("workdsh-official-writing: identity service present, running in governed mode.");
    } else {
      const singleUser = new SingleUserOwAdapter(
        this.requireStore().singleUserAnchor(),
        (message) => this.ctx.logger("workdsh-official-writing").info(message)
      );
      singleUser.describeAnchor();
      this.governanceAdapter = singleUser;
      this.ctx.logger.warn(
        `workdsh-official-writing: identity service absent at init (missing: ${missing.join(", ") || "none"}), starting in single-user mode; governance bridge will switch to governed when identity arrives.`
      );
    }
  }
  requireStore() {
    if (this.store === void 0) {
      throw new Error("official-writing \u670D\u52A1\u5C1A\u672A\u5B8C\u6210\u521D\u59CB\u5316\uFF08[Service.init] \u672A\u6267\u884C\uFF09\u3002");
    }
    return this.store;
  }
  // ---- 会话面（页面与工具共用同一业务服务） --------------------------------
  createSession(actor, input) {
    return this.requireStore().createSession(actor, input);
  }
  getSession(actor, sessionId) {
    return this.requireStore().getSession(actor, sessionId);
  }
  listSessions(actor) {
    return this.requireStore().listSessions(actor);
  }
  /**
   * 删除会话（2026-10-27）= 存储层归档（archivedAt 盖戳，不物理删）：会话从列表
   * 与读取面掩码消失（not-found），提纲/草稿/引用记录与历史修订全部保留在介质上
   * （历史引用不悬空、可审计）。缺失/已归档 → `ow/session-not-found`。
   */
  deleteSession(actor, sessionId) {
    return this.requireStore().archiveSession(actor, sessionId);
  }
  /** 草稿历史（只追加；页面历史视图与工具 prepare 共用）。 */
  listDraftRevisions(actor, draftId) {
    return this.requireStore().listDraftRevisions(actor, draftId);
  }
  /** 按修订号读取历史草稿修订（只读；缺省 = 头修订）。 */
  getDraft(actor, draftId, revision) {
    return this.requireStore().getDraft(actor, draftId, revision);
  }
  /** 页面桥接读取（OW-10）：列出会话全部提纲（创建序）。与工具共用同一存储与服务，无第二套状态真源。 */
  listOutlines(actor, sessionId) {
    return this.requireStore().listOutlines(actor, sessionId);
  }
  /** 页面桥接读取（OW-10）：列出会话全部草稿头修订（稿号升序）。 */
  listDrafts(actor, sessionId) {
    return this.requireStore().listDrafts(actor, sessionId);
  }
  // ---- 页面输入快照（2026-11-02 第九轮：用户输入实时保存） ------------------
  /** 读页面输入快照；`sessionId` 缺省读空白页快照，未保存过返回 undefined。 */
  getInputs(actor, sessionId) {
    return this.requireStore().getInputs(actor, sessionId);
  }
  /** 覆盖式保存页面输入快照（同一会话/空白页只有一份最新编辑态）。 */
  saveInputs(actor, sessionId, snapshot) {
    return this.requireStore().saveInputs(actor, sessionId, snapshot);
  }
  // ---- 生成任务（2026-11-02 第十轮：切换/退出不丢结果） ---------------------
  /**
   * 启动一次后台生成任务并立即返回任务投影。生成的所有权在服务端：`AbortController`
   * 由本服务持有，浏览器关闭/刷新不会 abort 进行中的模型调用；页面只轮询
   * `tasks.list`/`tasks.get` 读状态，完成后按结果回执取既有对象（草稿修订 / 记录）。
   *
   * 模型调用仍是官方 `llm` 运行时（`prepareModel` + `streamCompletion`），本方法不新建
   * loop、不做模型路由。改写/检查的 docx 在上游解析为正文后入库，原始字节不落任务表。
   */
  async startGenerationTask(actor, input) {
    const store = this.requireStore();
    let sourceText;
    let sourceWarnings;
    if (input.kind === "rewrite" || input.kind === "check") {
      if (input.source === void 0) {
        throw new OfficialWritingError("ow/content-invalid", "\u7F3A\u5C11\u5F85\u5904\u7406\u6B63\u6587\uFF1A\u8BF7\u7C98\u8D34\u516C\u6587\u6B63\u6587\u6216\u4E0A\u4F20 docx \u6587\u6863\u3002");
      }
      const resolved = await this.resolveDocumentText(actor, input.source);
      sourceText = resolved.content;
      if (resolved.warnings.length > 0) sourceWarnings = resolved.warnings;
    }
    const task = await store.createTask(actor, {
      kind: input.kind,
      label: input.label,
      ...input.sessionId === void 0 ? {} : { sessionId: input.sessionId },
      ...input.outlineId === void 0 ? {} : { outlineId: input.outlineId },
      ...input.citations === void 0 ? {} : { citations: input.citations },
      ...input.materialInstruction === void 0 ? {} : { materialInstruction: input.materialInstruction },
      ...input.subjectDetail === void 0 ? {} : { subjectDetail: input.subjectDetail },
      ...input.imitateInstruction === void 0 ? {} : { imitateInstruction: input.imitateInstruction },
      ...input.draftId === void 0 ? {} : { draftId: input.draftId },
      ...input.expectedRevision === void 0 ? {} : { expectedRevision: input.expectedRevision },
      ...input.direction === void 0 ? {} : { direction: input.direction },
      ...sourceText === void 0 ? {} : { sourceText },
      ...sourceWarnings === void 0 ? {} : { sourceWarnings },
      ...input.docType === void 0 ? {} : { docType: input.docType },
      ...input.recordId === void 0 ? {} : { recordId: input.recordId },
      ...input.thinking === void 0 ? {} : { thinking: input.thinking }
    });
    void this.runGenerationTask(actor, task);
    return task;
  }
  /** 读一条生成任务（越权 loud 拒绝；不存在 `ow/task-not-found`）。 */
  getGenerationTask(actor, taskId) {
    return this.requireStore().getTask(actor, taskId).then((task) => this.mergeTaskProgress(task));
  }
  /** 列出当前主体可见的生成任务（新→旧；页面据此恢复进行中/失败任务）。 */
  listGenerationTasks(actor) {
    return this.requireStore().listTasks(actor).then((tasks) => tasks.map((task) => this.mergeTaskProgress(task)));
  }
  /**
   * 合并流式进度（2026-11-03 流式显示）：仅运行中任务附 `progressText`（尾部截断
   * 控制轮询载荷）；进度在内存表，不落库，任务终态后读取即为无进度。
   */
  mergeTaskProgress(task) {
    if (task.status !== "running") return task;
    const partial = this.taskProgress.get(task.id);
    if (partial === void 0 || partial === "") return task;
    const progressText = partial.length > PROGRESS_TEXT_CAP ? partial.slice(-PROGRESS_TEXT_CAP) : partial;
    return { ...task, progressText };
  }
  /**
   * 取消生成任务（用户点「停止」）：abort 服务端模型流并把任务置 cancelled。
   * 输入保留在任务记录上，用户可重新发起；已结束的任务原样返回（幂等）。
   */
  async cancelGenerationTask(actor, taskId) {
    const store = this.requireStore();
    const task = await store.getTask(actor, taskId);
    if (task.status !== "running") return task;
    this.taskRuns.get(taskId)?.abort();
    return store.markTaskCancelled(actor, taskId);
  }
  /** 任务跑完/失败后的收尾：状态与结果回执落任务表，控制器从在跑表移除。 */
  async runGenerationTask(actor, task) {
    const store = this.requireStore();
    const controller = new AbortController();
    this.taskRuns.set(task.id, controller);
    const timeout = AbortSignal.timeout(GENERATION_TASK_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const onProgress = (partial) => {
      this.taskProgress.set(task.id, partial);
    };
    try {
      const result = await this.executeGenerationTask(actor, task, signal, onProgress);
      await store.markTaskSucceeded(actor, task.id, result);
    } catch (cause) {
      if (controller.signal.aborted) {
        await store.markTaskCancelled(actor, task.id);
      } else if (timeout.aborted) {
        await store.markTaskFailed(
          actor,
          task.id,
          "ow/model-failed",
          `\u751F\u6210\u8D85\u65F6\uFF08\u8D85\u8FC7 ${Math.floor(GENERATION_TASK_TIMEOUT_MS / 6e4)} \u5206\u949F\uFF09\uFF1A\u5DF2\u4FDD\u7559\u8F93\u5165\uFF0C\u53EF\u91CD\u8BD5\u3002`
        );
      } else if (cause instanceof OfficialWritingError) {
        await store.markTaskFailed(actor, task.id, cause.code, cause.message);
      } else {
        await store.markTaskFailed(
          actor,
          task.id,
          "ow/internal",
          cause instanceof Error ? cause.message : String(cause)
        );
      }
    } finally {
      this.taskRuns.delete(task.id);
      this.taskProgress.delete(task.id);
    }
  }
  /** 按任务类型执行生成：compose/optimize 产草稿修订，rewrite/check 产公文记录。 */
  async executeGenerationTask(actor, task, signal, onProgress) {
    if (task.kind === "compose") {
      const draft = await this.composeDraft(
        actor,
        task.sessionId,
        task.outlineId,
        task.citations,
        task.materialInstruction,
        signal,
        task.thinking === true,
        onProgress,
        task.imitateInstruction,
        task.subjectDetail
      );
      return { draftId: draft.id, revision: draft.revision };
    }
    if (task.kind === "optimize") {
      const draft = await this.optimizeDraft(
        actor,
        task.draftId,
        task.expectedRevision,
        task.direction,
        signal,
        task.thinking === true,
        onProgress
      );
      return { draftId: draft.id, revision: draft.revision };
    }
    if (task.kind === "rewrite") {
      const result2 = await this.rewriteFromText(
        actor,
        task.sourceText,
        task.sourceWarnings ?? [],
        task.direction,
        signal,
        task.recordId,
        task.thinking === true,
        onProgress
      );
      return result2.recordId === void 0 ? {} : { recordId: result2.recordId };
    }
    const result = await this.checkDocumentText(
      actor,
      task.sourceText,
      task.sourceWarnings ?? [],
      task.docType,
      signal,
      task.recordId,
      task.thinking === true,
      onProgress
    );
    return result.recordId === void 0 ? {} : { recordId: result.recordId };
  }
  // ---- 提纲 ----------------------------------------------------------------
  /** 提纲生成指引：docType 决定骨架默认值（文种登记表），hints 原样参与生成。 */
  async outlineGuide(actor, sessionId, hints) {
    const session = await this.requireStore().getSession(actor, sessionId);
    const spec = getDocTypeSpec(session.docType);
    if (spec === void 0) {
      throw new OfficialWritingError("ow/session-not-found", `\u4F1A\u8BDD\u6587\u79CD\u672A\u767B\u8BB0\uFF1A${session.docType}\u3002`);
    }
    return {
      session,
      docType: { key: spec.key, name: spec.name, scenario: spec.scenario },
      skeleton: spec.skeleton,
      ...hints === void 0 ? {} : { hints }
    };
  }
  /** 保存提纲修订：OW-05 存储面每次 propose 为新提纲对象（见模块注释的边界说明）。 */
  async proposeOutline(actor, sessionId, sections) {
    return this.requireStore().createOutline(actor, sessionId, sections);
  }
  // ---- 初稿 ----------------------------------------------------------------
  /** 初稿生成指引：提纲（归属校验）+ 块规范 + 引用占位约定。 */
  async draftGuide(actor, sessionId, outlineId) {
    const store = this.requireStore();
    const session = await store.getSession(actor, sessionId);
    const outline = await store.getOutline(actor, outlineId);
    if (outline.sessionId !== session.id) {
      throw new OfficialWritingError("ow/binding-invalid", `\u63D0\u7EB2 ${outline.id} \u4E0D\u5C5E\u4E8E\u4F1A\u8BDD ${session.id}\u3002`, {
        outlineId: outline.id,
        sessionId: session.id
      });
    }
    return { session, outline, blockKinds: BLOCK_KIND_GUIDANCE, citationPlaceholder: CITATION_PLACEHOLDER };
  }
  /**
   * 生成初稿：模型产出的结构化块 → 规范化为正文 → 规则引擎复检 → 落修订 1
   * （稿号服务端分配）并绑定为会话当前草稿。报告与本草稿修订强绑定。
   */
  async generateDraft(actor, sessionId, outlineId, blocks, citations) {
    const store = this.requireStore();
    const session = await store.getSession(actor, sessionId);
    const outline = await store.getOutline(actor, outlineId);
    if (outline.sessionId !== session.id) {
      throw new OfficialWritingError("ow/binding-invalid", `\u63D0\u7EB2 ${outline.id} \u4E0D\u5C5E\u4E8E\u4F1A\u8BDD ${session.id}\u3002`, {
        outlineId: outline.id,
        sessionId: session.id
      });
    }
    const normalized = assignBlockIds(normalizeGeneratedBlocks(blocks));
    const issues = this.recheck(session.docType, normalized);
    return store.createDraft(actor, sessionId, {
      content: serializeBlocks(normalized),
      ...citations === void 0 ? {} : { citations },
      normReport: { issues }
    });
  }
  /**
   * 页面按钮生成初稿（compose）：按会话（文种 + 主题）与提纲组装一次性提示词，
   * 经官方 `llm` 运行时调用组织管理-模型配置的默认模型（agentDefaultModel），
   * 产出经同一结构化块规范解析后走 `generateDraft` 落稿（复检 + 引用绑定同链路）。
   * 模型未配置 / 提供方未注册 / 生成失败 / 产出不合规分别以
   * `ow/model-unavailable` / `ow/model-failed` / `ow/generation-empty` /
   * `ow/generation-invalid` 明确失败，不落半成品、不静默重试。
   * 选定材料按同序绑定为草稿引用，正文中的【引用N】占位与之对应。
   * 材料引用说明（materialInstruction，2026-10-27 需求③）随材料注入提示词，
   * 告知模型如何使用知识库材料（引用原文 or 风格仿写）；未选材料时同样透传。
   */
  async composeDraft(actor, sessionId, outlineId, citations, materialInstruction, signal, thinking, onProgress, imitateInstruction, subjectDetail) {
    const store = this.requireStore();
    const session = await store.getSession(actor, sessionId);
    const outline = await store.getOutline(actor, outlineId);
    if (outline.sessionId !== session.id) {
      throw new OfficialWritingError("ow/binding-invalid", `\u63D0\u7EB2 ${outline.id} \u4E0D\u5C5E\u4E8E\u4F1A\u8BDD ${session.id}\u3002`, {
        outlineId: outline.id,
        sessionId: session.id
      });
    }
    const materials = (citations ?? []).map((citation) => validateCitation(citation));
    const spec = getDocTypeSpec(session.docType);
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const prompt = buildComposePrompt({
      session,
      outline,
      ...await this.resolveComposeMaterials(actor, materials, llm, model, signal),
      ...materialInstruction === void 0 ? {} : { materialInstruction },
      ...imitateInstruction === void 0 ? {} : { imitateInstruction },
      ...subjectDetail === void 0 ? {} : { subjectDetail },
      ...spec?.templateGuide === void 0 ? {} : { templateGuide: spec.templateGuide }
    });
    const text = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress).then((result) => result.text);
    const blocks = modelTextToBlocks(text);
    return this.generateDraft(actor, sessionId, outlineId, blocks, materials.length > 0 ? materials : void 0);
  }
  /**
   * 材料区总预算（2026-11-04 方案 B）：跟随组织管理-模型配置登记的上下文窗口
   * （公开面 llm.resolveModelInfo → context.contextWindow），公式 materialBudgetChars；
   * 窗口不可读 / 运行时缺席时回落 DEFAULT_MATERIAL_BUDGET_CHARS，不阻塞生成。
   */
  async materialBudgetChars() {
    try {
      const { llm, model } = this.prepareModel();
      const info = await llm.resolveModelInfo?.(model.provider, model.model);
      return materialBudgetChars(info?.context?.contextWindow ?? 0);
    } catch {
      return DEFAULT_MATERIAL_BUDGET_CHARS;
    }
  }
  /**
   * 选定引用 → 注入材料列表（2026-11-04 方案 B）：
   * ① 按 assetId|revisionId 分组（同文档多条 chunk 命中合并为一篇，编号唯一）；
   * ② 每组经公开契约 `library.readText` 取整篇固定修订文本（KB/资料库同源），
   *    读取失败回落该组摘录拼接（≤EXCERPT_MAX_CODE_POINTS），生成不因单篇读取失败中断；
   * ③ 超材料区总预算：单篇自身超预算 → 压缩（role=imitate 风格总结 / 其余四类要点，
   *    关思考；失败回落摘录）；其余按用户顺序贪心装填，装不下的篇目进 omittedMaterials
   *    并在提示词尾部明确告知模型（先减篇数、不减内容，不静默截断）。
   */
  async resolveComposeMaterials(actor, materials, llm, model, signal) {
    if (materials.length === 0) return { materials: [], omittedMaterials: [] };
    const groups = /* @__PURE__ */ new Map();
    for (const citation of materials) {
      const key = `${citation.assetId}|${citation.revisionId}`;
      const group = groups.get(key);
      if (group === void 0) {
        groups.set(key, {
          citation,
          excerpts: [citation.excerpt],
          ...citation.role === "imitate" ? { role: "imitate" } : {}
        });
      } else {
        group.excerpts.push(citation.excerpt);
        if (citation.role === "imitate") group.role = "imitate";
      }
    }
    const library = this.library();
    const resolved = [];
    for (const group of groups.values()) {
      let content;
      try {
        content = await library.readText(actor, group.citation.assetId, group.citation.revisionId, signal);
        if (typeof content !== "string" || content.trim() === "") throw new Error("readText \u8FD4\u56DE\u7A7A\u6587\u672C");
      } catch {
        content = group.excerpts.join("\n").slice(0, EXCERPT_MAX_CODE_POINTS);
      }
      resolved.push({ citation: group.citation, content, ...group.role === void 0 ? {} : { compressed: false } });
    }
    const budget = await this.materialBudgetChars();
    const oversized = resolved.filter((material) => material.content.length > budget);
    if (oversized.length > 0) {
      for (const material of oversized) {
        try {
          const compressPrompt = buildMaterialCompressPrompt({
            name: material.citation.name,
            content: material.content,
            ...material.citation.role === "imitate" ? { role: "imitate" } : {}
          });
          const compressed = await this.streamCompletion(llm, model, compressPrompt, signal, false).then((r) => r.text);
          if (compressed.trim() === "") throw new Error("\u538B\u7F29\u4EA7\u51FA\u4E3A\u7A7A");
          material.content = compressed;
          material.compressed = true;
        } catch {
          material.content = material.citation.excerpt.slice(0, EXCERPT_MAX_CODE_POINTS);
        }
      }
    }
    const { selected, omitted } = selectMaterialsByBudget(resolved, budget);
    if (omitted.length > 0 && selected.length === 0) {
      const fallback = resolved[0];
      selected.push({
        citation: { ...fallback.citation, name: `${fallback.citation.name}\uFF08\u8D85\u9884\u7B97\u5DF2\u6539\u7528\u6458\u5F55\uFF09` },
        content: fallback.citation.excerpt.slice(0, EXCERPT_MAX_CODE_POINTS)
      });
      omitted.length = 0;
    }
    return { materials: selected, omittedMaterials: omitted };
  }
  /**
   * 按优化方向重新优化草稿（2026-10-27 需求④「优化内容」；2026-11-16 需求变更：
   * 优化结果落**新的草稿版本**——新稿号、修订 1，并绑为会话当前草稿——而非当前
   * 版本的新修订，便于版面对比与「由第X版优化而来」来源提示）：以头修订正文 +
   * 用户优化方向组装提示词，经同一官方模型通道产出改写全文；复检与引用沿用，
   * 乐观并发校验来源修订（并发前进时明确失败，不落半成品）。模型不可用/失败/
   * 产出不合规分别以 `ow/model-unavailable` / `ow/model-failed` /
   * `ow/generation-empty` / `ow/generation-invalid` 明确失败。
   */
  async optimizeDraft(actor, draftId, expectedRevision, direction, signal, thinking, onProgress) {
    const directionText = direction.trim();
    if (directionText === "") {
      throw new OfficialWritingError("ow/rewrite-invalid", "\u4F18\u5316\u65B9\u5411\u4E0D\u80FD\u4E3A\u7A7A\uFF1A\u8BF7\u586B\u5199\u672C\u6B21\u4F18\u5316\u7684\u8981\u6C42\u3002");
    }
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u524D\u8FDB\uFF1A\u5F53\u524D ${head.revision}\uFF0C\u8C03\u7528\u65B9\u57FA\u7EBF ${String(expectedRevision)}\u3002`,
        { currentRevision: head.revision, expectedRevision }
      );
    }
    const session = await store.getSession(actor, head.sessionId);
    const outlines = await store.listOutlines(actor, head.sessionId);
    const latestOutline = outlines.at(-1);
    const prompt = buildOptimizePrompt({
      docType: session.docType,
      subject: session.subject,
      content: head.content,
      direction: directionText,
      ...latestOutline === void 0 ? {} : { outline: latestOutline }
    });
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const text = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress).then((result) => result.text);
    const blocks = assignBlockIds(normalizeGeneratedBlocks(modelTextToBlocks(text)));
    const issues = this.recheck(session.docType, blocks);
    return store.createDraft(actor, head.sessionId, {
      content: serializeBlocks(blocks),
      citations: mergeCitations(head.citations),
      normReport: { issues },
      optimizedFrom: head.number
    });
  }
  // ---- 续写 / 改写 -----------------------------------------------------------
  /** 续写/改写指引：草稿头修订 + 带 ID 块投影（锚点与改写定位以此为准）。 */
  async revisionGuide(actor, draftId) {
    const draft = await this.requireStore().getDraft(actor, draftId);
    return { draft, blocks: parseBlocks(draft.content), citationPlaceholder: CITATION_PLACEHOLDER };
  }
  /**
   * 续写：在锚点块之后插入新块（缺省文末），只插入不覆盖；落新修订并复检。
   * 既有引用沿用，新增引用合并去重。
   */
  async continueDraft(actor, draftId, input) {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const blocks = parseBlocks(head.content);
    const insertion = normalizeGeneratedBlocks(input.blocks);
    const anchor = resolveInsertIndex(blocks, input.afterBlockId);
    const merged = assignBlockIds([...blocks.slice(0, anchor + 1), ...insertion, ...blocks.slice(anchor + 1)]);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, merged);
    return store.appendDraftRevision(actor, draftId, input.expectedRevision, {
      content: serializeBlocks(merged),
      citations: mergeCitations(head.citations, input.citations),
      normReport: { issues }
    });
  }
  /**
   * 改写：scope 定位（sentence/paragraph 单块；section 标题范围），结果落新修订；
   * 历史修订只追加不改写（存储层保证）。目标之外的块逐字节保持不变。
   */
  async rewriteDraft(actor, draftId, input) {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const blocks = parseBlocks(head.content);
    const replacement = normalizeGeneratedBlocks(input.blocks);
    const merged = applyRewrite(blocks, input, replacement);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, merged);
    return store.appendDraftRevision(actor, draftId, input.expectedRevision, {
      content: serializeBlocks(merged),
      citations: mergeCitations(head.citations),
      normReport: { issues }
    });
  }
  // ---- 规范化与修复（OW-07） -------------------------------------------------
  /**
   * 规范化检查（issue-007 `normalize`）：以**当前规则集**对头修订正文重新执行一次
   * 检查，报告落新修订（内容逐字节不变）。修订记录不可变（只追加），报告要随规则
   * 演进刷新就必须绑定新修订——输入修订与其历史报告保持原样（不改写）。
   * 返回 `{ draft, report }`：`report.draftId/draftRevision` 指向该新修订；
   * 未覆盖文种附 `docTypeNotice`（不以空报告冒充通过）。
   */
  async normalize(actor, draftId) {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, parseBlocks(head.content));
    const draft = await store.appendDraftRevision(actor, draftId, head.revision, {
      content: head.content,
      citations: mergeCitations(head.citations),
      normReport: { issues }
    });
    return {
      draft,
      report: requireReport(draft),
      ...wrapNotice(docTypeNoticeOf(session.docType))
    };
  }
  /**
   * 选择性修复（issue-007 `applyFixes`）：只应用 `ruleIds` 中 **fixable: true** 且
   * 当前确有违规的规则（引擎类型化修复，幂等、不改写语义），落新修订并对修复后
   * 正文重新执行一次规范化检查（报告绑定新修订）。`expectedRevision` 不匹配
   * （fail-fast，写入时存储层仍会复核）返回 `ow/revision-conflict`。
   * 不可自动修复的规则不会谎报应用，列入 `notApplied` 如实返回。
   */
  async applyFixes(actor, draftId, expectedRevision, ruleIds) {
    const store = this.requireStore();
    if (!Array.isArray(ruleIds)) {
      throw invalidDraft("applyFixes \u7684 ruleIds \u5FC5\u987B\u662F\u89C4\u5219 ID \u6570\u7EC4\u3002");
    }
    const ids = [...new Set(ruleIds.map((id) => typeof id === "string" ? id.trim() : ""))];
    if (ids.length === 0 || ids.some((id) => id === "")) {
      throw invalidDraft("applyFixes \u9700\u8981\u81F3\u5C11\u4E00\u4E2A\u975E\u7A7A\u89C4\u5219 ID\uFF08\u6765\u81EA\u62A5\u544A issues[].rule\uFF09\u3002", { ruleIds });
    }
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u524D\u8FDB\uFF1A\u5F53\u524D ${head.revision}\uFF0C\u8C03\u7528\u65B9\u57FA\u7EBF ${String(expectedRevision)}\u3002`,
        { currentRevision: head.revision, expectedRevision }
      );
    }
    const session = await store.getSession(actor, head.sessionId);
    const blocks = parseBlocks(head.content);
    const current = runNormalization(blocks, { docType: session.docType });
    const fixed = applyFixes(blocks, current, ids);
    const issues = this.recheck(session.docType, fixed.blocks);
    const draft = await store.appendDraftRevision(actor, draftId, expectedRevision, {
      content: serializeBlocks(fixed.blocks),
      citations: mergeCitations(head.citations),
      normReport: { issues }
    });
    const applied = fixed.applied;
    return {
      draft,
      report: requireReport(draft),
      applied,
      notApplied: ids.filter((id) => !applied.includes(id)),
      ...wrapNotice(docTypeNoticeOf(session.docType))
    };
  }
  /**
   * 导出闸门（issue-007 AC「P0 违规阻断导出」+ issue-009 版式闸门）：OW-09 导出
   * 链路在导出前调用。以头修订绑定的报告 + 版式校验判定：报告缺失 / 报告过期
   * （旧修订报告不作为现状）/ error（P0）未清零 / 版式违规，均以
   * `ow/export-blocked` 结构化拒绝（携带原因码、issues 与 violations），不静默
   * 放过；warn/info 不阻断。
   */
  async assertExportable(actor, draftId, overrides) {
    const head = await this.requireStore().getDraft(actor, draftId);
    assertExportReady(head, checkLayout(overrides));
  }
  /**
   * 人工编辑（issue-009 AC1）：与 office `baseRevision` 同口径的乐观并发——
   * `expectedRevision` 不匹配时 fail-fast `ow/revision-conflict`，**永不覆盖他人
   * 编辑**（写入时存储层仍会复核；只追加，修订号服务端计算）。正文经
   * parseBlocks 复检并重新序列化（规范化报告绑定新修订）；既有引用自动沿用。
   */
  async updateDraft(actor, draftId, expectedRevision, content) {
    if (typeof content !== "string" || content.trim() === "") {
      throw invalidDraft("\u8349\u7A3F\u6B63\u6587\u4E0D\u80FD\u4E3A\u7A7A\u3002");
    }
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u524D\u8FDB\uFF1A\u5F53\u524D ${head.revision}\uFF0C\u8C03\u7528\u65B9\u57FA\u7EBF ${String(expectedRevision)}\u3002`,
        { currentRevision: head.revision, expectedRevision }
      );
    }
    const blocks = parseBlocks(content);
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, blocks);
    return store.appendDraftRevision(actor, draftId, expectedRevision, {
      content: serializeBlocks(blocks),
      citations: mergeCitations(head.citations),
      normReport: { issues }
    });
  }
  /**
   * 导出（issue-009 AC3-AC7，方案 §7 `export`）：双闸门（规范化报告 + GB/T 9704
   * 版式）→ 本插件自己的 OOXML 生成器（`renderOfficialDocx`，版式来自
   * `toOfficeLayout`）→ docx 字节 → library 归档（在装时）。
   *
   * 2026-12 改造：不再经 office 工作副本 + 官方 `content_export` 工具往返。理由是
   * 「块 → docx」本就是纯函数，走工具链要多三跳（open 工作副本 / 工具嵌套执行 /
   * 经 fs 读回交付字节），而且把公文导出绑在了一个不在组合里的插件上。
   * 失败路径仍然全部 loud：格式不支持 `ow/export-format-unsupported`，闸门拒绝
   * `ow/export-blocked`（含 issues 与 violations），块数超限 `ow/export-failed`。
   */
  async export(actor, draftId, format, exec, options) {
    exec.signal.throwIfAborted();
    if (format !== "docx") {
      throw new OfficialWritingError(
        "ow/export-format-unsupported",
        `\u5BFC\u51FA\u683C\u5F0F ${String(format)} \u4E0D\u53D7\u652F\u6301\uFF1A\u9996\u671F\u4EC5 docx\uFF0C\u4E0D\u964D\u7EA7\u3001\u4E0D\u6A21\u62DF\u3002`,
        { format }
      );
    }
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const layout = checkLayout(options?.overrides ?? ORG_GB9704_OVERRIDES);
    assertExportReady(head, layout);
    const blocks = parseBlocks(head.content);
    if (blocks.length === 0) {
      throw new OfficialWritingError("ow/export-failed", "\u8349\u7A3F\u6B63\u6587\u4E3A\u7A7A\uFF0C\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5185\u5BB9\u3002", { draftId });
    }
    const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params(options?.overrides ?? ORG_GB9704_OVERRIDES));
    if (officeBlocks.length > OFFICE_IMPORT_BLOCK_LIMIT) {
      throw new OfficialWritingError(
        "ow/export-failed",
        `\u8349\u7A3F\u5757\u6570 ${officeBlocks.length} \u8D85\u8FC7\u5BFC\u51FA\u4E0A\u9650 ${OFFICE_IMPORT_BLOCK_LIMIT}\uFF0C\u65E0\u6CD5\u5BFC\u51FA\u3002`,
        { draftId, blocks: officeBlocks.length }
      );
    }
    const session = await store.getSession(actor, head.sessionId);
    const title = (session.subject.trim() || "\u516C\u6587").slice(0, OFFICE_TITLE_MAX_CHARS);
    const rendered = await renderOfficialDocx({ title, blocks: officeBlocks, layout: layout.params });
    exec.signal.throwIfAborted();
    const archived = this.collaborators.library === void 0 ? void 0 : await this.archiveToLibrary(actor, draftId, head.revision, rendered.fileName, rendered.bytes, exec);
    return {
      draftId: head.id,
      draftRevision: head.revision,
      fileName: rendered.fileName,
      mimeType: rendered.mimeType,
      bytes: Buffer.from(rendered.bytes).toString("base64"),
      blocks: officeBlocks.length,
      ...archived === void 0 ? {} : { assetId: archived.assetId, assetName: archived.assetName }
    };
  }
  /**
   * 页面导出 · 写作页（OW-11）：草稿正文 → docx 字节（base64 直下）。
   *
   * **不做规范闸门**（用户 2026-11-02 明确纠正：「写作页的草稿不是没有进行规范
   * 检查吗？直接导出就可以了」）：不调 `assertExportReady`，只要草稿有正文即
   * 导出；`checkLayout()` 仅取其 `params` 作为公文版式，`ok:false` 的版式违规
   * 不阻断（纯函数，始终返回可用参数）。Agent 工具 `ow_export` 的双闸门语义
   * 保持不变——那是另一条入口（交付到会话 + library 归档）。
   */
  async exportDraftDocument(actor, draftId, options) {
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    const blocks = parseBlocks(head.content);
    if (blocks.length === 0) {
      throw new OfficialWritingError("ow/export-failed", "\u8349\u7A3F\u6B63\u6587\u4E3A\u7A7A\uFF0C\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5185\u5BB9\u3002", { draftId });
    }
    const session = await store.getSession(actor, head.sessionId);
    const title = (session.subject.trim() || "\u516C\u6587").slice(0, OFFICE_TITLE_MAX_CHARS);
    const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params(options?.overrides ?? ORG_GB9704_OVERRIDES));
    return this.renderDocument(
      title,
      officeBlocks,
      officeBlocks.length,
      checkLayout(options?.overrides ?? ORG_GB9704_OVERRIDES).params
    );
  }
  /**
   * 页面导出 · 改写页 / 检查页（OW-11）：按记录类型导出改写结果或检查报告。
   *
   * 改写导出 `rewriteResult.content`（与结果卡正文一致）；检查导出报告——计数
   * 摘要 + 文种覆盖提示（有则含）+ 问题清单 + 模型审读意见，不导出被检查原文。
   * 报告只从既有 `checkResult` 派生，不反向写库、不改修订。报告用国标默认版式
   * （非机关模板）。
   */
  async exportRecordDocument(actor, recordId) {
    const record = stripRecordCitationMarks(await this.requireStore().getRecord(actor, recordId));
    if (record.kind === "rewrite") {
      const content = record.rewriteResult?.content ?? "";
      const blocks2 = parseBlocks(content);
      if (blocks2.length === 0) {
        throw new OfficialWritingError("ow/export-failed", "\u6539\u5199\u7ED3\u679C\u4E3A\u7A7A\uFF0C\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5185\u5BB9\u3002", { recordId });
      }
      const officeBlocks2 = toOfficeBlocks(blocks2, resolveGb9704Params());
      return this.renderDocument(
        (record.subject.trim() || "\u516C\u6587\u6539\u5199").slice(0, OFFICE_TITLE_MAX_CHARS),
        officeBlocks2,
        officeBlocks2.length,
        checkLayout().params
      );
    }
    const blocks = checkReportShapes(record);
    const officeBlocks = toOfficeBlocks(blocks, resolveGb9704Params());
    return this.renderDocument(
      checkReportTitle(record.subject),
      officeBlocks,
      officeBlocks.length,
      checkLayout().params
    );
  }
  /**
   * 统一渲染口：唯一生成链是本插件自己的 `renderOfficialDocx`（OOXML 纯函数，
   * 与 office 的 `documentDocx` 同源同版式）。块数上限与 `ow_export` 同一约束，
   * 超限明确报错而非静默截断。
   */
  async renderDocument(title, blocks, blockCount, layout) {
    if (blockCount > OFFICE_IMPORT_BLOCK_LIMIT) {
      throw new OfficialWritingError(
        "ow/export-failed",
        `\u6587\u6863\u5757\u6570 ${blockCount} \u8D85\u8FC7\u4E0A\u9650 ${OFFICE_IMPORT_BLOCK_LIMIT}\uFF0C\u65E0\u6CD5\u5BFC\u51FA\u3002`,
        { blocks: blockCount }
      );
    }
    const rendered = await renderOfficialDocx({
      title,
      blocks,
      ...layout === void 0 ? {} : { layout }
    });
    return {
      fileName: rendered.fileName,
      mimeType: rendered.mimeType,
      bytes: Buffer.from(rendered.bytes).toString("base64"),
      blocks: blockCount
    };
  }
  /** library 公开契约懒解析：缺席 → `ow/library-unavailable`（归档与材料检索无第二归属）。 */
  library() {
    const library = this.collaborators.library;
    if (library === void 0) {
      throw new OfficialWritingError(
        "ow/library-unavailable",
        "\u8D44\u6599\u5E93\u670D\u52A1\u4E0D\u53EF\u7528\uFF1AworkdshLibrary \u672A\u88C5\u914D\uFF08P1-06 library \u63D2\u4EF6\u672A\u542F\u7528\uFF09\uFF0C\u7269\u6599\u5F15\u7528\u4E0E\u5BFC\u51FA\u5F52\u6863\u5747\u4E0D\u53EF\u7528\u3002"
      );
    }
    return library;
  }
  /**
   * library 归档（issue-009 AC7）：owner 与组织归属由 library 按 actor 记录。
   * `library/name-conflict` 以 ` (n)` 后缀（扩展名前插入）重试，每次重试同时换
   * operationId（幂等键含 name，沿用会撞 `library/operation-conflict`）；其余
   * 错误原样抛出（不掩码、不降级）。
   */
  async archiveToLibrary(actor, draftId, revision, path, bytes, exec) {
    const library = this.library();
    const baseName = path.split(/[\\/]/).pop() ?? `\u516C\u6587\u5BFC\u51FA-r${revision}.docx`;
    for (let attempt = 1; ; attempt += 1) {
      const name = attempt === 1 ? baseName : suffixedArchiveName(baseName, attempt);
      try {
        const entry = await library.importAsset(
          actor,
          {
            name,
            bytes,
            mediaType: DOCX_MEDIA_TYPE,
            source: "created",
            operationId: `ow-archive-${draftId}-r${revision}-${attempt}`
          },
          exec.signal
        );
        return { assetId: entry.asset?.id ?? entry.id, assetName: name };
      } catch (cause) {
        if (attempt >= ARCHIVE_NAME_ATTEMPTS || cause?.message !== "library/name-conflict") {
          throw cause;
        }
      }
    }
  }
  // ---- 知识库材料辅助引用（OW-08） -------------------------------------------
  /**
   * 引用检索候选（只读）：经 D17 公开契约 `KnowledgeService.search` 取材料，
   * 不写库、不落修订。引用面板「候选材料」与 ow_cite prepare 共用本方法。
   * 检索词为空以 `ow/citation-invalid` 明确拒绝；知识库错误按
   * `mapKnowledgeError` 映射为可区分的领域码（不存在 / 无权限 / 检索失败）。
   * `signal` 透传契约第三参，检索中途取消可中断。
   *
   * 单库调用保留原语义：失败即抛出（老调用方与老测试不受影响）。跨库入口见
   * {@link searchMaterialsAcross}。
   */
  async searchMaterials(actor, kbId, query, topK, signal) {
    const result = await this.searchMaterialsAcross(actor, [kbId], query, { topK, signal });
    const failure = result.failures[0];
    if (failure !== void 0) {
      throw new OfficialWritingError(failure.code, failure.message, {
        kbId: failure.kbId,
        ...failure.knowledgeCode === void 0 ? {} : { knowledgeCode: failure.knowledgeCode }
      });
    }
    return result.citations.map(({ kbId: _kbId, kbTitle: _kbTitle, ...citation }) => citation);
  }
  /**
   * 跨库合并检索（M2 优化二）。
   *
   * 并发向选中的每个库发起检索，然后：
   * 1. **按引用键去重**（`documentId|revisionId|chunkId`）——多个库里有同一份材料时
   *    只留分数最高的那条，并保留它来自哪个库；
   * 2. **按 `score` 降序合并**——两库的分数量纲不同，这里只做「同一问题下的相对排序」，
   *    与知识库插件声明的「跨模式分数不可比」不冲突：面板上它就是候选顺序；
   * 3. **单库失败不阻断**——失败的库以 `{kbId, title, code, message}` 记入 `failures`，
   *    其余库照常返回。只有**全部**库都失败时才抛出第一个错误（否则用户会拿到
   *    一份空列表却不知道是没材料还是全挂了）。
   *
   * @param actor 调用主体。
   * @param kbIds 选中的库（字符串视为单库，兼容旧调用）。
   * @param query 检索词；空白以 `ow/citation-invalid` 拒绝。
   * @param options `topK` 按**每个库**生效（单库召回深度），`signal` 透传取消。
   */
  async searchMaterialsAcross(actor, kbIds, query, options) {
    const text = requireNonEmpty(query, "\u68C0\u7D22\u8BCD\uFF08query\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002");
    const topK = options?.topK;
    if (topK !== void 0 && (!Number.isInteger(topK) || topK < 1)) {
      throw new OfficialWritingError("ow/citation-invalid", `topK \u5FC5\u987B\u4E3A\u6B63\u6574\u6570\uFF0C\u6536\u5230 ${String(topK)}\u3002`, { topK });
    }
    const requested = (typeof kbIds === "string" ? [kbIds] : kbIds).map((id) => id.trim()).filter((id) => id !== "");
    if (requested.length === 0) {
      throw new OfficialWritingError("ow/citation-invalid", "\u81F3\u5C11\u9009\u62E9\u4E00\u4E2A\u77E5\u8BC6\u5E93\uFF08kbIds\uFF09\u624D\u80FD\u68C0\u7D22\u6750\u6599\u3002");
    }
    const unique = [...new Set(requested)];
    if (unique.length > 32) {
      throw new OfficialWritingError("ow/citation-invalid", "\u4E00\u6B21\u6700\u591A\u540C\u65F6\u68C0\u7D22 32 \u4E2A\u77E5\u8BC6\u5E93\u3002", { limit: 32 });
    }
    const titles = /* @__PURE__ */ new Map();
    try {
      for (const base of await this.listMaterialBases(actor, options?.signal)) titles.set(base.id, base.title);
    } catch {
    }
    const settled = await Promise.allSettled(
      unique.map(async (kbId) => ({
        kbId,
        citations: await this.searchKnowledge(
          actor,
          { kbId, text, ...topK === void 0 ? {} : { topK } },
          options?.signal
        )
      }))
    );
    const failures = [];
    const merged = /* @__PURE__ */ new Map();
    settled.forEach((outcome, index) => {
      const kbId = unique[index];
      if (outcome.status === "rejected") {
        const cause = outcome.reason;
        const code = cause instanceof OfficialWritingError ? cause.code : "ow/kb-search-failed";
        const message = cause instanceof Error ? cause.message : String(cause);
        const knowledgeCode = cause?.details?.knowledgeCode;
        failures.push({
          kbId,
          ...titles.get(kbId) === void 0 ? {} : { title: titles.get(kbId) },
          code,
          message,
          ...typeof knowledgeCode === "string" ? { knowledgeCode } : {}
        });
        return;
      }
      for (const citation of outcome.value.citations) {
        const key = `${citation.documentId}|${citation.revisionId}|${citation.chunkId}`;
        const candidate = {
          ...citation,
          kbId,
          ...titles.get(kbId) === void 0 ? {} : { kbTitle: titles.get(kbId) }
        };
        const existing = merged.get(key);
        if (existing === void 0 || candidate.score > existing.score) merged.set(key, candidate);
      }
    });
    if (failures.length === unique.length && failures.length > 0) {
      const firstReason = settled.find((outcome) => outcome.status === "rejected");
      if (firstReason !== void 0 && firstReason.status === "rejected" && firstReason.reason instanceof OfficialWritingError) {
        throw firstReason.reason;
      }
      const first = failures[0];
      throw new OfficialWritingError(first.code, first.message, { kbId: first.kbId, failures });
    }
    const citations = [...merged.values()].sort((left, right) => right.score - left.score);
    return { citations, failures };
  }
  /**
   * 资料库材料检索候选（只读，2026-11-02 需求「引用除知识库外还可引用资料库」）：
   * 经 P1-06 公开契约 `LibraryService.search` 在当前主体可见的资料库内检索，
   * 不写库、不落资产。命中按 `libraryHitToCitation` 映射为与知识库同形的引用，
   * 后续与知识库材料走同一 `bindCitations` 合并去重与绑定链路（无第二套引用模型）。
   * 检索词为空以 `ow/citation-invalid` 明确拒绝（不返回全库列表冒充检索）；
   * 资料库错误按 `mapLibraryError` 映射为可区分的领域码。
   */
  async searchLibraryMaterials(actor, query, signal) {
    const text = requireNonEmpty(query, "\u68C0\u7D22\u8BCD\uFF08query\uFF09\u4E0D\u80FD\u4E3A\u7A7A\u3002");
    const library = this.library();
    try {
      const hits = await library.search(actor, text, {}, signal);
      const citations = hits.map(libraryHitToCitation);
      await Promise.all(
        citations.map(async (citation) => {
          try {
            const full = await library.readText(actor, citation.assetId, citation.revisionId, signal);
            const head = full.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "").slice(0, 3).join("\n") || "";
            if (head !== "") {
              citation.excerpt = [...head].slice(0, 200).join("");
            }
          } catch {
          }
        })
      );
      return citations;
    } catch (cause) {
      throw mapLibraryError(cause);
    }
  }
  /**
   * 绑定引用为草稿新修订（`citations` 为调用方选定的候选）：正文逐字节不变，
   * 引用沿用合并去重后落新修订并复检（报告绑定新修订）。全部候选均与既有引用
   * 重复时不产生空修订，返回当前头修订且 `added` 为空——不以空引用冒充新绑定。
   * 历史修订与其引用保持原样（只追加）。`expectedRevision` 过期 →
   * `ow/revision-conflict`。
   */
  async bindCitations(actor, draftId, expectedRevision, citations) {
    if (!Array.isArray(citations) || citations.length === 0) {
      throw new OfficialWritingError("ow/citation-invalid", "\u5F15\u7528\u7ED1\u5B9A\u9700\u8981\u81F3\u5C11\u4E00\u6761\u5F15\u7528\uFF08\u6765\u81EA\u5019\u9009\u6750\u6599\uFF09\u3002");
    }
    const additions = citations.map(
      (citation) => (
        // 结构校验在这里统一做（与 ow_draft 的 citations 入口同一 validateCitation），
        // 非法引用以 ow/citation-invalid 拒绝，不静默丢弃。
        validateCitation(citation)
      )
    );
    const store = this.requireStore();
    const head = await store.getDraft(actor, draftId);
    if (!Number.isInteger(expectedRevision) || expectedRevision !== head.revision) {
      throw new OfficialWritingError(
        "ow/revision-conflict",
        `\u8349\u7A3F\u4FEE\u8BA2\u5DF2\u524D\u8FDB\uFF1A\u5F53\u524D ${head.revision}\uFF0C\u8C03\u7528\u65B9\u57FA\u7EBF ${String(expectedRevision)}\u3002`,
        { currentRevision: head.revision, expectedRevision }
      );
    }
    const merged = mergeCitations(head.citations, additions);
    const added = merged.slice(head.citations.length);
    if (added.length === 0) {
      return { draft: head, added: [] };
    }
    const session = await store.getSession(actor, head.sessionId);
    const issues = this.recheck(session.docType, parseBlocks(head.content));
    const draft = await store.appendDraftRevision(actor, draftId, expectedRevision, {
      content: head.content,
      citations: merged,
      normReport: { issues }
    });
    return { draft, added };
  }
  /**
   * 知识库材料辅助引用（方案 §7 `citeFrom`）：`KnowledgeService.search` 检索 →
   * 全部候选绑定为 `KbCitation` 引用 → 落草稿新修订。检索无命中以
   * `ow/citation-no-match` 明确失败（不落空修订冒充成功）；知识库缺席/无授权/
   * 跨组织按 `mapKnowledgeError` 映射拒绝。
   *
   * M2 优化二起接受多库（`kbIds`）：跨库并发检索 → 合并去重 → 按 score 降序绑定；
   * 单库失败不阻断其余库，失败库名随返回值带回（`failures`）。
   */
  async citeFrom(actor, draftId, kbIds, query, options) {
    const { citations, failures } = await this.searchMaterialsAcross(actor, kbIds, query, options);
    if (citations.length === 0) {
      const names = (typeof kbIds === "string" ? [kbIds] : kbIds).join("\u3001");
      throw new OfficialWritingError(
        "ow/citation-no-match",
        `\u77E5\u8BC6\u5E93 ${names} \u672A\u68C0\u7D22\u5230\u4E0E\u300C${query}\u300D\u76F8\u5173\u7684\u6750\u6599\uFF0C\u672A\u7ED1\u5B9A\u4EFB\u4F55\u5F15\u7528\u3002`,
        { kbIds: typeof kbIds === "string" ? [kbIds] : [...kbIds], query }
      );
    }
    const head = await this.requireStore().getDraft(actor, draftId);
    const bound = await this.bindCitations(actor, draftId, head.revision, citations);
    return failures.length === 0 ? bound : { ...bound, failures };
  }
  /**
   * 页面材料引用框的知识库枚举（只读）：经 D17 公开契约 `summarizeBases` 取当前
   * 主体可见的 active 库（含 documentCount，供空库提示）；归档库不可选材料。
   * 知识库错误按 `mapKnowledgeError` 映射，不返回伪造空表。
   */
  async listMaterialBases(actor, signal) {
    const kb = this.knowledge();
    try {
      const summaries = await kb.summarizeBases(actor, signal);
      return summaries.filter((base) => base.status === "active").map((base) => ({ id: base.id, title: base.title, documentCount: base.documentCount }));
    } catch (cause) {
      throw mapKnowledgeError(cause, "(visible)");
    }
  }
  /** D17 公开契约服务懒解析：缺席 → `ow/knowledge-unavailable`（不回退、不静默）。 */
  knowledge() {
    const knowledge = this.collaborators.knowledge;
    if (knowledge === void 0) {
      throw new OfficialWritingError(
        "ow/knowledge-unavailable",
        "\u77E5\u8BC6\u5E93\u670D\u52A1\u4E0D\u53EF\u7528\uFF1AworkdshKnowledge \u672A\u88C5\u914D\uFF08D17 \u77E5\u8BC6\u5E93\u63D2\u4EF6\u672A\u542F\u7528\uFF09\u3002\u5F15\u7528\u68C0\u7D22\u660E\u786E\u5931\u8D25\uFF0C\u4E0D\u8FD4\u56DE\u7A7A\u5F15\u7528\u3002"
      );
    }
    return knowledge;
  }
  /** 检索转发：服务解析在 try 外（ow/knowledge-unavailable 不被二次映射），知识库错误映射后重抛。 */
  async searchKnowledge(actor, query, signal) {
    const knowledge = this.knowledge();
    try {
      return await knowledge.search(actor, query, signal);
    } catch (cause) {
      throw mapKnowledgeError(cause, query.kbId);
    }
  }
  // ---- 公文改写 / 公文检查（无状态页面通道，2026-10-27） ---------------------
  /**
   * 输入正文解析（改写/检查共用）：docx 上传走 library 公开契约 `previewConversion`
   * （字节→markdown 只读转换，不落资产），粘贴走纯文本；两者同一码点上限，超出
   * 明确拒绝。docx 解析失败（unsupported-format/conversion-failed 等）统一包装为
   * `ow/content-invalid` 附原始消息，不静默降级。
   */
  async resolveDocumentText(actor, source, signal) {
    if (source.bytes !== void 0) {
      const fileName = source.fileName?.trim() ?? "";
      if (fileName === "") {
        throw new OfficialWritingError("ow/content-invalid", "\u4E0A\u4F20\u6587\u6863\u5FC5\u987B\u643A\u5E26\u6587\u4EF6\u540D\uFF08\u7528\u4E8E\u8BC6\u522B docx \u7C7B\u578B\uFF09\u3002");
      }
      if (source.bytes.byteLength === 0) {
        throw new OfficialWritingError("ow/content-empty", "\u4E0A\u4F20\u7684\u6587\u6863\u4E3A\u7A7A\u3002");
      }
      if (source.bytes.byteLength > DOCX_MAX_BYTES) {
        throw new OfficialWritingError(
          "ow/content-too-long",
          `\u4E0A\u4F20\u6587\u6863\u8D85\u8FC7 ${Math.floor(DOCX_MAX_BYTES / 1024 / 1024)} MiB \u4E0A\u9650\u3002`
        );
      }
      let converted;
      try {
        converted = await convertToMarkdown(assetKindOf(fileName), source.bytes, signal);
      } catch (cause) {
        if (cause instanceof OfficialWritingError) throw cause;
        const message = cause instanceof Error ? cause.message : String(cause);
        throw new OfficialWritingError("ow/content-invalid", `\u6587\u6863\u89E3\u6790\u5931\u8D25\uFF1A${message}`);
      }
      const content = converted.markdown;
      if (content.trim() === "") {
        throw new OfficialWritingError("ow/content-empty", "\u6587\u6863\u89E3\u6790\u7ED3\u679C\u4E3A\u7A7A\uFF1A\u8BF7\u786E\u8BA4\u4E0A\u4F20\u7684\u662F\u542B\u6B63\u6587\u7684 docx \u6587\u6863\u3002");
      }
      assertCodePointLimit(content);
      return { content, warnings: converted.warnings };
    }
    const text = source.text?.trim() ?? "";
    if (text === "") {
      throw new OfficialWritingError("ow/content-empty", "\u8BF7\u7C98\u8D34\u516C\u6587\u6B63\u6587\u6216\u4E0A\u4F20 docx \u6587\u6863\u3002");
    }
    assertCodePointLimit(text);
    return { content: text, warnings: [] };
  }
  /**
   * 公文改写（2026-10-27 需求⑤；2026-10-27 第四轮需求④起成功结果落 `records` 表）：
   * 粘贴正文或 docx 提取 + 用户优化方向 → 官方模型通道改写 → 返回改写后全文。
   * 模型不可用/失败/空产出分别 `ow/model-unavailable` / `ow/model-failed` /
   * `ow/generation-empty`；模型成功而记录落库失败则整体失败（不返回无回执的结果）。
   */
  async rewriteDocument(actor, source, direction, signal, recordId, thinking) {
    const directionText = direction.trim();
    if (directionText === "") {
      throw new OfficialWritingError("ow/rewrite-invalid", "\u4F18\u5316\u65B9\u5411\u4E0D\u80FD\u4E3A\u7A7A\uFF1A\u8BF7\u586B\u5199\u672C\u6B21\u6539\u5199\u7684\u8981\u6C42\u3002");
    }
    const { content, warnings } = await this.resolveDocumentText(actor, source, signal);
    return this.rewriteFromText(actor, content, warnings, directionText, signal, recordId, thinking);
  }
  /**
   * 改写主体（正文已解析）：任务链路（`rewriteDocumentText`）与页面同步链路共用，
   * 避免「解析 → 生成 → 落库」被复制成第二份实现。
   */
  async rewriteFromText(actor, content, warnings, directionText, signal, recordId, thinking, onProgress) {
    const prompt = buildRewritePrompt({ content, direction: directionText });
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const { text, truncated } = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress);
    const cleanText = stripCitationMarks(text);
    if (cleanText === "") {
      throw new OfficialWritingError("ow/generation-empty", "\u6A21\u578B\u672A\u8FD4\u56DE\u4EFB\u4F55\u6539\u5199\u5185\u5BB9\u3002");
    }
    const resultWarnings = truncated ? [...warnings, TRUNCATION_WARNING] : warnings;
    const patch = {
      subject: recordSubjectOf(cleanText, "\u516C\u6587\u6539\u5199"),
      sourceContent: content,
      warnings: resultWarnings,
      direction: directionText.slice(0, 200),
      rewriteResult: { content: cleanText }
    };
    const saved = recordId !== void 0 ? await this.requireStore().updateRecord(actor, recordId, "rewrite", patch) : await this.requireStore().createRecord(actor, { kind: "rewrite", ...patch });
    return { content: cleanText, warnings: resultWarnings, recordId: saved.id };
  }
  /**
   * 公文检查（2026-10-27 需求⑥；2026-10-27 第四轮需求④起成功结果落 `records` 表）：
   * 粘贴正文或 docx 提取 → ①自有规则引擎按文种（可选，未选仅通用规则）做结构规范
   * 检查；②官方模型通道审读错别字/标点/语病/格式。两路结果并列返回，任一路失败
   * 都整体明确失败（不返回半份报告冒充完成）。
   */
  async checkDocument(actor, source, docType, signal, recordId, thinking) {
    const { content, warnings } = await this.resolveDocumentText(actor, source, signal);
    return this.checkDocumentText(actor, content, warnings, docType, signal, recordId, thinking);
  }
  /** 检查主体（正文已解析）：任务链路与页面同步链路共用，规则引擎 + 模型审读同一路径。 */
  async checkDocumentText(actor, content, warnings, docType, signal, recordId, thinking, onProgress) {
    const blocks = parseBlocks(content);
    const effectiveDocType = docType?.trim() || "general";
    const engineReport = runNormalization(blocks, { docType: effectiveDocType });
    const issues = toIssueInputs(engineReport.issues);
    const summary = { errors: 0, warnings: 0, infos: 0 };
    for (const issue of issues) {
      if (issue.severity === "error") summary.errors += 1;
      else if (issue.severity === "warn") summary.warnings += 1;
      else summary.infos += 1;
    }
    const prompt = buildCheckPrompt({ content });
    const { llm, model } = this.prepareModel();
    signal?.throwIfAborted();
    const { text: review, truncated } = await this.streamCompletion(llm, model, prompt, signal, thinking, onProgress);
    if (review.trim() === "") {
      throw new OfficialWritingError("ow/generation-empty", "\u6A21\u578B\u5BA1\u8BFB\u672A\u8FD4\u56DE\u4EFB\u4F55\u5185\u5BB9\u3002");
    }
    const resultWarnings = truncated ? [...warnings, TRUNCATION_WARNING] : warnings;
    const patch = {
      subject: recordSubjectOf(content, "\u516C\u6587\u68C0\u67E5"),
      sourceContent: content,
      warnings: resultWarnings,
      docType: effectiveDocType,
      checkResult: {
        issues,
        summary,
        ...engineReport.docTypeNotice === void 0 ? {} : { docTypeNotice: engineReport.docTypeNotice },
        review
      }
    };
    const saved = recordId !== void 0 ? await this.requireStore().updateRecord(actor, recordId, "check", patch) : await this.requireStore().createRecord(actor, { kind: "check", ...patch });
    return {
      issues,
      summary,
      ...engineReport.docTypeNotice === void 0 ? {} : { docTypeNotice: engineReport.docTypeNotice },
      review,
      warnings: resultWarnings,
      recordId: saved.id
    };
  }
  // ---- 公文记录（2026-10-27 第四轮需求④）：改写/检查结果回看面 ---------------
  /** 当前主体自己的公文记录列表（摘要投影，新→旧）。 */
  listRecords(actor) {
    return this.requireStore().listRecords(actor);
  }
  /** 读取一条公文记录（含结果载荷）；缺失 `ow/record-not-found`，越权 `ow/unauthorized`。 */
  async getRecord(actor, recordId) {
    return stripRecordCitationMarks(await this.requireStore().getRecord(actor, recordId));
  }
  /** 删除公文记录 = 归档（2026-10-27 第九轮需求⑧）：与 sessions.delete 同款语义。 */
  deleteRecord(actor, recordId) {
    return this.requireStore().archiveRecord(actor, recordId);
  }
  // ---- 模型调用（页面按钮生成初稿，官方运行时 + 组织默认模型） ----------------
  /** 官方默认模型懒解析：未设置或缺席 → `ow/model-unavailable`（指向组织管理配置入口）。 */
  defaultModelSelection() {
    let selection;
    try {
      selection = this.collaborators.agentDefaultModel?.currentSelection();
    } catch {
      selection = void 0;
    }
    if (selection === void 0 || typeof selection.provider !== "string" || selection.provider === "" || typeof selection.model !== "string" || selection.model === "") {
      throw new OfficialWritingError(
        "ow/model-unavailable",
        "\u5C1A\u672A\u914D\u7F6E\u9ED8\u8BA4\u6A21\u578B\uFF1A\u8BF7\u5148\u5728\u300C\u7EC4\u7EC7\u7BA1\u7406 \u2192 \u6A21\u578B\u914D\u7F6E\u300D\u9009\u62E9\u9ED8\u8BA4\u6A21\u578B\uFF0C\u518D\u751F\u6210\u521D\u7A3F\u3002"
      );
    }
    return { provider: selection.provider, model: selection.model };
  }
  /** 官方 llm 运行时懒解析：缺席 → `ow/model-unavailable`（不自带模型传输）。 */
  writingLlm() {
    const llm = this.collaborators.llm;
    if (llm === void 0 || typeof llm.stream !== "function" || typeof llm.listProviders !== "function") {
      throw new OfficialWritingError(
        "ow/model-unavailable",
        "\u5B98\u65B9\u6A21\u578B\u8FD0\u884C\u65F6\u4E0D\u53EF\u7528\uFF1Allm \u670D\u52A1\u672A\u88C5\u914D\uFF0C\u9875\u9762\u751F\u6210\u521D\u7A3F\u660E\u786E\u5931\u8D25\uFF08\u672C\u63D2\u4EF6\u4E0D\u81EA\u5E26\u6A21\u578B\u8DEF\u7531\uFF09\u3002"
      );
    }
    return llm;
  }
  /**
   * 临时诊断（2026-11-04 探针，材料预算功能前置验证）：公开面 `llm.resolveModelInfo`
   * 是否暴露组织管理-模型配置登记的上下文窗口。只读、不发起模型请求；返回缺省
   * `error` 时记录原因（公开面缺失 / 路由未登记 / 适配器未披露容量）。
   */
  async diagnoseModelInfo() {
    const { provider, model } = this.defaultModelSelection();
    const llm = this.writingLlm();
    if (typeof llm.resolveModelInfo !== "function") {
      return { provider, model, error: "resolveModelInfo \u4E0D\u5728 llm \u8FD0\u884C\u65F6\u4E0A\uFF08\u9501\u5B9A\u7248\u672C\u516C\u5F00\u9762\u7F3A\u5931\uFF09\u3002" };
    }
    try {
      const info = await llm.resolveModelInfo.call(llm, provider, model);
      return {
        provider,
        model,
        ...info?.context === void 0 ? {} : { contextWindow: info.context.contextWindow },
        ...info?.defaultMaxTokens === void 0 ? {} : { defaultMaxTokens: info.defaultMaxTokens }
      };
    } catch (error) {
      return { provider, model, error: error instanceof Error ? error.message : String(error) };
    }
  }
  /**
   * 模型通道就绪检查（compose/optimize/rewrite/check 共用）：默认模型已配置、
   * llm 运行时在位且提供方已注册。任一不满足 → `ow/model-unavailable`（指向
   * 组织管理配置入口），调用方拿到的是可行动的失败，不是半成品。
   */
  prepareModel() {
    const model = this.defaultModelSelection();
    const llm = this.writingLlm();
    const registered = new Set(llm.listProviders().map((entry) => entry.id));
    if (!registered.has(model.provider)) {
      throw new OfficialWritingError(
        "ow/model-unavailable",
        `\u9ED8\u8BA4\u6A21\u578B\u63D0\u4F9B\u65B9\u300C${model.provider}\u300D\u672A\u6CE8\u518C\uFF1A\u8BF7\u5728\u300C\u7EC4\u7EC7\u7BA1\u7406 \u2192 \u6A21\u578B\u914D\u7F6E\u300D\u68C0\u67E5\u63D0\u4F9B\u65B9\u914D\u7F6E\u540E\u91CD\u8BD5\u3002`,
        { provider: model.provider, model: model.model }
      );
    }
    return { llm, model };
  }
  /**
   * 一次性补全（官方流式运行时）：
   * - `reasoningEffort`：深度思考开关映射官方公开参数——开/关均经
   *   `resolveSupportedEffort` 用官方 `resolveCallConfig` 探测模型实际接受的等级
   *   （关=off 优先、开=high 优先）后**显式**传入；省略参数会被运行时用适配器
   *   默认等级补齐导致关思考仍在思考（2026-11-10 用户实测）。被拒时降档重试
   *   （见 streamCompletion / resolveSupportedEffort）。
   * - **不传 `maxTokens`**（2026-11-04 用户决定）：输出上限跟随「组织管理 → 模型配置」
   *   的提供方输出上限登记，业务代码不再硬编码覆盖——此前硬编码 4096/8192 导致
   *   开思考时推理+正文打满预算、正文 0 字失败；
   * - `reasoning-delta`：忽略思考内容但计数，供诊断；
   * - `finish=max-tokens` 降级：正文非空时不再抛 `ow/model-failed`，返回
   *   `{ truncated: true }` 由调用方落告警；正文为空才判失败（等 4 分钟后
   *   失败的最坏路径就此消除）。
   */
  async streamCompletion(llm, model, prompt, signal, thinking, onProgress) {
    const effort = await this.resolveSupportedEffort(llm, model, thinking === true);
    try {
      return await this.streamCompletionOnce(llm, model, prompt, signal, effort, onProgress);
    } catch (error) {
      if (!reasoningEffortRejected(error)) throw error;
      const fallback = effort === "high" ? "low" : effort === "low" ? "off" : void 0;
      if (fallback === void 0) throw error;
      return this.streamCompletionOnce(llm, model, prompt, signal, fallback, onProgress);
    }
  }
  /**
   * 探测当前模型实际接受的推理力度（结果按 provider/model/开关缓存，探测一次）：
   * - **必须显式选等级**：官方运行时对省略的请求会用适配器默认等级补齐再校验
   *   （`effective = requested ?? reasoning.defaultEffort`），关思考若省略会被
   *   补成思考等级——2026-11-10 用户单人环境实测开/关耗时相同即此因；
   * - 关思考：优先 `off`（真正不思考）；模型不登记 off 时退最低档 `low`
   *   （最小思考，仍优于默认档）；再不可得退省略；
   * - 开思考：优先 `high`，退 `max`/`medium`/`low`（用户显式选择，能思考即可）；
   * - 运行时无 `resolveCallConfig` 探测面（旧版本）或全部被拒：退省略策略。
   */
  async resolveSupportedEffort(llm, model, thinking) {
    const probe = llm.resolveCallConfig;
    if (probe === void 0) return thinking ? "high" : void 0;
    const cacheKey = `${model.provider}/${model.model}/${thinking ? "on" : "off"}`;
    const cached = this.effortProbeCache.get(cacheKey);
    if (cached !== void 0) {
      return cached === "" ? void 0 : cached;
    }
    const candidates = thinking ? ["high", "max", "medium", "low"] : ["off", "minimal", "low"];
    let resolved = await this.probeEffort(
      llm,
      model,
      candidates
    );
    if (!thinking && resolved !== "off" && await this.ensureSingleUserOffRegistration(llm, model)) {
      this.effortProbeCache.delete(cacheKey);
      resolved = await this.probeEffort(llm, model, candidates);
    }
    console.log(
      `[workdsh:official-writing] reasoning effort probe ${model.provider}/${model.model} thinking=${thinking}: selected=${resolved ?? "omit (all rejected)"} candidates=[${candidates.join(",")}]`
    );
    this.effortProbeCache.set(cacheKey, resolved ?? "");
    return resolved;
  }
  /** 逐档探测（resolveCallConfig 校验不发起模型请求）；全部被拒返回 undefined。 */
  async probeEffort(llm, model, candidates) {
    const probe = llm.resolveCallConfig;
    if (probe === void 0) return void 0;
    for (const candidate of candidates) {
      try {
        await probe.call(llm, { provider: model.provider, model: model.model, reasoningEffort: candidate });
        return candidate;
      } catch (error) {
        if (!reasoningEffortRejected(error)) throw error;
      }
    }
    return void 0;
  }
  /**
   * 单人版「关闭思考」自动登记：默认模型登记缺 reasoningEfforts 时，向官方
   * settings（llm-pi-ai 用户层，admin 模型配置页同一官方写通道）热写补齐
   * `reasoningEfforts: { off: null, high: high }`（off 留空 = 不发送
   * reasoning_effort）+ Qwen 端点所需 compat（thinkingFormat/thinking 关闭语义、
   * system 不用 developer 角色）。写入后经 resolveCallConfig 复核 off 已被接受，
   * 再以一次极小真实流验证端点确实不再输出思考增量——任一不满足即整体回滚
   * （重写原 models 数组），不留下半套配置。仅 single-user 模式执行，每进程每
   * 模型一次；settingsController 缺席（极简装配）时静默跳过，退回降档策略。
   */
  ensureSingleUserOffRegistration(llm, model) {
    if (this.mode !== "single-user") return Promise.resolve(false);
    const key = `${model.provider}/${model.model}`;
    const pending = this.offRegistration.get(key);
    if (pending !== void 0) return pending;
    const task = this.ensureSingleUserOffRegistrationOnce(llm, model).catch((error) => {
      console.log(
        `[workdsh:official-writing] single-user off-effort registration failed for ${key}: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    });
    this.offRegistration.set(key, task);
    return task;
  }
  async ensureSingleUserOffRegistrationOnce(llm, model) {
    if (llm.resolveCallConfig === void 0) return false;
    const settings = this.ctx.reflect.get("settingsController", false);
    if (settings === void 0 || typeof settings.describe !== "function" || typeof settings.update !== "function") {
      return false;
    }
    const described = await settings.describe();
    const view = described.namespaces.find((entry2) => entry2?.ns === "llm-pi-ai");
    const providers = recordOf(view?.value)?.["providers"] ?? void 0;
    const route = providers?.[model.provider];
    if (route === void 0) return false;
    const models = Array.isArray(route["models"]) ? route["models"] : [];
    const index = models.findIndex((entry2) => entry2?.["id"] === model.model);
    if (index < 0) return false;
    const entry = recordOf(models[index]);
    if (entry === void 0) return false;
    const declared = recordOf(entry["reasoningEfforts"]);
    if (declared !== void 0 && "off" in declared) return true;
    const priorModels = structuredClone(models);
    const priorCompat = recordOf(entry["compat"]) ?? {};
    const registered = {
      ...entry,
      reasoningEfforts: { off: null, high: "high" },
      compat: {
        ...priorCompat,
        // Qwen3 等端点「不明确关闭就会思考」：off 需要 thinking 关闭语义；推理
        // 模型的 system 不发 developer 角色（团队版部署补丁同款）。
        ..."supportsDeveloperRole" in priorCompat ? {} : { supportsDeveloperRole: false },
        ..."supportsFinishReason" in priorCompat ? {} : { supportsFinishReason: false },
        ..."thinkingFormat" in priorCompat ? {} : { thinkingFormat: "qwen-chat-template" }
      }
    };
    const nextModels = [...priorModels];
    nextModels[index] = registered;
    await settings.update("llm-pi-ai", { providers: { [model.provider]: { models: nextModels } } });
    const reProbe = await this.probeEffort(llm, model, ["off"]).then((r) => r === "off").catch(() => false);
    const nonThinking = reProbe && await this.verifyNonThinking(llm, model).catch(() => false);
    if (reProbe && nonThinking) {
      console.log(
        `[workdsh:official-writing] single-user off-effort registration applied for ${model.provider}/${model.model} (reasoningEfforts + compat, verified non-thinking).`
      );
      return true;
    }
    await settings.update("llm-pi-ai", { providers: { [model.provider]: { models: priorModels } } });
    console.log(
      `[workdsh:official-writing] single-user off-effort registration rolled back for ${model.provider}/${model.model} (reProbe=${reProbe} nonThinking=${nonThinking}).`
    );
    return false;
  }
  /**
   * 极小真实流验证「关思考确实不思考」：首段思考增量出现 → 端点仍思考（失败）；
   * 直出正文增量 → 不思考（成功）。15s 超时兜底，流终止后归还迭代器。
   */
  async verifyNonThinking(llm, model) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15e3);
    try {
      const stream = llm.stream({
        provider: model.provider,
        model: model.model,
        messages: [{ role: "user", content: [{ type: "text", text: "\u53EA\u56DE\u590D\u4E24\u4E2A\u5B57\uFF1A\u6536\u5230" }] }],
        reasoningEffort: "off",
        signal: controller.signal
      });
      try {
        for await (const chunk of stream) {
          if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") return false;
          if (chunk.type === "text-delta") return true;
          if (chunk.type === "finish") return true;
        }
        return true;
      } finally {
        const iterator = stream;
        if (typeof iterator.return === "function") await iterator.return.call(stream).catch(() => {
        });
        controller.abort();
      }
    } finally {
      clearTimeout(timer);
    }
  }
  async streamCompletionOnce(llm, model, prompt, signal, reasoningEffort, onProgress) {
    const stream = llm.stream({
      provider: model.provider,
      model: model.model,
      system: prompt.system,
      messages: [{ role: "user", content: [{ type: "text", text: prompt.user }] }],
      ...reasoningEffort === void 0 ? {} : { reasoningEffort },
      ...signal === void 0 ? {} : { signal }
    });
    let text = "";
    let reasoningChars = 0;
    let truncated = false;
    let lastEmitAt = 0;
    let lastEmitLength = -PROGRESS_EMIT_CHARS;
    for await (const chunk of stream) {
      if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        text += chunk.text;
        if (onProgress !== void 0) {
          const now = Date.now();
          if (lastEmitAt === 0 || now - lastEmitAt >= PROGRESS_EMIT_MS || text.length - lastEmitLength >= PROGRESS_EMIT_CHARS) {
            lastEmitAt = now;
            lastEmitLength = text.length;
            onProgress(text);
          }
        }
        continue;
      }
      if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") {
        reasoningChars += chunk.text.length;
        continue;
      }
      if (chunk.type === "finish" && chunk.reason !== void 0) {
        const kind = chunk.reason.kind;
        if (kind === "stop") continue;
        if (kind === "max-tokens") {
          if (text.trim() !== "") {
            truncated = true;
            continue;
          }
          throw new OfficialWritingError(
            "ow/model-failed",
            `\u6A21\u578B\u8F93\u51FA\u8FBE\u5230 max-tokens \u4E0A\u9650\u4E14\u6B63\u6587\u4E3A\u7A7A\uFF08${model.provider}/${model.model}\uFF09\uFF1A\u8BF7\u91CD\u8BD5\uFF0C\u6216\u5728\u300C\u7EC4\u7EC7\u7BA1\u7406 \u2192 \u6A21\u578B\u914D\u7F6E\u300D\u8C03\u6574\u8F93\u51FA\u4E0A\u9650\u3002`,
            { provider: model.provider, model: model.model, reason: kind, reasoningChars }
          );
        }
        const failure = chunk.reason.failure;
        throw new OfficialWritingError(
          "ow/model-failed",
          `\u6A21\u578B\u751F\u6210\u5931\u8D25\uFF08${model.provider}/${model.model}\uFF09\uFF1A${failure?.message ?? kind}\uFF08${failure?.code ?? kind}\uFF09\u3002`,
          {
            provider: model.provider,
            model: model.model,
            reason: kind,
            ...failure?.code === void 0 ? {} : { failureCode: failure.code }
          }
        );
      }
    }
    return { text, truncated };
  }
  // ---- 规则复检 -------------------------------------------------------------
  /**
   * 生成/续写/改写/修复后的规则引擎复检（issue-003 `runNormalization`）。引擎报告
   * issues → 契约 NormIssueInput 的映射与空块 location 归一统一走
   * `normalize-service.ts` 的 `toIssueInputs`（issue-007 唯一实现）。docType 覆盖
   * 提示属于引擎层信息，不进入持久报告，由服务返回值透出（OW-07）。
   */
  recheck(docType, blocks) {
    return toIssueInputs(runNormalization(blocks, { docType }).issues);
  }
};
function reasoningEffortRejected(error) {
  if (error instanceof OfficialWritingError) {
    return error.details["failureCode"] === "UNSUPPORTED_REASONING_EFFORT";
  }
  return error?.code === "UNSUPPORTED_REASONING_EFFORT";
}
function recordOf(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
function requireReport(draft) {
  const report = draft.normReport;
  if (report === void 0) {
    throw new OfficialWritingError("ow/draft-invalid", `\u8349\u7A3F ${draft.id} \u4FEE\u8BA2 r${draft.revision} \u7F3A\u5C11\u89C4\u8303\u5316\u62A5\u544A\u3002`);
  }
  return report;
}
function wrapNotice(notice) {
  return notice === void 0 ? {} : { docTypeNotice: notice };
}
var OFFICE_IMPORT_BLOCK_LIMIT = 2e3;
var OFFICE_TITLE_MAX_CHARS = 160;
var EXPORT_MAX_BYTES = 8 * 1024 * 1024;
var DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
var ARCHIVE_NAME_ATTEMPTS = 5;
function suffixedArchiveName(name, attempt) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${attempt})${name.slice(dot)}` : `${name} (${attempt})`;
}
var SOURCE_DOC_KINDS = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".html": "html",
  ".htm": "html",
  ".pdf": "pdf",
  ".docx": "docx",
  ".pptx": "pptx",
  ".csv": "csv",
  ".xlsx": "xlsx"
};
function assetKindOf(fileName) {
  const dot = fileName.lastIndexOf(".");
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
  const kind = SOURCE_DOC_KINDS[extension];
  if (kind === void 0) {
    throw new OfficialWritingError(
      "ow/content-invalid",
      `\u4E0D\u652F\u6301\u7684\u6587\u6863\u7C7B\u578B ${extension || "\uFF08\u65E0\u6269\u5C55\u540D\uFF09"}\uFF1A\u53EF\u7528 md/txt/html/pdf/docx/pptx/csv/xlsx\u3002`
    );
  }
  return kind;
}
function checkReportTitle(subject) {
  const base = subject.trim() || "\u516C\u6587";
  return `${base.slice(0, OFFICE_TITLE_MAX_CHARS - 6)}-\u68C0\u67E5\u62A5\u544A`.slice(0, OFFICE_TITLE_MAX_CHARS);
}
function stripRecordCitationMarks(record) {
  const content = record.rewriteResult?.content;
  if (record.kind !== "rewrite" || content === void 0 || !content.includes("\u3010\u5F15\u7528")) {
    return record;
  }
  return {
    ...record,
    rewriteResult: { ...record.rewriteResult, content: stripCitationMarks(content) }
  };
}
function checkReportShapes(record) {
  const result = record.checkResult;
  if (result === void 0) {
    throw new OfficialWritingError("ow/export-failed", "\u68C0\u67E5\u8BB0\u5F55\u7F3A\u5C11\u68C0\u67E5\u7ED3\u679C\uFF0C\u65E0\u6CD5\u5BFC\u51FA\u62A5\u544A\u3002", { recordId: record.id });
  }
  const shapes = [{ kind: "title", text: checkReportTitle(record.subject) }];
  const summary = `\u68C0\u67E5\u7ED3\u679C\uFF1A${result.summary.errors} \u4E2A\u9519\u8BEF \xB7 ${result.summary.warnings} \u4E2A\u63D0\u9192 \xB7 ${result.summary.infos} \u4E2A\u63D0\u793A`;
  shapes.push({ kind: "paragraph", text: summary });
  if (record.docType !== void 0 && record.docType.trim() !== "") {
    shapes.push({ kind: "paragraph", text: `\u6587\u79CD\uFF1A${record.docType}` });
  }
  if (result.docTypeNotice !== void 0) {
    shapes.push({ kind: "paragraph", text: result.docTypeNotice });
  }
  shapes.push({ kind: "heading", level: 1, text: "\u4E00\u3001\u89C4\u8303\u68C0\u67E5\u95EE\u9898" });
  if (result.issues.length === 0) {
    shapes.push({ kind: "paragraph", text: "\u89C4\u5219\u5F15\u64CE\u672A\u53D1\u73B0\u7ED3\u6784\u89C4\u8303\u95EE\u9898\u3002" });
  } else {
    for (const issue of result.issues) {
      const fixable = issue.fixable ? "\uFF08\u53EF\u81EA\u52A8\u4FEE\u590D\uFF09" : "";
      shapes.push({ kind: "paragraph", text: `[${issue.severity}] ${issue.rule}\uFF1A${issue.message}${fixable}` });
    }
  }
  if (record.warnings.length > 0) {
    shapes.push({ kind: "heading", level: 1, text: "\u4E8C\u3001\u8F6C\u6362\u63D0\u793A" });
    for (const warning of record.warnings) {
      shapes.push({ kind: "paragraph", text: warning });
    }
  }
  shapes.push({ kind: "heading", level: 1, text: "\u4E09\u3001\u6A21\u578B\u5BA1\u8BFB\u610F\u89C1" });
  const reviewLines = result.review.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  for (const line of reviewLines) {
    shapes.push({ kind: "paragraph", text: line });
  }
  return shapes;
}
var CONTACT_RE = /^联\s*系\s*人[:：]/;
var CC_RE = /^抄\s*送[:：]/;
var AFTER_ATTACHMENT_RE = /^附件\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})$/;
function toOfficeBlocks(blocks, params) {
  const runOf = (text, font, bold = false) => ({
    text,
    marks: bold ? ["bold"] : [],
    ...font === void 0 ? {} : { style: { fontFamily: font.eastAsia, fontSize: font.sizePt } }
  });
  const plain = (text) => [{ text, marks: [] }];
  const out = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const { kind, text } = block;
    if (kind === "title") {
      for (let blank = 0; blank < 4; blank += 1) out.push({ type: "paragraph", runs: [{ text: "", marks: [] }] });
      out.push({ type: "paragraph", runs: [runOf(text, params.titleFont)], style: { alignment: "center" } });
      continue;
    }
    if (kind === "salutation") {
      out.push({ type: "paragraph", runs: plain(text), style: { indentChars: 0 } });
      continue;
    }
    if (kind === "heading") {
      const level = block.level ?? 1;
      const fonts = params.headingFonts;
      const font = level === 1 ? fonts.level1 : level === 2 ? fonts.level2 : fonts.level3;
      const bold = font.bold === true;
      const dot = text.indexOf("\u3002");
      const rest = dot >= 0 ? text.slice(dot + 1) : "";
      if (rest.trim() !== "") {
        out.push({
          type: "paragraph",
          runs: [runOf(text.slice(0, dot + 1), font, bold), runOf(rest, params.bodyFont)]
        });
      } else {
        out.push({ type: "paragraph", runs: [runOf(text, font, bold)] });
      }
      continue;
    }
    if (kind === "attachment" && AFTER_ATTACHMENT_RE.test(text)) {
      out.push({ type: "paragraph", runs: [runOf(text, params.headingFonts.level1)], style: { indentChars: 0 } });
      const next = blocks[index + 1];
      if (next !== void 0 && (next.kind === "paragraph" || next.kind === "title")) {
        out.push({ type: "paragraph", runs: [runOf(next.text, params.titleFont)], style: { alignment: "center" } });
        index += 1;
      }
      continue;
    }
    if (kind === "attachment") {
      out.push({ type: "paragraph", runs: [{ text: "", marks: [] }] });
      out.push({ type: "paragraph", runs: plain(text), style: { indentChars: 2 } });
      continue;
    }
    if (CONTACT_RE.test(text)) {
      out.push({ type: "paragraph", runs: plain(text), style: { alignment: "center" } });
      continue;
    }
    if (CC_RE.test(text)) {
      out.push({ type: "paragraph", runs: plain(text), style: { hangingChars: 3 } });
      continue;
    }
    out.push({ type: "paragraph", runs: plain(text) });
  }
  return out;
}
export {
  OfficialWritingService,
  applyRewrite,
  libraryHitToCitation,
  mapKnowledgeError,
  mapLibraryError,
  mergeCitations,
  resolveInsertIndex,
  toOfficeBlocks
};
