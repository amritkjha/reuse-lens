#!/usr/bin/env node
// Audit benchmark: runs `reuse-lens audit` and jscpd (three configurations) on each
// cloned repo, and writes per-repo results plus a summary to bench/results/.
//
//   node bench/run.mjs <clones-dir> <work-dir> --round <n>
//
// Both tools run as black boxes on the same checkout. jscpd configurations:
//   exact:   defaults (copied tokens, 50+)
//   renamed: --ignore-identifiers (copies with renamed identifiers)
//   ast:     --similarity (function pairs with similar normalised syntax trees, 0.8+)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '..')
const args = process.argv.slice(2)
const roundAt = args.indexOf('--round')
const round = roundAt >= 0 ? args[roundAt + 1] : undefined
const [clones, workArg] = args.filter((_, i) => i !== roundAt && i !== roundAt + 1)
if (clones === undefined || workArg === undefined || round === undefined) {
  console.error('usage: node bench/run.mjs <clones-dir> <work-dir> --round <n>')
  process.exit(2)
}
const work = resolve(workArg, `round${round}`)
const results = join(here, `round${round}`, 'results')
mkdirSync(results, { recursive: true })

const repos = JSON.parse(readFileSync(join(here, 'repos.json'), 'utf8'))
const IGNORE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.next/**',
  '**/out/**',
  '**/coverage/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/__tests__/**',
  '**/*.stories.*',
  '**/*.min.js',
].join(',')
const JSCPD = {
  exact: [],
  renamed: ['--ignore-identifiers'],
  ast: ['--similarity'],
}

const summary = []
for (const repo of repos) {
  const dir = join(clones, repo.name)
  if (!existsSync(join(dir, '.git'))) {
    console.error(`skip ${repo.name}: not cloned`)
    continue
  }
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: dir,
    encoding: 'utf8',
  }).trim()
  process.stderr.write(`${repo.name} (${commit}): reuse`)

  // reuse: cold run (fresh cache) for timing, report kept
  const reuseOut = join(work, repo.name, 'reuse.json')
  mkdirSync(join(work, repo.name), { recursive: true })
  let t = performance.now()
  execFileSync(
    process.execPath,
    [join(root, 'dist/bin.js'), 'audit', dir, '--format', 'json', '--out', reuseOut, '--no-cache'],
    { stdio: ['ignore', 'ignore', 'ignore'], maxBuffer: 1 << 30 },
  )
  const reuseMs = Math.round(performance.now() - t)
  const audit = JSON.parse(readFileSync(reuseOut, 'utf8'))

  // jscpd, three configurations
  const jscpd = {}
  for (const [config, extra] of Object.entries(JSCPD)) {
    process.stderr.write(`, jscpd ${config}`)
    const out = join(work, repo.name, `jscpd-${config}`)
    t = performance.now()
    try {
      execFileSync(
        join(root, 'node_modules/.bin/jscpd'),
        [
          dir,
          '--format',
          'typescript,tsx,javascript,jsx',
          '--ignore',
          IGNORE,
          '--reporters',
          'json,silent',
          '--output',
          out,
          ...extra,
        ],
        { stdio: ['ignore', 'ignore', 'ignore'], maxBuffer: 1 << 30 },
      )
    } catch {
      // jscpd exits 1 when it finds clones with some options; the report is still written
    }
    const ms = Math.round(performance.now() - t)
    const report = JSON.parse(readFileSync(join(out, 'jscpd-report.json'), 'utf8'))
    jscpd[config] = { ms, report }
  }
  process.stderr.write('\n')

  const result = compare(repo, commit, audit, reuseMs, jscpd)
  // Pair lists are large (megabytes per repo) and stay local; the summary is published.
  writeFileSync(join(results, `${repo.name}.local.json`), `${JSON.stringify(result)}\n`)
  summary.push(result.summary)
}

writeFileSync(join(results, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log(renderSummary(summary))

// ─── comparison ──────────────────────────────────────────────────────────

function compare(repo, commit, audit, reuseMs, jscpd) {
  const items = new Map()
  const clusterOf = new Map()
  const reusePairs = []
  audit.clusters.forEach((c, index) => {
    for (const x of [c.keeper, ...c.members]) {
      items.set(x.id, x)
      clusterOf.set(x.id, index)
    }
    for (const m of c.members) {
      reusePairs.push({
        kind: m.kind,
        tier: m.tier,
        reason: m.reason,
        a: span(m),
        b: span(c.keeper),
        ids: [m.id, c.keeper.id],
      })
    }
  })
  for (const g of audit.endpoints) {
    for (const caller of g.callers) {
      reusePairs.push({
        kind: 'endpoint',
        tier: caller.tier,
        reason: 'endpoint',
        a: span(caller),
        b: span(g.client),
        ids: [caller.id, g.client.id],
      })
    }
  }

  const jscpdPairs = {}
  for (const [config, { report }] of Object.entries(jscpd)) {
    jscpdPairs[config] = report.duplicates.map((d) => ({
      kind: d.kind,
      lines: d.lines,
      tokens: d.tokens,
      a: { file: d.firstFile.name, start: d.firstFile.start, end: d.firstFile.end },
      b: { file: d.secondFile.name, start: d.secondFile.start, end: d.secondFile.end },
    }))
  }

  // Which reuse pairs each jscpd configuration also finds: a clone covering
  // at least half of each item's lines, in either orientation.
  for (const pair of reusePairs) {
    pair.foundBy = Object.keys(jscpdPairs).filter((config) =>
      jscpdPairs[config].some(
        (d) =>
          (covers(d.a, pair.a) && covers(d.b, pair.b)) ||
          (covers(d.a, pair.b) && covers(d.b, pair.a)),
      ),
    )
  }
  // Which jscpd clones fall inside one reuse cluster (both sides inside members of it).
  const itemsByFile = new Map()
  for (const x of items.values()) {
    const list = itemsByFile.get(x.file) ?? []
    list.push(x)
    itemsByFile.set(x.file, list)
  }
  const inCluster = (range) =>
    (itemsByFile.get(range.file) ?? [])
      .filter((x) => range.start >= x.line && range.end <= x.line + x.lines - 1)
      .map((x) => clusterOf.get(x.id))
  for (const pairs of Object.values(jscpdPairs)) {
    for (const d of pairs) {
      const ca = new Set(inCluster(d.a))
      d.inReuseCluster = inCluster(d.b).some((c) => ca.has(c))
    }
  }

  const count = (list, f) => list.filter(f).length
  const reuseBy = (tier) => reusePairs.filter((p) => p.tier === tier)
  const summary = {
    repo: repo.name,
    commit,
    items: audit.totals.items,
    lines: audit.totals.lines,
    score: audit.score,
    reuse: {
      ms: reuseMs,
      clusters: audit.clusters.length,
      definite: reuseBy('definite').length,
      likely: reuseBy('likely').length,
      byKind: Object.fromEntries(
        ['component', 'hook', 'utility', 'type', 'endpoint'].map((k) => [
          k,
          count(reusePairs, (p) => p.kind === k),
        ]),
      ),
    },
    jscpd: Object.fromEntries(
      Object.entries(jscpd).map(([config, { ms, report }]) => [
        config,
        {
          ms,
          clones: report.duplicates.length,
          duplicatedPercent: report.statistics.total.percentage,
          inReuseCluster: count(jscpdPairs[config], (d) => d.inReuseCluster),
        },
      ]),
    ),
    // Share of reuse pairs each jscpd configuration also finds, by tier.
    alsoFoundByJscpd: Object.fromEntries(
      ['definite', 'likely'].map((tier) => [
        tier,
        Object.fromEntries(
          Object.keys(jscpd).map((c) => [c, count(reuseBy(tier), (p) => p.foundBy.includes(c))]),
        ),
      ]),
    ),
    foundByNoJscpdConfig: {
      definite: count(reuseBy('definite'), (p) => p.foundBy.length === 0),
      likely: count(reuseBy('likely'), (p) => p.foundBy.length === 0),
    },
  }
  return { summary, reusePairs, jscpdPairs }
}

function span(x) {
  return { file: x.file, start: x.line, end: x.line + x.lines - 1, name: x.name }
}

/** Whether a clone range covers at least half of an item's lines. */
function covers(range, item) {
  if (range.file !== item.file) return false
  const overlap = Math.min(range.end, item.end) - Math.max(range.start, item.start) + 1
  return overlap >= Math.ceil((item.end - item.start + 1) / 2)
}

function renderSummary(rows) {
  const lines = [
    'repo | items | reuse def/likely | jscpd exact/renamed/ast | reuse definite also found by jscpd (any) | reuse ms | jscpd ast ms',
  ]
  for (const r of rows) {
    const any = r.reuse.definite - r.foundByNoJscpdConfig.definite
    lines.push(
      `${r.repo} | ${r.items} | ${r.reuse.definite}/${r.reuse.likely} | ${r.jscpd.exact.clones}/${r.jscpd.renamed.clones}/${r.jscpd.ast.clones} | ${any}/${r.reuse.definite} | ${r.reuse.ms} | ${r.jscpd.ast.ms}`,
    )
  }
  return lines.join('\n')
}
