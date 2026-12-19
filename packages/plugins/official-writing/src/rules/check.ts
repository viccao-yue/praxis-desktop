import { BLOCK_KIND_LABELS, type DocBlock, type DocCheckIssue, type DocCheckReport, type DocTemplate, type OfficialDoc } from '../types.js';
import { resolveTemplate } from '../templates/index.js';

const LEVEL_PATTERNS: Readonly<Record<1 | 2 | 3 | 4, { readonly re: RegExp; readonly hint: string }>> = {
  1: { re: /^[一二三四五六七八九十百]+、/, hint: '一级标题应以“一、”“二、”开头' },
  2: { re: /^（[一二三四五六七八九十百]+）/, hint: '二级标题应以全角括号“（一）”“（二）”开头' },
  3: { re: /^\d+[.．]/, hint: '三级标题应以“1.”“2.”开头' },
  4: { re: /^（\d+）/, hint: '四级标题应以全角括号“（1）”“（2）”开头' },
};

const DATE_RE = /^\d{4}年(1[0-2]|[1-9])月(3[01]|[12]\d|[1-9])日$/;
const MARKDOWN_HEADING_RE = /^#{1,6}\s+/;
const CITATION_RESIDUE_RE = /【引用\d+】/;
const DOC_NUMBER_HEX_RE = /〔\d{4}〕\d+号$/;

/**
 * 确定性公文格式与语言规范校验器（模板特异性）。
 *
 * - 校验块类型是否属于该模板 `allowedBlocks`；
 * - 带电子红头的模板（如 `gb9704`）校验红头、发文字号六角括号，并对可选的密级、签发人做非阻断 `warn` 提醒；
 * - 无电子红头的模板（如 `gddf-internal`）禁止使用电子红头块。
 */
export function checkOfficialDoc(
  doc: Pick<OfficialDoc, 'title' | 'docType' | 'templateId' | 'version' | 'blocks'>,
  templateOverride?: DocTemplate,
): DocCheckReport {
  const template = templateOverride ?? resolveTemplate(doc.templateId);
  const allowed = new Set(template.allowedBlocks);
  const issues: DocCheckIssue[] = [];

  const title = doc.title.trim();
  if (!title) {
    issues.push({
      rule: 'DOC-001',
      severity: 'error',
      message: '公文标题不能为空。',
      suggestion: '补充明确的事由与文种标题（如“关于……的通知”）。',
    });
  } else {
    if (/[。！？!?.]$/.test(title)) {
      issues.push({
        rule: 'DOC-002',
        severity: 'error',
        message: '公文标题末尾不应使用句号或叹号等句末标点。',
        suggestion: '去掉标题末尾的标点符号。',
      });
    }
    if (MARKDOWN_HEADING_RE.test(title)) {
      issues.push({
        rule: 'DOC-003',
        severity: 'error',
        message: '标题包含 Markdown 井号前缀（#）。',
        suggestion: '移除标题前的“# ”符号，仅保留纯文本标题。',
      });
    }
  }

  const bodyBlocks = doc.blocks.filter((b) => b.kind === 'paragraph' || b.kind === 'heading');
  if (bodyBlocks.length === 0) {
    issues.push({
      rule: 'DOC-004',
      severity: 'error',
      message: '公文缺少正文内容。',
      suggestion: '至少添加一段正文段落。',
    });
  }

  let hasHeaderOrg = false;
  let hasDocNumber = false;
  let hasSecurityLevel = false;
  let hasSigner = false;
  let hasSalutation = false;
  let hasSignature = false;
  let hasDate = false;
  let hasAttachmentNote = false;
  let hasAppendix = false;
  let firstSignatureIndex = -1;
  let lastAttachmentNoteIndex = -1;

  doc.blocks.forEach((block: DocBlock, index: number) => {
    const text = block.text.trim();

    if (!allowed.has(block.kind)) {
      const kindLabel = BLOCK_KIND_LABELS[block.kind] ?? block.kind;
      issues.push({
        rule: 'DOC-008',
        severity: 'error',
        blockId: block.id,
        message: `模板「${template.name}」不支持「${kindLabel}」板块。`,
        suggestion: '请删除该板块，或改用当前模板支持的板块类型。',
      });
      return;
    }

    if (block.kind !== 'table' && !text) {
      const kindLabel = BLOCK_KIND_LABELS[block.kind] ?? block.kind;
      issues.push({
        rule: 'DOC-005',
        severity: 'warn',
        blockId: block.id,
        message: `存在空白的「${kindLabel}」段落。`,
        suggestion: '删除空白块或补全内容。',
      });
      return;
    }

    if (MARKDOWN_HEADING_RE.test(text)) {
      issues.push({
        rule: 'DOC-006',
        severity: 'error',
        blockId: block.id,
        message: '正文包含裸 Markdown 标题前缀（#）。',
        suggestion: '请去掉“# ”前缀，并改用「结构标题」板块及对应层级。',
      });
    }

    if (CITATION_RESIDUE_RE.test(text)) {
      issues.push({
        rule: 'DOC-007',
        severity: 'error',
        blockId: block.id,
        message: `块 ${block.id} 残留“【引用N】”占位标记。`,
        suggestion: '正式公文正文不应出现系统引用标记，请自然融入文句后删除标记。',
      });
    }

    switch (block.kind) {
      case 'security_level':
        hasSecurityLevel = true;
        break;

      case 'header_org':
        hasHeaderOrg = true;
        break;

      case 'doc_number':
        hasDocNumber = true;
        if (!DOC_NUMBER_HEX_RE.test(text)) {
          issues.push({
            rule: 'DOC-012',
            severity: 'error',
            blockId: block.id,
            message: `发文字号“${text}”不符合国标格式。`,
            suggestion: '年份应使用六角括号“〔〕”且以“号”结尾，例如“粤农农〔2026〕12号”。',
          });
        }
        break;

      case 'signer':
        hasSigner = true;
        if (!/^签发人[：:]/.test(text)) {
          issues.push({
            rule: 'DOC-013',
            severity: 'warn',
            blockId: block.id,
            message: '签发人行建议以“签发人：”开头。',
            suggestion: `改为“签发人：${text.replace(/^签发人\s*/, '')}”。`,
          });
        }
        break;

      case 'salutation': {
        hasSalutation = true;
        if (!text.endsWith('：')) {
          issues.push({
            rule: 'DOC-010',
            severity: 'error',
            blockId: block.id,
            message: '主送机关末尾应使用全角冒号“：”。',
            suggestion: `改为“${text.replace(/[:：]+$/, '')}：”。`,
          });
        }
        const firstNonHeaderIdx = doc.blocks.findIndex(
          (b) => !['security_level', 'header_org', 'doc_number', 'signer'].includes(b.kind),
        );
        if (index !== firstNonHeaderIdx) {
          issues.push({
            rule: 'DOC-011',
            severity: 'warn',
            blockId: block.id,
            message: '主送机关通常应位于正文第一块（紧随标题之后）。',
            suggestion: '将主送机关调整至正文最前面。',
          });
        }
        break;
      }

      case 'heading': {
        const level = block.level ?? 1;
        const spec = LEVEL_PATTERNS[level];
        if (!spec.re.test(text)) {
          issues.push({
            rule: 'DOC-020',
            severity: 'warn',
            blockId: block.id,
            message: `${level} 级标题序号不符合国标层级习惯（${spec.hint}）。`,
            suggestion: `按 ${spec.hint} 规范序号，并确保使用全角标点。`,
          });
        }
        break;
      }

      case 'attachment_note':
        hasAttachmentNote = true;
        lastAttachmentNoteIndex = index;
        if (!/^附件[：:]/.test(text)) {
          issues.push({
            rule: 'DOC-030',
            severity: 'warn',
            blockId: block.id,
            message: '附件说明建议以“附件：”开头。',
            suggestion: `改为“附件：${text.replace(/^附件\s*/, '')}”。`,
          });
        } else if (text.startsWith('附件:')) {
          issues.push({
            rule: 'DOC-031',
            severity: 'error',
            blockId: block.id,
            message: '附件说明应使用全角冒号“附件：”。',
            suggestion: text.replace(/^附件:/, '附件：'),
          });
        }
        break;

      case 'signature':
        hasSignature = true;
        if (firstSignatureIndex === -1) firstSignatureIndex = index;
        break;

      case 'date':
        hasDate = true;
        if (!DATE_RE.test(text)) {
          issues.push({
            rule: 'DOC-040',
            severity: 'error',
            blockId: block.id,
            message: `成文日期“${text}”不符合规范格式。`,
            suggestion: '请使用阿拉伯数字格式，例如“2025年9月5日”（不补前导零、不用中文数字）。',
          });
        }
        break;

      case 'contact':
        if (!/[（(].*[）)]/.test(text)) {
          issues.push({
            rule: 'DOC-045',
            severity: 'info',
            blockId: block.id,
            message: '联系人行建议用全角括号包裹，如“（联系人：XXX，联系电话：XXXXXXXXXXX）”。',
          });
        }
        break;

      case 'cc':
        if (!text.startsWith('抄送：')) {
          issues.push({
            rule: 'DOC-050',
            severity: 'error',
            blockId: block.id,
            message: '抄送行应以全角“抄送：”开头。',
            suggestion: `改为“抄送：${text.replace(/^抄送[:：]?\s*/, '')}”。`,
          });
        }
        break;

      case 'appendix_label':
      case 'appendix_title':
        hasAppendix = true;
        break;

      case 'table':
        if (!block.table || (block.table.headers.length === 0 && block.table.rows.length === 0)) {
          issues.push({
            rule: 'DOC-060',
            severity: 'error',
            blockId: block.id,
            message: '表格板块缺少表头或数据行。',
            suggestion: '补充表头与表格行内容，或删除空表格。',
          });
        }
        break;

      default:
        break;
    }
  });

  // 电子红头模板（如 gb9704）专属检查：红头/字号与可选密级/签发人 warn 提醒
  if (template.electronicHeader) {
    if (!hasHeaderOrg) {
      issues.push({
        rule: 'DOC-014',
        severity: 'warn',
        message: '国标红头公文未填写发文机关标志（如“××省农业农村厅文件”）。',
        suggestion: '补充「红头发文机关标志」板块以生成标准红头版头。',
      });
    }
    if (!hasDocNumber) {
      issues.push({
        rule: 'DOC-015',
        severity: 'warn',
        message: '国标红头公文未填写发文字号（如“粤农农〔2026〕12号”）。',
        suggestion: '补充「发文字号」板块以完善版头要素。',
      });
    }
    if (!hasSecurityLevel) {
      issues.push({
        rule: 'DOC-016',
        severity: 'warn',
        message: '未标注密级与保密期限（可选要素，涉密公文须标注）。',
      });
    }
    if (!hasSigner) {
      issues.push({
        rule: 'DOC-017',
        severity: 'warn',
        message: '未标注签发人（可选要素，上行文如请示、报告通常须标注）。',
      });
    }
  }

  if (lastAttachmentNoteIndex !== -1 && firstSignatureIndex !== -1 && lastAttachmentNoteIndex > firstSignatureIndex) {
    issues.push({
      rule: 'DOC-032',
      severity: 'error',
      message: '附件说明应位于正文之后、落款（发文机关与日期）之前。',
      suggestion: '将「附件说明」移到「落款署名」之前。',
    });
  }

  if (hasSignature && !hasDate) {
    issues.push({
      rule: 'DOC-041',
      severity: 'warn',
      message: '有落款发文机关但缺少成文日期。',
      suggestion: '在落款下方补充「成文日期」（如“2025年9月5日”）。',
    });
  }

  if ((doc.docType === 'notice' || doc.docType === 'letter' || doc.docType === 'request') && !hasSalutation) {
    issues.push({
      rule: 'DOC-070',
      severity: 'info',
      message: `${doc.docType === 'letter' ? '函' : doc.docType === 'request' ? '请示' : '通知'}类公文通常包含主送机关。`,
    });
  }

  if (hasAppendix && !hasAttachmentNote) {
    issues.push({
      rule: 'DOC-071',
      severity: 'info',
      message: '文后包含附件内容，但正文末尾未写“附件：……”附件说明。',
    });
  }

  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errors += 1;
    else if (issue.severity === 'warn') warnings += 1;
    else infos += 1;
  }

  return {
    docVersion: doc.version,
    templateId: template.id,
    issues,
    summary: { errors, warnings, infos },
  };
}
