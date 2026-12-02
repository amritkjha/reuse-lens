#!/usr/bin/env node
// Builds bench/labels/review.local.html: every blind pair side by side, with
// the draft label (bench/labels/labels.json) pre-selected. Change any label,
// then "Export" downloads labels.json to replace the draft; only pairs
// a person set are marked reviewed. Choices persist in
// the browser's localStorage between visits. Contains code: local only.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const round = process.argv[process.argv.indexOf('--round') + 1]
if (!process.argv.includes('--round') || round === undefined) {
  console.error('usage: node bench/review.mjs --round <n>')
  process.exit(2)
}
const dir = join(here, `round${round}`)
const blind = JSON.parse(readFileSync(join(dir, 'blind.local.json'), 'utf8'))
let draft = {}
try {
  draft = JSON.parse(readFileSync(join(dir, 'labels.json'), 'utf8'))
} catch {}

const data = JSON.stringify({ pairs: blind, draft }).replace(/</g, '\\u003c')
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Label review, round ${round}</title>
<style>
:root { --bg:#fbfbfa; --fg:#1f2328; --muted:#656d76; --line:#d8dee4; --card:#fff; --code:#f6f8fa; --g:#1a7f37; --v:#9a6700; --f:#b42318; }
@media (prefers-color-scheme: dark) { :root { --bg:#0f1115; --fg:#e6edf3; --muted:#8d96a0; --line:#30363d; --card:#161b22; --code:#0d1117; --g:#3fb950; --v:#e3b341; --f:#ff7b72; } }
* { box-sizing: border-box }
body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.5 system-ui, sans-serif }
header { position:sticky; top:0; z-index:1; background:var(--bg); border-bottom:1px solid var(--line); padding:12px 16px; display:flex; gap:16px; align-items:center; flex-wrap:wrap }
header b { font-size:16px } header .muted { color:var(--muted) }
button { font:inherit; padding:4px 10px; border:1px solid var(--line); border-radius:6px; background:var(--card); color:var(--fg); cursor:pointer }
main { max-width:1400px; margin:0 auto; padding:16px }
.pair { background:var(--card); border:1px solid var(--line); border-radius:10px; margin:0 0 16px; padding:12px }
.meta { display:flex; gap:12px; align-items:center; flex-wrap:wrap; margin-bottom:8px }
.sides { display:grid; grid-template-columns:1fr 1fr; gap:12px }
@media (max-width: 900px) { .sides { grid-template-columns:1fr } }
.side h4 { margin:0 0 4px; font:12px ui-monospace, monospace; color:var(--muted); overflow-wrap:anywhere }
pre { margin:0; padding:8px; background:var(--code); border-radius:6px; overflow:auto; max-height:420px; font:12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace }
.labels label { margin-right:10px; cursor:pointer }
.labels input { margin-right:4px }
.genuine { color:var(--g) } .variant { color:var(--v) } .false { color:var(--f) }
.note { width:100%; margin-top:6px; font:inherit; padding:4px 6px; border:1px solid var(--line); border-radius:6px; background:var(--card); color:var(--fg) }
.changed { outline:2px solid var(--v); outline-offset:2px }
</style>
</head>
<body>
<header>
<b>Label review</b>
<span class="muted" id="progress"></span>
<span class="muted">genuine: should be one thing · variant: deliberate siblings that could share code · false: not worth a reviewer's time</span>
<button id="export">Export labels.json</button>
</header>
<main id="list"></main>
<script>
const { pairs, draft } = ${data};
const KEY = 'reuse-bench-labels-round${round}';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') } catch {}
const current = (id) => saved[id] || draft[id] || {};
const list = document.getElementById('list');
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
pairs.forEach((p, i) => {
  const el = document.createElement('section');
  el.className = 'pair';
  const cur = saved[p.id] || {}; // nothing pre-selected: a person picks every label
  const d = draft[p.id] || {};
  el.innerHTML = \`<div class="meta"><b>\${i + 1}.</b><span class="muted">\${esc(p.repo)} · \${p.id}</span>
    <span class="labels">\${['genuine','variant','false'].map((l) => \`<label class="\${l}"><input type="radio" name="l-\${p.id}" value="\${l}" \${cur.label === l ? 'checked' : ''}>\${l}</label>\`).join('')}</span>
    \${d.label ? \`<span class="muted">draft: \${d.label}</span>\` : ''}</div>
    <div class="sides">\${[p.a, p.b].map((s) => \`<div class="side"><h4>\${esc(s.file)}:\${s.start}-\${s.end}</h4><pre>\${esc(s.code)}</pre></div>\`).join('')}</div>
    <input class="note" placeholder="note (optional)" value="\${esc(cur.note || '')}">\`;
  const mark = () => el.classList.toggle('changed', (current(p.id).label || '') !== (d.label || ''));
  el.querySelectorAll('input[type=radio]').forEach((r) => r.addEventListener('change', () => { saved[p.id] = { ...current(p.id), label: r.value }; persist(); mark(); }));
  el.querySelector('.note').addEventListener('input', (e) => { saved[p.id] = { ...current(p.id), note: e.target.value }; persist(); });
  mark();
  list.appendChild(el);
});
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(saved)) } catch {}
  const done = pairs.filter((p) => current(p.id).label).length;
  const changed = pairs.filter((p) => (current(p.id).label || '') !== ((draft[p.id] || {}).label || '')).length;
  document.getElementById('progress').textContent = \`\${done}/\${pairs.length} labelled · \${changed} changed from the draft\`;
}
persist();
document.getElementById('export').addEventListener('click', () => {
  const out = Object.fromEntries(pairs.map((p) => [p.id, saved[p.id]?.label ? { ...current(p.id), reviewed: true } : (draft[p.id] || {})]));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2) + '\\n'], { type: 'application/json' }));
  a.download = 'labels.json';
  a.click();
});
</script>
</body>
</html>
`
writeFileSync(join(dir, 'review.local.html'), html)
console.log(`wrote bench/round${round}/review.local.html (${blind.length} pairs)`)
