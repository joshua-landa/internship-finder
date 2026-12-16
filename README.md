# Internship Finder

A personal internship finder that runs only on your computer. It pulls internship postings from employers' official public job boards and ranks them with explainable rules, with FDE/FDSE roles first. Each posting gets an eligibility label with quoted evidence and a difficulty label based on your profile and résumé. It also keeps a local résumé library and application tracker.

- **Local only.** The server listens on `127.0.0.1`. Your data stays in `./data` (SQLite database, résumé files, profile). Nothing is synced, and nothing is sent to an AI service.
- **No dependencies.** It needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`). There is no `npm install` step.
- **It never applies for you.** It prepares a review screen and opens the employer's official application page. It records an application only after you confirm that you submitted it yourself.

## Quick start (Windows)

1. Install Node.js 22.13+ from https://nodejs.org if `node --version` shows something older.
2. Double-click **`start.cmd`**. Your browser opens at http://127.0.0.1:4317.
   Optional: right-click `start.cmd` → *Send to → Desktop (create shortcut)* for a one-click icon.
3. On first run:
   1. **Profile**: set expected graduation, work authorization, citizenship / U.S. person status, clearance eligibility and relocation. Anything left "Not set" shows as **Needs review** and is never guessed.
   2. **Resumes**: upload one or more versions and tag them (`fde`, `swe`, `data`, `defense`, `finance`, `general`). Skills are detected locally. Add any skills the parser missed.
   3. Press **Scan now**.

Other ways to run it:

```powershell
npm start          # same as start.cmd
npm run demo       # demo mode on http://127.0.0.1:4318
npm run scan       # one scan from the command line, prints a summary
npm test           # 18 tests: matching rules, adapters, API, apply flow, exports
```

## What you get

| Area | What it does |
|---|---|
| **Jobs** | Filters, search, sort and saved views: Top FDE/FDSE, Beginner-friendly, Beginner + Stretch, Defense, Finance, Data, Remote, Needs review, Deadline soon, All levels. Each card shows why it matched, eligibility, missing profile facts, skill gaps, age/deadline, source, fetch time and a link to the original posting. |
| **Detail panel** | Score breakdown, each eligibility check with a quote from the posting, difficulty evidence, required vs preferred skills, résumé recommendation with per-job override, tracker, and full posting text. |
| **Apply flow** | Review screen showing employer, role, the résumé that will be used (preview/download), prepared fields and your saved answers. You tick "I reviewed…" before the official page opens, and tick "I submitted…" before it is tracked as Applied. |
| **Tracker** | Statuses: Interested, Applied, Interviewing, Rejected, Offer, Dismissed. Notes and dates are kept, and it exports to CSV. |
| **Resumes** | Multiple versions with tags and upload dates. Defaults by role × industry, preview/download, tailored copies (only after you review the proposed checklist; the original is never edited), and delete. |
| **Exports** | CSV of the current filtered list, a tracker CSV, and **Export backup (.zip)** with the database, profile, sources and résumés. |

## How matching works

All matching rules live in [`config/taxonomy.json`](config/taxonomy.json): title synonyms per role category, skills and their aliases, adjacent and learnable skills, and accepted, broad and unrelated majors. You can edit them in **Sources → Matching rules** without touching code.

**Eligibility** (`src/match/eligibility.js`) checks major, student status/level, graduation window, class year, citizenship/export control, clearance, sponsorship/work authorization, location, and GPA (GPA is a preference only). Equal-opportunity boilerplate ("without regard to citizenship status…") is ignored.
- **Confirmed match**: your major is named and nothing conflicts.
- **Likely match**: "related field / STEM / quantitative" wording, or no major stated.
- **Needs review**: a requirement depends on a profile fact you haven't set, or the posting lists other quantitative majors but not yours.
- **Not eligible**: the posting explicitly limits to an unrelated major, to graduate students, or conflicts with a profile fact you set. Majors given only as examples ("majors such as…") are flagged for review, not excluded.

**Difficulty** (`src/match/difficulty.js`) separates the requirements section from the preferred section. It then compares skills against your profile, projects and the selected résumé. "Any of" lists (e.g. "Python, Java, or C++") only need one of the skills.
- **Beginner-friendly**: no unmet hard requirement, and most required skills are shown, adjacent or learnable.
- **Stretch**: some gaps, or the posting prefers an internship or 1–2 years.
- **Experienced**: 3+ years, or senior-level wording.
- **Unclear**: no clear requirements to judge.

**Ranking** (`src/match/rank.js`):

| Component | Weight |
|---|---|
| Role fit (FDE highest) | 30 |
| Eligibility confidence | 25 |
| Internship / beginner fit | 15 |
| Skills fit | 15 |
| Your priority / industry preference | 10 |
| Freshness / deadline | 5 |

A missing profile fact lowers the score but never zeroes it. The score is a sorting aid, not a probability of being hired.

## Sources

The list is in `data/sources.json`, created from [`config/sources.sample.json`](config/sources.sample.json) on first run. Edit it in the **Sources** tab:

| type | token | API |
|---|---|---|
| `greenhouse` | board name from `boards.greenhouse.io/<token>` | [Greenhouse Job Board API](https://developers.greenhouse.io/job-board.html) |
| `lever` | site from `jobs.lever.co/<token>` | [Lever Postings API](https://github.com/lever/postings-api) |
| `ashby` | board from `jobs.ashbyhq.com/<token>` | [Ashby Posting API](https://developers.ashbyhq.com/docs/public-job-posting-api) |
| `careerpage` | an employer careers URL | schema.org `JobPosting` JSON-LD; robots.txt is checked first |
| `usajobs` | (optional) | [USAJOBS Search API](https://developer.usajobs.gov/); set `USAJOBS_API_KEY` and `USAJOBS_USER_AGENT` in `.env` (see `.env.example`), then enable the source |

The seeded sources were verified working in December 2026:
- **Defense:** Anduril, Palantir, Saronic, SpaceX
- **AI:** Scale AI, Anthropic, OpenAI, Sierra, Databricks
- **Finance:** IMC, Robinhood, Coinbase, Stripe, Brex, Ramp

You can also add a single posting under **Sources → Add a posting manually**. Paste a Greenhouse, Lever or Ashby link (read through the official API), or any page that robots.txt allows and that has structured job data. Otherwise, type the details yourself.

### Source limitations and scan frequency

- Only internship-like titles are kept: intern, internship, co-op, student, apprentice, fellowship and similar (configurable). Full-time roles are skipped.
- Coverage is limited to employers you add. Many large defense primes (Lockheed, Northrop, RTX…) and banks run Workday or Taleo portals without a permitted public API. Add those postings manually.
- A posting that disappears from its board is marked **closed** on the next successful scan and kept in history. A failed scan never closes anything.
- Duplicates are merged on employer + normalized title + location, canonical URL, or requisition ID. The employer's own posting is kept as the canonical record.
- Requests run one source at a time with a 1.5 s pause between sources (`requestIntervalMs`). Each board is a single API call.
- **Frequency:** once a day is plenty. Set **Profile → Scanning → every 24 hours**; scheduled scans run while the app is open. For scans when the app is closed, point Windows Task Scheduler at `node scripts\scan-once.js` in this folder.
- Text-based eligibility and difficulty extraction is heuristic. Always read the quoted evidence and the original posting.
- PDF résumé parsing is local and best-effort. It reads most Word, Google Docs and LaTeX exports, but not scanned images. Use "Extra skills" or the Profile experience section to fill gaps.

## Privacy & data

- Data folder: `./data` (change with `DATA_DIR` in `.env`). It holds `finder.sqlite`, `profile.json`, `sources.json` and `resumes/`. It is git-ignored.
- Résumé files are stored as uploaded and never modified. You can delete any version in the Resumes tab; this removes the file.
- Answers typed in the apply screen are **not** stored unless you turn on *Profile → Application helper → Store answers*. Passwords are never asked for or stored.
- The server rejects requests whose Host isn't localhost (protects against DNS rebinding). It also requires a custom header on every write (blocks cross-site requests).

## Demo mode (for a future portfolio showcase)

`start-demo.cmd` / `npm run demo` runs on port 4318 with a separate `data-demo/` folder. It uses fictional postings ([`demo/sample-postings.json`](demo/sample-postings.json)) and a fictional profile ([`config/profile.demo.json`](config/profile.demo.json)). Résumé upload, tailoring and application tracking are disabled. The demo never reads `./data`.

Before any public version:
- Keep the demo data separate from personal data.
- Keep deployment settings in environment variables (`HOST`, `PORT`, `DATA_DIR`).
- Add authentication and per-user storage before a hosted version ever handles real résumés.

## Project layout

```
server.js                  local HTTP server + JSON API (127.0.0.1)
src/config.js              env, paths, profile/sources/taxonomy files
src/db.js                  SQLite schema (node:sqlite)
src/model.js               normalized job model, dedupe keys
src/adapters/              greenhouse, lever, ashby, careerpage, usajobs, manual, demo, robots
src/scan.js                scan orchestration, dedupe, closed detection, scheduler
src/match/                 classify, eligibility, difficulty, rank
src/analyze.js             pipeline, filters, saved views
src/resumes.js, extract.js résumé library, local PDF/DOCX text extraction
src/tracker.js             tracker + guided application flow
src/exporters.js           CSV + backup zip
public/                    UI (vanilla JS, no build step)
config/                    taxonomy + sample profile/sources (no secrets)
demo/                      fictional postings
test/                      node:test suites
```
