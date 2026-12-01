# Reuse analyser for agent-written frontend code

**Status:** Draft, 20 November 2026
**Working name:** `reuse` (final name is an open decision)
**Form:** CLI plus Claude Code plugin

## Problem

Coding agents write new code faster than they read existing code, so they rebuild components, hooks, fetch calls and types that the repo already has. Existing duplicate detectors look for copied text. Agents do not copy; they rewrite the same thing with different names, so those tools miss it.

## Users

- **Developer** using a coding agent in a React and TypeScript repo.
- **Reviewer or lead** who wants rebuilds blocked before review.
- **The agent itself**, which reads the inventory and receives the guard's findings.

## Scope of version 1

React with TypeScript, in Next.js and Vite projects. One repo at a time.

## Functional requirements

| # | Requirement | Detail |
|---|---|---|
| F1 | **Inventory** | Index components, hooks, utilities, data-fetching calls and types, each with path, signature and how many files use it. Output as JSON and as a compact file for agents. Includes a search command, so an agent can ask "is there a date formatter?" without loading the whole index. |
| F2 | **Guard** | Check a diff, staged files or one file against the inventory. Report each rebuild with the existing path, a similarity score, the evidence and a suggested replacement. Non-zero exit on a blocking finding. |
| F3 | **Audit** | Scan the whole repo, cluster existing near-duplicates, rank them by consolidation value and give one reuse score. Markdown and HTML report. |
| F4 | **Matching per kind** | Components by structure, props and hooks used. Hooks and utilities by normalised code and signature. Fetch calls by method and URL pattern. Types by field shape, including subset and superset. |
| F5 | **Two tiers** | "Definite" findings block; "likely" findings warn. AI may only judge the "likely" tier and can never create a finding. |
| F6 | **Suppression** | Inline ignore comment with a reason, a config allowlist, and a baseline file so existing duplicates do not fail CI on day one. |
| F7 | **Claude Code plugin** | A skill that makes Claude search the inventory before writing UI, a post-edit hook that runs guard and feeds findings back, and a command for audit. Plus a snippet for Codex and Cursor. |
| F8 | **CI output** | JSON and GitHub annotation formats, and a thin GitHub Action. |

### Example guard output

Actual output on the fixture, with the two rebuilds uncommitted (test/guard.test.ts checks it line for line). The renamed hook blocks; the lookalike card only warns, since "likely" never blocks by default. Wording a better replacement, such as `<PricingCard variant="compact" />`, is the AI judge's job in stage 7.

```text
$ reuse-lens guard
reuse-lens guard: 2 new items in 2 changed files (uncommitted)
✗ src/hooks/useDelay.ts:4 useDelay (new)
  same behaviour as useDebounce (src/hooks/useDebounce.ts:4)
    same number of parameters (2)
    both use clearTimeout, setTimeout
  → use useDebounce(value, delay)
! src/features/billing/PlanCard.tsx:13 PlanCard (new)
  68% match with PricingCard (src/components/PricingCard.tsx:11)
    81% of the smaller one's structure appears in the other
    both render Button, Card
    same number of props (4)
  → use <PricingCard />, which takes title, price, variant, onSelect

1 rebuild found, 1 possible rebuild, 0 allowed
```

## Where AI comes in

The engine needs no AI. It parses the code, builds the inventory and scores similarity by structure, which is fast, free and repeatable. AI is used only to judge the "likely" tier and to word the suggested replacement. It is supplied in one of three ways:

- **Inside the agent the user already has:** the plugin hands candidates to Claude, so no key is needed. This is the default path.
- **Own API key:** for teams that want the judgement in CI.
- **No AI:** the tool still works; "likely" findings stay as warnings.

The own-key judge is off by default, sees only the two snippets and the question, can dismiss or annotate a "likely" finding but never create or escalate one, and has a dry run that prints exactly what it would send. Its default model is `claude-opus-5-5`, set in `reuse-lens.config.json`.

## Non-functional requirements

- **Deterministic:** same input, same output, no network by default, no telemetry.
- **Fast:** guard on one file in under 1 second with a warm cache; full index of a 2,000-file repo in under 30 seconds. These are targets to validate.
- **Precise:** at least 90% of blocking findings correct on a labelled set. False alarms kill adoption faster than misses.
- **Zero config:** works with `npx` and no setup; a config file only for overrides.

## Out of scope

- Raw colours and off-token values, since other linters cover them.
- Bundle size, speed, accessibility and visual regression.
- Automatic refactoring; version 1 only points to the existing piece.
- Vue, Svelte, Angular, backend code and cross-repo detection.

## Deliverables

1. npm package with inventory, guard and audit.
2. Claude Code plugin, published to a plugin marketplace.
3. GitHub Action.
4. README with a short demo recording.
5. Benchmark report with the labelled data published.
6. One launch post.

## Benchmark

This produces the number that goes on the resume.

- **Audit accuracy:** run on 15 to 20 open-source React apps, hand-label 200 findings, publish precision, and compare against jscpd, the standard copy-paste detector, as the baseline.
- **Agent rebuild rate:** about 50 tasks where an existing piece should be reused, run with and without the plugin. The headline is "rebuilds cut from X% to Y%".

## Success measures

- Blocking precision of 90% or more.
- A measured drop in agent rebuild rate.
- npm weekly downloads and plugin installs.
- At least one outside repo running it in CI.

## Milestones

Rough estimates at an evenings-and-weekends pace.

| Phase | Content | Estimate |
|---|---|---|
| 1 | Inventory, components and hooks matching | 2 weeks |
| 2 | Guard, suppression, CI output | 1 week |
| 3 | Fetch and type matching, audit report | 1 week |
| 4 | Plugin, hook, agent snippet | 1 week |
| 5 | Benchmark, README, launch | 1 to 2 weeks |

## Starting point

A fresh repo with one npm package. Proven plumbing is copied from the existing `repo-atlas` project (file discovery, parser cache, import resolution, LLM provider) at the stage that needs it. The tool does not depend on repo-atlas, because its model stops above function bodies and it has no incremental mode. The stage-by-stage plan and lift list are in [PLAN.md](./PLAN.md).

## Decisions made so far

- **Route:** fresh repo, lifting from repo-atlas, not building on it.

- **Guard default:** blocks on "definite", warns on "likely".
- **Licence:** MIT.
- **No type-checker in version 1:** types are compared by their written shape, which keeps it fast.
- **Employer code:** testing on the author's work repos is fine locally, but no findings from them go into the public benchmark. The design is clean-room.

## Open decisions

- **Name:** needs a free npm name and a free plugin name.
- **Benchmark size:** 50 agent tasks is the largest cost in the plan. It can drop to 25 with a weaker claim.
- **Parser:** start with TypeScript's own parser in syntax-only mode, since the lifted parser cache uses it. Measure at the end of stage 3 and switch to a faster parser only if the speed targets are out of reach.

## Known prior work

- **jscpd:** the benchmark baseline. Version 5 (checked November 2026) goes well beyond copied text. It finds renamed copies (`--ignore-identifiers`), function pairs with similar normalised syntax trees (`--similarity`), embedding-based "semantic" clones (experimental, with a downloaded model), and has baseline and changed-files modes for CI. What it does not do: read components as components (props, element tree), compare types by shape, connect raw API calls to the clients that wrap them, keep an inventory an agent can search before writing, or feed findings back into an agent. The benchmark has to show what that adds, not assume jscpd only sees copied text.
- **shadcn's linter, Deslint, Buoy:** catch raw values and off-token styling, not rebuilt components.
- **knip:** finds unused code, not duplicates.
