import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { type Audit, buildAudit, clusterMatches } from '../src/audit/audit.js'
import { auditJson, renderHtml, renderMarkdown, renderText } from '../src/audit/render.js'
import { createProgram } from '../src/cli/program.js'
import { buildIndex } from '../src/index/build.js'
import type { InventoryEntry } from '../src/inventory/inventory.js'
import type { Match } from '../src/match/match.js'
import { fixture, tempDir } from './helpers.js'

let audit: Audit

beforeAll(async () => {
  audit = await buildAudit(await buildIndex(fixture('vite-react-app'), { useCache: false }))
})

describe('audit of the Vite fixture', () => {
  it('clusters the planted rebuilds around the item to keep', () => {
    expect(
      audit.clusters.map((c) => [
        c.keeper.name,
        c.members.map((m) => `${m.match.tier} ${m.item.name}`),
        c.linesSaved,
      ]),
    ).toEqual([
      ['useDebounce', ['definite useDelay'], { definite: 8, likely: 0 }],
      ['Plan', ['definite BillingPlan'], { definite: 7, likely: 0 }],
      ['PricingCard', ['likely PlanCard'], { definite: 0, likely: 8 }],
    ])
  })

  it('groups raw calls under the client that already wraps the endpoint', () => {
    expect(
      audit.endpoints.map((g) => [g.endpoint, g.client.name, g.callers.map((c) => c.item.name)]),
    ).toEqual([['GET /api/plans', 'getPlans', ['PlanPicker']]])
  })

  it('scores the share of lines that is not duplicated, likely lines at half', () => {
    const { lines, duplicateLines } = audit.totals
    expect(duplicateLines).toEqual({ definite: 15, likely: 8 })
    const share = (15 + 0.5 * 8) / lines
    expect(audit.score).toBe(Math.floor(100 * (1 - share)))
    expect(audit.totals.matches).toEqual({ definite: 3, likely: 1 })
  })

  it('is deterministic', async () => {
    const again = await buildAudit(await buildIndex(fixture('vite-react-app'), { useCache: false }))
    expect(auditJson(again)).toEqual(auditJson(audit))
  })
})

describe('clustering', () => {
  const entry = (name: string, usedBy: number, lines = 10): InventoryEntry =>
    ({
      kind: 'utility',
      name,
      id: `src/${name}.ts#${name}`,
      file: `src/${name}.ts`,
      line: 1,
      endLine: lines,
      usedBy,
      exported: true,
    }) as InventoryEntry
  const match = (a: InventoryEntry, b: InventoryEntry, tier: 'definite' | 'likely'): Match => {
    const [x, y] = a.id < b.id ? [a, b] : [b, a]
    return {
      a: x.id,
      b: y.id,
      kind: 'utility',
      tier,
      score: tier === 'definite' ? 1 : 0.7,
      reason: 'similar',
      evidence: [],
    }
  }
  const run = (items: InventoryEntry[], matches: Match[]) =>
    clusterMatches(matches, new Map(items.map((i) => [i.id, i]))).map((c) => [
      c.keeper.name,
      c.members.map((m) => m.item.name).sort(),
    ])

  it('keeps the most used member', () => {
    const [a, b, c] = [entry('a', 0), entry('b', 5), entry('c', 1)]
    expect(run([a, b, c], [match(a, b, 'definite'), match(b, c, 'definite')])).toEqual([
      ['b', ['a', 'c']],
    ])
  })

  it('never chains: a member must match the keeper itself', () => {
    const [a, b, c] = [entry('a', 3), entry('b', 2), entry('c', 1)]
    // a ~ b and b ~ c, but a and c are unrelated
    expect(run([a, b, c], [match(a, b, 'likely'), match(b, c, 'likely')])).toEqual([['a', ['b']]])
  })

  it('forms definite clusters before likely ones', () => {
    const [x, y, z] = [entry('x', 5), entry('y', 1), entry('z', 0)]
    // y and z are the same code; z only resembles the popular x
    expect(run([x, y, z], [match(y, z, 'definite'), match(x, z, 'likely')])).toEqual([['y', ['z']]])
  })

  it('ranks by lines saved, likely lines at half', () => {
    const [k1, m1, k2, m2] = [
      entry('k1', 2),
      entry('m1', 0, 30),
      entry('k2', 2),
      entry('m2', 0, 20),
    ]
    expect(run([k1, m1, k2, m2], [match(k1, m1, 'likely'), match(k2, m2, 'definite')])).toEqual([
      ['k2', ['m2']],
      ['k1', ['m1']],
    ])
  })
})

describe('accepted pairs', () => {
  let dir: string
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('leaves out pairs allowed by config or an ignore comment', async () => {
    dir = await mkdtemp(join(tmpdir(), 'reuse-audit-'))
    await cp(fixture('vite-react-app'), dir, { recursive: true })
    const hook = join(dir, 'src/hooks/useDelay.ts')
    await writeFile(
      hook,
      (await readFile(hook, 'utf8')).replace(
        'export function',
        '// reuse-ignore: kept for the legacy bundle\nexport function',
      ),
    )
    const index = await buildIndex(dir, { useCache: false })
    const result = await buildAudit(index, {
      allow: [
        { item: 'src/features/billing/PlanPicker.tsx#BillingPlan', reason: 'local view type' },
      ],
    })
    expect(result.clusters.map((c) => c.keeper.name)).toEqual(['PricingCard'])
    expect(result.totals.allowed).toBe(2)
  })
})

describe('reports', () => {
  it('text names the score, the clusters and the endpoints', () => {
    const text = renderText(audit, 10)
    expect(text).toContain(`Reuse score ${audit.score}/100`)
    expect(text).toContain('Top 3 clusters by lines saved (likely lines count at half)')
    expect(text).toContain('1. useDebounce hook, saves 8 lines (8 definite)')
    expect(text).toContain('✗ src/hooks/useDelay.ts:4 useDelay — same behaviour as useDebounce')
    expect(text).toContain('GET /api/plans wrapped by getPlans (src/api/plans.ts:4)')
  })

  it('markdown has a section per cluster with advice', () => {
    const md = renderMarkdown(audit, 20)
    expect(md).toContain(`Reuse score: **${audit.score}/100**`)
    expect(md).toContain('### 2. Plan (type), saves 7 lines (7 definite)')
    expect(md).toContain('Keep Plan (used by 1 file) and replace 1 copy: use Plan.')
    expect(md).toContain(
      '| `GET /api/plans` | `getPlans` `src/api/plans.ts:4` | `PlanPicker` `src/features/billing/PlanPicker.tsx:12` |',
    )
  })

  it('html is one self-contained, escaped page', () => {
    const html = renderHtml(audit, 20, 'Reuse audit: <app>')
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<title>Reuse audit: &lt;app&gt;</title>')
    expect(html).not.toMatch(/<script|<link /)
    expect(html).toContain('prefers-color-scheme: dark')
    expect(html).toContain(`${audit.score}<small>/100</small>`)
  })

  it('limits clusters to --top and says how many are left', () => {
    expect(renderText(audit, 1)).toContain('… and 2 more clusters')
    expect(renderMarkdown(audit, 1)).toContain('## Top 1 clusters')
  })
})

describe('reuse-lens audit command', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  it('writes a report file and fails under --min-score', async () => {
    const out = await tempDir()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const file = join(out.dir, 'audit.md')
      await createProgram().parseAsync(
        [
          'audit',
          fixture('vite-react-app'),
          '--no-cache',
          '--format',
          'markdown',
          '--out',
          file,
          '--min-score',
          '99',
        ],
        { from: 'user' },
      )
      expect(await readFile(file, 'utf8')).toContain('# Reuse audit')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Wrote the markdown report'))
      expect(err).toHaveBeenCalledWith(expect.stringContaining('below --min-score 99'))
      expect(process.exitCode).toBe(1)
    } finally {
      await out.cleanup()
    }
  })

  it('rejects an unknown format', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await createProgram().parseAsync(['audit', fixture('vite-react-app'), '--format', 'pdf'], {
      from: 'user',
    })
    expect(err).toHaveBeenCalledWith(expect.stringContaining('unknown --format "pdf"'))
    expect(process.exitCode).toBe(2)
  })
})

describe('vendored UI detection without components.json', () => {
  it('treats a directory of Radix wrappers as a vendored library', async () => {
    const { radixUiDirs } = await import('../src/detect/ui-library.js')
    const ui = ['dialog', 'tabs', 'menubar', 'tooltip', 'popover', 'select'].map(
      (n) => [`packages/ui/primitives/${n}.tsx`, [`@radix-ui/react-${n}`, 'react']] as const,
    )
    const app = [
      ['src/features/a.tsx', ['@radix-ui/react-dialog']],
      ['src/features/b.tsx', ['react']],
      ['src/features/c.tsx', ['react']],
    ] as const
    expect(radixUiDirs([...ui, ['packages/ui/primitives/utils.ts', ['clsx']], ...app])).toEqual([
      'packages/ui/primitives',
    ])
  })
})
