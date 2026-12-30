/**
 * Single text decoder for `.md`, `.markdown`, `.txt`, `.html`, `.htm`, and `.csv`.
 *
 * Precedence:
 *   1. Explicit BOM (`utf-8`, `utf-16le`, `utf-16be`)
 *   2. Strict UTF-8 (`TextDecoder('utf-8', { fatal: true })`)
 *   3. Strict GB18030 (`TextDecoder('gb18030', { fatal: true })`) — covers GBK / GB2312 / GB18030 exports
 *   4. Otherwise throws `library/invalid-text` (or lossy fallback only when `allowLossy: true`).
 */

export type TextEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'gb18030';

export interface DecodedText {
  readonly text: string;
  readonly encoding: TextEncoding;
  readonly binary: boolean;
}

export interface DecodeTextOptions {
  /** Normalize CRLF/CR line endings to LF. Defaults to false. */
  readonly normalizeNewlines?: boolean;
  /** Reject content containing NUL bytes when no BOM is present. Defaults to false. */
  readonly rejectBinary?: boolean;
  /** Error code thrown on decode failure. Defaults to `'library/invalid-text'`. */
  readonly errorCode?: string;
  /** If true, falls back to non-fatal UTF-8 when gb18030 also fails. Defaults to false. */
  readonly allowLossy?: boolean;
}

function detectBom(bytes: Uint8Array): { encoding: TextEncoding; decoder: string; length: number } | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8-bom', decoder: 'utf-8', length: 3 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'utf-16le', decoder: 'utf-16le', length: 2 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'utf-16be', decoder: 'utf-16be', length: 2 };
  }
  return undefined;
}

export function decodeTextBytes(bytes: Uint8Array, options: DecodeTextOptions = {}): DecodedText {
  const errorCode = options.errorCode ?? 'library/invalid-text';
  const marker = detectBom(bytes);
  const body = marker ? bytes.subarray(marker.length) : bytes;
  let text: string;
  let encoding: TextEncoding;

  if (marker) {
    encoding = marker.encoding;
    try {
      text = new TextDecoder(marker.decoder, { fatal: true }).decode(body);
    } catch {
      throw new Error(errorCode);
    }
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(body);
      encoding = 'utf-8';
    } catch {
      try {
        text = new TextDecoder('gb18030', { fatal: true }).decode(body);
        encoding = 'gb18030';
      } catch {
        if (!options.allowLossy) throw new Error(errorCode);
        text = new TextDecoder('utf-8').decode(body);
        encoding = 'utf-8';
      }
    }
  }

  const binary = !marker && text.includes('\0');
  if (options.rejectBinary && binary) {
    throw new Error(errorCode);
  }
  if (options.normalizeNewlines) {
    text = text.replace(/\r\n?/g, '\n');
  }
  return { text, encoding, binary };
}
