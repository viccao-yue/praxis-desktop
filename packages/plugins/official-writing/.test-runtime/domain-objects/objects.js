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
var SUBJECT_DETAIL_MAX_LENGTH = 2e3;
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
export {
  OFFICIAL_DOC_TYPES,
  OFFICIAL_DOC_TYPE_KEYS,
  OfficialWritingError,
  SUBJECT_DETAIL_MAX_LENGTH,
  SUBJECT_MAX_LENGTH,
  createCitationBinding,
  createDraft,
  createNormReport,
  createOutline,
  createWritingRecord,
  getDocTypeSpec,
  resolveDocType,
  stripCitationMarks,
  validateCitation,
  validateDraftContent,
  validateOutlineSections,
  validateSubject
};
