import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import pc from 'picocolors'
import { buildAudit } from '../../audit/audit.js'
import { auditJson, renderHtml, renderMarkdown, renderText } from '../../audit/render.js'
import type { ItemKind } from '../../extract/items.js'
import { ConfigError, loadConfig } from '../../guard/config.js'
import { JudgeRun, pairKey } from '../../judge/run.js'
import { type IndexFlags, loadIndex, reuseDir } from '../shared.js'

export interface AuditCommandOptions extends IndexFlags {
  format?: string
  out?: string
  top?: string
  kind?: string
  minScore?: string
  judge?: boolean
  judgeDryRun?: boolean
}

const FORMATS = ['text', 'markdown', 'html', 'json'] as const
type Format = (typeof FORMATS)[number]
const KINDS: readonly ItemKind[] = ['component', 'hook', 'utility', 'type']

export async function auditCommand(path: string, opts: AuditCommandOptions): Promise<void> {
  const format = (opts.format ?? 'text') as Format
  const fail = (message: string) => {
    console.error(pc.red(`reuse-lens audit: ${message}`))
    process.exitCode = 2
  }
  if (!FORMATS.includes(format))
    return fail(`unknown --format "${opts.format}"; use text, markdown, html or json`)
  if (opts.kind !== undefined && !KINDS.includes(opts.kind as ItemKind)) {
    return fail(`unknown --kind "${opts.kind}"; use component, hook, utility or type`)
  }
  const top = Number.parseInt(opts.top ?? (format === 'text' ? '10' : '20'), 10)
  if (Number.isNaN(top) || top < 0) return fail('--top must be a number')
  const minScore = opts.minScore === undefined ? undefined : Number.parseInt(opts.minScore, 10)
  if (minScore !== undefined && (Number.isNaN(minScore) || minScore < 0 || minScore > 100)) {
    return fail('--min-score must be between 0 and 100')
  }

  const root = resolve(path)
  let config: Awaited<ReturnType<typeof loadConfig>>['config']
  try {
    config = (await loadConfig(root)).config
  } catch (error) {
    if (error instanceof ConfigError) return fail(error.message)
    throw error
  }
  const index = await loadIndex(root, {
    ...opts,
    exclude: [...config.exclude, ...(opts.exclude ?? [])],
  })
  const audit = await buildAudit(index, {
    allow: config.allow,
    ...(opts.kind !== undefined ? { kind: opts.kind as ItemKind } : {}),
  })

  const judge = await JudgeRun.create(config.judge, opts, reuseDir(root, opts))
  if (judge !== undefined) {
    const members = audit.clusters
      .slice(0, top)
      .flatMap((c) => c.members.filter((m) => m.match.tier === 'likely').map((m) => ({ c, m })))
    const verdicts = await judge.judge(
      root,
      members.map(({ c, m }) => ({ item: m.item, existing: c.keeper })),
    )
    for (const { c, m } of members) {
      const outcome = verdicts.get(pairKey(m.item, c.keeper))
      if (outcome !== undefined) m.judge = outcome
    }
  }

  const title = `Reuse audit: ${basename(root)}`
  const output =
    format === 'json'
      ? `${JSON.stringify(auditJson(audit), null, 2)}\n`
      : format === 'html'
        ? renderHtml(audit, top, title)
        : format === 'markdown'
          ? renderMarkdown(audit, top)
          : `${renderText(audit, top, opts.out === undefined ? pc : undefined)}\n`

  if (opts.out !== undefined) {
    const out = resolve(opts.out)
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, output)
    console.log(`Reuse score ${audit.score}/100. Wrote the ${format} report to ${opts.out}.`)
  } else {
    process.stdout.write(output)
  }

  if (minScore !== undefined && audit.score < minScore) {
    console.error(pc.red(`reuse-lens audit: score ${audit.score} is below --min-score ${minScore}`))
    process.exitCode = 1
  }
}
