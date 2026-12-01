import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProgram } from '../src/cli/program.js'
import { BaselineIndex } from '../src/guard/baseline.js'
import { ConfigError, findAllowRule, parseConfig } from '../src/guard/config.js'
import { parseNameStatus } from '../src/guard/git.js'
import { runGuard } from '../src/guard/guard.js'
import { findIgnore } from '../src/guard/ignore.js'
import { buildIndex } from '../src/index/build.js'
import { fixture } from './helpers.js'

const REBUILDS = ['src/features/billing/PlanCard.tsx', 'src/hooks/useDelay.ts']

function git(dir: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: dir, encoding: 'utf8' },
  )
}

/** The Vite fixture as a git repo: everything committed except the two planted rebuilds. */
async function repoWithRebuilds(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'reuse-guard-'))
  await cp(fixture('vite-react-app'), dir, { recursive: true })
  await writeFile(join(dir, '.gitignore'), '.reuse-lens/\n')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '.')
  git(dir, 'reset', '-q', ...REBUILDS)
  git(dir, 'commit', '-qm', 'base')
  return dir
}

let dir: string
let out: string[]
let err: string[]

async function guard(...args: string[]): Promise<string> {
  out = []
  err = []
  process.exitCode = undefined
  await createProgram().parseAsync(['guard', '--path', dir, '--no-cache', ...args], {
    from: 'user',
  })
  return out.join('\n').replace(/ \(\d+ ms\)/g, '')
}

beforeEach(async () => {
  dir = await repoWithRebuilds()
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    out.push(String(line))
  })
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    err.push(String(line))
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  process.exitCode = undefined
  await rm(dir, { recursive: true, force: true })
})

describe('reuse-lens guard on uncommitted changes', () => {
  it('reproduces the PRD example: blocks the renamed hook, warns on the lookalike card', async () => {
    expect(await guard()).toBe(
      [
        'reuse-lens guard: 2 new items in 2 changed files (uncommitted)',
        '✗ src/hooks/useDelay.ts:4 useDelay (new)',
        '  same behaviour as useDebounce (src/hooks/useDebounce.ts:4)',
        '    same number of parameters (2)',
        '    both use clearTimeout, setTimeout',
        '  → use useDebounce(value, delay)',
        '! src/features/billing/PlanCard.tsx:13 PlanCard (new)',
        '  68% match with PricingCard (src/components/PricingCard.tsx:11)',
        "    81% of the smaller one's structure appears in the other",
        '    both render Button, Card',
        '    same number of props (4)',
        '  → use <PricingCard />, which takes title, price, variant, onSelect',
        '',
        '1 rebuild found, 1 possible rebuild, 0 allowed',
        'Reuse the existing code, or mark a deliberate copy with `// reuse-ignore: <reason>` above it.',
      ].join('\n'),
    )
    expect(process.exitCode).toBe(1)
  })

  it('fails on likely findings too with --fail-on likely, and never with never', async () => {
    await guard('--fail-on', 'likely')
    expect(out.join('\n')).toContain('2 rebuilds found, 0 possible rebuilds')
    expect(process.exitCode).toBe(1)
    await guard('--fail-on', 'never')
    expect(process.exitCode).toBeUndefined()
  })

  it('passes once the rebuilds are gone', async () => {
    for (const file of REBUILDS) await rm(join(dir, file))
    expect(await guard()).toContain('Nothing to check')
    expect(process.exitCode).toBeUndefined()
  })

  it('skips items whose code did not change, and marks edited ones as changed', async () => {
    for (const file of REBUILDS) await rm(join(dir, file))
    const format = join(dir, 'src/lib/format.ts')
    // Reformatting changes nothing the fingerprint sees.
    await writeFile(format, `${(await readFile(format, 'utf8')).replace(/\n/g, '\n\n')}`)
    const debounce = join(dir, 'src/hooks/useDebounce.ts')
    await writeFile(
      debounce,
      (await readFile(debounce, 'utf8')).replace('delay = 300', 'delay = 500'),
    )
    const index = await buildIndex(dir, { useCache: false })
    const result = await runGuard({
      index,
      target: { kind: 'changes', source: { kind: 'working' } },
      failOn: 'definite',
    })
    expect(result.files).toEqual(['src/hooks/useDebounce.ts', 'src/lib/format.ts'])
    expect(result.statuses).toEqual({ new: 0, changed: 1, listed: 0 })
    expect(result.findings).toEqual([])
  })

  it('follows renames: a moved file with unchanged code is not new', async () => {
    git(dir, 'mv', 'src/components/PricingCard.tsx', 'src/components/Pricing.tsx')
    for (const file of REBUILDS) await rm(join(dir, file))
    const index = await buildIndex(dir, { useCache: false })
    const result = await runGuard({
      index,
      target: { kind: 'changes', source: { kind: 'working' } },
      failOn: 'definite',
    })
    expect(result.files).toEqual(['src/components/Pricing.tsx'])
    expect(result.checked).toBe(0)
  })
})

describe('types and endpoints', () => {
  it('reports a re-declared type and a raw call to a wrapped endpoint in a new file', async () => {
    const picker = 'src/features/billing/PlanPicker.tsx'
    for (const file of REBUILDS) await rm(join(dir, file))
    git(dir, 'rm', '-q', '--cached', picker)
    git(dir, 'commit', '-qm', 'untrack picker')
    expect(await guard()).toBe(
      [
        'reuse-lens guard: 2 new items in 1 changed file (uncommitted)',
        '✗ src/features/billing/PlanPicker.tsx:4 BillingPlan (new)',
        '  same shape as Plan (src/types/plan.ts:2)',
        '    same fields with the same types: currency, features, id, name, price',
        '  → use Plan',
        '✗ src/features/billing/PlanPicker.tsx:12 PlanPicker (new)',
        '  calls GET /api/plans, which getPlans (src/api/plans.ts:4) already wraps',
        '    getPlans wraps only this endpoint',
        '  → use getPlans() instead of calling it directly',
        '',
        '2 rebuilds found, 0 possible rebuilds, 0 allowed',
        'Reuse the existing code, or mark a deliberate copy with `// reuse-ignore: <reason>` above it.',
      ].join('\n'),
    )
    expect(process.exitCode).toBe(1)
  })

  it('suggests Pick for a subset and an intersection for a superset', async () => {
    for (const file of REBUILDS) await rm(join(dir, file))
    await writeFile(
      join(dir, 'src/features/billing/summary.ts'),
      `export interface PlanSummary { id: string; name: string; price: number }
export interface PlanWithStatus { id: string; name: string; price: number; currency: string; features: string[]; status: string }
`,
    )
    const text = await guard()
    expect(text).toContain('! src/features/billing/summary.ts:1 PlanSummary (new)')
    expect(text).toContain('  a subset of the fields of Plan (src/types/plan.ts:2)')
    expect(text).toContain("  → use Pick<Plan, 'id' | 'name' | 'price'>")
    expect(text).toContain('  every field of Plan (src/types/plan.ts:2), plus status')
    expect(text).toContain('  → use Plan & { status: string }')
  })
})

describe('git sources', () => {
  it('--staged checks only what is staged', async () => {
    git(dir, 'add', 'src/hooks/useDelay.ts')
    const text = await guard('--staged')
    expect(text).toContain('1 new item in 1 changed file (staged)')
    expect(text).toContain('useDelay')
    expect(text).not.toContain('PlanCard')
  })

  it('--base checks everything since the merge base, committed or not', async () => {
    git(dir, 'checkout', '-qb', 'feature')
    git(dir, 'add', 'src/hooks/useDelay.ts')
    git(dir, 'commit', '-qm', 'delay')
    const text = await guard('--base', 'main')
    expect(text).toContain('2 new items in 2 changed files since main')
    expect(process.exitCode).toBe(1)
  })

  it('reports an unknown ref as a usage error', async () => {
    await guard('--base', 'no-such-branch')
    expect(err.join('\n')).toContain('unknown git ref: no-such-branch')
    expect(process.exitCode).toBe(2)
  })
})

describe('other targets', () => {
  it('checks named files in full, without git', async () => {
    await rm(join(dir, '.git'), { recursive: true, force: true })
    const text = await guard('src/hooks/useDebounce.ts', 'README.md')
    expect(err.join('\n')).toContain('README.md: not checked')
    // Named files are checked in full: the existing hook matches its rebuild.
    expect(text).toContain('✗ src/hooks/useDebounce.ts:4 useDebounce')
    expect(text).toContain('same behaviour as useDelay')
    expect(text).toContain('1 rebuild found, 0 possible rebuilds')
  })

  it('needs git, named files or --all', async () => {
    await rm(join(dir, '.git'), { recursive: true, force: true })
    await guard()
    expect(err.join('\n')).toContain('not in a git repository')
    expect(process.exitCode).toBe(2)
  })

  it('rejects more than one target', async () => {
    await guard('--all', '--staged')
    expect(err.join('\n')).toContain('use only one of')
    expect(process.exitCode).toBe(2)
  })

  it('reports each pair once under --all', async () => {
    const text = await guard('--all')
    expect(text).toContain('3 rebuilds found, 1 possible rebuild, 0 allowed')
    // Reported under the less used side, the likelier newcomer.
    expect(text).toContain('✗ src/hooks/useDelay.ts:4 useDelay')
    expect(text).not.toContain('✗ src/hooks/useDebounce.ts')
  })
})

describe('suppression', () => {
  it('an ignore comment with a reason allows the item', async () => {
    const file = join(dir, 'src/hooks/useDelay.ts')
    const text = await readFile(file, 'utf8')
    await writeFile(
      file,
      text.replace(
        'export function',
        '// reuse-ignore: kept separate for the legacy bundle\nexport function',
      ),
    )
    const output = await guard()
    expect(output).not.toContain('useDelay')
    expect(output).toContain('0 rebuilds found, 1 possible rebuild, 1 allowed')
    expect(process.exitCode).toBeUndefined()

    await guard('--verbose')
    expect(out.join('\n')).toContain('allowed by comment: kept separate for the legacy bundle')
  })

  it('an ignore comment without a reason is not applied, and says so', async () => {
    const file = join(dir, 'src/hooks/useDelay.ts')
    await writeFile(
      file,
      (await readFile(fixture('vite-react-app/src/hooks/useDelay.ts'), 'utf8')).replace(
        'export function',
        '// reuse-ignore\nexport function',
      ),
    )
    await guard()
    expect(err.join('\n')).toContain('reuse-ignore above useDelay has no reason')
    expect(process.exitCode).toBe(1)
  })

  it('a config allow rule allows the pair', async () => {
    await writeFile(
      join(dir, 'reuse-lens.config.json'),
      JSON.stringify({
        allow: [
          {
            item: 'src/hooks/useDelay.ts#useDelay',
            with: 'src/hooks/useDebounce.ts#useDebounce',
            reason: 'migration in progress',
          },
        ],
      }),
    )
    expect(await guard()).toContain('0 rebuilds found, 1 possible rebuild, 1 allowed')
    expect(process.exitCode).toBeUndefined()
  })

  it('an invalid config is a usage error', async () => {
    await writeFile(
      join(dir, 'reuse-lens.config.json'),
      JSON.stringify({ allow: [{ item: 'src/hooks/useDelay.ts#useDelay' }] }),
    )
    await guard()
    expect(err.join('\n')).toContain('allow[0] needs a "reason"')
    expect(process.exitCode).toBe(2)
  })

  it('the baseline hides existing duplicates and still catches a new one', async () => {
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'rebuilds')
    await guard('--update-baseline')
    expect(out.join('\n')).toContain(
      'Wrote 4 known pairs (3 definite, 1 likely) to reuse-lens-baseline.json',
    )
    const baseline = JSON.parse(await readFile(join(dir, 'reuse-lens-baseline.json'), 'utf8'))
    expect(baseline.pairs).toHaveLength(4)

    expect(await guard('--all')).toContain('0 rebuilds found, 0 possible rebuilds, 4 allowed')
    expect(process.exitCode).toBeUndefined()

    // A third copy of the hook is new, so the baseline does not cover it.
    await writeFile(
      join(dir, 'src/hooks/useWait.ts'),
      (await readFile(join(dir, 'src/hooks/useDebounce.ts'), 'utf8')).replace(
        'useDebounce',
        'useWait',
      ),
    )
    const text = await guard('--all')
    expect(text).toContain('✗ src/hooks/useWait.ts:4 useWait')
    expect(process.exitCode).toBe(1)

    // --no-baseline shows everything again.
    expect(await guard('--all', '--no-baseline')).toContain('4 rebuilds found')
  })

  it('a baseline pair that grows from likely to definite is reported again', () => {
    const baseline = new BaselineIndex({
      format: 1,
      pairs: [{ a: 'x#A', b: 'y#B', tier: 'likely' }],
    })
    expect(baseline.covers('y#B', 'x#A', 'likely')).toBe(true)
    expect(baseline.covers('x#A', 'y#B', 'definite')).toBe(false)
  })
})

describe('machine formats', () => {
  it('json lists findings with matches, evidence and suggestions', async () => {
    const report = JSON.parse(await guard('--format', 'json'))
    expect(report.summary).toEqual({ blocking: 1, warned: 1, allowed: 0, dismissed: 0 })
    expect(report.checked).toEqual({ files: 2, items: 2 })
    expect(report.findings[0]).toMatchObject({
      id: 'src/hooks/useDelay.ts#useDelay',
      status: 'new',
      tier: 'definite',
      blocking: true,
      suggestion: 'use useDebounce(value, delay)',
      matches: [{ id: 'src/hooks/useDebounce.ts#useDebounce', reason: 'renamed', score: 1 }],
    })
    expect(process.exitCode).toBe(1)
  })

  it('github prints one annotation per finding', async () => {
    const lines = (await guard('--format', 'github')).split('\n')
    expect(lines[0]).toMatch(
      /^::error file=src\/hooks\/useDelay.ts,line=4,endLine=11,title=reuse-lens%3A useDelay rebuilds useDebounce::same behaviour as useDebounce \(src\/hooks\/useDebounce.ts:4\)%0A/,
    )
    expect(lines[1]).toMatch(/^::warning file=src\/features\/billing\/PlanCard.tsx,line=13,/)
    expect(lines[2]).toBe('1 rebuild found, 1 possible rebuild, 0 allowed')
  })
})

describe('units', () => {
  it('parses git name-status output, renames included', () => {
    expect(
      parseNameStatus('M\0a.ts\0A\0b.ts\0R095\0old.ts\0new.ts\0D\0gone.ts\0C100\0x.ts\0y.ts\0'),
    ).toEqual([
      { path: 'a.ts', basePath: 'a.ts' },
      { path: 'b.ts' },
      { path: 'new.ts', basePath: 'old.ts' },
      { path: 'y.ts' },
    ])
  })

  it('finds ignore comments directly above, in JSDoc, or trailing', () => {
    const lines = [
      '// reuse-ignore: generated',
      'export const a = 1',
      '',
      '/**',
      ' * Something.',
      ' * @reuse-ignore needed for SSR',
      ' */',
      'export function b() {}',
      '// reuse-ignore: separated by a blank line',
      '',
      'export function c() {}',
      'export function d() { // reuse-ignore - trailing reason',
      '/* reuse-ignore */',
      'export function e() {}',
    ]
    expect(findIgnore(lines, 2)).toEqual({ reason: 'generated' })
    expect(findIgnore(lines, 8)).toEqual({ reason: 'needed for SSR' })
    expect(findIgnore(lines, 11)).toBeUndefined()
    expect(findIgnore(lines, 12)).toEqual({ reason: 'trailing reason' })
    expect(findIgnore(lines, 14)).toEqual({ missingReason: true })
  })

  it('matches allow rules by id, file and pattern', () => {
    const rules = parseConfig({
      allow: [
        { item: 'src/legacy/**', reason: 'old code' },
        { item: 'src/a.ts#A', with: 'src/b.ts#B', reason: 'pair' },
        { item: 'src/forms/*.tsx#use*', reason: 'form hooks' },
      ],
    }).allow
    expect(findAllowRule(rules, 'src/legacy/deep/X.tsx#X', 'src/Y.tsx#Y')?.reason).toBe('old code')
    expect(findAllowRule(rules, 'src/a.ts#A', 'src/b.ts#B')?.reason).toBe('pair')
    expect(findAllowRule(rules, 'src/a.ts#A', 'src/c.ts#C')).toBeUndefined()
    expect(findAllowRule(rules, 'src/forms/Login.tsx#useLogin', 'x#y')?.reason).toBe('form hooks')
    expect(findAllowRule(rules, 'src/forms/deep/Login.tsx#useLogin', 'x#y')).toBeUndefined()
  })

  it('rejects unknown config keys and bad values', () => {
    expect(() => parseConfig({ failon: 'likely' })).toThrow(ConfigError)
    expect(() => parseConfig({ failOn: 'sometimes' })).toThrow(/failOn must be/)
    expect(parseConfig({}).failOn).toBe('definite')
  })
})
