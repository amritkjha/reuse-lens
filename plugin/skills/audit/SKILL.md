---
name: audit
description: Report the duplicate components, hooks, utilities and types already in this repo, ranked by the lines consolidating them would save, with a reuse score.
disable-model-invocation: true
argument-hint: "[--kind component|hook|utility|type] [--top n]"
allowed-tools: Bash(reuse-lens *) Bash(npx reuse-lens *) Read
---

Here is the reuse audit of this repo:

!`reuse-lens audit --format markdown --top 10 $ARGUMENTS 2>&1 || npx --no-install reuse-lens audit --format markdown --top 10 $ARGUMENTS 2>&1 || echo "reuse is not installed: run npm install --save-dev reuse-lens"`

Summarise it for the user in a few lines: the score, the three clusters most worth consolidating and what to keep in each, and any endpoints called directly while a client exists. Offer to consolidate one cluster; do not change code until they pick one.
