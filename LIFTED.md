# Code lifted from repo-atlas

Source: repo-atlas, commit `251c666`. Both projects are by the same author and MIT licensed.

Record each lifted file here when it arrives, so later fixes in either repo can be compared.

| Stage | Here | From repo-atlas | Changes |
|---|---|---|---|
| 0 | `tsconfig.json` | `tsconfig.base.json`, `packages/core/tsconfig.json` | Merged into one file; includes config files |
| 0 | `biome.json` | `biome.json` | Also ignores `.reuse-lens` |
| 0 | `.gitignore` | `.gitignore` | `.repo-intel/` replaced by `.reuse-lens/` |
| 0 | `tsup.config.ts` | `packages/cli/tsup.config.ts` | Entry moved to `src/cli/bin.ts` |
| 0 | `src/cli/bin.ts`, `src/cli/program.ts` | `packages/cli/src/bin.ts` | Split so tests can build the program without running it; commands replaced |
| 1 | `src/discover/discover.ts` | `packages/core/src/pipeline/discover.ts` | Source and config files only; no per-file stat, hashing or line counts; sibling directories walked concurrently; more built-in ignores |
| 1 | `src/discover/workspaces.ts` | `packages/core/src/pipeline/discover.ts` (`detectWorkspaces`, `workspaceFor`) | Takes a set of paths; strips leading `./` from workspace globs |
| 1 | `src/parse/ast.ts` | `packages/core/src/parsing/ast.ts` | `AstCache` replaced by `parseSource()`; the per-file fact cache does its job |
| 1 | `src/resolve/resolver.ts` | `packages/core/src/pipeline/linker.ts` (`probeFile`, alias resolution) | Plain functions returning file, package, asset or unresolved; adds `.d.ts` probing, longest-prefix pattern order, workspace package entries, asset detection |
| 1 | `src/resolve/tsconfig.ts` | `packages/core/src/pipeline/detect.ts` (`readTsconfig`) | Adds jsconfig, relative `extends` chains, and anchoring `paths` to the declaring config |
| 1 | `src/detect/frameworks.ts` | `packages/core/src/pipeline/detect.ts` (framework detection) | React, Next.js and Vite only; counts peer dependencies |
| 1 | `src/extract/facts.ts` (`extractImports`) | `packages/core/src/analyzers/modules.ts` | Returns specifiers directly instead of raw graph references |
| 1 | `fixtures/next-app-router`, `fixtures/monorepo-pnpm` | `fixtures/` | Monorepo fixture extended with a UI package, an inherited alias and a CSS import |
| 1 | `test/discover.test.ts` | `packages/core/test/discover.test.ts` | Rewritten around temp repos; glob tests dropped with the glob helper |
| 2 | `src/extract/items.ts` (`containsJsx`, component detection) | `packages/core/src/analyzers/react-components.ts` (`findComponents`, `containsJsx`) | Adds memo and forwardRef unwrapping, class components, props from types, destructuring and `props.x`, hooks called, elements rendered, hooks and utilities |
| 2 | `src/extract/imports.ts` (import-name map) | `packages/core/src/analyzers/react-components.ts` (imported-name map) | Generalised to every import, re-export and dynamic import, with names |

Stage 4 lifted nothing. `readVcsInfo` was planned, but guard has to run `git diff` and `git show` to find changed items anyway, so reading `.git/HEAD` by hand would add nothing. The terminal output pattern was rewritten for findings rather than copied.

| Stage | File here | From repo-atlas | Change |
|---|---|---|---|
| 5 | `src/extract/endpoints.ts` (`HttpMethod`), `src/extract/items.ts` (`FieldInfo`) | `packages/core/src/model/attributes.ts` (`HttpMethod`, `FieldSummary`) | `ALL` dropped from `HttpMethod`; `FieldSummary` renamed `FieldInfo` |

The Express and Next.js route analyzers were reviewed and not lifted. They read server route definitions, while stage 5 needs URLs as client code writes them: templates, concatenation, base URLs and constants. Their path joining does not cover that.

| Stage | File here | From repo-atlas | Change |
|---|---|---|---|
| 6 | `src/report/markdown.ts` | `packages/docs/src/markdown.ts` | `list` renamed `bullets`; `code` handles text containing backticks |

| Stage | File here | From repo-atlas | Change |
|---|---|---|---|
| 7 | `src/judge/provider.ts` (`LLMProvider`, `GenerateRequest`, `withCache`) | `packages/llm/src/types.ts`, `packages/llm/src/cache.ts` | Request gains an optional JSON schema; `FetchLike` dropped |

Not lifted: `packages/llm/src/anthropic.ts` and its retry loop. Current guidance is to call Claude through the official `@anthropic-ai/sdk` in a TypeScript project, and the SDK retries rate limits and overloads itself. For the same reason, the fetch-mock test pattern became a fake SDK client.
