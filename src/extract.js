// Best-effort, dependency-free text extraction for resumes (PDF, DOCX, TXT/MD).
// Everything runs locally; nothing is sent anywhere.
import zlib from 'node:zlib';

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
      return method === 8 ? zlib.inflateRawSync(data) : data;
    };
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

function docxText(buf) {
  const entries = unzipEntries(buf);
  if (!entries['word/document.xml']) throw new Error('word/document.xml missing');
  const xml = entries['word/document.xml']().toString('utf8');
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---- PDF: parse objects (including compressed object streams), map each page's fonts to
// their ToUnicode CMaps, then decode text-showing operators. Handles most résumés exported
// from Word, Google Docs and LaTeX. Scanned (image-only) PDFs have no text to read.
function inflate(data) {
  try { return zlib.inflateSync(data); } catch { /* fall through */ }
  try { return zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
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
  const cmapCache = new Map();
  const fontCMap = (fontNum) => {
    if (cmapCache.has(fontNum)) return cmapCache.get(fontNum);
    const f = objs.get(fontNum);
    let cm = null;
    const tu = f && refOf(f.dict, 'ToUnicode');
    if (tu && objs.get(tu)?.stream) cm = parseCMap(objs.get(tu).stream.toString('latin1'));
    else if (f && /\/Subtype\s*\/Type0/.test(f.dict)) cm = { map: new Map(), bytes: 2, unknown: true };
    cmapCache.set(fontNum, cm);
    return cm;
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
    chunks.push(contentText(content, (name) => (fonts[name] ? fontCMap(fonts[name]) : null)));
  }
  if (!pages.length) {
    // Fallback: any content-looking stream.
    for (const o of objs.values()) if (o.stream && /\b(Tj|TJ)\b/.test(o.stream.toString('latin1'))) chunks.push(contentText(o.stream.toString('latin1'), () => null));
  }
  return chunks.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function contentText(c, cmapFor) {
  let out = '';
  let cmap = null;
  let lastName = null;
  const tok = /\((?:\\[\s\S]|[^\\)])*\)|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|\/[^\s/\[\]()<>]+|[A-Za-z'"*]+/g;
  let m, arr = null;
  const decode = (bytes) => {
    if (cmap && cmap.map.size) {
      let s = '';
      for (let i = 0; i + cmap.bytes <= bytes.length; i += cmap.bytes) {
        const code = cmap.bytes === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
        s += cmap.map.get(code) ?? '';
      }
      return s;
    }
    if (cmap?.unknown) return '';
    return Buffer.from(bytes).toString('latin1');
  };
  while ((m = tok.exec(c))) {
    const t = m[0];
    if (t[0] === '/') { lastName = t.slice(1); continue; }
    if (t === 'Tf') { cmap = cmapFor(lastName); continue; }
    if (t === '[') { arr = []; continue; }
    if (t === ']') continue;
    if (t[0] === '(') { const str = decode(literalBytes(t.slice(1, -1))); if (arr) arr.push(str); else out += str; continue; }
    if (t[0] === '<' && t.length > 2) { const hx = t.slice(1, -1).replace(/\s/g, ''); const bytes = []; for (let i = 0; i < hx.length; i += 2) bytes.push(parseInt(hx.slice(i, i + 2).padEnd(2, '0'), 16)); const str = decode(bytes); if (arr) arr.push(str); else out += str; continue; }
    if (arr && /^-?\d*\.?\d+$/.test(t)) { if (Number(t) < -200) arr.push(' '); continue; }
    if (t === 'TJ') { out += (arr || []).join(''); arr = null; continue; }
    if (t === 'Tj') continue;
    if (t === "'" || t === '"') { out += '\n'; continue; }
    if (t === 'Td' || t === 'TD' || t === 'T*' || t === 'Tm' || t === 'ET') { if (!out.endsWith('\n') && !out.endsWith(' ')) out += t === 'Td' ? ' ' : '\n'; }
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
