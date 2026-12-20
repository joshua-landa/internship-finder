# Internship Finder

A local-first data pipeline and decision tool for a student's internship search, with separate profiles for different students or majors (computer science and electrical engineering are built in).
- It ingests postings from employers' official public job-board APIs and keeps a history of every posting.
- It labels every posting with role, eligibility and difficulty, and quotes the posting text as evidence.
- It ranks the results with transparent rules. Those rules are built to be measured against human labels rather than assumed correct.

![Discover: search, filters and the detail panel with the match explanation (demo mode, fictional data)](docs/screenshots/demo-job-detail.jpg)

<sub>All screenshots come from demo mode: fictional employers, postings and profile.</sub>

## The problem

Internship postings are spread over hundreds of separate employer job boards. The details that decide whether a student can actually apply are buried in free text and phrased differently everywhere:
- degree field, graduation window, class year
- U.S. person or citizenship requirements, clearance, sponsorship
- whether "experience" means coursework or two years in industry

Aggregators flatten these details, go stale, and rank by engagement. This tool answers three questions for one person, with evidence:

1. **Which open internships fit what I want to do?** For a CS profile that means forward-deployed (FDE), software, data and quant roles; for an EE profile, power, power electronics, circuits, controls, hardware, embedded, FPGA, semiconductor, RF and test roles.
2. **Am I eligible, and if it's unclear, what exactly is unclear?** It never guesses citizenship, clearance, GPA or graduation date. If a profile fact is missing, the posting says *Needs review* and quotes the deciding sentence.
3. **How hard is it for me specifically?** Required and preferred skills are compared with the selected résumé and profile.

It runs on your own machine. It never logs in anywhere, never bypasses CAPTCHAs and never submits applications.

## What it does

| Area | Details |
|---|---|
| **Ingestion** | 53 verified employer boards (Greenhouse, Lever, Ashby). Optional USAJOBS and schema.org career pages, which are checked against robots.txt first. Idempotent upserts, per-source measurements, retries with backoff, bounded concurrency, cross-process scan lock. |
| **History** | Every posting keeps *first seen / last seen*, versions, field changes, requirement lines added or removed, and *closed* and *reopened* events. Cards show New, Updated and Reopened badges. |
| **Profiles** | Several local profiles share one posting database. Each has its own résumés, saved internships, applications, preferences, ranking weights and remembered filters. Not a login (see [Profiles](#profiles)). |
| **Matching** | 37 specific roles in three groups (CS, EE, other) on top of broad role families; a posting can carry several roles. Eligibility (Confirmed / Likely / Needs review / Not eligible) and difficulty (Beginner Friendly / Intermediate / Advanced / Highly Competitive / Unknown), each with quoted evidence. A separate 100-point match score with a visible breakdown. |
| **Résumés** | Local PDF and DOCX text extraction. Extracted skills and education are shown for review: you keep or reject each skill, add missed ones, and copy education fields to your profile one field at a time. |
| **Evaluation** | Blind labeling UI, held-out and tuning sets, precision/recall/F1 and confusion matrices (see [Evaluation](#evaluation)). |
| **Workflow** | Search with Role / Industry / Location / Difficulty dropdowns and *More filters* (date, pay, work mode, season, graduation year, citizenship, clearance, sponsorship, experience, status, minimum score). Saved list, application tracker, guided application review (you open the official page and submit yourself), CSV exports, backup. Keyboard shortcuts (`/`, `j`/`k`, `s`, `a`, `o`, `?`). |

![Settings → Data sources: schedule, pace, per-source health (demo mode)](docs/screenshots/demo-sources.jpg)

## Architecture

```mermaid
flowchart TB
  subgraph Providers["Public job-board APIs"]
    direction LR
    GH[Greenhouse]
    LV[Lever]
    AB[Ashby]
    CP["Career pages<br/>(JSON-LD, robots.txt)"]
    GH ~~~ LV ~~~ AB ~~~ CP
  end
  subgraph Ingest["Ingestion (src/scan.js, src/util.js)"]
    direction LR
    POOL["Worker pool<br/>N sources in parallel"] --> GATE["Per-host gate<br/>1 request in flight, min gap,<br/>retry + backoff + Retry-After"] --> AD["Adapters →<br/>NormalizedJob"] --> UP["Idempotent upsert<br/>content hash, dedupe,<br/>outage guard"]
  end
  subgraph Store["SQLite (node:sqlite, WAL)"]
    direction LR
    JOBS[(jobs)]
    HIST[("job_versions<br/>posting_events")]
    RUNS[("scans<br/>source_runs")]
    AN[("analysis<br/>(keyed by content stamp)")]
    EV[("eval_samples (snapshots)<br/>eval_labels (human)")]
    JOBS ~~~ HIST ~~~ RUNS ~~~ AN ~~~ EV
  end
  subgraph Match["Rules (config/taxonomy.json)"]
    direction LR
    CL[classify] --> EL[eligibility] --> DF[difficulty] --> RK[rank]
  end
  RES["Résumés + profile<br/>(PDF/DOCX extraction, human review)"]
  UI["Browser UI<br/>127.0.0.1 only"]

  Providers -- "HTTPS, respects robots.txt" --> Ingest
  Ingest -- "jobs, history, run metrics" --> Store
  Store -- "postings" --> Match
  RES -- "skills, education, profile facts" --> Match
  Match -- "scores + quoted evidence" --> Store
  Store -- "ranked list, history, metrics" --> UI
  UI -- "human labels" --> Store
```

**Data flow of one scan:**

1. **Fetch in parallel, politely.** A worker pool takes up to `concurrency` sources at a time (default 3, max 8). Each provider host still gets **one request at a time**, with a minimum gap (default 1 s). Parallelism never increases the load on any single provider.
2. **Fetch only what changed.** Greenhouse fetching is incremental:
   - It reads the light job list, which is about 10× smaller than the full-content list.
   - It keeps postings with internship-like titles.
   - It downloads a full posting only if the posting is new or its `updated_at` changed. Unchanged postings are rebuilt from the database.

   Lever and Ashby return the whole board in one request.
3. **Upsert idempotently.** Each posting is normalized and given a content hash, then the upsert decides what happened:
   - **Unchanged:** only `last_seen` moves.
   - **Changed:** a new version is stored, plus a diff event naming the changed fields and the requirement lines added or removed.
   - **Missing from the board:** the posting is marked *closed*.
   - **Back again:** the posting is marked *reopened*.
4. **Outage guard.** If a source suddenly returns zero postings, or loses more than 90% of a large board, nothing is closed and the source gets a warning instead.
5. **Measure.** Each source run writes duration, HTTP time, requests, attempts, retries, bytes and counts to `source_runs`. A failed source is recorded, never closes anything, and doesn't stop the other sources.
6. **Analyze once per profile.** Classification, eligibility, difficulty and score are stored per (profile, posting), under a key derived from everything they depend on: rule version, taxonomy, that profile, its résumés and the posting content. Only stale rows are recomputed. Freshness is applied when results are read, so stored scores don't go stale as postings age.

### Profiles

Postings, history and scan data are shared. Everything personal is per profile:

| Table | Per-profile key |
|---|---|
| `profiles` | profile facts, preferences, ranking weights (JSON), remembered filters |
| `tracker` | (`profile_id`, `job_id`): status, notes, applied date, résumé override, `saved` |
| `resumes`, `resume_defaults` | `profile_id` |
| `analysis` | (`profile_id`, `job_id`) |
| `events`, `saved_views` | `profile_id` |

Each API request runs as one profile: the browser sends `X-Profile` (or `?profile=` on plain links such as downloads), the server checks that the profile exists and falls back to the first profile otherwise, and an `AsyncLocalStorage` context carries the id through every query. The profile picker is a convenience for people sharing one computer. **It is not authentication**, so the server still binds only to `127.0.0.1`.

**Upgrading.** Schema version 6 adds profiles. Before any migration runs on an existing database, the app writes a consistent copy (`VACUUM INTO`) plus the old `profile.json` to `data/backups/before-migration-v5-to-v6-<time>/`. Existing tracker rows, résumés, defaults, views and events move to the first profile; "Interested" rows also become *saved*. New role families are set to 0 (hidden unless filtered for) on the existing profile, so its rankings don't change.

## Technology choices and tradeoffs

| Choice | Why | Cost |
|---|---|---|
| **Node.js with zero npm dependencies** (`node:sqlite`, `node:http`, `node:test`) | Nothing to install or audit, no supply chain for an app that holds a résumé, instant start | Hand-written PDF/DOCX extraction and HTTP routing. `node:sqlite` is still marked experimental. |
| **SQLite in WAL mode** | One file, transactional upserts, real indexes. The CLI scanner and the app share it safely. | Single writer, which is fine for one user |
| **Official public ATS APIs only** | Stable JSON, permitted by the providers, no scraping of logged-in pages | Workday and Taleo employers (most defense primes and banks) aren't covered and must be added by hand |
| **Rules, not ML** (`config/taxonomy.json`) | Every decision is explainable with a quote, editable without code, and measurable against labels | Recall is limited to phrasing the rules know. Evaluation is how to find where. |
| **Vanilla JS UI, no build step** | Easy to read, nothing to compile | More manual DOM code |
| **Analysis stored and keyed by its inputs** | Restarting doesn't recompute everything. Editing a rule invalidates exactly the rows it affects. | Extra table, and stored rows need versioning (`ANALYSIS_VERSION`) |

## How matching works

All vocabulary lives in [`config/taxonomy.json`](config/taxonomy.json):
- title synonyms per role category, and `roles` / `roleGroups`: 37 specific roles in CS, EE and Other groups, each with title phrases, title exclusions and description keywords
- skill domains (`cs`, `ee`) so a student is not marked down for the other discipline's tools
- skills with aliases, plus adjacent and learnable skills
- accepted and broad majors
- internship markers

You can edit it in **Settings → Data sources → Matching rules**.

**Roles** (`src/match/classify.js`). A posting is tagged with every role whose title phrase matches. Engineering titles that aren't software or business titles can also gain a role from description keywords, but only with strong evidence: at least one *strong* keyword (`inverter`, `protection relay`, `Verilog`, `oscilloscope`…) and enough total weight, counting each keyword once and ignoring boilerplate. That keeps "power users", "version control", "access control", "distributed systems" or "Power BI" from creating electrical roles; tests pin those cases. The broad family used for ranking is the matched family the active profile ranks highest, so the same posting can lead with *Software* for a CS student and *Electrical / hardware* for an EE student.

**Eligibility** (`src/match/eligibility.js`) checks:
- major, student status and degree level, graduation window, class year
- citizenship and export control, clearance, sponsorship and work authorization
- location
- GPA, which counts only as a preference

Equal-opportunity boilerplate is ignored, and every check returns a quote. The possible results:
- **Confirmed:** your major is named and nothing conflicts.
- **Likely:** "related field / STEM" wording, or no major requirement.
- **Needs review:** the result depends on a profile fact you haven't set, or the wording is ambiguous. These postings are never silently hidden.
- **Not eligible:** the posting explicitly excludes you, based on a fact you set.

**Difficulty** (`src/match/difficulty.js`) separates *required* from *preferred* sections and handles "any of" lists: "Python, Java, or C++" needs only one of them. It then compares against the active profile's skills, coursework, projects and the selected résumé. A skill from the other discipline that the student doesn't claim (Verilog on a CS posting for a CS student, React on an EE posting for an EE student) is shown as *unrelated* and doesn't count against them. Difficulty is separate from the match score:
- **Beginner Friendly:** no unmet hard requirement, and most required skills are shown, adjacent or learnable.
- **Intermediate:** a few gaps.
- **Advanced:** several gaps, a required prior internship, or 1–2 years asked.
- **Highly Competitive:** 3+ years, senior-level wording, or a PhD requirement.
- **Unknown:** not enough text to judge.

**Score** (`src/match/rank.js`):

| Component | Points |
|---|---:|
| Role fit (FDE highest) | 30 |
| Eligibility confidence | 25 |
| Internship / beginner fit | 15 |
| Skills fit | 15 |
| Employer priority / industry | 10 |
| Freshness / deadline | 5 |

Role fit uses the profile's preference for the best matching specific role, then its preference for the broad family. Each profile can change the weights in **Settings → Preferences**; they are rescaled to add up to 100. A missing profile fact lowers the score but never zeroes it. The score is a sorting aid, not a probability of being hired.

![Settings → Profile: unset facts and how many postings each one leaves in Needs review (demo mode)](docs/screenshots/demo-profile.jpg)

## Evaluation

Rule-based matching is only worth trusting once it has been measured. The **Evaluate** tab, and `scripts/eval.js`, implement a small, honest protocol:

- **Ground truth comes only from a person.** You label posting snapshots for role category, eligibility and difficulty. The labeling screen never shows the app's prediction, and a test checks that the labeling data contains none.
- **Held-out set vs tuning set.** Two disjoint sets are drawn from open postings, stratified by source (never by prediction), each with a recorded seed.
  - **eval (100 postings):** the reported numbers come only from this set.
  - **tune (50 postings):** use this one when developing rule changes.

  Sets are frozen once created, so labels stay comparable.
- **Snapshots.** Each sample stores the exact text that was labeled, so later edits or closures of the live posting don't change the ground truth.
- **Inspection is recorded.** Viewing individual held-out errors is logged, and the report states it, because tuning rules on those errors would make the held-out numbers optimistic.
- **Metrics:**
  - per-class precision, recall and F1, macro averages and accuracy
  - confusion matrices
  - one-vs-rest views of the decisions that hide postings ("Not eligible", "Other") or define the default view ("Beginner-friendly", FDE)

**Current status:** the evaluation set (100 postings from 42 employers, seed 20261216) and the tuning set (50 postings, seed 20261217) have been drawn from live data. **No labels exist yet, so there are no accuracy numbers to report.** Once labels exist, `npm run eval -- report eval` writes the report.

## Benchmarks

To reproduce, run `npm run bench`, which runs `scripts/benchmark.js`.
- Every dataset runs in its own child process against a throwaway copy.
- The real database is only read, through SQLite `VACUUM INTO`.
- Synthetic datasets are seeded, clearly labeled (`Synthetic Co NNN`, `synthetic.invalid` URLs), and shaped like real board data.
- Results go to [`benchmarks/results/`](benchmarks/results/).

Measured on Windows 11 with Node 26.15.0, a Ryzen 7 9800X3D (16 threads) and 66 GB RAM as reported by the OS, at commit `f3cb59c`. Medians are over repeated runs.

| Measurement | Real data | Synthetic 1k | Synthetic 10k | Synthetic 50k |
|---|---:|---:|---:|---:|
| Open postings | 520 | 1,000 | 10,000 | 50,000 |
| Database size | 8.9 MB | 9.1 MB | 89.5 MB | 447.4 MB |
| First ingest | — | 57 ms | 585 ms | 3.48 s (14.4k/s) |
| Re-ingest identical payload | 78 ms, 0 changed | 49 ms, 0 changed | 570 ms, 0 changed | 2.44 s, 0 changed |
| Re-ingest with 1% edited | — | 10 of 10 detected | 100 of 100 detected | 540 of 540 detected |
| Full analysis, cold | 758 ms (1.46 ms/posting) | 571 ms | 5.45 s | 26.5 s (0.53 ms/posting) |
| List all, after restart | 7.5 ms | 11 ms | 121 ms | 680 ms |
| List all, warm | 5.6 ms | 7.8 ms | 85 ms | 522 ms |
| Text search, warm | 8.0 ms | 7.2 ms | 69 ms | 366 ms |
| Job detail | 2.5 ms | 1.2 ms | 1.3 ms | 1.4 ms |
| Peak RSS | 126 MB | 162 MB | 784 MB | 2.8 GB |

**Live scans** of the real 46 boards. Figures come from the `source_runs` measurements, on the same machine over a home connection:

| Scan | Mode | Duration | Requests | Response text | Result |
|---|---|---:|---:|---:|---|
| 3 | full content, 1 source at a time | 60.9 s | 46 | 247.0 MB | 17,769 postings read, 518 internships, 309 new |
| 4 | full content, 3 in parallel | 58.8 s | 46 | 247.0 MB | 518 unchanged, 0 changed, 0 closed |
| 5 | **incremental Greenhouse**, 3 in parallel | 55.8 s | 47 | **60.1 MB** | 435 stored postings reused, 1 downloaded, 518 unchanged |

What the numbers show:
- **Scan time is limited by politeness, not by the code.** 37 of the 46 boards are on `boards-api.greenhouse.io`. At one request in flight per host with a 1 s gap, that host alone takes about 40 s. Parallelism only helps the other providers. Incremental fetching cut transfer by 76% but changed scan time little, because the per-host pacing is kept on purpose.
- **Re-scans are idempotent on real data.** Scans 4 and 5 produced zero spurious changes across 518 postings.
- **There is plenty of headroom over real use.** The real board set has 520 open internships. At 10k postings, warm list queries stay under 100 ms. At 50k, list queries take 0.5–0.7 s, but a cold analysis takes 26 s and peak memory is 2.8 GB. That is the current scaling limit (see [Limitations](#limitations)).

## Testing

```powershell
npm test                    # 82 tests, all offline
npm run check:privacy       # fails if personal data is tracked by git
node scripts/benchmark.js --no-real --sizes=1000
```

| Suite | Covers |
|---|---|
| `matching.test.js` | Classification, eligibility, difficulty and ranking rules on written postings |
| `parsing.test.js` | Résumé parsing regressions: exact text lines, skills and education from fictional fixtures (single- and two-column Chromium PDFs, a Type1 PDF, a DOCX with header, split runs and tables, an image-only PDF) |
| `fuzz.test.js` | 750 seeded corruptions of the résumé fixtures (byte flips, truncation, splices) must fail cleanly and quickly; a 200 MB DOCX zip bomb is refused |
| `contract.test.js` | Adapter contracts against **recorded real responses** from Greenhouse, Lever and Ashby (`scripts/record-fixtures.js` re-records them to catch format drift); Greenhouse incremental behavior; JSON-LD extraction |
| `ingest.test.js` | Idempotency, versioning, closed and reopened, outage guard, retries and Retry-After, per-host spacing, bounded concurrency, failure isolation, scan lock, analysis invalidation |
| `evaluation.test.js` | Hand-checked metric math, reproducible stratified sampling, disjoint frozen sets, snapshots, no prediction leakage, inspection logging |
| `api.test.js`, `security.test.js` | The real server over HTTP: résumé library, apply flow, exports, profile scoping through `X-Profile` and confirmed deletion; Host and CSRF guards; SSRF guard; body limits; read-only demo mode |
| `remote.test.js` | Remote guests over a real non-loopback connection: no access without a key, invitation cookie flags, hashed key storage, pinning to one profile despite `X-Profile`, every owner-only route refused, Host and CSRF guards, instant revocation |
| `funnel.test.js` | The guest-only port for a public proxy: loopback requests on it still need a key, the owner's port ignores the public name, the invitation cookie is `Secure` |
| `profiles-ee.test.js` | EE role detection and look-alike negatives ("power", "control", "systems", RF transmission lines), multi-role postings, discipline-aware skills, profile-aware primary family, CS ranking regression, weights, profile isolation (saved, applied, résumés, filters, analysis), facets, pay/season/state parsing |
| `migration.test.js` | A v5 database upgrades with a backup first and no lost rows; existing records belong to the first profile |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the privacy check, a syntax check and the full suite on Ubuntu and Windows with Node 22.13 and 24, plus a synthetic benchmark smoke run. It runs on every push and pull request; the first run passed on 2026-12-18.

## Privacy and security

- **Local by default.**
  - The server binds to `127.0.0.1`.
  - It refuses any request whose `Host` header isn't localhost, or one of the remote addresses you configured. This DNS-rebinding guard has no "allow any" override.
  - Every write needs a custom header (CSRF guard).
- **Your data stays in `./data`**, which is git-ignored and holds the database, profile and résumés. `npm run check:privacy`, which also runs in CI, fails if a data folder, a database, a profile, or a real-looking e-mail address or phone number is ever tracked.
- **Only job-board requests leave your machine.** There are no analytics and no AI services, and résumé parsing is local. The uploaded résumé is never modified; your corrections are stored separately.
- **Pasted URLs can't reach your network.** "Add by URL", career pages and robots.txt fetches:
  - go only to public `http(s)` addresses
  - refuse URLs with credentials, unusual ports or local hostnames
  - check every resolved IP address
  - follow redirects by hand, re-checking each hop
  - cap the response size
- **Untrusted input is bounded.**
  - JSON bodies are capped at 1 MB; résumé uploads have their own limit.
  - Decompression is capped at 20 MB per PDF stream or DOCX entry.
- **Backups contain everything personal**, so the export asks for confirmation first and says so.
- **Remote guests are opt-in and pinned to one profile** (see [Sharing with a friend](#sharing-with-a-friend)).
  - Requests from another computer, or through the guest-only port for a public proxy, are refused unless they carry a guest key; requests from this computer on the main port work as before.
  - Each key is bound to one profile. A guest can't switch profiles, manage profiles, change shared settings, start scans, add postings, use evaluation or download the all-profiles backup.
  - Only a SHA-256 hash of each key is stored. The key travels in an `HttpOnly`, `SameSite=Strict` cookie (also `Secure` behind an https address), and removing a guest revokes it on the next request.
- **Demo mode is read-only.**
  - It uses a separate data folder with a fictional profile and postings, which the server loads itself at startup.
  - Every write request is rejected, and no scheduler runs.

## Running it

Requires Node.js 22.13 or newer. There is no `npm install`.

```powershell
npm start                   # http://127.0.0.1:4317 (or double-click start.cmd)
npm run demo                # fictional, read-only demo on http://127.0.0.1:4318
npm run scan                # one scan from the command line, then exit
node scripts/scan-once.js --concurrency=3 --only=ashby-first-resonance
npm run eval -- status
```

On first run, Discover shows a three-step *Get started* card:
1. **Settings → Profile:** set major, graduation, work authorization, citizenship / U.S. person status, clearance eligibility and relocation. Anything left unset shows as *Needs review*, never guessed.
2. **Role filter:** pick the roles you want (a whole group or individual roles). Filters are remembered per profile.
3. **Résumés:** upload a résumé, then review the extracted skills and education.

Use **Refresh** at the bottom of the sidebar to fetch postings.

**Scheduled refreshes.** Set *Settings → Data sources → Refresh schedule*, for example every 24 hours. The schedule is shared by all profiles.
- Scheduled scans run **only while the app is running**.
- If a scan came due while the app was closed, one runs about a minute after the app next starts.
- To scan while the app is closed, create a Windows Task Scheduler task that runs `node scripts\scan-once.js` in this folder. The CLI and the app share a lock, so they never scan at the same time.

## Sharing with a friend

A friend can use the finder from their own computer while it runs, and keeps its data, on yours. They get their own profile and see nothing of anyone else's. Every guest needs an invitation key. There are two ways to reach your computer:

| | Friend installs | Who can reach the finder | Locks |
|---|---|---|---|
| **Public link** (Tailscale Funnel) | Nothing: any browser | Anyone on the internet | The invitation key |
| **Private network** (Tailscale on both computers) | Tailscale | Only devices you share with | Tailscale, then the key |

**Public link with Tailscale Funnel**
1. Install Tailscale on your computer, sign in, and allow Funnel for it in the admin console (`tailscale funnel` prints the link to do this the first time).
2. Add to `.env` in this folder (your machine's name is shown by `tailscale status`), then restart the finder:
   ```
   GUEST_PORT=4330
   GUEST_URL=https://your-pc.your-tailnet.ts.net
   ```
3. Publish only the guest port, never 4317:
   ```powershell
   tailscale funnel --bg 4330
   ```
4. Create a profile for your friend in **Settings → Profiles**, then an invitation link, and send it privately. It is shown only once:
   ```powershell
   npm run guest -- add "Sam" --profile=2
   ```

The guest port listens on 127.0.0.1 only, and every request on it is treated as a guest, because Funnel delivers requests from 127.0.0.1. Treat the invitation link like a password. `tailscale funnel --bg off` takes the public address down.

**Private network instead:** install Tailscale on both computers and [share your computer](https://tailscale.com/kb/1084/sharing) with your friend's account. Set `REMOTE_HOST` to your Tailscale IP (`tailscale ip -4`) in `.env` (optionally `REMOTE_HOSTNAMES` with the MagicDNS name), restart, and create the link the same way. The finder then also listens on that address, and requests from other computers need the key.

`npm run guest -- list` shows guests; `npm run guest -- remove <id>` revokes a link at once. The finder must be running on your computer whenever your friend uses it. Never point `tailscale serve`, `tailscale funnel` or any other proxy at the main port: proxied requests arrive from 127.0.0.1 and would be treated as the owner.

## Sources

The enabled boards are listed in [`config/sources.sample.json`](config/sources.sample.json). Each one answered its public API on 2026-12-16 (the electrical-engineering additions on 2026-12-18).
- **Electrical / hardware (added for EE):** Lucid Motors, Neuralink, Zipline, Zoox, Redwood Materials, Hermeus, Varda Space. A first refresh returned 47, 19, 8, 25, 1, 21 and 14 internships.
- **Defense, aerospace, manufacturing:** Palantir, Anduril, Saronic, SpaceX, Vannevar Labs, Epirus, Rocket Lab, Astranis, Relativity Space, Divergent, Formlabs, First Resonance
- **AI and data platforms:** Scale AI, Anthropic, OpenAI, Sierra, Databricks, Snowflake, ClickHouse, Fivetran, MongoDB, Datadog
- **Software:** Cloudflare, Samsara, Notion, Figma, Asana, Verkada, Lyft, Pinterest, Roblox
- **Quant and finance:** Jane Street, Hudson River Trading, IMC, Jump Trading, Optiver, DRW, Akuna, Virtu, Point72, Robinhood, Coinbase, Stripe, Affirm, Brex, Ramp

Probed but not added: Two Sigma, Citadel, SIG, Applied Intuition, Skydio, Hadrian, Shield AI (empty Lever board) and others. They had no board under a guessable name, an empty board, or the board belonged to a different company.

**First Resonance** (Ashby board `first-resonance`) is included. Its *Forward Deployed Engineering Intern (Summer 2027)* posting is detected and classified as FDE, and a contract test checks this against the recorded response.

### Electrical-engineering employers

Of the target EE employers, these are covered through the existing public integrations: **SpaceX**, **Anduril**, **Lucid Motors** (plus Rocket Lab, Astranis, Saronic, Formlabs, Relativity Space, Samsara and the additions above, which all post EE internships).

These have no public Greenhouse, Lever or Ashby board (checked 2026-12-18) and run Workday, Taleo, iCIMS or their own portals, so they are not scraped: Tesla, NVIDIA, AMD, Intel, Texas Instruments, Analog Devices, Qualcomm, Siemens, Schneider Electric, ABB, Eaton, GE Vernova, Southern California Edison, PG&E, LADWP, Northrop Grumman, Lockheed Martin, RTX (Raytheon), Boeing, Rivian, Rockwell Automation and Boston Dynamics. Add individual postings from them with **Settings → Data sources → Add a single posting**.

## Limitations

- **No accuracy numbers yet.** The evaluation pipeline is complete and tested, but the 100 held-out postings haven't been labeled. Until they are, matching quality is unmeasured.
- **Rules have rule-shaped recall.** Unusual phrasing can be missed, for example a clearance requirement mentioned only in a benefits paragraph. The *Needs review* label and the quotes are the safety net, not a guarantee.
- **Coverage is limited to public ATS boards.** Workday, Taleo and iCIMS portals, used by most defense primes, banks, utilities and large semiconductor companies, aren't supported. That leaves most of the target EE employers out (see the list above). Postings from them have to be added manually.
- **EE role detection is new and unlabeled.** It was checked by hand against the live postings and by tests, but not yet measured with the evaluation protocol. The evaluation labels still use the broad role families.
- **Résumé extraction is heuristic.**
  - Text PDFs from Word, Google Docs, Chromium and LaTeX work, and so does DOCX.
  - Scanned, image-only PDFs yield no text, and the app says so.
  - Unusual font encodings may produce garbled words. This is why the review step exists.
- **There is a scale ceiling.** At 50k postings, a cold analysis takes 26 s and peaks near 2.8 GB RSS, because analysis results are held in memory for fast listing. That's fine for one person's search (hundreds of postings) but not designed for a multi-user service.
- **The SSRF guard has a known gap.** A DNS server that answers differently between the check and the fetch (DNS rebinding) could still redirect a request. The exposure is limited because the app only fetches URLs you paste yourself.
- **Profiles are not accounts.** Anyone who can open the app can switch to any profile. There is no authentication, so don't expose it to a network. A hosted version would need real accounts, per-user storage and a new threat model (see below).

## Adding a friend's profile and résumé

1. Open the profile menu at the bottom of the sidebar → **Add or manage profiles** (or **Settings → Profiles**).
2. Enter a name, choose **Start from: Electrical Engineering** (or Computer Science / Other), and click **Create profile**. The app switches to it. Nothing from other profiles is copied.
3. In **Settings → Profile**, fill in major, expected graduation, work authorization and the other eligibility facts, plus skills and coursework the résumé may miss.
4. In **Résumés**, drop the résumé file, then click **Review extraction** to keep or reject detected skills.
5. In **Discover**, adjust the Role filter. Fine-tune ranking in **Settings → Preferences** (roles, industries, weights).

Switching profiles never mixes saved internships, applications, résumés or filters.

## Remote access for a friend

Nothing is deployed, and the server deliberately refuses anything but localhost. Recommended options, safest first:

1. **They run their own copy.** Clone the repository on their computer and run `npm start`. Their data never leaves their machine. Best for privacy, no new attack surface.
2. **Share over a private network (Tailscale or similar).** Keep the app bound to localhost and put an authenticating proxy in front of it on your tailnet (for example `tailscale serve` with access limited to your friend's account). The Host check needs a small, explicit allow-list change for the tailnet name. Only invited devices can reach it, but because profiles aren't accounts, your friend could open your profile. Acceptable only between people who trust each other.
3. **A public deployment** needs real work first: user accounts with passwords or OAuth, every query scoped by the signed-in user instead of a client-chosen profile id, encrypted storage for résumés, HTTPS, rate limits and a data-deletion path. A profile dropdown alone must never be treated as authentication.

## Project layout

```
server.js                   local HTTP server + JSON API (127.0.0.1)
src/config.js               env, paths, profile/sources/taxonomy files
src/db.js                   SQLite schema + versioned migrations
src/util.js, netguard.js    polite HTTP (per-host gate, retries), SSRF guard
src/adapters/               greenhouse (incremental), lever, ashby, careerpage, usajobs, manual, demo, robots
src/scan.js, history.js     scan pipeline, upserts, history/diffs, scheduler, lock
src/profiles.js             profiles, active-profile context (AsyncLocalStorage), templates, saved filters
src/match/                  classify (families + roles), eligibility, difficulty (levels), rank (weights), posting (pay, season, state)
src/analyze.js              per-profile stored analysis, filters, facets, sorting
src/evaluation.js           sampling, labels, metrics, reports
src/resumes.js, extract.js, education.js   résumé library, PDF/DOCX extraction, review
src/tracker.js, exporters.js               per-profile tracker and saved list, guided apply, CSV/backup
public/                     UI (vanilla JS modules): app (shell, router), discover, dropdown, apply, pages, settings, core
scripts/                    scan-once, eval, benchmark, synthetic, record-fixtures, check-privacy
config/                     taxonomy, profile templates, sample/demo profile and sources (no personal data)
test/                       node:test suites + fictional fixtures
docs/screenshots/           demo-mode screenshots (fictional data)
```

## Development note

AI-assisted development tools were used while building this project.
