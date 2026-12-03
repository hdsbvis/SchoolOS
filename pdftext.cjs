// Minimal text extractor for the MySchool term-report PDFs (TCPDF, Flate streams, Identity-H fonts).
// Returns pages as arrays of lines; each line is an array of { x, str } cells sorted left to right.
const zlib = require('zlib');

function readString(src, i) { // literal string starting at src[i] === '('
  let depth = 1, out = [];
  for (i++; i < src.length && depth; i++) {
    let c = src.charCodeAt(i);
    if (c === 92) { // backslash
      const n = src[++i];
      const map = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (n in map) out.push(map[n]);
      else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(src[i + 1])) o += src[++i]; out.push(parseInt(o, 8) & 255); }
      else if (n === '\r' || n === '\n') { if (n === '\r' && src[i + 1] === '\n') i++; }
      else out.push(n.charCodeAt(0));
      continue;
    }
    if (c === 40) depth++;
    if (c === 41 && --depth === 0) break;
    out.push(c & 255);
  }
  return [Buffer.from(out), i + 1];
}

function decodeBytes(buf) {
  // Identity-H fonts store UTF-16BE codes; simple fonts store single bytes (WinAnsi ~ latin1)
  if (buf.length >= 2 && buf.length % 2 === 0) {
    let zeros = 0; for (let k = 0; k < buf.length; k += 2) if (buf[k] === 0) zeros++;
    if (zeros >= buf.length / 4) { let s = ''; for (let k = 0; k < buf.length; k += 2) s += String.fromCharCode((buf[k] << 8) | buf[k + 1]); return s; }
  }
  return buf.toString('latin1');
}

function tokenize(src) {
  const toks = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '%') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '(') { const [b, j] = readString(src, i); toks.push({ s: decodeBytes(b) }); i = j; continue; }
    if (c === '<' && src[i + 1] !== '<') { const j = src.indexOf('>', i); const hex = src.slice(i + 1, j).replace(/\s/g, ''); toks.push({ s: decodeBytes(Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex')) }); i = j + 1; continue; }
    if (c === '[' || c === ']') { toks.push({ op: c }); i++; continue; }
    if (c === '<' || c === '>') { i += 2; continue; }
    if (c === '/') { let j = i + 1; while (j < src.length && !/[\s\/\[\]()<>]/.test(src[j])) j++; toks.push({ n: src.slice(i, j) }); i = j; continue; }
    let j = i; while (j < src.length && !/[\s\/\[\]()<>%]/.test(src[j])) j++;
    if (j === i) { i++; continue; }
    const w = src.slice(i, j); i = j;
    toks.push(/^[-+]?(\d+\.?\d*|\.\d+)$/.test(w) ? { v: +w } : { op: w });
  }
  return toks;
}

function itemsFromContent(src) {
  const items = []; let stack = [], arr = null;
  let tm = [1, 0, 0, 1, 0, 0], lm = tm.slice(), leading = 0;
  const emit = s => { if (s && s.trim()) items.push({ x: tm[4], y: tm[5], str: s }); };
  for (const t of tokenize(src)) {
    if (t.op === '[') { arr = []; continue; }
    if (t.op === ']') { stack.push({ arr }); arr = null; continue; }
    if (arr) { if ('s' in t) arr.push(t.s); else if ('v' in t && t.v < -200) arr.push(' '); continue; }
    if (!t.op) { stack.push(t); continue; }
    const nums = stack.filter(x => 'v' in x).map(x => x.v);
    switch (t.op) {
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; lm = tm.slice(); break;
      case 'Tm': tm = nums.slice(-6); lm = tm.slice(); break;
      case 'Td': case 'TD': { const [tx, ty] = nums.slice(-2); lm = [lm[0], lm[1], lm[2], lm[3], lm[4] + tx, lm[5] + ty]; tm = lm.slice(); if (t.op === 'TD') leading = -ty; break; }
      case 'TL': leading = nums.slice(-1)[0]; break;
      case 'T*': lm = [lm[0], lm[1], lm[2], lm[3], lm[4], lm[5] - leading]; tm = lm.slice(); break;
      case 'Tj': case "'": case '"': { const s = stack.filter(x => 's' in x).pop(); if (t.op !== 'Tj') { lm[5] -= leading; tm = lm.slice(); } emit(s && s.s); break; }
      case 'TJ': { const a = stack.filter(x => x.arr).pop(); emit(a && a.arr.join('')); break; }
    }
    stack = [];
  }
  return items;
}

function pdfPages(buf) {
  const s = buf.toString('latin1');
  const pages = [];
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length, end = s.indexOf('endstream', start);
    let out; try { out = zlib.inflateSync(buf.subarray(start, end)).toString('latin1'); } catch { continue; }
    if (!/\bT[Jj]\b/.test(out)) continue;
    const items = itemsFromContent(out);
    if (!items.length) continue;
    // group into lines by y (top to bottom), cells by x
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const line = lines.find(l => Math.abs(l.y - it.y) < 2.5);
      if (line) line.cells.push(it); else lines.push({ y: it.y, cells: [it] });
    }
    const cells = l => l.cells.sort((a, b) => a.x - b.x).map(c => ({ x: Math.round(c.x), str: c.str.replace(/\s+/g, ' ').trim() }));
    pages.push(lines.map(l => Object.assign(cells(l), { y: l.y })));
  }
  return pages;
}

const pdfText = buf => pdfPages(buf).map(p => p.map(l => l.map(c => c.str).join(' \t ')).join('\n')).join('\n\f\n');

module.exports = { pdfPages, pdfText };
