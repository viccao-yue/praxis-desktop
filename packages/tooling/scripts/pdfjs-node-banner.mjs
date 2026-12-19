/**
 * pdfjs-dist 全量内联时的 Node 环境前置 polyfill（banner，位于 bundle 最先执行）。
 *
 * 背景（2026-11-05 用户指令「依赖全部打包进去」）：pdfjs-dist 内联后其 polyfill
 * 初始化顺序被 esbuild 改变，Node 里缺 DOMMatrix/Path2D/ImageData 导致模块求值
 * ReferenceError（实测）；且 fake worker 依 import.meta.url 找 pdf.worker.mjs 失败
 * （改走官方 globalThis.pdfjsWorker 钩子，见 converters/src 的 pdf()）。
 * 此 banner 在所有模块求值前补齐缺失的全局 stub（仅 getTextContent 路径所需）。
 * 供 build-knowledge.mjs / build-library.mjs 共用。
 */
export const pdfjsNodeBanner = `
// pdfjs Node polyfills —— 必须在所有模块求值前执行（banner 位于 bundle 最前）
if (typeof globalThis.DOMMatrix === 'undefined') {
  globalThis.DOMMatrix = class DOMMatrix {
    constructor(init) {
      if (init && typeof init === 'object') { this.a = init.a; this.b = init.b; this.c = init.c; this.d = init.d; this.e = init.e; this.f = init.f; }
      else if (typeof init === 'string') { this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0; }
      else if (Array.isArray(init)) { this.a = init[0]; this.b = init[1]; this.c = init[2]; this.d = init[3]; this.e = init[4]; this.f = init[5]; }
      else { this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0; }
      for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) this[k] = this[k] ?? 0;
    }
    static fromMatrix(m) { return new globalThis.DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f]); }
    static fromFloat32Array(a) { return new globalThis.DOMMatrix([...a]); }
    static fromFloat64Array(a) { return new globalThis.DOMMatrix([...a]); }
    static fromString(s) { return new globalThis.DOMMatrix(s); }
    multiply(o) { return new globalThis.DOMMatrix([this.a * o.a + this.c * o.b, this.b * o.a + this.d * o.b, this.a * o.c + this.c * o.d, this.b * o.c + this.d * o.d, this.a * o.e + this.c * o.f + this.e, this.b * o.e + this.d * o.f + this.f]); }
    preMultiplySelf(o) { const r = this.multiply(o); Object.assign(this, { a: r.a, b: r.b, c: r.c, d: r.d, e: r.e, f: r.f }); return this; }
    translate(x, y) { return this.multiply(new globalThis.DOMMatrix([1, 0, 0, 1, x, y])); }
    scale(x, y = x) { return this.multiply(new globalThis.DOMMatrix([x, 0, 0, y, 0, 0])); }
    rotate() { return this; }
    skewX() { return this; }
    skewY() { return this; }
    setMatrixValue() { return this; }
    toFloat32Array() { return new Float32Array([this.a, this.b, this.c, this.d, this.e, this.f]); }
    toFloat64Array() { return new Float64Array([this.a, this.b, this.c, this.d, this.e, this.f]); }
    toString() { return 'matrix(' + [this.a, this.b, this.c, this.d, this.e, this.f].join(', ') + ')'; }
    get is2D() { return true; }
    get isIdentity() { return this.a === 1 && this.b === 0 && this.c === 0 && this.d === 1 && this.e === 0 && this.f === 0; }
  };
}
if (typeof globalThis.Path2D === 'undefined') {
  globalThis.Path2D = class Path2D {
    constructor(init) { this.ops = []; if (typeof init === 'string') this.ops.push(['parse', init]); if (init && typeof init === 'object') this.ops.push(['addPath', init]); }
    moveTo(x, y) { this.ops.push(['moveTo', x, y]); } lineTo(x, y) { this.ops.push(['lineTo', x, y]); }
    bezierCurveTo(...a) { this.ops.push(['bezierCurveTo', ...a]); } quadraticCurveTo(...a) { this.ops.push(['quadraticCurveTo', ...a]); }
    rect(...a) { this.ops.push(['rect', ...a]); } arc(...a) { this.ops.push(['arc', ...a]); } arcTo(...a) { this.ops.push(['arcTo', ...a]); }
    ellipse(...a) { this.ops.push(['ellipse', ...a]); } closePath() { this.ops.push(['closePath']); } addPath(p) { this.ops.push(['addPath', p]); }
  };
}
if (typeof globalThis.ImageData === 'undefined') {
  globalThis.ImageData = class ImageData {
    constructor(a, b, c) {
      if (typeof a === 'object') { this.data = a; this.width = b; this.height = c ?? Math.floor(a.length / 4 / b); }
      else { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4); }
    }
  };
}
`;
