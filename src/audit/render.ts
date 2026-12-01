import { suggest } from '../guard/guard.js'
import type { InventoryEntry } from '../inventory/inventory.js'
import type { JudgeOutcome } from '../judge/run.js'
import type { Match } from '../match/match.js'
import { code, heading, table } from '../report/markdown.js'
import { extraEvidence, headline } from '../report/wording.js'
import { type Audit, type Cluster, type EndpointGroup, LIKELY_WEIGHT } from './audit.js'

const n = (value: number): string => value.toLocaleString('en-US')
const pct = (share: number): string => `${(share * 100).toFixed(1)}%`
const plural = (count: number, one: string, many = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : many}`
const loc = (item: InventoryEntry) => `${item.file}:${item.line}`
const usage = (item: InventoryEntry) =>
  item.usedBy === 1 ? 'used by 1 file' : `used by ${n(item.usedBy)} files`

/** One sentence summarising the score, shared by every format. */
export function summary(audit: Audit): string {
  const { totals } = audit
  if (totals.lines === 0) return 'Nothing to audit: no components, hooks, utilities or types found.'
  return `${pct(totals.duplicatedShare)} of ${n(totals.lines)} lines in components, hooks, utilities and types is duplicated.`
}

/** What to do with a cluster, in one line. */
export function advice(cluster: Cluster): string {
  const copies = plural(cluster.members.length, 'copy', 'copies')
  const first = cluster.members[0]!
  const how = suggest(first.item, { match: first.match, other: cluster.keeper })
  return `Keep ${cluster.keeper.name} (${usage(cluster.keeper)}) and replace ${copies}: ${how}.`
}

function saves(cluster: Cluster): string {
  const { definite, likely } = cluster.linesSaved
  const parts = []
  if (definite > 0) parts.push(`${n(definite)} definite`)
  if (likely > 0) parts.push(`${n(likely)} likely`)
  return `saves ${plural(definite + likely, 'line')} (${parts.join(', ')})`
}

/** What each member is, relative to the keeper, without repeating the keeper's location. */
function relation(match: Match, member: InventoryEntry, keeper: InventoryEntry): string {
  return headline({ match, other: keeper }, member, () => '')
}

/** 'judge: same, reason' for a judged member; empty otherwise. */
function judgeNote(outcome: JudgeOutcome | undefined): string {
  if (outcome === undefined) return ''
  if ('verdict' in outcome) {
    return `judge: ${outcome.verdict}${outcome.reason !== '' ? `, ${outcome.reason}` : ''}`
  }
  if ('skipped' in outcome) return `judge: not judged (${outcome.skipped})`
  return `judge: failed (${outcome.error})`
}

function withJudge(text: string, outcome: JudgeOutcome | undefined): string {
  const note = judgeNote(outcome)
  return note === '' ? text : `${text}; ${note}`
}

// ─── Text ────────────────────────────────────────────────────────────────

export interface TextStyle {
  bold: (s: string) => string
  dim: (s: string) => string
  red: (s: string) => string
  yellow: (s: string) => string
  green: (s: string) => string
}

const PLAIN: TextStyle = {
  bold: (s) => s,
  dim: (s) => s,
  red: (s) => s,
  yellow: (s) => s,
  green: (s) => s,
}

export function renderText(audit: Audit, top: number, style: TextStyle = PLAIN): string {
  const { totals } = audit
  const out: string[] = []
  const scoreColour = audit.score >= 95 ? style.green : audit.score >= 85 ? style.yellow : style.red
  out.push(
    `${style.bold('reuse-lens audit')} ${style.dim(`${n(totals.items)} items, ${n(totals.lines)} lines`)}`,
  )
  out.push(`  Reuse score ${scoreColour(style.bold(`${audit.score}/100`))}: ${summary(audit)}`)
  out.push(
    style.dim(
      `  ${n(totals.duplicateLines.definite)} lines in definite rebuilds, ${n(totals.duplicateLines.likely)} in likely ones (counted at half)`,
    ),
  )
  const extras = [
    plural(audit.clusters.length, 'cluster'),
    plural(
      callerCount(audit.endpoints),
      'raw call to a wrapped endpoint',
      'raw calls to wrapped endpoints',
    ),
  ]
  if (totals.allowed > 0) extras.push(`${plural(totals.allowed, 'pair')} allowed`)
  out.push(style.dim(`  ${extras.join(', ')}`))

  const shown = audit.clusters.slice(0, top)
  if (shown.length > 0) {
    out.push(
      '',
      `${style.bold(`Top ${shown.length} clusters by lines saved`)} ${style.dim('(likely lines count at half)')}`,
    )
    shown.forEach((c, i) => {
      out.push('')
      out.push(
        `${String(i + 1).padStart(3)}. ${style.bold(c.keeper.name)} ${style.dim(`${c.kind}, ${saves(c)}`)}`,
      )
      out.push(`     keep ${loc(c.keeper)} ${style.dim(`(${usage(c.keeper)})`)}`)
      for (const m of c.members.slice(0, 6)) {
        const mark = m.match.tier === 'definite' ? style.red('✗') : style.yellow('!')
        out.push(
          `     ${mark} ${loc(m.item)} ${m.item.name} ${style.dim(`— ${withJudge(relation(m.match, m.item, c.keeper), m.judge)}`)}`,
        )
      }
      if (c.members.length > 6) out.push(style.dim(`       … and ${c.members.length - 6} more`))
    })
    if (audit.clusters.length > shown.length) {
      out.push(
        '',
        style.dim(
          `  … and ${n(audit.clusters.length - shown.length)} more clusters; use --top or a report format`,
        ),
      )
    }
  }
  if (audit.endpoints.length > 0) {
    out.push('', style.bold('Endpoints called directly while a client wraps them'))
    for (const g of audit.endpoints.slice(0, top)) {
      out.push(
        '',
        `  ${style.bold(g.endpoint)} ${style.dim(`wrapped by ${g.client.name} (${loc(g.client)})`)}`,
      )
      for (const c of g.callers.slice(0, 6)) {
        const mark = c.match.tier === 'definite' ? style.red('✗') : style.yellow('!')
        out.push(`     ${mark} ${loc(c.item)} ${c.item.name}`)
      }
      if (g.callers.length > 6) out.push(style.dim(`       … and ${g.callers.length - 6} more`))
    }
  }
  return out.join('\n')
}

function callerCount(groups: readonly EndpointGroup[]): number {
  return groups.reduce((sum, g) => sum + g.callers.length, 0)
}

// ─── Markdown ────────────────────────────────────────────────────────────

export function renderMarkdown(audit: Audit, top: number): string {
  const { totals } = audit
  const parts: string[] = []
  parts.push(heading(1, 'Reuse audit'))
  parts.push(`Reuse score: **${audit.score}/100**. ${summary(audit)}\n`)
  parts.push(
    table(
      ['', 'Lines', 'Matches'],
      [
        ['Definite rebuilds', n(totals.duplicateLines.definite), n(totals.matches.definite)],
        [
          'Likely rebuilds (counted at half)',
          n(totals.duplicateLines.likely),
          n(totals.matches.likely),
        ],
      ],
    ),
  )
  const extras = [
    `${plural(audit.clusters.length, 'cluster')} of duplicates`,
    plural(
      callerCount(audit.endpoints),
      'raw call to a wrapped endpoint',
      'raw calls to wrapped endpoints',
    ),
  ]
  if (totals.allowed > 0)
    extras.push(`${plural(totals.allowed, 'pair')} allowed by config or comment`)
  parts.push(`${extras.join(', ')}.\n`)

  const shown = audit.clusters.slice(0, top)
  parts.push(
    heading(2, shown.length < audit.clusters.length ? `Top ${shown.length} clusters` : 'Clusters'),
  )
  if (shown.length === 0) parts.push('_None found._\n')
  shown.forEach((c, i) => {
    parts.push(heading(3, `${i + 1}. ${c.keeper.name} (${c.kind}), ${saves(c)}`))
    parts.push(`${advice(c)}\n`)
    parts.push(
      table(
        ['', 'Item', 'Location', 'Lines', 'Why'],
        [
          [
            'keep',
            code(c.keeper.name),
            code(loc(c.keeper)),
            n(c.keeper.endLine - c.keeper.line + 1),
            usage(c.keeper),
          ],
          ...c.members.map((m) => [
            m.match.tier,
            code(m.item.name),
            code(loc(m.item)),
            n(m.lines),
            withJudge(
              [relation(m.match, m.item, c.keeper), ...extraEvidence(m.match)].join('; '),
              m.judge,
            ),
          ]),
        ],
      ),
    )
  })
  if (audit.clusters.length > shown.length) {
    parts.push(
      `_… and ${n(audit.clusters.length - shown.length)} more clusters (raise --top to list them)._\n`,
    )
  }

  parts.push(heading(2, 'Endpoints called directly'))
  parts.push(
    table(
      ['Endpoint', 'Already wrapped by', 'Called directly in'],
      audit.endpoints.map((g) => [
        code(g.endpoint),
        `${code(g.client.name)} ${code(loc(g.client))}`,
        g.callers
          .map(
            (c) =>
              `${c.match.tier === 'definite' ? '' : '(likely) '}${code(c.item.name)} ${code(loc(c.item))}`,
          )
          .join('<br>'),
      ]),
    ),
  )
  parts.push(heading(2, 'How the score works'))
  parts.push(
    `The score is the share of lines in components, hooks, utilities and types that is not a rebuild of something else, out of 100. A cluster's keeper is its most used member; every other member counts as duplicate lines, likely ones at ${LIKELY_WEIGHT * 100}%. Raw endpoint calls are listed but do not change the score. Pairs accepted in \`reuse-lens.config.json\` or with a \`reuse-ignore\` comment are left out.\n`,
  )
  return parts.join('\n')
}

// ─── HTML ────────────────────────────────────────────────────────────────

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function renderHtml(audit: Audit, top: number, title = 'Reuse audit'): string {
  const { totals } = audit
  const shown = audit.clusters.slice(0, top)
  const tierCell = (tier: string) => `<span class="tier ${tier}">${tier}</span>`
  const clusters = shown
    .map((c, i) => {
      const rows = [
        `<tr class="keep"><td><span class="tier keep">keep</span></td><td><code>${esc(c.keeper.name)}</code></td><td><code>${esc(loc(c.keeper))}</code></td><td class="num">${n(c.keeper.endLine - c.keeper.line + 1)}</td><td>${esc(usage(c.keeper))}</td></tr>`,
        ...c.members.map(
          (m) =>
            `<tr><td>${tierCell(m.match.tier)}</td><td><code>${esc(m.item.name)}</code></td><td><code>${esc(loc(m.item))}</code></td><td class="num">${n(m.lines)}</td><td>${esc(withJudge([relation(m.match, m.item, c.keeper), ...extraEvidence(m.match)].join('; '), m.judge))}</td></tr>`,
        ),
      ].join('\n')
      return `<section class="cluster">
<h3><span class="rank">${i + 1}</span> ${esc(c.keeper.name)} <small>${esc(c.kind)}, ${esc(saves(c))}</small></h3>
<p>${esc(advice(c))}</p>
<div class="scroll"><table><thead><tr><th></th><th>Item</th><th>Location</th><th class="num">Lines</th><th>Why</th></tr></thead><tbody>
${rows}
</tbody></table></div>
</section>`
    })
    .join('\n')
  const endpoints =
    audit.endpoints.length === 0
      ? '<p class="none">None found.</p>'
      : `<div class="scroll"><table><thead><tr><th>Endpoint</th><th>Already wrapped by</th><th>Called directly in</th></tr></thead><tbody>
${audit.endpoints
  .map(
    (g) =>
      `<tr><td><code>${esc(g.endpoint)}</code></td><td><code>${esc(g.client.name)}</code><br><small>${esc(loc(g.client))}</small></td><td>${g.callers
        .map(
          (c) =>
            `${tierCell(c.match.tier)} <code>${esc(c.item.name)}</code> <small>${esc(loc(c.item))}</small>`,
        )
        .join('<br>')}</td></tr>`,
  )
  .join('\n')}
</tbody></table></div>`
  const scoreClass = audit.score >= 95 ? 'good' : audit.score >= 85 ? 'fair' : 'poor'
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root { --bg: #fbfbfa; --fg: #1f2328; --muted: #656d76; --line: #d8dee4; --card: #ffffff;
  --definite: #b42318; --likely: #a15c07; --keep: #1a7f37; --good: #1a7f37; --fair: #a15c07; --poor: #b42318; }
@media (prefers-color-scheme: dark) { :root { --bg: #0f1115; --fg: #e6edf3; --muted: #8d96a0; --line: #30363d; --card: #161b22;
  --definite: #ff7b72; --likely: #e3b341; --keep: #3fb950; --good: #3fb950; --fair: #e3b341; --poor: #ff7b72; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1040px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { margin: 0 0 4px; font-size: 26px; } h2 { margin: 40px 0 12px; font-size: 19px; } h3 { margin: 0 0 6px; font-size: 16px; }
small, .muted { color: var(--muted); font-weight: 400; }
code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.score { display: flex; gap: 24px; align-items: center; flex-wrap: wrap; margin: 20px 0; padding: 20px; background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
.score .value { font-size: 44px; font-weight: 700; line-height: 1; } .score .value small { font-size: 18px; }
.good { color: var(--good); } .fair { color: var(--fair); } .poor { color: var(--poor); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; flex: 1; min-width: 260px; }
.stats div { font-size: 13px; color: var(--muted); } .stats b { display: block; font-size: 18px; color: var(--fg); }
.cluster { margin: 16px 0; padding: 16px; background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
.cluster p { margin: 0 0 10px; }
.rank { display: inline-block; min-width: 24px; color: var(--muted); }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; vertical-align: top; padding: 6px 8px; border-top: 1px solid var(--line); }
th { color: var(--muted); font-weight: 500; border-top: 0; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.tier { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .03em; }
.tier.definite { color: var(--definite); } .tier.likely { color: var(--likely); } .tier.keep { color: var(--keep); }
.none { color: var(--muted); }
</style>
</head>
<body>
<main>
<h1>${esc(title)}</h1>
<p class="muted">${esc(summary(audit))}</p>
<div class="score">
<div class="value ${scoreClass}">${audit.score}<small>/100</small></div>
<div class="stats">
<div><b>${n(totals.lines)}</b>lines in ${n(totals.items)} items</div>
<div><b>${n(totals.duplicateLines.definite)}</b>lines in definite rebuilds</div>
<div><b>${n(totals.duplicateLines.likely)}</b>lines in likely rebuilds</div>
<div><b>${n(audit.clusters.length)}</b>clusters</div>
<div><b>${n(callerCount(audit.endpoints))}</b>raw calls to wrapped endpoints</div>
</div>
</div>
<h2>${shown.length < audit.clusters.length ? `Top ${shown.length} of ${n(audit.clusters.length)} clusters` : 'Clusters'}</h2>
${shown.length === 0 ? '<p class="none">None found.</p>' : clusters}
<h2>Endpoints called directly</h2>
${endpoints}
<h2>How the score works</h2>
<p>The share of lines in components, hooks, utilities and types that is not a rebuild of something else, out of 100. A cluster's keeper is its most used member; every other member counts as duplicate lines, likely ones at ${LIKELY_WEIGHT * 100}%. Raw endpoint calls are listed but do not change the score. Pairs accepted in <code>reuse-lens.config.json</code> or with a <code>reuse-ignore</code> comment are left out.</p>
</main>
</body>
</html>
`
}

// ─── JSON ────────────────────────────────────────────────────────────────

const ref = (item: InventoryEntry) => ({
  id: item.id,
  name: item.name,
  kind: item.kind,
  file: item.file,
  line: item.line,
  lines: item.endLine - item.line + 1,
  usedBy: item.usedBy,
})

export function auditJson(audit: Audit) {
  return {
    format: audit.format,
    score: audit.score,
    totals: audit.totals,
    clusters: audit.clusters.map((c) => ({
      kind: c.kind,
      keeper: ref(c.keeper),
      linesSaved: c.linesSaved,
      advice: advice(c),
      members: c.members.map((m) => ({
        ...ref(m.item),
        tier: m.match.tier,
        score: m.match.score,
        reason: m.match.reason,
        summary: relation(m.match, m.item, c.keeper),
        evidence: m.match.evidence,
        ...(m.judge !== undefined ? { judge: m.judge } : {}),
      })),
    })),
    endpoints: audit.endpoints.map((g) => ({
      endpoint: g.endpoint,
      client: ref(g.client),
      callers: g.callers.map((c) => ({
        ...ref(c.item),
        tier: c.match.tier,
        evidence: c.match.evidence,
      })),
    })),
  }
}
