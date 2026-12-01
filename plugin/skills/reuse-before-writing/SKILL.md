---
name: reuse-before-writing
description: Before writing a new React component, hook, utility function, TypeScript type or API call, search this repo for an existing one to reuse or extend. Use whenever you are about to create UI code, a helper, a type, or a fetch call in a React or Next.js project.
allowed-tools: Bash(reuse-lens *) Bash(npx reuse-lens *) Read Grep Glob
---

# Reuse before writing

This repo may already have what you are about to write. Rebuilding it creates a second copy that drifts from the first.

## Before writing

1. Search for what you need, in two or three plain words:

   ```bash
   reuse-lens search "date format"
   reuse-lens search "pricing card" --kind component
   reuse-lens search "plans api"          # finds hooks and functions that call /api/plans
   ```

   Kinds are `component`, `hook`, `utility` and `type`. Results show the signature, location and how many files use each item.

2. For a wider view, read `.reuse-lens/inventory.md`: every exported component, hook, utility and type, most used first, with the endpoints each client calls. Run `reuse-lens inventory` first if it is missing.

3. If something close exists, use it. If it lacks one option you need, add that option to it rather than writing a sibling. Write new code only when nothing fits.

## After writing

A hook runs `reuse-lens guard` after each edit and tells you about rebuilds in the file you changed:

- **✗ definite:** the new code is a copy of existing code (renamed, or only the visible text differs), a re-declared type, or a raw call to an endpoint that a client already wraps. CI fails on these. Switch to the existing item, then delete the copy.
- **! likely:** close, but not certain. Look at both. Reuse the existing item if it fits.
- If a copy is deliberate, say why with a comment directly above the declaration: `// reuse-ignore: <reason>`. A comment without a reason is ignored.

If `reuse` is not on the PATH, use `npx reuse-lens` in its place.
