import * as React from 'react';
import type { DocBlock, DocTemplate, FontSpec, OfficialDoc } from '../types.js';
import { resolveTemplate } from '../templates/index.js';

/**
 * 同源轻量 HTML + CSS 纸面预览器。
 *
 * 直接消费 `DocTemplate`（与 `export/docx.ts` 共享同一模板定义），按 A4 比例还原
 * 页边距、字体字号、固定行距、红头留白、首行缩进、联系人居中、文后附件分页与表格、抄送悬挂对齐。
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

export const paperPreviewCss = `
.wd-ow-paper-wrap{display:block;box-sizing:border-box;background:var(--ow-paper-backdrop,#e5e7eb);padding:16px;overflow:auto}
.wd-ow-paper-wrap[data-compact="true"]{padding:12px;max-height:380px}
.wd-ow-paper{background:#ffffff !important;color:#000000 !important;color-scheme:light;box-shadow:0 4px 18px rgba(0,0,0,0.22);border-radius:2px;box-sizing:border-box;width:100%;max-width:794px;height:auto;margin:0 auto;text-align:justify}
.wd-ow-paper h1,.wd-ow-paper p,.wd-ow-paper td,.wd-ow-paper th,.wd-ow-paper strong{color:inherit}
.wd-ow-header-space{display:block;pointer-events:none}
.wd-ow-red-divider{border-bottom:2px solid #cc0000;margin-top:8px;margin-bottom:20px}
.wd-ow-docnum-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.wd-ow-page-break{margin:24px -12px 16px;border-top:2px dashed #cbd5e1;position:relative;text-align:center}
.wd-ow-page-break span{position:relative;top:-10px;background:#ffffff;padding:0 10px;font-size:11px;color:#64748b;font-family:"PingFang SC","Microsoft YaHei",sans-serif}
.wd-ow-table{width:100%;border-collapse:collapse;margin:10px 0}
.wd-ow-table th,.wd-ow-table td{border:1px solid #000000;padding:6px 8px;text-align:center;vertical-align:middle}
.wd-ow-footer-preview{margin-top:24px;padding-top:8px;border-top:1px dotted #e5e7eb;display:flex;justify-content:flex-end;color:#374151}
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
  // A4 210mm ≈ 794px (96dpi)，1mm ≈ 3.78px；compact 模式略缩小方便在聊天卡片内浏览
  const scale = compact ? 0.72 : 0.88;
  const pxPerMm = 3.78 * scale;
  const ptToPx = (pt: number) => `${(pt * 1.333 * scale).toFixed(1)}px`;

  const padTop = Math.round(template.marginMm.top * pxPerMm);
  const padRight = Math.round(template.marginMm.right * pxPerMm);
  const padBottom = Math.round(template.marginMm.bottom * pxPerMm);
  const padLeft = Math.round(template.marginMm.left * pxPerMm);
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
  const headerKinds = new Set<DocBlock['kind']>(['security_level', 'header_org', 'doc_number', 'signer']);

  let prevKind: DocBlock['kind'] | undefined;
  let seenAppendix = false;

  return (
    <div className="wd-ow-paper-wrap" data-compact={compact ? 'true' : 'false'}>
      <style>{paperPreviewCss}</style>
      <article
        className="wd-ow-paper"
        style={{
          padding: `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`,
        }}
      >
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
                <span style={{ ...fontStyle(headerSpec.docNumberFont), paddingLeft: '1em' }}>{docNumBlock.text}</span>
                <span style={{ ...fontStyle(headerSpec.signerFont), paddingRight: '1em' }}>{signerBlock.text}</span>
              </div>
            ) : docNumBlock ? (
              <p style={{ ...fontStyle(headerSpec.docNumberFont), textAlign: 'center' }}>{docNumBlock.text}</p>
            ) : signerBlock ? (
              <p style={{ ...fontStyle(headerSpec.signerFont), textAlign: 'right', paddingRight: '1em' }}>{signerBlock.text}</p>
            ) : null}
            <div className="wd-ow-red-divider" style={{ borderBottomColor: headerSpec.dividerColorHex }} />
          </div>
        ) : doc.reserveHeaderSpace && template.titleBlankLinesBefore > 0 ? (
          <div
            className="wd-ow-header-space"
            aria-hidden="true"
            style={{ height: `${Math.round(template.titleBlankLinesBefore * template.lineSpacingPt * 1.333 * scale)}px` }}
          />
        ) : null}

        <div style={{ marginBottom: lineHeight }}>
          {(titleLines.length > 0 ? titleLines : ['公文']).map((line, i) => (
            <h1 key={i} style={{ ...fontStyle(template.fonts.title), textAlign: 'center' }}>
              {line}
            </h1>
          ))}
        </div>

        {doc.blocks.map((block) => {
          if (headerKinds.has(block.kind)) return null;
          const prev = prevKind;
          prevKind = block.kind;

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
              seenAppendix = true;
              return (
                <React.Fragment key={block.id}>
                  <div className="wd-ow-page-break">
                    <span>文后附件（另起一页）</span>
                  </div>
                  <p style={{ ...fontStyle(template.fonts.appendixLabel), textAlign: 'left' }}>{block.text}</p>
                </React.Fragment>
              );

            case 'appendix_title': {
              const needBreak = !seenAppendix && prev !== 'appendix_label';
              seenAppendix = true;
              return (
                <React.Fragment key={block.id}>
                  {needBreak ? (
                    <div className="wd-ow-page-break">
                      <span>文后附件（另起一页）</span>
                    </div>
                  ) : null}
                  <p style={{ ...fontStyle(template.fonts.appendixTitle), textAlign: 'center', marginBottom: '8px' }}>
                    {block.text}
                  </p>
                </React.Fragment>
              );
            }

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
          }
        })}

        <div
          className="wd-ow-footer-preview"
          style={{
            fontFamily: fontFamilyCss({
              eastAsia: template.pageNumber.fontEastAsia,
              latin: 'Times New Roman',
              sizePt: template.pageNumber.sizePt,
            }),
            fontSize: ptToPx(template.pageNumber.sizePt),
          }}
        >
          {template.pageNumber.decorator === '一字线' ? '— 1 —' : '1'}
        </div>
      </article>
    </div>
  );
}
