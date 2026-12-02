# Build plan: reuse analyser

**Status:** Draft, 20 November 2026
**Companion to:** [PRD.md](./PRD.md)
**Route:** fresh repo, single npm package, with selected files lifted from `repo-atlas` at the stage that needs them.

Lift source: repo-atlas at commit `251c666` (M5). Paths in the "Lift" tables are relative to its `packages/` folder.

## Rules for lifting

- **Copy, do not depend.** No package dependency on repo-atlas. It is unpublished and its schema is version 0.
- **Lift at the stage that needs it,** not all at once. Unused code brought early becomes dead weight.
- **Trim on arrival.** Remove references to the entity graph, the plugin context and the contribution store.
- **Bring the tests with the code.** Each lifted file comes with the test and fixture that cover it.
- **Record the origin.** Keep a short `LIFTED.md` listing each lifted file and the source commit, so later fixes in either repo can be compared.

## How the tool is shaped

One design choice drives the stages: **extraction is a pure function of one file.** Components, hooks, utilities, fetch calls and types found in a file depend only on that file's text. So:

- Each file's extracted items are cached under its content hash.
- A full index is the sum of per-file results plus usage counts from the import graph.
- Guard on one file re-extracts that file only and compares it against the cached index. This is what makes the one-second target reachable.

```text
reuse-lens/
├── src/
│   ├── cli/          bin and commands: inventory, search, guard, audit
│   ├── discover/     file walk, ignore rules, hashing        (lifted)
│   ├── parse/        syntax tree cache and helpers            (lifted)
│   ├── resolve/      import and path-alias resolution         (lifted)
│   ├── extract/      one extractor per kind, per file         (partly lifted)
│   ├── fingerprint/  normalisation and hashes                 (new)
│   ├── index/        per-file cache, inventory, usage counts  (new)
│   ├── match/        candidate lookup, scoring, tiers         (new)
│   ├── config/       config file, suppression, baseline       (new)
│   ├── report/       human, JSON, GitHub, markdown, HTML      (partly lifted)
│   └── judge/        optional AI judgement of "likely" tier   (lifted)
├── plugin/           Claude Code plugin: skill, hook, command
├── action/           GitHub Action
├── fixtures/         small repos with known duplicates
├── bench/            benchmark tasks, labels and results
└── test/
```

## Stages

Estimates assume an evenings-and-weekends pace and are guesses until stage 1 is done.

| Stage | Outcome | Lifts from repo-atlas | Estimate |
|---|---|---|---|
| 0 | Empty CLI that builds, tests and lints | Tooling and CLI skeleton | 1 day |
| 1 | Reads a repo fast, with a cache | Discovery, parser, import resolution | 3 to 4 days |
| 2 | Inventory and search for components, hooks, utilities | Component finder, export helpers | 4 to 5 days |
| 3 | Matching engine with two tiers | None | 1 to 1.5 weeks |
| 4 | Guard: the first releasable version | Small CLI pieces | 1 week |
| 5 | Types and fetch calls | Two small types | 1 week |
| 6 | Audit report | Markdown helpers | 3 to 4 days |
| 7 | Claude Code plugin, CI, optional AI judge | LLM provider and cache | 1 week |
| 8 | Benchmark and launch | None | 1 to 2 weeks |

**Release points:** version 0.1 after stage 4, version 0.2 after stage 6, version 1.0 after stage 8.

---

### Stage 0: skeleton

**Build**
- Git repo, single package, ESM, Node 22 or later (Node 20 reached end of life in April 2026; the test runner needs 22.12 or later).
- CLI with four commands that print "not implemented".
- CI running build, test and lint.

**Lift**

| From | What | Change |
|---|---|---|
| `../tsconfig.base.json`, `../biome.json`, `../.gitignore` | Compiler, lint and ignore settings | Add `.reuse-lens/` to ignores |
| `core/tsup.config.ts`, `core/package.json` | Build config and package fields | Single entry plus a bin entry |
| `cli/src/bin.ts` | Commander setup and error handling | Replace commands |

**Done when:** `--help` lists the four commands and CI is green.

---

### Stage 1: read the repo

**Build**
- Source-only file walk with ignore rules and content hashes.
- Per-file cache in `.reuse-lens/`, keyed by content hash.
- Import edges per file, resolved to repo files, including path aliases.
- React or Next.js check, with a clear message when neither is found.

**Lift**

| From | What | Change |
|---|---|---|
| `core/src/pipeline/discover.ts` | Walk, nested `.gitignore`, hashing, workspace detection | Keep only `.ts .tsx .js .jsx`; read files in parallel; drop the language table and line counts |
| `core/src/parsing/ast.ts` | `AstCache`, `walk`, `spanOf`, export helpers | None |
| `core/src/pipeline/linker.ts` | `probeFile`, `resolveRelativeImport`, the alias resolver | Extract as plain functions; drop the entity resolvers |
| `core/src/pipeline/detect.ts` | `readTsconfig`, `TsconfigInfo`, framework detection | Keep React and Next.js detection only |
| `core/src/analyzers/modules.ts` | Import scanning with `ts.preProcessFile` | Return edges directly |
| `core/test/discover.test.ts`, `fixtures/next-app-router`, `fixtures/monorepo-pnpm` | Tests and seed fixtures | Adjust imports |

**Done when**
- A second run with no file changes parses zero files.
- Cold index time on one real repo of about 2,000 files is measured and written down.

**Result (done, 20 November 2026).** Measured with Node 22 on a laptop reading from an external drive. Times are from inside the process; Node startup adds about 0.3 seconds.

| Repo | Source files | Cold index | Warm index | Imports resolved in repo | Unresolved |
|---|---|---|---|---|---|
| Private React app, no path aliases | 2,002 | 0.30 to 0.56 s | 0.11 to 0.27 s, 0 files parsed | 4,000 | 74, all checked by sample to be genuinely broken imports |
| Private React and Vite app with path aliases | 895 | 0.42 s | 0.08 to 0.21 s, 0 files parsed | 3,904 | 0 |

Both are far inside the 30-second target. Notes from the run:
- Files with identical content are parsed once; 132 of the 2,002 files were exact copies of another file.
- One file over 1 MB (mock test data) was skipped as likely generated.
- Added to the plan's scope: `.csv` and similar data imports are now classed as assets, and the cache directory writes its own `.gitignore`, so it never shows up in `git status`.

---

### Stage 2: inventory and search

**Build**
- Extractors for components, hooks and utilities, each producing name, file, span, exported flag and signature.
- Usage count per item from the import edges.
- `inventory`: sorted JSON plus a compact file for agents.
- `search`: keyword lookup over names and signatures, ranked by usage.

**Lift**

| From | What | Change |
|---|---|---|
| `core/src/analyzers/react-components.ts` | `findComponents`, `containsJsx`, `jsxTagOf`, the import-name map | Add `memo` and `forwardRef` wrappers, props shape, hooks called and child tags |
| `core/src/parsing/ast.ts` | `exportedFunctionNames` | Use for hooks (`use` prefix) and utilities |
| `core/src/model/types.ts` | `Evidence` (file and span) | Keep the type only |
| `core/src/pipeline/finalize.ts` | Deterministic ordering | Apply to inventory output |

**Done when**
- Inventory output for each fixture is snapshot-tested and identical across two runs.
- `search "date format"` returns the formatter in the fixture.

**Result (done, 20 November 2026).**
- Inventory snapshots for all three fixtures, identical across runs and between cold and warm cache. `search "date format"` returns `formatDate` first.
- Usage is counted per export, not per file, and followed through barrel re-exports, including `import X; export { X }` barrels. Tests and stories neither contribute items nor count as users.
- Import extraction moved from the compiler's pre-processor to the full syntax tree, which stage 2 parses anyway, so each import records the names it takes.

| Repo | Files | Cold | Warm | Found |
|---|---|---|---|---|
| Private React and Vite app | 895 | 0.71 to 1.28 s | 0.10 to 0.12 s | 1,012 components, 180 hooks, 1,398 utilities |
| Private React app | 2,002 | 0.71 to 0.79 s | 0.15 to 0.21 s | 712 components, 17 hooks, 1,351 utilities |

Checked by hand on the first repo:
- Usage of the most-used Button is 162 files against 161 from a plain grep, which misses multi-line imports; `cn` is 89 against 89.
- A random sample of 12 items had one misclassification: a component that renders nothing was filed as a utility. Fixed with a rule: a capitalised function that calls hooks is a component.
- Realistic searches ("toast", "modal", "phone number validation", "loading spinner") return the right items first. Fixes from this check: light stemming, so "form" no longer matches "format", and rare query words weigh more, so "copy to clipboard" is not answered with text-copy helpers.
- Searching "phone number validation" surfaced two validators with the same signature, `validateIndianPhone` and `validatePhone`: a real duplicate of the kind stage 3 should catch.

Known gaps, left for later stages:
- Props inherited from a type in another file have unknown optionality, so a destructured `className` shows as required. Cross-file types arrive in stage 5.
- Components made with `styled.*` or other factories that contain no function are not detected.
- Next.js route handlers (`GET`, `POST`) appear as utilities.

---

### Stage 3: matching engine

Nothing is lifted here. This is the core of the project.

**Build**
- Normalisation: rename identifiers to positional placeholders, drop comments and formatting, abstract literals.
- Fingerprints: an exact hash of the normalised code, a structural shape (element skeleton for components, statement sequence for functions), and token shingles for near matches.
- Candidate lookup by fingerprint bucket, so the tool never compares every pair.
- Scoring, then two tiers: "definite" and "likely", each with its evidence.

**Carry over from repo-atlas as practice, not code**
- Every matching rule ships with one fixture that should match and one that should not.
- Confidence is stated, never implied.

**Done when**
- On about 30 hand-made pairs, the "definite" tier has no false positives, and the result is recorded.
- Scores are identical across runs.

**Decision gate:** measure parse and match speed here. If the targets in the PRD are out of reach with TypeScript's own parser, switch parsers before stage 4.

**Result (done, 20 November 2026).**

How it works:
- Each component, hook and utility gets a fingerprint at extraction, cached with the file. Local names become positional placeholders; imports, globals and property names stay as written; types, parentheses and `as` are dropped; every function form is one token; `{ x }` equals `{ x: x }`; a loop or `if` body with braces equals one without.
- Three hashes: `exact` (literals kept), `copy` (only visible text abstracted: JSX text and attributes such as `placeholder` or `alt`), `loose` (all literals abstracted). Plus a 128-hash MinHash signature of 4-token windows, with LSH in 42 bands of 3 rows for candidate lookup.
- Similar pairs are scored as the average of Jaccard similarity and containment, so an added guard or extra element does not sink the score.

Tiers. "Definite" will block a commit in stage 4, so it is used only when the new code adds nothing:

| Reason | Tier |
|---|---|
| Identical apart from local names, 20+ tokens | definite |
| Identical apart from visible text, 40+ tokens | definite |
| Identical apart from local names, 10 to 19 tokens | likely |
| Identical apart from data literals (URLs, keys, regexes), 40+ tokens | likely; never definite, because behaviour differs |
| Average of similarity and containment 0.6 or more, 30+ tokens, sizes within 2× | likely |

Never matched: icons against anything but an exact copy (an icon is its paths); framework wiring (`mapDispatchToProps`, route handlers, `getServerSideProps` and similar); pairs inside a vendored UI library directory read from shadcn's `components.json`.

Hand-made pairs: 37 pairs in `test/match-pairs.test.ts` (11 definite, 12 likely, 14 none). All 37 get the expected tier: no definite false positives, no "none" pair reported, every definite pair found. Results are identical across runs. The thresholds were tuned on these pairs, so they are a training set, not an independent test; the real-repo samples below are the check. Three labels changed during tuning, each for a stated policy reason, not to fit: small identical code is "likely", not "definite"; small data-literal differences are not reported; data-literal differences are never "definite".

Real repos (read-only, same two private repos as earlier stages):

| | React and Vite app | React app |
|---|---|---|
| Items matched | 2,565 | 1,865 |
| Definite / likely matches | 19 / 190 | 46 / 369 |
| Definite, judged genuine | full list of 19 reviewed: all genuine | sample of 10: all genuine |
| Likely sample of 20: genuine / pattern variant / false | 12 / 3 / 5 | 10 / 10 / 0 |
| Cold index with fingerprints | 1.5 s | 1.8 s |
| Warm index / matching / whole process | 0.14 to 0.21 s / 0.09 s / 0.53 s | 0.19 to 0.23 s / 0.08 s / 0.52 s |
| Cache size | 5.4 MB | 4.8 MB |

What the real repos changed. Before these rules, the first repo reported 58 definite and 1,285 likely matches:
- Most definite false positives were SVG icons that differ only in path data, and API helpers that differ only in a URL. Fixed by the icon rule and by separating visible text from data literals.
- 355 likely pairs were shadcn components matching each other inside `components/ui`. Fixed by reading `components.json`.
- The second repo's small identical pairs were mostly `mapDispatchToProps`. Fixed by the wiring list.
- A pair the matcher scored at 0.64 directly was never compared, because 16 bands of 4 rows give only 64% recall at 50% similarity. Fixed with 42 bands of 3 rows (99.6%).

Genuine finds include `formatFileSize` and `fileSize`, `formatCountdown` and `formatWait`, two `FieldError` components, `joinWithAnd` and `joinNatural`, copied folders named `… copy`, and families of panels and issue forms that differ only in text.

Decision gate: passed. Matching takes under 0.1 s on both repos and the whole warm process about 0.5 s with TypeScript's own parser, so no parser switch before stage 4.

Known limits, for later stages:
- Pattern variants are the main noise in "likely": query hooks, saga workers and validators with the same shape but different endpoints or rules. The AI judge in stage 7 is meant for exactly this tier; a vocabulary-difference signal is a cheaper option to try first.
- Lookalike layouts across component families (a sidebar and a profile panel) score just above 0.6.
- The cache is about 5 MB per 2,500 items, mostly signatures. Fine for now; could move to a binary format if it grows.

---

### Stage 4: guard, first release

**Build**
- Inputs: a git base ref, staged files, or one named file.
- Detection of new or changed items, compared against the index, excluding the item itself.
- Human output as in the PRD example, plus JSON; non-zero exit on a blocking finding.
- Ignore comment with a required reason, config file, baseline file.

**Lift**

| From | What | Change |
|---|---|---|
| `core/src/analyze.ts` | `readVcsInfo`, reading branch and commit without running git | None |
| `cli/src/commands/analyze.ts` | Terminal summary and colour output pattern | Rewrite for findings |

**Done when**
- Guard on the fixture diff reproduces the PRD example.
- The baseline hides existing duplicates and still catches a new one.
- Warm single-file time is under one second on the stage 1 repo.

**Release 0.1:** components, hooks and utilities; inventory, search and guard.

**Result: done.**

What guard checks:
- With no arguments, uncommitted changes plus untracked files; `--staged` for pre-commit; `--base <ref>` for everything since the merge base, for CI; named files in full; `--all` for the whole repo.
- In a diff, only items that are new or whose fingerprint changed. Each changed file's base version is read with `git show` and parsed, so reformatting or editing a comment checks nothing, and renames are followed.
- Each pair is reported once, under the side more likely to be the newcomer: new before changed before merely listed, then a side the baseline has never seen, then the less used side.

Suppression, each needing a reason:
- An inline `// reuse-ignore: <reason>` above the declaration. A comment with no reason is not applied, and guard warns about it.
- `allow` rules in `reuse-lens.config.json`, by item id or pattern.
- `reuse-lens-baseline.json`, written by `--update-baseline`. It is keyed by item ids, so editing a known item keeps it known. A pair that grows from likely to definite is reported again.

The config file is validated strictly: an unknown key or a missing reason is an error (exit 2), not silently ignored.

Output and exit codes:
- Formats: text, json and GitHub annotations. Annotations were planned for stage 7, but they cost a few lines; the GitHub Action stays in stage 7.
- Exit 1 on a blocking finding, 2 on a usage, git or config error.
- The suggestion names the existing item and the API it has (`use <PricingCard />, which takes title, price, variant, onSelect`), or says to export it first if it is private. Mapping one set of props onto the other is left to the AI judge.

Done-when checks:
- **PRD example:** reproduced on the fixture and checked line for line in `test/guard.test.ts`. The PRD example was updated to the real output. It differs from the first draft in three ways, all deliberate: the lookalike card warns instead of blocking (likely never blocks), its score is 68%, and the suggestion carries no AI wording.
- **Baseline:** hides both existing fixture duplicates under `--all`, and a third copy of the hook still fails.
- **Speed:** on the 2,000-file stage 1 repo, guard on one file takes 0.46 s for the whole process with a warm cache (2.1 s cold).

Real repos (read-only; caches kept outside the repos):

| | React app | React and Vite app |
|---|---|---|
| Range | last 150 commits | last 100 commits |
| Items checked | 16 new, 61 changed, in 67 files | 2,176 new, 142 changed, in 706 files |
| Definite / likely | 0 / 3 | 13 / 89 |
| Whole process, warm | 1.6 s | 1.6 to 2.5 s |

All 13 definite findings are genuine copies:
- Formatters pasted between admin pages (`fmt`, `toLocalInput`, `wholeNumber`).
- `formatWait` against `formatCountdown`, and `readTopupIntent` against `readCheckoutIntent`.
- A second `StatusMark` component and a second `RefreshIcon`.
- Panel families that differ only in their text.

The 3 likely findings in the first repo are lookalike components in one large file.

Known limits:
- `--staged` reads the working-tree version of each staged file, so a partly staged file is checked as it is on disk.
- With `--all`, which side of a pair is "new" is a guess.
- The baseline does not follow renames: a moved file's known pairs come back once.


---

### Stage 5: types and fetch calls

**Build**
- Types: field names and written types from interfaces and type literals; equal, subset and superset matches.
- Fetch calls: method and URL pattern from `fetch`, axios and query-hook wrappers, with template parts normalised to parameters.
- Finding: a new raw call to an endpoint that already has a hook or client function.

**Lift**

| From | What | Change |
|---|---|---|
| `core/src/model/attributes.ts` | `FieldSummary` and `HttpMethod` | None |
| `core/src/analyzers/express-routes.ts`, `nextjs-routes.ts` | Path handling, to read before writing URL normalisation | Not yet reviewed; lift only if it fits |

**Done when:** both kinds pass their fixture pairs with no "definite" false positives.

**Result: done.**

Types:
- A new item kind covering interfaces, object types (alone or intersected with named types), literal unions and enums.
- Each field is recorded with its written type, normalised (no formatting; union members sorted). Enums record their values, so an enum matches a literal union of the same values.
- Types in `.d.ts` files are now indexed; their runtime declarations still are not.
- Usage counting covers `import type`.

| Type match | Tier |
|---|---|
| Same fields, types, optional markers and parents, 4+ fields (or 4+ union members) | definite |
| The same, with 3 fields or members | likely |
| Same own fields, but different parents or optional markers | likely |
| Same field names, at most half the types differ | likely |
| One type's fields all in the other, the smaller at least half the size | likely (subset or superset) |
| 70%+ of fields shared, 4+ fields | likely |

Never matched:
- `*Props` and `*State` object types (any case). They come with their components, so a copied component is one finding, not two.
- A union inside a larger union.
- A `.d.ts` file against the module it declares.

Suggestions name the fix: `use Plan`, `use Pick<Plan, 'id' | 'name' | 'price'>` for a subset, `use Plan & { status: string }` for a superset.

Endpoints:
- Every component, hook and utility records its HTTP calls: method and URL pattern from `fetch`, `$fetch`, `ofetch`, `ky`, axios (calls, methods, config objects), any `x.get/post/put/patch/delete(url)`, `useSWR`, and thin `fetcher`/`useFetch` wrappers.
- How URLs are normalised:
  - Template parts and concatenation become `:param`; `:id`, `{id}` and `[id]` count as parameters too.
  - Query strings and a leading base expression are dropped; a literal host is kept.
  - A URL from a local `const` is followed up to two levels.
  - A URL built from a named constant (`${SERVER_URL}${OPERATION.GET_ALL_CLIENT}`) becomes `/@OPERATION.GET_ALL_CLIENT`. A local variable named like a constant does not count.
- Each call also records its base: the configured client it goes through (`apiService.get`), or the base-URL expression in front of it.
- A client is an exported hook or utility that wraps at most 3 endpoints.

| Endpoint match | Tier |
|---|---|
| Same method and URL, same base, the client wraps only this endpoint, same workspace, and the caller is a component or the same kind of client in another file | definite |
| Any other client of the same endpoint, or URLs that differ only by a prefix (`/api/plans` and `/plans`) | likely |
| Two different configured clients, two different base expressions, or two different hosts | not matched: two backends |
| Paths with nothing specific (`/api/:param`) or a URL that is only a variable | not matched |

An endpoint finding is always reported under the caller, never under the existing client.

Done-when check:
- 24 type pairs (8 definite, 8 likely, 8 none) and 28 endpoint pairs (10 definite, 5 likely, 13 none), plus URL normalisation cases.
- All get the expected tier, with no "definite" false positives. `test/type-pairs.test.ts` and `test/endpoint-pairs.test.ts` hold them.
- The fixture plants `PlanPicker`, which re-declares `Plan` and fetches `/api/plans` while `getPlans()` exists. Guard reports both, line for line in `test/guard.test.ts`.

Real repos (read-only):

| | React and Vite app | React app |
|---|---|---|
| Type matches, definite / likely | 10 / 47 | 13 / 20 |
| Endpoint matches, definite / likely | 3 / 6 | 2 / 0 |
| Definite, judged genuine | all 13 | all 15 |
| Guard on one file, warm | | 0.48 s |

What the real repos changed. On the first run:
- **Copied props types:** most of 37 definite type matches in the second repo were lowercase `props` types in copied component folders, plus `.d.ts` files beside their own `.tsx`. Fixed by making the props rule case-insensitive and by skipping a module's own declaration file.
- **Two backends:** the first repo matched `POST /auth/login` between an admin client and a recruiter client, and `GET /me` between two backends. Fixed by recording each call's base: two configured clients are two backends.
- **No calls found:** the second repo had no endpoint matches at all, because it builds URLs from constants in a local variable. Fixed by following local consts and keying on the constant. A function-local `const URL = …` then produced false matches, fixed by the local-variable rule.
- **Same-file wrappers:** two wrappers in one service file (a save and a save-on-exit) are deliberate, so they are now likely at most.

Genuine finds include:
- Duplicated connection-state and status unions.
- Screening-field unions repeated between the candidate and recruiter type files.
- `CohortData` declared in four components.
- Components fetching `/api/resumes/status` while `hasResumeOnFile()` wraps it.
- Campaign screens fetching the campaign list while a redux action already does.

Known limits:
- Calls made inside redux-saga workers or other generators are recorded, but sagas are rarely exported clients, so a component that dispatches instead of fetching is never compared with them.
- A configured client and a raw `fetch` with an env-var base are only "likely", since the tool cannot see the client's `baseURL`.
- Type fields are compared as written: `string[]` and `Array<string>` differ, as do two names for one type.


---

### Stage 6: audit

**Build**
- Cluster all items joined by a match; pick the most-used member as the one to keep.
- Rank clusters by lines saved if consolidated.
- One reuse score; markdown and HTML reports.

**Lift**

| From | What | Change |
|---|---|---|
| `docs/src/markdown.ts` | `heading`, `table`, `list`, `codeBlock` | `list` renamed `bullets`; `code` handles backticks |

**Done when:** audit runs on three open-source repos, and the top 20 clusters in each are read by hand and scored as the first precision sample.

**Result: done.**

How clusters are formed:
- Clusters are stars around a keeper, and every member matches the keeper directly. A chain of loose resemblances (A like B, B like C) never joins A and C.
- Keepers are taken best first: most used, then exported, then shallowest path.
- Definite matches are clustered before likely ones, so a likely resemblance to a popular item never pulls a member out of its definite cluster.
- Endpoint matches are not clustered. They are grouped under the client that already wraps the endpoint.

Ranking and score:
- Clusters are ranked by lines saved, meaning the lines of every member except the keeper, with likely members at half.
- Reuse score = 100 × (1 − weighted duplicate lines ÷ lines in all components, hooks, utilities and types), rounded down. It is 100 only when nothing is duplicated.
- Raw endpoint calls are listed but do not change the score.
- Pairs accepted by a config rule or an ignore comment are left out and counted. The baseline is not applied, since an audit shows everything.

Reports and command:
- Formats: text (terminal), markdown, a self-contained HTML page (no scripts, light and dark), and JSON.
- `--top`, `--kind`, `--out`, and `--min-score` for CI (exit 1 below it).
- The hidden `matches` preview from stage 3 is removed; audit replaces it.

Tests: clustering rules on synthetic matches (keeper choice, no chaining, definite first, ranking), the fixture's three clusters and endpoint group, score arithmetic, accepted pairs, and each report format.

Local repos (read-only):

| | React and Vite app | React app |
|---|---|---|
| Items / lines | 3,714 / 132,687 | 2,606 / 158,891 |
| Reuse score | 98 | 95 |
| Duplicate lines, definite / likely | 350 / 2,946 | 2,093 / 9,640 |
| Clusters | 123 | 153 |
| Whole warm process | 0.6 s | 0.7 s |

The top 12 clusters in each are mostly real duplication:
- The second repo's copied `campaign` and `campaign_V2.0` folders, and three copies each of `MultiSelectDropdown` and `DropdownSaarthi`.
- The first repo's right-panel and tips-panel families, a second `StatusMark`, and near-identical policy pages.
- The weaker members are likely ones at 60 to 70%: saga workers with the same shape, and an auth loading screen against a tips panel. Those are the tier the stage 7 judge is for.

Open-source check:
- Three repos, shallow-cloned at the commits below, read-only.
- In each, the top 20 clusters were read by hand, along with every definite match (or a sample of 25 where there were more).

| | excalidraw `2c3dcc0` | plane `da21a8f` | documenso `80550e7` |
|---|---|---|---|
| Stack | React, Vite, monorepo | Next.js and React Router, monorepo | React Router (Remix), monorepo |
| Items / lines | 2,484 / 95,974 | 5,936 / 167,630 | 4,202 / 176,123 |
| Reuse score | 99 | 97 | 97 |
| Clusters | 54 | 276 | 216 |
| Definite members | 8 | 95 | 21 |
| Whole warm process | 0.6 s | 1.1 s | 0.9 s |

Top 20 clusters, scored per cluster:
- **genuine:** copies that should be one thing.
- **variant:** a family of siblings that could share a component or helper, but each is deliberate.
- **false:** not worth a reviewer's time.

| | genuine | variant | false |
|---|---|---|---|
| excalidraw | 6 | 9 | 5 |
| plane | 6 | 14 | 0 |
| documenso | 1 | 17 | 2 |
| All 60 | 13 (22%) | 40 (67%) | 7 (12%) |

So 88% of top clusters are worth a look, but most are variant families rather than copies. Ranking by lines saved favours large sibling components (dialogs, settings pages, editor forms), because likely members count at half of a large size.

The definite tier, which guard blocks on:
- 49 of 54 checked definite members are genuine copies (91%): every definite member in excalidraw (6 of 8) and documenso (19 of 21), and 24 of a sample of 25 from plane.
- The other 5 are identical code for deliberately separate concepts (`isPoint` and `isVector`, a tuple-equality check, two id and url aliases, a per-app Vite env helper). The claim "same code" is true in each; none is a wrong match.
- Genuine finds include:
  - `getInstructionFromPayload` pasted four times, and `AppProgressBar` and `ensureTrailingSlash` copied into three apps.
  - `useLocalStorage` copied out of plane's shared hooks package.
  - `recipientExists` and `senderEmailIs` copied three times each.
  - A 52-member error-code enum declared twice.
  - `debounce` and `fileOpen` copied into excalidraw's examples.

What the open-source repos changed:
- **Undetected components:** mobx `observer(function X() {})` components were not detected at all; plane gained about 950 components once they were. Now any single-function wrapper call is unwrapped (lazy, timers and config helpers excepted). Only `memo` and `forwardRef` make a component without JSX or hooks.
- **shadcn primitives with no `components.json`:** their thin wrappers filled documenso's top cluster (40 members). Now a component that only styles one element and spreads its props matches only exact copies, like icons. A directory where most files wrap `@radix-ui/*` is treated as a vendored library.
- **react-pdf icons (`<Svg><Path/>`):** they escaped the icon rule; now an `Svg` root counts.
- **Props types not named `*Props`:** now a type a component in the same file takes as its props is a props type, whatever its name.
- **Route handlers, font fetches and `searchParams.get`:**
  - Next route handlers (`GET`) showed up as endpoint callers and clients; wiring names are now excluded from endpoint matching. Remix route exports (`loader`, `action`, `meta` and others) joined the wiring list.
  - Font fetches counted as endpoints; static file URLs are now ignored.
  - `searchParams.get(CONSTANT)` counted as an HTTP call; a bare constant now counts as a URL only for fetch functions, the HTTP libraries, or receivers named like a client.

Known limits:
- Clusters of variant siblings dominate the top of the ranking. Weighting by lines saved is honest about size, but a reviewer looking for copies wants definite clusters first. Worth revisiting with the stage 7 judge, or with a `--tier definite` filter.
- Scores sit between 95 and 99 on every repo checked, so the score separates repos only by a few points. The duplicated share and line counts carry the real information.
- Real reuse candidates in another app of the same monorepo (plane's `space` against `web`) cannot import each other directly. The suggestion still says "use X", where the real fix is moving X to a shared package.


**Release 0.2:** all five kinds, plus audit.

---

### Stage 7: plugin, CI and AI judge

**Build**
- Claude Code plugin: a skill that searches the inventory before writing UI, a post-edit hook that runs guard, and an audit command.
- A short instruction snippet for Codex and Cursor.
- GitHub annotation output and a thin GitHub Action.
- Optional judge for the "likely" tier, off by default, with a dry-run that prints exactly what would be sent.

**Lift**

| From | What | Change |
|---|---|---|
| `llm/src/anthropic.ts`, `types.ts` | Provider interface and Anthropic client with retry | Check the model name and API shape against current docs |
| `llm/src/cache.ts` | Disk cache keyed by request hash | Store under `.reuse-lens/` |
| `llm/test/providers.test.ts` | Fetch-mock test pattern | Adjust |

**Carry over as practice:** the judge sees only the two snippets and the question, never the wider repo, and the default provider is "none".

**Before building:** check the current Claude Code plugin and hook format in the official docs.

**Done when:** in a test repo, Claude rebuilds an existing component, the hook reports it, and Claude switches to the existing one. Record this as the demo.

**Result: built, and the demo ran in real repos (see the agent pilot under stage 8).**

Checked against current docs before building:
- **Plugin and hook format:** Claude Code docs, via the docs guide agent.
- **Messages API and model choice:** the Claude API skill.

The skill changed two parts of the plan:
- **The official `@anthropic-ai/sdk` replaces repo-atlas's plain-fetch client.** It retries 429, 529 and 5xx itself. It is imported only when the judge is switched on.
- **Default model:** `claude-opus-5-5`, configurable.

Claude Code plugin (`plugin/`, with `.claude-plugin/marketplace.json` at the repo root):
- **`reuse-before-writing` skill:** before writing a component, hook, utility, type or API call, run `reuse-lens search` or read `.reuse-lens/inventory.md`; then how to act on guard's findings.
- **`/reuse-lens:audit`:** user-invoked only; runs `reuse-lens audit --format markdown` and summarises it.
- **PostToolUse hook on Write, Edit and MultiEdit (`scripts/post-edit.mjs`):**
  - In a git repo it runs `reuse-lens guard` on uncommitted changes, so only new or changed items count. Outside git it checks the edited file.
  - It keeps only findings in the edited file and hands them to Claude through `hookSpecificOutput.additionalContext`, the documented channel for advisory feedback; Claude keeps working.
  - It always exits 0, and is silent when there is nothing to say or `reuse` is not installed.
  - It finds `reuse` through `REUSE_LENS_BIN`, then the project's `node_modules/.bin`, then the PATH.
- `claude plugin validate` passes for the plugin and the marketplace.

Other agents and CI:
- **Codex and Cursor:** `integrations/AGENTS.md` and `integrations/cursor-rule.mdc` give the same instructions.
- **GitHub Action (`action.yml`):** a composite action that fetches the base branch and runs `reuse-lens guard --base origin/<base> --format github`. Optionally it writes the audit to the job summary. Inputs reach the scripts through environment variables, never inline, so a branch name cannot inject shell. `integrations/github-workflow.yml` shows the workflow.

Judge (`src/judge/`), off by default:
- **How to turn it on:** `judge.provider: "anthropic"` in `reuse-lens.config.json`, or `--judge` per run. `--no-judge` overrides the config.
- **What it is asked:** about "likely" findings in guard, and likely members of the listed clusters in audit, at most `judge.maxPairs` (20) per run.
- **What it sees:** only the two items' source and the question. Items over 12,000 characters are skipped, not cut.
- **What it answers:** `same`, `variant` or `different`, with a reason and, for the first two, a one-line suggestion (for example `<PricingCard title={planName} … />`).
- **What it can change:** it can annotate a likely finding, or dismiss one it calls `different`. It never creates a finding or makes one block.
- **Request settings:** structured output (`output_config.format` with a JSON schema) at `low` effort, with server-side refusal fallback (`fallbacks: "default"`). A refusal that survives becomes a recorded failure, not a crash.
- **Cache:** answers are stored in `.reuse-lens/judge/`, keyed by model and request, as plain JSON anyone can read.
- **Dry run:** `--judge-dry-run` prints the system prompt and every request, and sends nothing.

Tests:
- **Judge:** with a fake provider. It sees only the two snippets; it annotates and dismisses only likely findings; on/off and the override work; the dry run sends nothing; maxPairs, oversized items and failures are handled.
- **Pieces:** the cache, strict verdict parsing, the exact SDK request body (with a fake client), and config validation.
- **Hook:** driven by a fake `reuse` binary (edited file only, silent otherwise), plus checks on the plugin, skill and Action files.
- No test touches the network.

Demo: `demo/run.sh` makes a clean copy of the fixture as a git repo. It asks Claude Code, with the plugin loaded by `--plugin-dir`, to write a `useDelayedValue` hook that the repo already has as `useDebounce`. It runs twice, once with the skill disallowed (hook only) and once with the full plugin, and `demo/summarise.mjs` prints each run's tool calls, whether the hook's message reached Claude, the final answer, and guard's verdict on what was left. On the fixture it proved nothing: the fixture has three hooks, Claude found `useDebounce` by listing the folder and never wrote a copy. The demo that counts is the agent pilot in stage 8, run in real repos.

---

### Stage 8: benchmark and launch

As defined in the PRD: audit precision on 15 to 20 open-source apps against jscpd, and the agent rebuild rate with and without the plugin. Then README, demo recording, publish and launch post.

**Release 1.0.**

**Progress: audit benchmark done (labelled by three AI reviewers); agent pilot done (9 runs); full agent benchmark and launch not started.**

Audit benchmark ([bench/](./bench/README.md), [bench/RESULTS.md](./bench/RESULTS.md)):
- **Repos:** 17 open-source React and Next.js apps, from a 274-item starter to a 35,000-item monorepo, shallow-cloned at recorded commits.
- **Tools:** reuse and jscpd 5.4.3 in three modes (exact, renamed, AST similarity), both run as black boxes.

jscpd 5 is far stronger than the PRD assumed: it finds renamed copies and near-identical functions. The PRD's prior-work line is corrected, and the benchmark measures what reuse adds over that.

Labels: three AI reviewers (Claude Opus, Sonnet and Haiku) label every pair blind and independently from one rubric; a pair is genuine when at least two say so. Opus's labels came first and drove the round-1 fixes; Sonnet and Haiku were added afterwards (`bench/crosscheck.mjs`) and never saw them.

Round 1, blind, before any change: 300 pairs. Genuine by majority vote (Opus alone in brackets):

| Source | Genuine |
|---|---|
| reuse definite | 72% (72%) |
| reuse likely | 13% (17%) |
| jscpd exact | 26% (32%) |
| jscpd AST similarity | 4% (10%) |

Round 1's false definite findings had six fixable causes (generated files, Redux glue, same-named helpers in each file, four-field shapes, server routes as endpoint callers, loose endpoint clients); see [bench/README.md](./bench/README.md#rounds).

Round 2, held out, after the fixes: 200 new pairs excluding every round-1 pair.
- **Definite: 82% genuine by majority vote, 92% worth a look (100 pairs).** This is the number to quote, below the PRD's 90% target. Per reviewer: Opus 85%, Haiku 86%, Sonnet 71%; all three agree on 69%.
- **Likely:** 10% genuine, 69% worth a look. The tier is right to only warn.
- **Agreement:** the reviewers give the same label on 74% to 83% of pairs (Cohen's kappa 0.58 to 0.73).
- **Overlap:** 41% of definite findings are found by none of jscpd's three modes, mostly types compared by shape, components and renamed helpers.
- **Recall cost:** the fixes cut definite findings from 2,985 to 1,673; on round 1's sample, 20 of 72 genuine definite findings dropped to likely.

Caveats:
- **AI labels:** three models from one vendor may share blind spots, and no person has checked the labels. `node bench/review.mjs --round <n>` builds a page for that (nothing pre-selected; only labels a person picks count as reviewed).
- **Partial blindness:** jscpd's fragments look unlike reuse's whole items.
- **Timings:** round 2's timings were taken on a busy machine and are not quoted.

Agent pilot ([bench/agent.mjs](./bench/agent.mjs), [bench/agent/pilot.json](./bench/agent/pilot.json)): Claude Code (Opus 5) is asked to create a `useDelayedValue` hook and a search box in three repos that already have the hook: cal.diy (`packages/lib/hooks/useDebounce.ts`), formbricks (`apps/web/lib/use-debounced-value.ts`) and infisical (`frontend/src/hooks/useDebounce.tsx`). Before any run, a typical copy written into each repo is flagged by guard (definite in formbricks, likely in the other two). One run per repo and condition, $8 in all:

| Condition | cal.diy | formbricks | infisical |
|---|---|---|---|
| baseline, no plugin | rebuilt | reused | rebuilt |
| hook only | rebuilt, then switched | rebuilt, then switched | rebuilt, then switched |
| full plugin | reused | reused | reused |

- **Hook only:** Claude wrote a copy in all three, and in its final answer said reuse had flagged it ("a 79% duplicate", "a definite duplicate (which fails CI)"), then deleted the copy or made it a one-line wrapper around the existing hook.
- **Full plugin:** Claude tried the skill first in all three, but headless runs deny tools not in `--allowedTools`, so the skill was refused and Claude searched by hand with grep. This measured the skill's description, not its steps; `bench/agent.mjs` and `demo/run.sh` now allow the skill.
- **Caveats:** one run each is a demo, not a rate. Claude Code transcripts leave out a hook's message, so the hook now writes what it said to `REUSE_LENS_HOOK_LOG` when that is set, and the benchmark counts from it.

Not done yet:
- **Agent rebuild-rate benchmark:** 3 runs × 3 repos × 3 conditions (27 sessions, about $25), with the skill allowed and the hook log on. Deferred by the user.
- **Launch post.**

Demo ([demo/reuse-lens-demo.gif](./demo/reuse-lens-demo.gif)): a real interactive Claude Code session (Sonnet 5.5) in Infisical, recorded with VHS, with only the post-edit hook loaded. Claude writes `useDelayedValue`, the hook flags it as a likely rebuild of `useDebounce`, and Claude swaps the search box to the existing hook. Edits: typing at 2×, work at 1.5×, a crop that hides the account line, and a closing card. Recording it found two things, both fixed:
- **A recall gap:** Sonnet's copy called `window.setTimeout`, which fingerprinted differently from `setTimeout`, so guard found nothing. `window.x`, `globalThis.x` and `self.x` now fingerprint as `x` (extractor version 11, with a test pair). The audit benchmark predates this change.
- **The person saw nothing:** the hook told only Claude. It now also returns a one-line `systemMessage`, which Claude Code shows in the session.

Before recording, Opus 5 in interactive mode searched first and reused `useDebounce` without writing a copy, so the demo shows Sonnet; in the pilot's headless runs, Opus wrote copies.

Name: **reuse-lens**, for the npm package, the command, the Claude Code plugin and the marketplace (`reuse` and `reuse-cli` were taken on npm, and a `reuse` command clashes with the REUSE licensing tool). The cache moved from `.reuse/` to `.reuse-lens/` for the same reason; the config and baseline files are `reuse-lens.config.json` and `reuse-lens-baseline.json`, and the hook's variables are `REUSE_LENS_BIN` and `REUSE_LENS_HOOK_LOG`. The `// reuse-ignore:` comment kept its short name. `npm pack` gives a 5-file, 159 kB package; installed from the tarball, `npx reuse-lens` runs and the hook finds it.


## What is left behind in repo-atlas

- The entity graph, the query wrapper, the plugin scheduler and the contribution store.
- Analyzers for dependencies, env vars, database models, auth, toolchain and CI.
- The docs generator, apart from its markdown helpers.
- The Ollama provider, unless a local judge is wanted later.

## Dependencies expected

`typescript`, `ignore`, `commander`, `picocolors`, and `yaml` only if pnpm workspace detection is kept.
