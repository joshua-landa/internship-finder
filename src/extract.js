// Best-effort, dependency-free text extraction for resumes (PDF, DOCX, TXT/MD).
// Everything runs locally; nothing is sent anywhere.
import zlib from 'node:zlib';

// Decompressed size cap per stream/entry: a résumé never needs more, and it stops zip bombs.
const MAX_INFLATE = 20 * 1024 * 1024;

export function extractText(buf, filename) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  try {
    if (ext === 'txt' || ext === 'md') return { text: buf.toString('utf8'), note: '' };
    if (ext === 'docx') return { text: docxText(buf), note: '' };
    if (ext === 'pdf') {
      const text = pdfText(buf);
      const letters = (text.match(/[a-z]/gi) || []).length;
      return { text, note: letters < 200 ? 'Could not read much text from this PDF (it may use embedded fonts or be scanned). Add your skills manually.' : '' };
    }
  } catch (e) {
    return { text: '', note: `Text extraction failed (${e.message}). Add your skills manually.` };
  }
  return { text: '', note: 'Unsupported file type for text extraction. Add your skills manually.' };
}

// ---- DOCX: read word/document.xml out of the zip ---------------------------
export function unzipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries[name] = () => {
      const lnl = buf.readUInt16LE(local + 26), lxl = buf.readUInt16LE(local + 28);
      const data = buf.subarray(local + 30 + lnl + lxl, local + 30 + lnl + lxl + csize);
      return method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_INFLATE }) : data;
    };
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

function docxText(buf) {
  const entries = unzipEntries(buf);
  if (!entries['word/document.xml']) throw new Error('word/document.xml missing');
  // Résumé templates often put the name and contact line in the page header.
  const parts = Object.keys(entries).filter((n) => /^word\/header\d*\.xml$/.test(n)).sort().concat('word/document.xml');
  return parts.map((n) => wordXmlText(entries[n]().toString('utf8'))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function wordXmlText(xml) {
  return xml
    .replace(/<w:tc\b[\s\S]*?<\/w:tc>/g, (cell) => cell.replace(/<\/w:p>/g, ' ')) // a table cell reads as one line
    .replace(/<w:(tab|ptab)\b[^>]*\/>/g, '\t')
    .replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<w:noBreakHyphen\/>/g, '-')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:(p|tr)>/g, '\n')
    .replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
    .replace(/&#(\d+);/g, (_, x) => String.fromCodePoint(Number(x)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---- PDF: parse objects (including compressed object streams), map each page's fonts to
// their ToUnicode CMaps, then decode text-showing operators. Handles most résumés exported
// from Word, Google Docs and LaTeX. Scanned (image-only) PDFs have no text to read.
function inflate(data) {
  try { return zlib.inflateSync(data, { maxOutputLength: MAX_INFLATE }); } catch (e) { if (e.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('compressed stream too large'); }
  try { return zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_INFLATE }); } catch (e) { if (e.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('compressed stream too large'); return null; }
}

function parsePdfObjects(buf) {
  const s = buf.toString('latin1');
  const objs = new Map(); // num -> { dict, stream (Buffer|null) }
  const rx = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = rx.exec(s))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const endObj = s.indexOf('endobj', start);
    if (endObj < 0) break;
    let body = s.slice(start, endObj);
    let stream = null;
    const si = body.search(/\bstream\r?\n/);
    if (si >= 0) {
      const dict = body.slice(0, si);
      const dataStart = start + si + body.slice(si).match(/^stream\r?\n/)[0].length;
      let dataEnd = s.lastIndexOf('endstream', endObj);
      const len = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      if (len && dataStart + Number(len[1]) <= dataEnd) dataEnd = dataStart + Number(len[1]);
      let data = buf.subarray(dataStart, dataEnd);
      if (/\/FlateDecode/.test(dict)) data = inflate(data);
      else if (/\/Filter/.test(dict)) data = null;
      stream = data;
      body = dict;
    }
    objs.set(num, { dict: body, stream });
    rx.lastIndex = endObj;
  }
  // Objects packed inside /Type /ObjStm streams (PDF 1.5+)
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const n = Number((o.dict.match(/\/N\s+(\d+)/) || [])[1] || 0);
    const first = Number((o.dict.match(/\/First\s+(\d+)/) || [])[1] || 0);
    const txt = o.stream.toString('latin1');
    const head = txt.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[i * 2], off = head[i * 2 + 1];
      const next = i + 1 < n ? head[(i + 1) * 2 + 1] : txt.length - first;
      if (!objs.has(num)) objs.set(num, { dict: txt.slice(first + off, first + next), stream: null });
    }
  }
  return objs;
}

const refOf = (dict, key) => { const m = dict.match(new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`)); return m ? Number(m[1]) : null; };

function inlineDict(dict, key) {
  // Returns the text of an inline <<...>> value for /key, handling nesting.
  const i = dict.search(new RegExp(`/${key}\\s*<<`));
  if (i < 0) return null;
  let j = dict.indexOf('<<', i), depth = 0;
  for (let k = j; k < dict.length - 1; k++) {
    if (dict[k] === '<' && dict[k + 1] === '<') { depth++; k++; }
    else if (dict[k] === '>' && dict[k + 1] === '>') { depth--; k++; if (!depth) return dict.slice(j + 2, k - 1); }
  }
  return null;
}

function parseCMap(text) {
  const map = new Map();
  const cs = text.match(/begincodespacerange\s*<([0-9a-fA-F]+)>/);
  const bytes = cs ? cs[1].length / 2 : 2;
  const hexToStr = (hx) => { let out = ''; for (let i = 0; i + 4 <= hx.length; i += 4) out += String.fromCharCode(parseInt(hx.slice(i, i + 4), 16)); return out || String.fromCharCode(parseInt(hx, 16)); };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(p[1], 16), hexToStr(p[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(p[1], 16), hi = parseInt(p[2], 16);
      if (hi - lo > 65535) continue;
      if (p[4] !== undefined) {
        const base = hexToStr(p[4]);
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)));
      } else {
        const items = [...p[5].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexToStr(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      }
    }
  }
  return { map, bytes };
}

function pdfText(buf) {
  const objs = parsePdfObjects(buf);
  const deref = (v) => { const m = String(v || '').trim().match(/^(\d+)\s+\d+\s+R$/); return m ? objs.get(Number(m[1]))?.dict || '' : v; };
  const fontCache = new Map();
  const fontInfo = (fontNum) => {
    if (fontCache.has(fontNum)) return fontCache.get(fontNum);
    const f = objs.get(fontNum);
    let cmap = null;
    const tu = f && refOf(f.dict, 'ToUnicode');
    if (tu && objs.get(tu)?.stream) cmap = parseCMap(objs.get(tu).stream.toString('latin1'));
    else if (f && /\/Subtype\s*\/Type0/.test(f.dict)) cmap = { map: new Map(), bytes: 2, unknown: true };
    fontCache.set(fontNum, { cmap, width: f ? glyphWidths(f.dict, objs, deref) : () => 500, bytes: cmap?.bytes || (f && /\/Subtype\s*\/Type0/.test(f.dict) ? 2 : 1) });
    return fontCache.get(fontNum);
  };
  const fontsFromResources = (resDict) => {
    const out = {};
    if (!resDict) return out;
    let fd = inlineDict(resDict, 'Font');
    const fr = refOf(resDict, 'Font');
    if (!fd && fr && objs.get(fr)) fd = objs.get(fr).dict;
    if (fd) for (const m of fd.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) out[m[1]] = Number(m[2]);
    return out;
  };
  const resourcesOf = (obj, depth = 0) => {
    if (!obj || depth > 10) return null;
    const inl = inlineDict(obj.dict, 'Resources');
    if (inl) return inl;
    const r = refOf(obj.dict, 'Resources');
    if (r && objs.get(r)) return objs.get(r).dict;
    const parent = refOf(obj.dict, 'Parent');
    return parent ? resourcesOf(objs.get(parent), depth + 1) : null;
  };

  const pages = [...objs.entries()].filter(([, o]) => /\/Type\s*\/Page(?!s)\b/.test(o.dict)).sort((a, b) => a[0] - b[0]);
  const chunks = [];
  for (const [, page] of pages) {
    const fonts = fontsFromResources(resourcesOf(page));
    const contentRefs = [];
    const arr = page.dict.match(/\/Contents\s*\[([^\]]*)\]/);
    if (arr) for (const m of arr[1].matchAll(/(\d+)\s+\d+\s+R/g)) contentRefs.push(Number(m[1]));
    else { const r = refOf(page.dict, 'Contents'); if (r) contentRefs.push(r); }
    const content = contentRefs.map((r) => objs.get(r)?.stream?.toString('latin1') || '').join('\n');
    chunks.push(contentText(content, (name) => (fonts[name] ? fontInfo(fonts[name]) : null)));
  }
  if (!pages.length) {
    // Fallback: any content-looking stream.
    for (const o of objs.values()) if (o.stream && /\b(Tj|TJ)\b/.test(o.stream.toString('latin1'))) chunks.push(contentText(o.stream.toString('latin1'), () => null));
  }
  return chunks.join('\n').normalize('NFKC').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Glyph advance widths (1/1000 em) from /Widths (simple fonts) or the descendant CIDFont's /W (Type0).
function glyphWidths(dict, objs, deref) {
  const nums = (s) => String(s || '').match(/-?\d*\.?\d+/g)?.map(Number) || [];
  if (/\/Subtype\s*\/Type0/.test(dict)) {
    const dm = dict.match(/\/DescendantFonts\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/);
    let d = dm ? dm[1] : '';
    if (/R$/.test(d.trim())) d = deref(d);
    const inner = d.match(/\[\s*(\d+\s+\d+\s+R)\s*\]/);
    const cid = inner ? deref(inner[1]) : d;
    const dw = Number((cid.match(/\/DW\s+(\d+)/) || [])[1] || 1000);
    const map = new Map();
    let wTxt = '';
    const wi = cid.search(/\/W\s*\[/);
    if (wi >= 0) {
      let depth = 0, k = cid.indexOf('[', wi);
      const from = k;
      for (; k < cid.length; k++) { if (cid[k] === '[') depth++; else if (cid[k] === ']' && !--depth) break; }
      wTxt = cid.slice(from + 1, k);
    } else {
      const wr = cid.match(/\/W\s+(\d+\s+\d+\s+R)/);
      if (wr) wTxt = String(deref(wr[1])).replace(/^\s*\[|\]\s*$/g, '');
    }
    const tok = wTxt.match(/\[[^\]]*\]|-?\d*\.?\d+/g) || [];
    for (let i = 0; i < tok.length;) {
      const c = Number(tok[i]);
      if (tok[i + 1]?.startsWith('[')) { nums(tok[i + 1]).forEach((w, j) => map.set(c + j, w)); i += 2; }
      else if (tok[i + 2] !== undefined) { for (let x = c; x <= Number(tok[i + 1]) && x - c < 65536; x++) map.set(x, Number(tok[i + 2])); i += 3; }
      else break;
    }
    return (code) => map.get(code) ?? dw;
  }
  const first = Number((dict.match(/\/FirstChar\s+(\d+)/) || [])[1] || 0);
  const wm = dict.match(/\/Widths\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/);
  const widths = wm ? nums(/R$/.test(wm[1].trim()) ? deref(wm[1]) : wm[1]) : [];
  return (code) => widths[code - first] ?? 500;
}

// Lays text out from positioning operators: a new line when the baseline moves, a space only
// when the pen jumps further than the glyphs just drawn (generators often place each glyph separately).
function contentText(c, fontFor) {
  let out = '';
  let font = null, size = 10;
  let a = 1, d = 1;                    // text-matrix scale
  let lineX = 0, lineY = 0, leading = 0; // start of the current text line (user space)
  let penX = null, penY = null;          // where the last drawn glyph ended
  const nums = [];
  let arr = null;
  const tok = /\((?:\\[\s\S]|[^\\)])*\)|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|\/[^\s/\[\]()<>]+|[A-Za-z'"*]+/g;
  let m, lastName = null;
  const eff = () => Math.abs(size * d) || 10;
  const moveTo = (x, y) => {
    if (penX !== null && out && !out.endsWith('\n')) {
      if (Math.abs(y - penY) > eff() * 0.5) out += '\n';
      else if ((x - penX > eff() * 0.2 || x < penX - eff() * 2) && !out.endsWith(' ')) out += ' ';
    }
    lineX = x; lineY = y; penX = x; penY = y;
  };
  const decode = (bytes) => {
    const cm = font?.cmap;
    const step = font?.bytes || 1;
    let s = '', units = 0;
    for (let i = 0; i + step <= bytes.length; i += step) {
      const code = step === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
      units += font ? font.width(code) : 500;
      if (cm && cm.map.size) s += cm.map.get(code) ?? '';
      else if (!cm?.unknown) s += String.fromCharCode(code);
    }
    return { s, units };
  };
  const show = ({ s, units }) => {
    if (penX === null) { penX = lineX; penY = lineY; }
    out += s;
    penX += (units / 1000) * size * a;
  };
  while ((m = tok.exec(c))) {
    const t = m[0];
    if (/^-?\d*\.?\d+$/.test(t)) {
      if (arr) { const n = Number(t); if (n < -200 && !out.endsWith(' ')) arr.push({ s: ' ', units: 0 }); arr.push({ s: '', units: -n }); }
      else nums.push(Number(t));
      continue;
    }
    if (t[0] === '/') { lastName = t.slice(1); continue; }
    if (t === '[') { arr = []; continue; }
    if (t === ']') continue;
    if (t[0] === '(' || (t[0] === '<' && t.length > 2)) {
      let bytes;
      if (t[0] === '(') bytes = literalBytes(t.slice(1, -1));
      else { const hx = t.slice(1, -1).replace(/\s/g, ''); bytes = []; for (let i = 0; i < hx.length; i += 2) bytes.push(parseInt(hx.slice(i, i + 2).padEnd(2, '0'), 16)); }
      const g = decode(bytes);
      if (arr) arr.push(g); else show(g);
      continue;
    }
    const n = nums.splice(0);
    switch (t) {
      case 'Tf': font = fontFor(lastName); size = n[0] ?? size; break;
      case 'BT': a = 1; d = 1; lineX = 0; lineY = 0; break;
      case 'Tm': if (n.length >= 6) { a = Math.hypot(n[0], n[1]) || 1; d = n[3] < 0 ? -Math.hypot(n[2], n[3]) : Math.hypot(n[2], n[3]) || 1; moveTo(n[4], n[5]); } break;
      case 'TD': leading = -(n[1] || 0); // falls through
      case 'Td': if (n.length >= 2) moveTo(lineX + n[0] * a, lineY + n[1] * d); break;
      case 'TL': leading = n[0] || 0; break;
      case 'T*': moveTo(lineX, lineY - leading * d); break;
      case "'": case '"': moveTo(lineX, lineY - leading * d); break;
      case 'TJ': for (const g of arr || []) show(g); arr = null; break;
      default: break;
    }
  }
  return out;
}

function literalBytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== '\\') { out.push(s.charCodeAt(i) & 0xff); continue; }
    const n = s[++i];
    if (n === undefined) break;
    if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i]; out.push(parseInt(o, 8) & 0xff); }
    else if (n === '\r' || n === '\n') { if (n === '\r' && s[i + 1] === '\n') i++; }
    else out.push({ n: 10, r: 13, t: 9, b: 8, f: 12 }[n] ?? n.charCodeAt(0));
  }
  return out;
}
