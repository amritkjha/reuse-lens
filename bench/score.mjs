#!/usr/bin/env node
// Writes bench/RESULTS.md from every bench/round<n>/ that has key.json and
// labels.json, plus the latest round's results/summary.json.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const read = (p) => JSON.parse(readFileSync(join(here, p), 'utf8'))
const pct = (n, d) => (d === 0 ? '–' : `${Math.round((100 * n) / d)}%`)
const n = (x) => x.toLocaleString('en-US')
const NOTES = {
  1: 'Blind sample drawn before any rule changes, with jscpd pairs mixed in. The honest first measurement.',
  2: 'Held-out sample drawn after the fixes that round 1 prompted, excluding every round-1 pair. Reuse only; jscpd is unchanged since round 1.',
}

const rounds = readdirSync(here)
  .filter((d) => /^round\d+$/.test(d) && existsSync(join(here, d, 'key.json')))
  .map((d) => Number(d.slice(5)))
  .sort((a, b) => a - b)

const sections = []
for (const r of rounds) {
  const key = read(`round${r}/key.json`)
  const labels = existsSync(join(here, `round${r}`, 'labels.json'))
    ? read(`round${r}/labels.json`)
    : {}
  const groups = new Map()
  for (const [id, k] of Object.entries(key)) {
    const label = labels[id]?.label
    if (label === undefined) continue
    for (const g of [
      `${k.tool} ${k.tier}`,
      k.tool === 'reuse' ? `reuse ${k.tier}: ${k.kind}` : undefined,
    ]) {
      if (g === undefined) continue
      const s = groups.get(g) ?? { genuine: 0, variant: 0, false: 0 }
      s[label] += 1
      groups.set(g, s)
    }
  }
  const total = Object.keys(key).length
  const labelled = Object.keys(key).filter((id) => labels[id]?.label !== undefined).length
  const reviewed = Object.keys(key).filter((id) => labels[id]?.reviewed === true).length
  const rows = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([g, s]) => {
      const t = s.genuine + s.variant + s.false
      return `| ${g} | ${t} | ${s.genuine} | ${s.variant} | ${s.false} | ${pct(s.genuine, t)} | ${pct(s.genuine + s.variant, t)} |`
    })
  sections.push(`## Round ${r}

${NOTES[r] ?? ''}

Labels by Claude Opus (the first labeller); the panel below adds independent reviewers. ${labelled} of ${total} pairs labelled${reviewed ? `; ${reviewed} checked by a person` : ''}.

| Group | Pairs | Genuine | Variant | False | Genuine | Worth a look |
|---|---|---|---|---|---|---|
${rows.join('\n')}
${panel(r, key, labels)}`)
}

/**
 * Independent AI reviewers (bench/crosscheck.mjs): agreement with each other,
 * and precision by majority vote. Only pairs every reviewer labelled count.
 */
function panel(r, key, drafts) {
  const others = readdirSync(join(here, `round${r}`))
    .filter((f) => /^labels-[\w-]+\.json$/.test(f))
    .map((f) => ({ name: f.slice(7, -5), labels: read(`round${r}/${f}`) }))
  if (others.length === 0) return ''
  const reviewers = [{ name: 'opus (drafts)', labels: drafts }, ...others]
  const ids = Object.keys(key).filter((id) => reviewers.every((v) => v.labels[id]?.label))
  const label = (v, id) => v.labels[id].label

  const pairwise = []
  for (let i = 0; i < reviewers.length; i++)
    for (let j = i + 1; j < reviewers.length; j++) {
      const [x, y] = [reviewers[i], reviewers[j]]
      const agree = ids.filter((id) => label(x, id) === label(y, id)).length
      pairwise.push(
        `| ${x.name} · ${y.name} | ${pct(agree, ids.length)} | ${kappa(ids.map((id) => [label(x, id), label(y, id)])).toFixed(2)} |`,
      )
    }

  // Majority: a label two of three (or most) reviewers chose; otherwise "split".
  const majority = (id) => {
    const votes = {}
    for (const v of reviewers) votes[label(v, id)] = (votes[label(v, id)] ?? 0) + 1
    const [top, count] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]
    return count > reviewers.length / 2 ? top : 'split'
  }
  const groups = new Map()
  for (const id of ids) {
    const k = key[id]
    const g = `${k.tool} ${k.tier}`
    const s = groups.get(g) ?? { n: 0, genuine: 0, worth: 0, unanimous: 0, per: {} }
    s.n += 1
    const m = majority(id)
    if (m === 'genuine') s.genuine += 1
    if (reviewers.filter((v) => label(v, id) !== 'false').length > reviewers.length / 2)
      s.worth += 1
    if (reviewers.every((v) => label(v, id) === 'genuine')) s.unanimous += 1
    for (const v of reviewers)
      s.per[v.name] = (s.per[v.name] ?? 0) + (label(v, id) === 'genuine' ? 1 : 0)
    groups.set(g, s)
  }
  const rows = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([g, s]) =>
        `| ${g} | ${s.n} | **${pct(s.genuine, s.n)}** | ${pct(s.worth, s.n)} | ${pct(s.unanimous, s.n)} | ${reviewers.map((v) => pct(s.per[v.name], s.n)).join(' | ')} |`,
    )
  return `
### Round ${r}: independent AI reviewers

${reviewers.length} reviewers labelled the same ${ids.length} pairs blind, each without seeing the others' labels, the tool or the tier: ${reviewers.map((v) => v.name).join(', ')}.

| Group | Pairs | Genuine (majority) | Worth a look (majority) | Genuine (all agree) | ${reviewers.map((v) => `Genuine: ${v.name}`).join(' | ')} |
|---|---|---|---|---|${reviewers.map(() => '---|').join('')}
${rows.join('\n')}

| Reviewers | Same label | Cohen's kappa |
|---|---|---|
${pairwise.join('\n')}
`
}

/** Cohen's kappa for two raters over the same items. */
function kappa(pairs) {
  const cats = [...new Set(pairs.flat())]
  const total = pairs.length
  const observed = pairs.filter(([a, b]) => a === b).length / total
  const expected = cats.reduce(
    (acc, c) =>
      acc +
      (pairs.filter(([a]) => a === c).length / total) *
        (pairs.filter(([, b]) => b === c).length / total),
    0,
  )
  return expected === 1 ? 1 : (observed - expected) / (1 - expected)
}

const latest = rounds
  .filter((r) => existsSync(join(here, `round${r}`, 'results', 'summary.json')))
  .pop()
const summary = read(`round${latest}/results/summary.json`)
const sum = (f) => summary.reduce((acc, r) => acc + f(r), 0)
const defTotal = sum((r) => r.reuse.definite)
const defMissed = sum((r) => r.foundByNoJscpdConfig.definite)
const byConfig = Object.fromEntries(
  ['exact', 'renamed', 'ast'].map((c) => [c, sum((r) => r.alsoFoundByJscpd.definite[c])]),
)
const kinds = ['component', 'hook', 'utility', 'type', 'endpoint']
const repoRows = summary.map(
  (r) =>
    `| ${r.repo} \`${r.commit}\` | ${n(r.items)} | ${r.score} | ${r.reuse.definite} / ${r.reuse.likely} | ${r.reuse.definite - r.foundByNoJscpdConfig.definite} | ${r.jscpd.exact.clones} / ${r.jscpd.renamed.clones} / ${r.jscpd.ast.clones} | ${(r.reuse.ms / 1000).toFixed(1)} s | ${(r.jscpd.ast.ms / 1000).toFixed(1)} s |`,
)

const md = `# Benchmark results

Generated by \`bench/score.mjs\`. Method and caveats: [README.md](./README.md). **The numbers to quote are the majority votes of the independent AI reviewers.** "Genuine": should be one thing. "Variant": deliberate siblings that could share code. "Worth a look" counts both.

${sections.join('\n')}
## Overlap with jscpd (round ${latest} run)

Across ${summary.length} repos, reuse reported ${n(defTotal)} definite findings. jscpd also found (one clone covering at least half of both items):

| jscpd configuration | Definite reuse findings also found |
|---|---|
| exact (defaults) | ${n(byConfig.exact)} (${pct(byConfig.exact, defTotal)}) |
| renamed (\`--ignore-identifiers\`) | ${n(byConfig.renamed)} (${pct(byConfig.renamed, defTotal)}) |
| ast (\`--similarity\`) | ${n(byConfig.ast)} (${pct(byConfig.ast, defTotal)}) |
| none of the three | ${n(defMissed)} (${pct(defMissed, defTotal)}) |

Reuse findings by kind (all tiers): ${kinds.map((k) => `${k} ${n(sum((r) => r.reuse.byKind[k] ?? 0))}`).join(', ')}. jscpd has no counterpart for types compared by shape or for endpoint findings.

## Per repo (round ${latest} run)

| Repo | Items | Score | reuse definite / likely | definite also in jscpd | jscpd exact / renamed / ast | reuse (cold) | jscpd ast |
|---|---|---|---|---|---|---|---|
${repoRows.join('\n')}
`
writeFileSync(join(here, 'RESULTS.md'), md)
console.log(md)
