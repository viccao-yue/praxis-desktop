import * as React from 'react';
import type { DocBlock, DocTemplate, FontSpec, OfficialDoc } from '../types.js';
import { resolveTemplate } from '../templates/index.js';

/**
 * 同源轻量 HTML + CSS 真·多页 A4 纸面预览器。
 *
 * 直接消费 `DocTemplate`（与 `export/docx.ts` 共享同一模板定义），按 A4 比例拆分为多张独立白纸：
 * - 纸面在亮/暗色模式下均锁定纯白纸黑字，不渲染任何虚假虚线或占位提示；
 * - 遇到文后附件（`appendix_label` / 独立 `appendix_title`）真正另起一张独立 A4 白纸；
 * - 每页底部按真实奇偶页渲染外侧页码（单页居右空一字、双页居左空一字）。
 */

function fontFamilyCss(font: FontSpec): string {
  const fallbacks: string[] = [font.eastAsia];
  if (font.eastAsia.includes('仿宋')) fallbacks.push('仿宋', 'FangSong', 'STFangsong', 'serif');
  else if (font.eastAsia.includes('小标宋')) fallbacks.push('FZXiaoBiaoSong-B05S', '宋体', 'SimSun', 'serif');
  else if (font.eastAsia.includes('楷体')) fallbacks.push('楷体', 'KaiTi', 'STKaiti', 'serif');
  else if (font.eastAsia.includes('黑体')) fallbacks.push('SimHei', 'Heiti SC', 'sans-serif');
  else fallbacks.push('SimSun', 'serif');
  return [font.latin, ...fallbacks].map((name) => (name.includes(' ') ? `"${name}"` : name)).join(', ');
}

function renderInlineBoldNodes(text: string): React.ReactNode {
  const regex = /\*\*([^*]+)\*\*/g;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > cursor) {
      nodes.push(text.slice(cursor, match.index));
    }
    nodes.push(<strong key={key++}>{match[1]}</strong>);
    cursor = regex.lastIndex;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes.length > 0 ? nodes : text;
}

const HEADER_KINDS = new Set<DocBlock['kind']>(['security_level', 'header_org', 'doc_number', 'signer']);

/** 按真实分页规则（文后附件另起一页）将正文块拆分为多页。 */
function splitBlocksIntoPages(blocks: readonly DocBlock[]): DocBlock[][] {
  const pages: DocBlock[][] = [[]];
  let prevKind: DocBlock['kind'] | undefined;

  for (const block of blocks) {
    if (HEADER_KINDS.has(block.kind)) continue;
    const startsNewPage =
      block.kind === 'appendix_label' || (block.kind === 'appendix_title' && prevKind !== 'appendix_label');
    if (startsNewPage && pages[pages.length - 1]!.length > 0) {
      pages.push([]);
    }
    pages[pages.length - 1]!.push(block);
    prevKind = block.kind;
  }

  return pages;
}

export const paperPreviewCss = `
.wd-ow-paper-wrap{display:block;box-sizing:border-box;background:var(--ow-paper-backdrop,#e5e7eb);padding:18px 16px;overflow:auto}
.wd-ow-paper-wrap[data-compact="true"]{padding:12px;max-height:380px}
.wd-ow-paper-stack{display:flex;flex-direction:column;align-items:center;gap:20px;width:100%}
.wd-ow-paper{background:#ffffff !important;color:#000000 !important;color-scheme:light;box-shadow:0 4px 18px rgba(0,0,0,0.22);border-radius:2px;box-sizing:border-box;width:100%;max-width:794px;height:auto;display:flex;flex-direction:column;text-align:justify}
.wd-ow-paper-content{flex:1 1 auto}
.wd-ow-paper h1,.wd-ow-paper p,.wd-ow-paper td,.wd-ow-paper th,.wd-ow-paper strong{color:inherit}
.wd-ow-header-space{display:block;pointer-events:none}
.wd-ow-red-divider{border-bottom:2px solid #cc0000;margin-top:8px;margin-bottom:20px}
.wd-ow-docnum-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.wd-ow-table{width:100%;border-collapse:collapse;margin:10px 0}
.wd-ow-table th,.wd-ow-table td{border:1px solid #000000;padding:6px 8px;text-align:center;vertical-align:middle}
.wd-ow-footer-preview{margin-top:24px;display:flex;color:#000000}
`;

export function OfficialDocPaper({
  doc,
  template: templateProp,
  compact = false,
}: {
  readonly doc: OfficialDoc;
  readonly template?: DocTemplate;
  readonly compact?: boolean;
}): React.ReactElement {
  const template = templateProp ?? resolveTemplate(doc.templateId);
  // A4 210mm × 297mm ≈ 794px × 1123px (96dpi)，1mm ≈ 3.78px
  const scale = compact ? 0.72 : 0.88;
  const pxPerMm = 3.78 * scale;
  const ptToPx = (pt: number) => `${(pt * 1.333 * scale).toFixed(1)}px`;

  const padTop = Math.round(template.marginMm.top * pxPerMm);
  const padRight = Math.round(template.marginMm.right * pxPerMm);
  const padBottom = Math.round(template.marginMm.bottom * pxPerMm);
  const padLeft = Math.round(template.marginMm.left * pxPerMm);
  const pageMinHeight = compact ? 360 : Math.round(template.paper.heightMm * pxPerMm);
  const lineHeight = ptToPx(template.lineSpacingPt);

  const fontStyle = (font: FontSpec): React.CSSProperties => ({
    fontFamily: fontFamilyCss(font),
    fontSize: ptToPx(font.sizePt),
    fontWeight: font.bold ? 700 : 400,
    lineHeight,
    margin: 0,
  });

  const headingFont = (level?: 1 | 2 | 3 | 4): FontSpec => {
    if (level === 1) return template.fonts.heading1;
    if (level === 2) return template.fonts.heading2;
    if (level === 4) return template.fonts.heading4;
    return template.fonts.heading3;
  };

  const titleLines = doc.title.split(/\\r\\n|\\n|\r?\n/).map((s) => s.trim()).filter(Boolean);
  const headerSpec = template.electronicHeader;
  const securityBlocks = headerSpec ? doc.blocks.filter((b) => b.kind === 'security_level' && b.text.trim()) : [];
  const orgBlock = headerSpec ? doc.blocks.find((b) => b.kind === 'header_org' && b.text.trim()) : undefined;
  const docNumBlock = headerSpec ? doc.blocks.find((b) => b.kind === 'doc_number' && b.text.trim()) : undefined;
  const signerBlock = headerSpec ? doc.blocks.find((b) => b.kind === 'signer' && b.text.trim()) : undefined;
  const hasElectronicHeaderContent = Boolean(
    headerSpec && (securityBlocks.length > 0 || orgBlock || docNumBlock || signerBlock),
  );

  const pages = splitBlocksIntoPages(doc.blocks);

  const renderBlock = (block: DocBlock, prev: DocBlock['kind'] | undefined): React.ReactNode => {
    switch (block.kind) {
      case 'salutation':
        return (
          <p key={block.id} style={{ ...fontStyle(template.fonts.body), textAlign: 'left' }}>
            {block.text}
          </p>
        );

      case 'heading':
        return (
          <p
            key={block.id}
            style={{
              ...fontStyle(headingFont(block.level)),
              textIndent: `${template.firstLineIndentChars}em`,
            }}
          >
            {block.text}
          </p>
        );

      case 'paragraph':
        return (
          <p
            key={block.id}
            style={{
              ...fontStyle(template.fonts.body),
              textIndent: `${template.firstLineIndentChars}em`,
            }}
          >
            {renderInlineBoldNodes(block.text)}
          </p>
        );

      case 'attachment_note':
        return (
          <p
            key={block.id}
            style={{
              ...fontStyle(template.fonts.body),
              textAlign: 'left',
              marginTop: prev !== 'attachment_note' ? lineHeight : 0,
              paddingLeft: `${template.attachmentNote.indentChars}em`,
            }}
          >
            {block.text}
          </p>
        );

      case 'signature': {
        const lines = block.text.split(/\\r\\n|\\n|\r?\n/).map((s) => s.trim()).filter(Boolean);
        return (
          <div key={block.id} style={{ marginTop: prev !== 'signature' ? `calc(${lineHeight} * 1.5)` : 0 }}>
            {lines.map((line, idx) => (
              <p
                key={idx}
                style={{
                  ...fontStyle(template.fonts.body),
                  textAlign: 'right',
                  paddingRight: `${template.signatureRightIndentChars}em`,
                }}
              >
                {line}
              </p>
            ))}
          </div>
        );
      }

      case 'date':
        return (
          <p
            key={block.id}
            style={{
              ...fontStyle(template.fonts.body),
              textAlign: 'right',
              paddingRight: `${template.signatureRightIndentChars}em`,
            }}
          >
            {block.text}
          </p>
        );

      case 'contact':
        return (
          <p
            key={block.id}
            style={{
              ...fontStyle(template.fonts.body),
              textAlign: template.contactAlignment,
            }}
          >
            {block.text}
          </p>
        );

      case 'cc':
        return (
          <p
            key={block.id}
            style={{
              ...fontStyle(template.fonts.body),
              marginTop: prev !== 'cc' ? lineHeight : 0,
              paddingLeft: `${template.ccHangingChars}em`,
              textIndent: `-${template.ccHangingChars}em`,
            }}
          >
            {block.text}
          </p>
        );

      case 'appendix_label':
        return (
          <p key={block.id} style={{ ...fontStyle(template.fonts.appendixLabel), textAlign: 'left' }}>
            {block.text}
          </p>
        );

      case 'appendix_title':
        return (
          <p key={block.id} style={{ ...fontStyle(template.fonts.appendixTitle), textAlign: 'center', marginBottom: '8px' }}>
            {block.text}
          </p>
        );

      case 'table':
        if (!block.table) return null;
        return (
          <table key={block.id} className="wd-ow-table">
            {block.table.headers.length > 0 ? (
              <thead>
                <tr>
                  {block.table.headers.map((cell, ci) => (
                    <th key={ci} style={fontStyle(template.fonts.tableHeader)}>
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {block.table.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci} style={fontStyle(template.fonts.tableCell)}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );

      default:
        return null;
    }
  };

  return (
    <div className="wd-ow-paper-wrap" data-compact={compact ? 'true' : 'false'}>
      <style>{paperPreviewCss}</style>
      <div className="wd-ow-paper-stack">
        {pages.map((pageBlocks, pageIndex) => {
          const pageNo = pageIndex + 1;
          const isOdd = pageNo % 2 === 1;
          const pageNumJustify =
            template.pageNumber.alignment === 'outside' ? (isOdd ? 'flex-end' : 'flex-start') : 'center';
          const pageNumPadding =
            template.pageNumber.alignment === 'outside'
              ? isOdd
                ? { paddingRight: '1em' }
                : { paddingLeft: '1em' }
              : {};

          let prevKind: DocBlock['kind'] | undefined;

          return (
            <article
              key={pageIndex}
              className="wd-ow-paper"
              data-page-number={pageNo}
              style={{
                padding: `${padTop}px ${padRight}px ${Math.max(12, Math.round(padBottom * 0.65))}px ${padLeft}px`,
                minHeight: `${pageMinHeight}px`,
              }}
            >
              <div className="wd-ow-paper-content">
                {pageIndex === 0 ? (
                  <>
                    {headerSpec && hasElectronicHeaderContent ? (
                      <div>
                        {securityBlocks.map((sb) => (
                          <p key={sb.id} style={{ ...fontStyle(headerSpec.securityFont), textAlign: 'left' }}>
                            {sb.text}
                          </p>
                        ))}
                        {orgBlock ? (
                          <div style={{ margin: '10px 0 12px' }}>
                            {orgBlock.text
                              .split(/\\r\\n|\\n|\r?\n/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                              .map((line, i) => (
                                <div
                                  key={i}
                                  style={{
                                    ...fontStyle(headerSpec.orgFont),
                                    lineHeight: ptToPx(Math.max(headerSpec.orgFont.sizePt + 8, 44)),
                                    color: headerSpec.orgColorHex,
                                    textAlign: 'center',
                                    letterSpacing: '0.06em',
                                  }}
                                >
                                  {line}
                                </div>
                              ))}
                          </div>
                        ) : null}
                        {docNumBlock && signerBlock ? (
                          <div className="wd-ow-docnum-row">
                            <span style={{ ...fontStyle(headerSpec.docNumberFont), paddingLeft: '1em' }}>
                              {docNumBlock.text}
                            </span>
                            <span style={{ ...fontStyle(headerSpec.signerFont), paddingRight: '1em' }}>
                              {signerBlock.text}
                            </span>
                          </div>
                        ) : docNumBlock ? (
                          <p style={{ ...fontStyle(headerSpec.docNumberFont), textAlign: 'center' }}>{docNumBlock.text}</p>
                        ) : signerBlock ? (
                          <p style={{ ...fontStyle(headerSpec.signerFont), textAlign: 'right', paddingRight: '1em' }}>
                            {signerBlock.text}
                          </p>
                        ) : null}
                        <div className="wd-ow-red-divider" style={{ borderBottomColor: headerSpec.dividerColorHex }} />
                      </div>
                    ) : doc.reserveHeaderSpace && template.titleBlankLinesBefore > 0 ? (
                      <div
                        className="wd-ow-header-space"
                        aria-hidden="true"
                        style={{
                          height: `${Math.round(template.titleBlankLinesBefore * template.lineSpacingPt * 1.333 * scale)}px`,
                        }}
                      />
                    ) : null}

                    <div style={{ marginBottom: lineHeight }}>
                      {(titleLines.length > 0 ? titleLines : ['公文']).map((line, i) => (
                        <h1 key={i} style={{ ...fontStyle(template.fonts.title), textAlign: 'center' }}>
                          {line}
                        </h1>
                      ))}
                    </div>
                  </>
                ) : null}

                {pageBlocks.map((block) => {
                  const prev = prevKind;
                  prevKind = block.kind;
                  return renderBlock(block, prev);
                })}
              </div>

              <div
                className="wd-ow-footer-preview"
                style={{
                  justifyContent: pageNumJustify,
                  ...pageNumPadding,
                  fontFamily: fontFamilyCss({
                    eastAsia: template.pageNumber.fontEastAsia,
                    latin: 'Times New Roman',
                    sizePt: template.pageNumber.sizePt,
                  }),
                  fontSize: ptToPx(template.pageNumber.sizePt),
                }}
              >
                {template.pageNumber.decorator === '一字线' ? `— ${pageNo} —` : String(pageNo)}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
