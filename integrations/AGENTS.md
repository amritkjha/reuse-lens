<!-- Paste into AGENTS.md (Codex and other agents that read it). -->

## Reuse before writing

This repo uses `reuse` to keep agents from rebuilding what already exists.

- Before writing a new React component, hook, utility, type or API call, search for an existing one: `reuse-lens search "<two or three words>"` (add `--kind component|hook|utility|type` to narrow it). `.reuse-lens/inventory.md` lists every exported item, most used first; run `reuse-lens inventory` to create or refresh it.
- If something close exists, use it, or add the option you need to it. Do not write a sibling.
- After editing, run `reuse-lens guard`. Fix every ✗ definite finding by switching to the existing code; CI fails on them. Look at each ! likely finding and reuse the existing code if it fits.
- If a copy is deliberate, add `// reuse-ignore: <reason>` directly above its declaration.
