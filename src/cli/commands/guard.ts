import { isAbsolute, relative, resolve, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import pc from 'picocolors'
import {
  BaselineError,
  BaselineIndex,
  baselineFrom,
  readBaseline,
  writeBaseline,
} from '../../guard/baseline.js'
import { ConfigError, type FailOn, loadConfig } from '../../guard/config.js'
import { GitError, isGitRepo } from '../../guard/git.js'
import {
  type Finding,
  type FindingMatch,
  type GuardResult,
  type GuardTarget,
  applyVerdicts,
  judgeablePairs,
  runGuard,
} from '../../guard/guard.js'
import { buildInventory } from '../../inventory/inventory.js'
import { type JudgeOutcome, JudgeRun, isVerdict } from '../../judge/run.js'
import { allMatches } from '../../match/all.js'
import { extraEvidence, headline } from '../../report/wording.js'
import { type IndexFlags, loadIndex, plural, reuseDir } from '../shared.js'

export interface GuardCommandOptions extends IndexFlags {
  path?: string
  base?: string
  staged?: boolean
  all?: boolean
  format?: string
  failOn?: string
  /** Commander sets this to false for --no-baseline. */
  baseline?: boolean
  updateBaseline?: boolean
  judge?: boolean
  judgeDryRun?: boolean
  verbose?: boolean
}

const FORMATS = ['text', 'json', 'github'] as const
type Format = (typeof FORMATS)[number]

class UsageError extends Error {}

export async function guardCommand(files: string[], opts: GuardCommandOptions): Promise<void> {
  try {
    await guard(files, opts)
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof GitError ||
      error instanceof ConfigError ||
      error instanceof BaselineError
    ) {
      console.error(pc.red(`reuse-lens guard: ${error.message}`))
      process.exitCode = 2
      return
    }
    throw error
  }
}

async function guard(files: string[], opts: GuardCommandOptions): Promise<void> {
  const started = performance.now()
  const root = resolve(opts.path ?? '.')
  const format = (opts.format ?? 'text') as Format
  if (!FORMATS.includes(format)) {
    throw new UsageError(`unknown --format "${opts.format}"; use text, json or github`)
  }
  const { config } = await loadConfig(root)
  let failOn: FailOn = config.failOn
  if (opts.failOn !== undefined) {
    if (opts.failOn !== 'definite' && opts.failOn !== 'likely' && opts.failOn !== 'never') {
      throw new UsageError(`unknown --fail-on "${opts.failOn}"; use definite, likely or never`)
    }
    failOn = opts.failOn
  }

  const target = opts.updateBaseline === true ? undefined : await chooseTarget(root, files, opts)
  const index = await loadIndex(root, {
    ...opts,
    exclude: [...config.exclude, ...(opts.exclude ?? [])],
  })

  if (opts.updateBaseline === true) {
    const inventory = buildInventory(index)
    const matches = allMatches(inventory.items, { vendoredDirs: index.vendoredDirs })
    await writeBaseline(root, config.baseline, baselineFrom(matches))
    const definite = matches.filter((m) => m.tier === 'definite').length
    console.log(
      `Wrote ${plural(matches.length, 'known pair')} (${definite} definite, ${matches.length - definite} likely) to ${config.baseline}.`,
    )
    console.log(pc.dim('Commit it: guard will report only duplicates that are not in it.'))
    return
  }

  const baseline = opts.baseline === false ? undefined : await readBaseline(root, config.baseline)
  let result = await runGuard({
    index,
    target: target!,
    failOn,
    allow: config.allow,
    ...(baseline !== undefined ? { baseline: new BaselineIndex(baseline) } : {}),
  })
  const judge = await JudgeRun.create(config.judge, opts, reuseDir(root, opts))
  if (judge !== undefined) {
    const pairs = judgeablePairs(result)
    if (pairs.length > 0) result = applyVerdicts(result, await judge.judge(root, pairs))
  }
  const ms = Math.round(performance.now() - started)

  if (format === 'json') console.log(JSON.stringify(toJson(result), null, 2))
  else if (format === 'github') printGithub(result)
  else printText(result, target!, opts.verbose === true, ms)

  if (result.blocking > 0) process.exitCode = 1
}

async function chooseTarget(
  root: string,
  files: string[],
  opts: GuardCommandOptions,
): Promise<GuardTarget> {
  const modes = [files.length > 0, opts.all === true, opts.staged === true, opts.base !== undefined]
  if (modes.filter(Boolean).length > 1) {
    throw new UsageError('use only one of: file arguments, --all, --staged, --base')
  }
  if (opts.all === true) return { kind: 'all' }
  if (files.length > 0) {
    return {
      kind: 'files',
      files: files.map((file) => {
        // Relative to the current directory, as usual; failing that, to the root.
        const fromCwd = relative(root, resolve(file))
        const rel = inside(fromCwd) ? fromCwd : relative(root, resolve(root, file))
        if (!inside(rel)) throw new UsageError(`${file} is outside ${root}`)
        return rel.split(sep).join('/')
      }),
    }
  }
  if (!(await isGitRepo(root))) {
    throw new UsageError(
      `${root} is not in a git repository; name the files to check, or use --all`,
    )
  }
  if (opts.staged === true) return { kind: 'changes', source: { kind: 'staged' } }
  if (opts.base !== undefined) return { kind: 'changes', source: { kind: 'base', ref: opts.base } }
  return { kind: 'changes', source: { kind: 'working' } }
}

function inside(rel: string): boolean {
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function evidenceOf(m: FindingMatch): string[] {
  return extraEvidence(m.match)
}

function describeTarget(target: GuardTarget, result: GuardResult): string {
  const items = plural(result.checked, 'item')
  if (target.kind === 'all') return `${items} in ${plural(result.files.length, 'file')}`
  if (target.kind === 'files') return `${items} in ${plural(result.files.length, 'named file')}`
  const { new: added, changed } = result.statuses
  const kinds =
    added > 0 && changed > 0
      ? `${added} new and ${plural(changed, 'changed item')}`
      : changed > 0
        ? plural(changed, 'changed item')
        : plural(added, 'new item')
  const what =
    result.checked === 0
      ? `nothing new or changed in ${plural(result.files.length, 'changed source file')}`
      : `${kinds} in ${plural(result.files.length, 'changed file')}`
  const source = target.source
  if (source.kind === 'staged') return `${what} (staged)`
  if (source.kind === 'base') return `${what} since ${source.ref}`
  return `${what} (uncommitted)`
}

function printText(result: GuardResult, target: GuardTarget, verbose: boolean, ms: number): void {
  for (const warning of result.warnings) console.error(pc.yellow(`warning: ${warning}`))
  console.log(pc.dim(`reuse-lens guard: ${describeTarget(target, result)}`))

  for (const finding of result.findings) {
    if ((finding.allowed !== undefined || finding.dismissed === true) && !verbose) continue
    printFinding(finding)
  }

  if (result.checked === 0) {
    console.log('Nothing to check: no new or changed components, hooks or utilities.')
    return
  }
  console.log('')
  if (result.findings.length === 0) {
    console.log(`${pc.green('✓')} no rebuilds found ${pc.dim(`(${ms} ms)`)}`)
    return
  }
  const parts = [
    plural(result.blocking, 'rebuild found', 'rebuilds found'),
    plural(result.warned, 'possible rebuild'),
    `${result.allowed} allowed`,
  ]
  if (result.dismissed > 0) parts.push(`${result.dismissed} dismissed by the judge`)
  console.log(`${parts.join(', ')} ${pc.dim(`(${ms} ms)`)}`)
  if (result.blocking > 0) {
    console.log(
      pc.dim(
        'Reuse the existing code, or mark a deliberate copy with `// reuse-ignore: <reason>` above it.',
      ),
    )
  }
}

function printFinding(finding: Finding): void {
  const { item } = finding
  const mark =
    finding.allowed !== undefined || finding.dismissed === true
      ? pc.dim('–')
      : finding.blocking
        ? pc.red('✗')
        : pc.yellow('!')
  const status = finding.status === 'listed' ? '' : ` (${finding.status})`
  console.log(`${mark} ${item.file}:${item.line} ${pc.bold(item.name)}${status}`)
  const [first, ...rest] = finding.matches
  if (first === undefined) return
  console.log(`  ${headline(first, item, (loc) => pc.dim(`(${loc})`))}`)
  for (const line of evidenceOf(first)) console.log(pc.dim(`    ${line}`))
  if (finding.allowed !== undefined) {
    console.log(pc.dim(`  allowed by ${finding.allowed.by}: ${finding.allowed.reason}`))
    return
  }
  const judged = finding.judge
  if (judged !== undefined) console.log(`  ${pc.magenta('judge')} ${judgeLine(judged)}`)
  if (finding.dismissed === true) return
  console.log(`  ${pc.cyan('→')} ${finding.suggestion}`)
  if (isVerdict(judged) && judged.suggestion !== undefined) {
    console.log(`  ${pc.cyan('→')} ${judged.suggestion} ${pc.dim('(judge)')}`)
  }
  const others = rest.filter((m) => m.allowed === undefined)
  if (others.length > 0) {
    // Names only, unless a name alone would be ambiguous.
    const shown = others
      .slice(0, 3)
      .map((m) => (m.other.name === item.name ? `${m.other.name} (${m.other.file})` : m.other.name))
      .join(', ')
    const more = others.length > 3 ? ` and ${others.length - 3} more` : ''
    console.log(pc.dim(`  also resembles ${shown}${more}`))
  }
}

export function judgeLine(outcome: JudgeOutcome): string {
  if ('verdict' in outcome) {
    const model = outcome.by.replace(/^anthropic:/, '')
    return `${outcome.verdict}: ${outcome.reason} ${pc.dim(`(${model})`)}`
  }
  if ('skipped' in outcome) return pc.dim(`not judged: ${outcome.skipped}`)
  return pc.yellow(`failed: ${outcome.error}`)
}

export function toJson(result: GuardResult) {
  return {
    format: 1,
    ...(result.baseCommit !== undefined ? { base: result.baseCommit } : {}),
    failOn: result.failOn,
    checked: { files: result.files.length, items: result.checked },
    summary: {
      blocking: result.blocking,
      warned: result.warned,
      allowed: result.allowed,
      dismissed: result.dismissed,
    },
    findings: result.findings.map((f) => ({
      id: f.item.id,
      name: f.item.name,
      kind: f.item.kind,
      file: f.item.file,
      line: f.item.line,
      endLine: f.item.endLine,
      status: f.status,
      tier: f.tier,
      blocking: f.blocking,
      ...(f.allowed !== undefined ? { allowed: f.allowed } : {}),
      suggestion: f.suggestion,
      ...(f.judge !== undefined ? { judge: f.judge } : {}),
      ...(f.dismissed === true ? { dismissed: true } : {}),
      matches: f.matches.map((m) => ({
        id: m.other.id,
        name: m.other.name,
        file: m.other.file,
        line: m.other.line,
        usedBy: m.other.usedBy,
        tier: m.match.tier,
        score: m.match.score,
        reason: m.match.reason,
        summary: headline(m, f.item),
        evidence: m.match.evidence,
        ...(m.allowed !== undefined ? { allowed: m.allowed } : {}),
      })),
    })),
    warnings: result.warnings,
  }
}

/** GitHub workflow commands: one annotation per finding, on the new item's lines. */
function printGithub(result: GuardResult): void {
  for (const warning of result.warnings) console.log(`::warning::${escapeData(warning)}`)
  for (const finding of result.findings) {
    if (finding.allowed !== undefined || finding.dismissed === true) continue
    const first = finding.matches[0]!
    const level = finding.blocking ? 'error' : 'warning'
    const props = [
      `file=${escapeProperty(finding.item.file)}`,
      `line=${finding.item.line}`,
      `endLine=${finding.item.endLine}`,
      `title=${escapeProperty(`reuse-lens: ${finding.item.name} rebuilds ${first.other.name}`)}`,
    ].join(',')
    const message = [
      headline(first, finding.item),
      ...evidenceOf(first),
      `→ ${finding.suggestion}`,
    ].join('\n')
    console.log(`::${level} ${props}::${escapeData(message)}`)
  }
  console.log(
    `${plural(result.blocking, 'rebuild found', 'rebuilds found')}, ${plural(result.warned, 'possible rebuild')}, ${result.allowed} allowed`,
  )
}

function escapeData(text: string): string {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C')
}
