# Third-party notices

`dist/index.js` is a single self-contained bundle. It inlines these third-party packages:

| Package | Version | License | Use |
| --- | --- | --- | --- |
| `pdfjs-dist` | 5.4.624 | Apache-2.0 | PDF text extraction |
| `jszip` | 3.10.1 | MIT (dual MIT / GPL-3.0, used under MIT) | DOCX / PPTX / XLSX unpacking |
| `exceljs` (via `workdsh-asset-core`) | see `workdsh-asset-core` | MIT | CSV / XLSX text extraction & lossless grid derivation |
| `zod` | 4.6.6 | MIT | Record validation |
| `@deepseek-ai/schemastery` | 3.19.0 | MIT | Settings schema |

Official Harness and Cordis packages are peer dependencies of the installation and are not
redistributed here. No model assets or weights are shipped; embedding and rerank services
are reached over HTTP and licensed by the operator.
