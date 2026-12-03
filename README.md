# reuse-lens

Finds the components, hooks, utilities, fetch calls and types that agent-written frontend code rebuilds instead of reusing.

![Claude Code writes a hook that already exists, reuse-lens flags it, and Claude switches to the existing one](https://raw.githubusercontent.com/amritkjha/reuse-lens/main/demo/reuse-lens-demo.gif)

*A real Claude Code session (Sonnet 5.5) in [Infisical](https://github.com/Infisical/infisical)'s open-source repo, sped up: asked for a new `useDelayedValue` hook, Claude writes one; the reuse-lens hook flags it as a rebuild of the existing `useDebounce`, and Claude switches to that.*

**Status:** published on [npm](https://www.npmjs.com/package/reuse-lens), with a GitHub Action and a Claude Code plugin. Stages 1 to 7 of [PLAN.md](./PLAN.md) are built; stage 8's audit benchmark and a 9-run agent pilot are done. In the pilot, Claude Code without the plugin copied an existing hook in 2 of 3 real repos; with only the post-edit hook it copied it in all 3 and switched to the existing one after the warning; with the full plugin it reused the existing hook in all 3.

**Benchmark:** on a blind, held-out sample from 17 open-source React apps, three independent AI reviewers (Claude Opus, Sonnet and Haiku) judged **82% of definite findings genuine rebuilds** by majority vote, and 92% worth a look. On the same rubric, jscpd's exact clones scored 26% and its AST near-misses 4%. 41% of definite findings are not found by jscpd in any of its three modes. Method, per-reviewer numbers and agreement: [bench/RESULTS.md](./bench/RESULTS.md). See [PRD.md](./PRD.md) for the full plan.

## Install

```bash
npm install --save-dev reuse-lens    # or run it once: npx reuse-lens audit
```

## Commands

```bash
reuse-lens inventory              # index components, hooks, utilities and types; writes .reuse-lens/inventory.json and .md
reuse-lens search "date format"   # find existing pieces by keyword before writing new ones
reuse-lens guard                  # check uncommitted changes for rebuilds of existing code
reuse-lens audit                  # cluster existing duplicates, rank them and give a reuse score
```

`reuse-lens guard` checks only items that are new, or whose code changed, and exits with 1 when it finds a "definite" rebuild. "Likely" rebuilds are printed as warnings. It catches:

- **Components, hooks and utilities** rebuilt under another name, or differing only in visible text.
- **Types** re-declared with the same shape (definite), or as a subset or superset of an existing one (likely, with a `Pick<…>` or `&` suggestion).
- **Raw HTTP calls** to an endpoint that an exported hook or client function already wraps, through the same client or base URL.

| Option | What it checks |
|---|---|
| *(none)* | Uncommitted changes, staged or not, and untracked files |
| `--staged` | Staged changes only, for a pre-commit hook |
| `--base main` | Everything since the merge base with `main`, for CI |
| `<files…>` | The named files, in full |
| `--all` | Every item in the repo |

Other options: `--format text|json|github`, `--fail-on definite|likely|never`, `--verbose` (show allowed findings).

### Audit

`reuse-lens audit` clusters every duplicate in the repo around the item to keep (the most used one), ranks clusters by the lines consolidating them would save, and lists raw calls to endpoints that a client already wraps. The reuse score is the share of lines in components, hooks, utilities and types that is not a rebuild, with likely rebuilds counted at half.

```bash
reuse-lens audit --format html --out reuse-lens-audit.html   # also markdown, json; text by default
reuse-lens audit --min-score 90                          # exit 1 below 90, for CI
```

### Claude Code plugin

The hook needs the `reuse-lens` command: install it in the project (`npm install --save-dev reuse-lens`) or globally. The plugin in `plugin/` makes Claude search the inventory before writing UI code, and runs `reuse-lens guard` after every edit, feeding rebuilds back to Claude so it switches to the existing code. `/reuse-lens:audit` summarises the repo's duplicates.

```bash
claude plugin marketplace add amritkjha/reuse-lens
claude plugin install reuse-lens@reuse-lens
claude --plugin-dir ./plugin                 # or load it for one session from a clone
```

For Codex and Cursor, copy `integrations/AGENTS.md` or `integrations/cursor-rule.mdc`.

### CI

`action.yml` is a GitHub Action that runs guard on pull requests and annotates the diff; see `integrations/github-workflow.yml`. Check out with `fetch-depth: 0`, since guard diffs against the merge base.

### AI judge (optional)

Off by default. With `"judge": { "provider": "anthropic" }` in `reuse-lens.config.json`, or `--judge`, guard and audit ask Claude about "likely" findings only. It can dismiss a lookalike or add a suggestion, never create or escalate a finding. It sees only the two snippets and the question; `--judge-dry-run` prints exactly what would be sent. Credentials come from `ANTHROPIC_API_KEY` or an `ant auth login` profile; the model defaults to `claude-opus-5-5` (`judge.model`), at most `judge.maxPairs` (20) pairs per run, answers cached in `.reuse-lens/judge/`.

### Allowing a duplicate

Three ways, each needing a reason:

1. **A comment** directly above the declaration: `// reuse-ignore: kept separate for the legacy bundle`.
2. **`reuse-lens.config.json`** at the root:
   ```json
   {
     "failOn": "definite",
     "exclude": ["src/generated/**"],
     "allow": [
       { "item": "src/hooks/useDelay.ts#useDelay", "with": "src/hooks/useDebounce.ts#useDebounce", "reason": "migration in progress" },
       { "item": "src/legacy/**", "reason": "frozen code" }
     ]
   }
   ```
   `item` and `with` are item ids (`<file>#<name>`) or patterns; a pattern without `#` covers every item in matching files.
3. **A baseline** of existing duplicates, so adopting guard does not fail on day one: `reuse-lens guard --update-baseline` writes `reuse-lens-baseline.json`; commit it. A pair in the baseline is reported again only if it grows from likely to definite.

## Development

Requires Node 22 or later.

```bash
npm install
npm run check      # lint, typecheck, test, build
node dist/bin.js --help
```

## Licence

MIT
