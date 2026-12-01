#!/usr/bin/env node
// Draws the labelling sample from bench/results: 100 definite and 100 likely
// reuse findings, 50 jscpd exact and 50 jscpd ast clones, spread round-robin
// across repos, in a fixed pseudo-random order. Pairs are shuffled and carry
// no tool, tier or score in the blind file, so labels cannot lean on them.
//
//   node bench/sample.mjs <clones-dir> --round <n> [--exclude <m>]... [--quota pool=count,...]
//
// Reads bench/round<n>/results; skips any pair (by location) that an earlier
// round's key already holds. Writes bench/round<n>/key.json (pair id -> tool
// and tier, published), blind.local.json and batch-<k>.local.json (pairs with
// code, local only: rebuilt from the pinned commits, never committed).
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const args = process.argv.slice(2)
const flag = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []))
const clones = args[0]
const round = flag('--round')[0]
if (clones === undefined || round === undefined) {
  console.error(
    'usage: node bench/sample.mjs <clones-dir> --round <n> [--exclude <m>]... [--quota pool=count,...]',
  )
  process.exit(2)
}
const dir = join(here, `round${round}`)
const QUOTA = flag('--quota')[0]
  ? Object.fromEntries(
      flag('--quota')[0]
        .split(',')
        .map((x) => [x.split('=')[0], Number(x.split('=')[1])]),
    )
  : { 'reuse:definite': 100, 'reuse:likely': 100, 'jscpd:exact': 50, 'jscpd:ast': 50 }
const BATCH = 50
const location = (p) => `${p.repo}|${p.a.file}:${p.a.start}|${p.b.file}:${p.b.start}`
const seen = new Set()
for (const m of flag('--exclude')) {
  for (const k of Object.values(
    JSON.parse(readFileSync(join(here, `round${m}`, 'key.json'), 'utf8')),
  )) {
    seen.add(location(k))
    seen.add(location({ repo: k.repo, a: k.b, b: k.a }))
  }
}
const MAX_LINES = 80

const hash = (s) => createHash('sha256').update(s).digest('hex')
const files = readdirSync(join(dir, 'results')).filter(
  (f) => f.endsWith('.json') && f !== 'summary.json',
)
const pools = Object.fromEntries(Object.keys(QUOTA).map((k) => [k, new Map()]))
for (const f of files.sort()) {
  const r = JSON.parse(readFileSync(join(dir, 'results', f), 'utf8'))
  const repo = r.summary.repo
  const add = (pool, entry) => {
    if (!(pool in QUOTA) || seen.has(location(entry))) return
    const list = pools[pool].get(repo) ?? []
    list.push(entry)
    pools[pool].set(repo, list)
  }
  for (const p of r.reusePairs)
    add(`reuse:${p.tier}`, {
      repo,
      commit: r.summary.commit,
      a: p.a,
      b: p.b,
      kind: p.kind,
      reason: p.reason,
    })
  for (const config of ['exact', 'ast']) {
    for (const d of r.jscpdPairs[config] ?? []) {
      if (config === 'ast' && d.kind !== 'similar') continue // the ast config also reports plain copies; its near-misses are 'similar'
      add(`jscpd:${config}`, { repo, commit: r.summary.commit, a: d.a, b: d.b, kind: d.kind })
    }
  }
}

const chosen = []
for (const [pool, quota] of Object.entries(QUOTA)) {
  const byRepo = [...pools[pool].entries()]
    .map(([repo, list]) => [
      repo,
      list.sort((x, y) => hash(JSON.stringify(x)).localeCompare(hash(JSON.stringify(y)))),
    ])
    .sort(([a], [b]) => a.localeCompare(b))
  let taken = 0
  for (let round = 0; taken < quota; round += 1) {
    let any = false
    for (const [, list] of byRepo) {
      if (taken >= quota) break
      if (round < list.length) {
        chosen.push({ pool, ...list[round] })
        taken += 1
        any = true
      }
    }
    if (!any) break
  }
}

const blind = []
const key = {}
for (const c of chosen) {
  const id = hash(`${c.pool}|${c.repo}|${c.a.file}:${c.a.start}|${c.b.file}:${c.b.start}`).slice(
    0,
    10,
  )
  const [tool, tier] = c.pool.split(':')
  key[id] = {
    tool,
    tier,
    kind: c.kind,
    ...(c.reason ? { reason: c.reason } : {}),
    repo: c.repo,
    commit: c.commit,
    a: c.a,
    b: c.b,
  }
  blind.push({ id, repo: c.repo, a: { ...side(c.repo, c.a) }, b: { ...side(c.repo, c.b) } })
}
blind.sort((x, y) => hash(`order|${x.id}`).localeCompare(hash(`order|${y.id}`)))

writeFileSync(join(dir, 'key.json'), `${JSON.stringify(key, null, 2)}\n`)
writeFileSync(join(dir, 'blind.local.json'), `${JSON.stringify(blind, null, 2)}\n`)
for (let i = 0; i * BATCH < blind.length; i += 1) {
  writeFileSync(
    join(dir, `batch-${i + 1}.local.json`),
    `${JSON.stringify(blind.slice(i * BATCH, (i + 1) * BATCH), null, 1)}\n`,
  )
}
const counts = Object.fromEntries(
  Object.keys(QUOTA).map((k) => [k, chosen.filter((c) => c.pool === k).length]),
)
console.log(`sampled ${blind.length} pairs`, counts)

function side(repo, s) {
  const lines = readFileSync(join(clones, repo, s.file), 'utf8')
    .split('\n')
    .slice(s.start - 1, s.end)
  const cut = lines.length > MAX_LINES
  return {
    file: s.file,
    start: s.start,
    end: s.end,
    code:
      (cut ? lines.slice(0, MAX_LINES) : lines).join('\n') +
      (cut ? `\n… (${lines.length - MAX_LINES} more lines)` : ''),
  }
}
