// Résumé parsing regression tests over fictional fixtures (test/fixtures/resumes).
// The Chromium PDFs place every glyph with its own positioning operator, which is what broke
// word spacing before; the DOCX uses a header part, split runs, tabs, breaks and a table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractText, wordXmlText } from '../src/extract.js';
import { proposeEducation } from '../src/education.js';
import { findSkills } from '../src/match/difficulty.js';
import { getTaxonomy, mergeSampleSources } from '../src/config.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'resumes');
const read = (f) => extractText(fs.readFileSync(path.join(dir, f)), f);
const skills = (text) => findSkills(text, getTaxonomy()).map((s) => s.skill).sort();
const values = (e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v.value]));

const CASES = {
  'single-column.pdf': {
    lines: ['Alex Rivera', 'Northridge State University Expected May 2028', 'Languages: Python, Java, C++, SQL, TypeScript, JavaScript',
      'Built a Python ETL pipeline that loaded 2M production records per day into PostgreSQL.', 'Cleaned and analyzed public flight telemetry; wrote SQL queries for anomaly reports.'],
    skills: ['AWS', 'Algorithms', 'C++', 'Docker', 'ETL', 'Git', 'Java', 'JavaScript', 'Linux', 'Node.js', 'Pandas', 'PostgreSQL', 'Python', 'REST APIs', 'React', 'SQL', 'TypeScript'],
    education: { school: 'Northridge State University', degreeLevel: 'bachelor', major: 'Computer Science', expectedGraduation: '2028-05', gpa: 3.62 },
  },
  'two-column.pdf': {
    lines: ['Jordan Lee', 'Valley Polytechnic University', 'B.S. Computer Engineering', 'Wrote C++ drivers for a sensor board and unit tests in Python.'],
    skills: ['C', 'C++', 'Embedded', 'Git', 'Kafka', 'Kubernetes', 'Linux', 'MATLAB', 'Python'],
    education: { school: 'Valley Polytechnic University', degreeLevel: 'bachelor', major: 'Computer Engineering', expectedGraduation: '2027-12', gpa: 3.4 },
  },
  'word-table.docx': {
    lines: ['Sam Okafor', 'Harbor City University\tExpected Graduation: June 2028', 'Languages \tPython, SQL, R, Java', 'Data Engineering Intern, Example Logistics\tMay 2025 – Aug 2025',
      'Transit Delay Dashboard ’25 — Python, Spark, Docker'],
    // 'Communication' comes from “customer-facing”; Tableau maps to Data Visualization; a bare “R” is deliberately not matched.
    skills: ['Airflow', 'Communication', 'Data Visualization', 'Docker', 'FastAPI', 'Java', 'Pandas', 'PostgreSQL', 'Python', 'SQL', 'Snowflake', 'Spark', 'dbt'],
    education: { school: 'Harbor City University', degreeLevel: 'bachelor', major: 'Data Science', minors: ['Mathematics'], expectedGraduation: '2028-06', gpa: 3.81 },
  },
  'classic-type1.pdf': {
    lines: ['Riley Chen', 'Lakeside Institute of Technology', 'Research Assistant (Applied Math Lab)'],
    skills: ['Excel', 'MATLAB', 'Python', 'SQL', 'Statistics'],
    education: { school: 'Lakeside Institute of Technology', degreeLevel: 'bachelor', major: 'Mathematics', expectedGraduation: '2027-12', gpa: 3.55 },
  },
};

for (const [file, exp] of Object.entries(CASES)) {
  test(`extracts ${file}: lines, spacing, skills and education`, () => {
    const { text, note } = read(file);
    assert.equal(note, '');
    const lines = text.split('\n');
    for (const l of exp.lines) assert.ok(lines.includes(l), `missing line ${JSON.stringify(l)} in:\n${text}`);
    // No letter-spaced words ("P y thon") anywhere.
    assert.doesNotMatch(text, /\b[A-Za-z] [a-z] [a-z]\b/);
    assert.deepEqual(skills(text), [...exp.skills].sort());
    assert.deepEqual(values(proposeEducation(text)), exp.education);
  });
}

test('image-only PDF yields a clear note instead of guesses', () => {
  const { text, note } = read('scanned-image-only.pdf');
  assert.equal(text, '');
  assert.match(note, /Could not read much text/);
  assert.deepEqual(proposeEducation(text), {});
});

test('education is only proposed when clearly stated', () => {
  assert.deepEqual(proposeEducation('Jane Doe\nSKILLS\nPython, SQL'), {});
  const e = proposeEducation('EDUCATION\nState College\nCoursework in statistics');
  assert.equal(e.school.value, 'State College');
  assert.equal(e.expectedGraduation, undefined);
  assert.equal(e.gpa, undefined);
  // A date range is employment, not a graduation date.
  assert.equal(proposeEducation('EDUCATION\nNorth University, B.S. Biology, Aug 2021 – May 2023').expectedGraduation, undefined);
  // GPA on another scale is not converted.
  assert.equal(proposeEducation('EDUCATION\nNorth University\nGPA: 4.6/5.0').gpa, undefined);
  for (const v of Object.values(proposeEducation(fs.readFileSync(path.join(dir, 'single-column.html'), 'utf8').replace(/<[^>]+>/g, '\n')))) assert.ok(v.quote);
});

test('Word XML: split runs join, table cells stay on one line, entities decode', () => {
  const xml = '<w:p><w:r><w:t>Py</w:t></w:r><w:r><w:t>thon</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>R&amp;D &#8212; ok</w:t></w:r></w:p>';
  assert.equal(wordXmlText(xml), 'Python\nA \tB C\nR&D — ok');
});

test('new sample sources merge once; a source the user removed is not re-added', () => {
  const sample = { concurrency: 3, sources: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
  let saved = null;
  const cfg = mergeSampleSources({ sources: [{ id: 'a', enabled: false }, { id: 'x' }] }, sample, (c) => (saved = c));
  assert.deepEqual(cfg.sources.map((s) => s.id), ['a', 'x', 'b', 'c']);
  assert.equal(cfg.sources[0].enabled, false, 'user edits are kept');
  assert.ok(saved);
  cfg.sources = cfg.sources.filter((s) => s.id !== 'b');
  saved = null;
  const again = mergeSampleSources(cfg, sample, (c) => (saved = c));
  assert.deepEqual(again.sources.map((s) => s.id), ['a', 'x', 'c']);
  assert.equal(saved, null, 'nothing to save the second time');
});
