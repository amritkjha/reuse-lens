#!/usr/bin/env bash
# Stage 7 demo: Claude Code, with the reuse plugin loaded for this session only,
# is asked to write a hook the test repo already has. Records two runs:
#   1. hook only (the skill is disallowed): Claude writes the copy, the
#      post-edit hook reports it, Claude should switch to the existing hook;
#   2. full plugin: the skill may find the existing hook before writing.
# Needs: a signed-in `claude` CLI, and `npm run build` in this repo.
# Nothing is installed: the plugin is loaded with --plugin-dir.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/reuse-demo-XXXXXX")"
echo "demo workspace: $work"

mkdir -p "$work/bin"
printf '#!/bin/sh\nexec node "%s/dist/bin.js" "$@"\n' "$here" > "$work/bin/reuse-lens"
chmod +x "$work/bin/reuse-lens"
export PATH="$work/bin:$PATH"

prompt='Add a search box to this app. Create src/hooks/useDelayedValue.ts, a hook that returns a value only once it has stopped changing for a given number of milliseconds, and src/components/SearchBox.tsx, an input that uses it with a 300 ms delay and calls an onSearch prop with the delayed text. Keep it small.'

for run in hook-only full-plugin; do
  app="$work/$run"
  cp -R "$here/fixtures/vite-react-app" "$app"
  rm -f "$app/src/features/billing/PlanCard.tsx" "$app/src/hooks/useDelay.ts" "$app/src/features/billing/PlanPicker.tsx"
  printf '.reuse-lens/\nnode_modules/\n' > "$app/.gitignore"
  git -C "$app" init -q -b main
  git -C "$app" add .
  git -C "$app" -c user.name=demo -c user.email=demo@example.com commit -qm "base app"

  extra=()
  [ "$run" = hook-only ] && extra=(--disallowedTools "Skill")
  (cd "$app" && claude --plugin-dir "$here/plugin" -p "$prompt" \
    --output-format stream-json --verbose \
    --permission-mode acceptEdits \
    --allowedTools "Read,Grep,Glob,Write,Edit,Bash(reuse-lens *),Skill(reuse-lens:reuse-before-writing)" \
    --max-turns 15 ${extra[@]+"${extra[@]}"} > "$work/$run.jsonl") || true

  echo
  echo "=== $run ==="
  node "$here/demo/summarise.mjs" "$work/$run.jsonl" "$app"
done
echo
echo "transcripts: $work/hook-only.jsonl, $work/full-plugin.jsonl"
