import test from 'node:test';
import assert from 'node:assert/strict';
// 共享转换包冒烟测试：断言与 library 既有转换用例同源，保证「同一实现」承诺
// （library 的 src/services/converters.ts 只是本包的 re-export）。
import { convertToMarkdown } from '../dist/index.js';

test('convertToMarkdown passes markdown through and rejects unknown kinds', async () => {
  const md = await convertToMarkdown('markdown', new TextEncoder().encode('# 标题\n\n唯一词 SmokeEcho'));
  assert.equal(md.markdown, '# 标题\n\n唯一词 SmokeEcho');
  // 运行时未知 kind 落到 pdf 分支，产出 library/invalid-pdf（kind 参数在 TS 层受 LibraryAssetKind 约束）。
  await assert.rejects(convertToMarkdown('xyz', new Uint8Array([1])), /library\/invalid-pdf/);
});

test('convertToMarkdown converts docx/pptx/html via the shared implementation', async () => {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file('word/document.xml', '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>唯一词 SmokeDocx</w:t></w:r></w:p></w:body></w:document>');
  const docx = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
  const docxResult = await convertToMarkdown('docx', docx);
  assert.match(docxResult.markdown, /唯一词 SmokeDocx/);

  const zip2 = new JSZip();
  zip2.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>页标题</a:t><a:t>唯一词 SmokePptx</a:t></p:sld>');
  const pptx = new Uint8Array(await zip2.generateAsync({ type: 'uint8array' }));
  const pptxResult = await convertToMarkdown('pptx', pptx);
  assert.match(pptxResult.markdown, /唯一词 SmokePptx/);

  const html = await convertToMarkdown('html', new TextEncoder().encode('<!doctype html><html><body><main><h1>冒烟</h1><p>唯一词 SmokeHtml</p></main></body></html>'));
  assert.match(html.markdown, /唯一词 SmokeHtml/);
  assert.equal((await convertToMarkdown('text', new TextEncoder().encode('唯一词 SmokeTxt'))).markdown, '唯一词 SmokeTxt');
});
