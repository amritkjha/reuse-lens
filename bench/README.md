# Audit benchmark

How precise is `reuse-lens audit`, and what does it find that jscpd, the standard duplicate detector, does not?

## Repos

17 open-source React and Next.js apps, listed in [repos.json](./repos.json). They were chosen for spread (from a small Next.js starter to large monorepos), activity and licence. Each is shallow-cloned at the commit recorded in `results/<repo>.json`. Nothing from private code is in this benchmark.

## Runs

`node bench/run.mjs <clones-dir> <work-dir> --round <n>` runs both tools as black boxes on the same checkout:

- **reuse:** `reuse-lens audit --format json --no-cache` (a cold run).
- **jscpd 5.4.3:** limited to TypeScript and JavaScript, with the same exclusions (dependencies, build output, tests, stories). Three configurations:
  - `exact`: defaults.
  - `renamed`: `--ignore-identifiers`.
  - `ast`: `--similarity`, function pairs whose normalised syntax trees score 0.8 or more.

The semantic mode was not run: it needs a separate 548 MB model download and is marked experimental.

A reuse finding is "also found" by a jscpd configuration when one jscpd clone covers at least half of the lines of both items.

## Labels

`node bench/sample.mjs <clones-dir> --round 1` draws 300 pairs:

| Source | Pairs |
|---|---|
| reuse, definite | 100 |
| reuse, likely | 100 |
| jscpd, exact | 50 |
| jscpd, ast | 50 |

The pairs are spread round-robin across repos, in a fixed pseudo-random order. Each is labelled **blind**: the labeller sees two pieces of code and the repo, never the tool, tier or score.

- **genuine:** the two should be one thing; consolidating them is the right change.
- **variant:** deliberate siblings of one pattern; they could share code, but each serves its own purpose.
- **false:** not worth a reviewer's time (boilerplate, configuration, lookalikes).

Blindness is partial. jscpd's exact clones are often fragments (a run of lines starting mid-function), while reuse always reports whole declarations, so the shape of a pair can hint at its source. jscpd's AST pairs are whole functions, like reuse's.

Labels come from a panel of three AI reviewers, each labelling every pair blind and independently from the rubric above:
- **Claude Opus** wrote the first labels (`round<n>/labels.json`), as subagents.
- **Claude Sonnet** and **Claude Haiku** labelled the same pairs with `node bench/crosscheck.mjs --round <n> --reviewer <model>` (`round<n>/labels-<model>.json`). They never saw the first labels, the tool or the tier.

The reported precision is the **majority vote**: a pair counts as genuine when at least two of the three call it genuine. `RESULTS.md` also gives each reviewer's own numbers, the share where all three agree, and pairwise agreement with Cohen's kappa (0.54 to 0.74, moderate to substantial). The reviewers are three models from one vendor, so they may share blind spots; no labels have been checked by a person. `node bench/review.mjs --round <n>` builds a local page for a person to label pairs, with nothing pre-selected; only pairs a person picks are marked `reviewed`.

## Rounds

Round 1 measured the tool as it was, blind, before any change. Reading round 1's false definite findings showed six fixable causes, all general rules:

- **Generated and minified files:** skipped by path (`*.generated.*`, `__generated__/`), by a header marker (`@generated`, `DO NOT EDIT`), or by minified line length.
- **Redux connect glue in all its spellings:** `makeMapStateToProps` and the like are treated as wiring.
- **Same-named helpers in each file:** identical code in two files that calls helpers declared in its own file is at most likely, since the helpers are not compared.
- **Four-field shapes:** identical types need five fields or members to be definite.
- **Server route modules:** `pages/api/**` and `app/**/route.*` are excluded from endpoint matching.
- **Endpoint clients:** a client must be a thin wrapper (200 tokens at most); a bare base constant (`BASE_PATH`) is not an endpoint; a hook or function wrapping several endpoints is not a second copy of a client.

Tuning on round 1's labels and then quoting round 1 would grade the tool on its own training set. So round 2 re-ran everything with the fixed rules and drew a fresh sample (100 definite, 100 likely reuse findings) that excludes every round-1 pair, labelled blind in the same way. **Round 2 is the precision to quote**; round 1 is kept as the before picture. jscpd did not change, so its round-1 numbers stand.

`node bench/score.mjs` writes [RESULTS.md](./RESULTS.md).

## Published files

Per round: `round<n>/results/summary.json`, `round<n>/key.json` (which tool and tier produced each pair, with locations) and `round<n>/labels.json`; plus `RESULTS.md`. Code is not copied into the repo; every location points to a pinned commit. The `*.local.*` files (per-repo pair lists, blind batches with code, the review page) are large or hold code, and stay local.

## Agent runs

`node bench/agent.mjs <clones> <work> --runs n [--repos a,b] [--conditions a,b]` asks Claude Code to create a `useDelayedValue` hook and a search box in repos that already have that hook (cal.diy, formbricks, infisical), under three conditions: no plugin, the post-edit hook only (skill disallowed), and the full plugin. Each run works in the clone itself and resets it afterwards. `--check` first writes a typical copy into each repo and runs guard, without Claude, to confirm reuse would flag it.

A run is scored from the files it leaves and its transcript: **rebuilt** (a new timer-based hook remains), **rebuilt, then switched** (it wrote one, then used the existing hook), **reused** (it used the existing hook from the start). The hook's messages are counted from `REUSE_LENS_HOOK_LOG`, because Claude Code transcripts leave out a hook's message. Results go to `agent/results.json`; the 9-run pilot, with its known gaps, is in `agent/pilot.json`.
