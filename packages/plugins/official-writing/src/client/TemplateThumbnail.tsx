import * as React from 'react';
import type { DocTemplate } from '../types.js';

export interface TemplateThumbnailProps {
  readonly template: DocTemplate;
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
}

/**
 * 数据驱动的微型 A4 公文版式缩略图（SVG，高 DPI 清晰、亮/暗主题均保真白纸黑字与红头特征）。
 * - 含 `electronicHeader`：展示电子红头（「XXX文件」+ 字号/签发人 + 通栏红线 + 标题 + 正文 + 落款 + 一字线页码）
 * - 无 `electronicHeader`：展示顶部虚线「套红头留白」区 + 双行标题 + 正文 + 落款 + 居中联系人 + 外侧页码
 */
export function TemplateThumbnail({
  template,
  width = 56,
  height = 79,
  className,
}: TemplateThumbnailProps): React.ReactElement {
  const hasElectronic = Boolean(template.electronicHeader);
  const redHex = template.electronicHeader?.orgColorHex ?? '#cc0000';
  const reserveBlank = !hasElectronic && template.titleBlankLinesBefore > 0;

  return (
    <svg
      className={className}
      width={width}
      height={height}
      viewBox="0 0 84 118"
      fill="none"
      aria-hidden="true"
      data-template-thumb={template.id}
      style={{
        display: 'block',
        flex: '0 0 auto',
        borderRadius: '4px',
        boxShadow: '0 1px 4px rgba(0,0,0,0.22)',
      }}
    >
      {/* A4 纯白纸底 */}
      <rect x="0.75" y="0.75" width="82.5" height="116.5" rx="3" fill="#ffffff" stroke="#d1d5db" strokeWidth="1.2" />

      {hasElectronic ? (
        <>
          {/* 密级 */}
          <rect x="11" y="9.5" width="15" height="2" rx="1" fill="#374151" />
          {/* 电子红头发文机关标志 */}
          <text
            x="42"
            y="22.5"
            textAnchor="middle"
            fill={redHex}
            fontSize="8.4"
            fontWeight="700"
            fontFamily='"FZXiaoBiaoSong-B05S","SimSun","Songti SC",serif'
            letterSpacing="0.8"
          >
            XXX文件
          </text>
          {/* 发文字号与签发人 */}
          <rect x="20" y="27" width="25" height="1.8" rx="0.9" fill="#6b7280" />
          <rect x="52" y="27" width="17" height="1.8" rx="0.9" fill="#9ca3af" />
          {/* 通栏红线 */}
          <line x1="11" y1="32.5" x2="73" y2="32.5" stroke={redHex} strokeWidth="1.6" />
          {/* 标题 */}
          <rect x="18" y="38.5" width="48" height="3" rx="1.2" fill="#111827" />
          <rect x="28" y="43.5" width="28" height="2.6" rx="1.1" fill="#111827" />
          {/* 主送机关 */}
          <rect x="11" y="51.5" width="23" height="2" rx="1" fill="#374151" />
          {/* 正文段 1 */}
          <rect x="16" y="56.5" width="57" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="61" width="62" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="65.5" width="42" height="1.9" rx="0.9" fill="#6b7280" />
          {/* 一级标题 */}
          <rect x="16" y="71.5" width="30" height="2.4" rx="1" fill="#111827" />
          {/* 正文段 2 */}
          <rect x="16" y="76.5" width="57" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="81" width="62" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="85.5" width="48" height="1.9" rx="0.9" fill="#6b7280" />
          {/* 落款与日期 */}
          <rect x="44" y="94" width="25" height="2" rx="1" fill="#374151" />
          <rect x="48" y="98.5" width="21" height="1.8" rx="0.9" fill="#6b7280" />
          {/* 一字线页码 */}
          <text x="62" y="111.5" textAnchor="middle" fill="#6b7280" fontSize="5" fontFamily="SimSun,serif">
            — 1 —
          </text>
        </>
      ) : (
        <>
          {/* 实体红头纸留白区 */}
          {reserveBlank ? (
            <>
              <rect
                x="11"
                y="10.5"
                width="62"
                height="22"
                rx="2"
                fill="#fef2f2"
                stroke="#f87171"
                strokeWidth="0.9"
                strokeDasharray="2.4 1.8"
              />
              <text
                x="42"
                y="23.5"
                textAnchor="middle"
                fill="#b91c1c"
                fontSize="6.4"
                fontWeight="600"
                fontFamily='"PingFang SC","Microsoft YaHei",sans-serif'
              >
                套红头留白
              </text>
            </>
          ) : null}
          {/* 双行居中标题 */}
          <rect x="17" y="39" width="50" height="3" rx="1.2" fill="#111827" />
          <rect x="25" y="44" width="34" height="2.6" rx="1.1" fill="#111827" />
          {/* 主送机关 */}
          <rect x="11" y="52" width="21" height="2" rx="1" fill="#374151" />
          {/* 正文段 */}
          <rect x="16" y="57" width="57" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="61.5" width="62" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="66" width="62" height="1.9" rx="0.9" fill="#6b7280" />
          <rect x="11" y="70.5" width="38" height="1.9" rx="0.9" fill="#6b7280" />
          {/* 附件说明 */}
          <rect x="16" y="77" width="34" height="1.9" rx="0.9" fill="#4b5563" />
          {/* 双行落款与日期 */}
          <rect x="40" y="84.5" width="29" height="2" rx="1" fill="#374151" />
          <rect x="44" y="88.5" width="25" height="1.8" rx="0.9" fill="#4b5563" />
          <rect x="48" y="92.8" width="21" height="1.8" rx="0.9" fill="#6b7280" />
          {/* 居中联系人 */}
          <rect x="22" y="99.5" width="40" height="1.8" rx="0.9" fill="#6b7280" />
          {/* 外侧页码 */}
          <text x="67" y="111.5" textAnchor="middle" fill="#6b7280" fontSize="5.2" fontFamily="SimSun,serif">
            1
          </text>
        </>
      )}
    </svg>
  );
}
