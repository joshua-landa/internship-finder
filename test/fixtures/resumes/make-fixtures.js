// Regenerates the fictional résumé fixtures used by the parsing regression tests.
//   node test/fixtures/resumes/make-fixtures.js
// PDFs: printed from the .html files by headless Chromium (Edge/Chrome), the same engine that
// produces "Save as PDF" résumés; this script prints the command instead of running a browser.
// DOCX: built here with the structures Word and Google Docs emit (header part, runs split
// mid-word, tabs, line breaks, a table, a hyperlink, numbered bullets, numeric entities).
// Hand-made PDFs: a classic Type1/WinAnsi file and an image-only (no text) file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeZip } from '../../../src/exporters.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const w = (name, data) => fs.writeFileSync(path.join(dir, name), data);

// ---------------------------------------------------------------- DOCX
const run = (t, rpr = '') => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (...runs) => `<w:p>${runs.join('')}</w:p>`;
const bullet = (...runs) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${runs.join('')}</w:p>`;
const cell = (...paras) => `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${paras.join('')}</w:tc>`;
const body = [
  p(run('EDUCATION', '<w:b/>')),
  p(run('Harbor City ', '<w:b/>'), run('University', '<w:b/>'), '<w:r><w:tab/></w:r>', run('Expected Graduation: June 2028')),
  p(run('B.S. in Data Science, Minor in Mathematics'), '<w:r><w:br/></w:r>', run('Cumulative GPA: 3.81')),
  p(run('TECHNICAL SKILLS', '<w:b/>')),
  `<w:tbl>${`<w:tr>${cell(p(run('Languages'))) + cell(p(run('Py'), run('thon, SQL, R, Java')))}</w:tr>`}${`<w:tr>${cell(p(run('Data'))) + cell(p(run('Pandas, Spark, Airflow, dbt, Tableau')), p(run('Snowflake, PostgreSQL')))}</w:tr>`}</w:tbl>`,
  p(run('EXPERIENCE', '<w:b/>')),
  p(run('Data Engineering Intern, Example Logistics', '<w:b/>'), '<w:r><w:tab/></w:r>', run('May 2025 &#8211; Aug 2025')),
  bullet(run('Built Airflow DAGs that moved shipment events into Snowflake; cut report latency from a day to an hour.')),
  bullet(run('Partnered with the operations team to define the metrics they actually used &#8212; customer-facing work.')),
  p(run('PROJECTS', '<w:b/>')),
  p(`<w:hyperlink r:id="rId5" w:history="1">${run('Transit Delay Dashboard', '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`, run(' &#8217;25 &#8212; Python, Spark, Docker')),
  bullet(run('Processed 40M GTFS realtime records with Spark; served results through a FastAPI endpoint.')),
].join('');
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${ns}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rId9"/></w:sectPr></w:body></w:document>`;
const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${ns}>${p(run('Sam Okafor', '<w:b/><w:sz w:val="36"/>'))}${p(run('sam.okafor@example.net'), run(' | '), run('Portland, OR'))}</w:hdr>`;
const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>';
const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/transit" TargetMode="External"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>';
w('word-table.docx', makeZip([
  { name: '[Content_Types].xml', data: Buffer.from(contentTypes) },
  { name: '_rels/.rels', data: Buffer.from(rels) },
  { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRels) },
  { name: 'word/header1.xml', data: Buffer.from(headerXml) },
  { name: 'word/document.xml', data: Buffer.from(documentXml) },
]));

// ---------------------------------------------------------------- hand-made PDFs
function pdf(objects) {
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const stream = (s) => `<< /Length ${Buffer.byteLength(s, 'latin1')} >>\nstream\n${s}\nendstream`;
// Classic generator style: one Tj per line, TL/T* line advances, WinAnsi Helvetica, escaped parens.
const lines = ['Riley Chen', 'riley.chen@example.com', 'EDUCATION', 'Lakeside Institute of Technology', 'Bachelor of Science in Mathematics, Expected December 2027', 'GPA: 3.55 / 4.00', 'SKILLS', 'Python, MATLAB, SQL, Excel, Statistics', 'EXPERIENCE', 'Research Assistant \\(Applied Math Lab\\)', 'Modeled sensor noise in MATLAB and Python.'];
const content = `BT /F1 11 Tf 14 TL 72 740 Td ${lines.map((l, i) => (i ? `T* (${l}) Tj` : `(${l}) Tj`)).join(' ')} ET`;
w('classic-type1.pdf', pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
  stream(content),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
]));
// Image-only page (what a scanned résumé looks like): no text operators at all.
w('scanned-image-only.pdf', pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>',
  stream('q 612 0 0 792 0 0 cm /Im1 Do Q'),
  `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\nÿ\u0000\u0000ÿ\nendstream`,
]));

console.log('Wrote word-table.docx, classic-type1.pdf, scanned-image-only.pdf.');
console.log('To regenerate the Chromium PDFs, run for each of single-column / two-column:');
console.log('  msedge --headless --disable-gpu --no-pdf-header-footer --print-to-pdf=<dir>\\<name>.pdf file:///<dir>/<name>.html');
