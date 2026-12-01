import pc from 'picocolors'
import type { ItemKind } from '../../extract/items.js'
import { buildInventory } from '../../inventory/inventory.js'
import { search } from '../../search/search.js'
import { type IndexFlags, loadIndex, plural } from '../shared.js'

export interface SearchCommandOptions extends IndexFlags {
  path?: string
  json?: boolean
  kind?: string
  limit?: string
  all?: boolean
}

const KINDS: readonly ItemKind[] = ['component', 'hook', 'utility', 'type']

export async function searchCommand(query: string, opts: SearchCommandOptions): Promise<void> {
  if (opts.kind !== undefined && !KINDS.includes(opts.kind as ItemKind)) {
    console.error(`unknown --kind '${opts.kind}'; use component, hook, utility or type`)
    process.exitCode = 1
    return
  }
  const limit = Number.parseInt(opts.limit ?? '10', 10)
  const index = await loadIndex(opts.path ?? '.', opts)
  const results = search(buildInventory(index), query, {
    limit: Number.isNaN(limit) ? 10 : limit,
    ...(opts.kind !== undefined ? { kind: opts.kind as ItemKind } : {}),
    ...(opts.all === true ? { includePrivate: true } : {}),
  })

  if (opts.json === true) {
    console.log(
      JSON.stringify(
        results.map(({ entry: { fp: _fp, ...entry }, score, coverage }) => ({
          ...entry,
          score,
          coverage,
        })),
        null,
        2,
      ),
    )
    return
  }

  if (results.length === 0) {
    console.log(
      `No existing match for "${query}". Nothing to reuse; writing a new one is reasonable.`,
    )
    return
  }
  console.log(`${plural(results.length, 'match', 'matches')} for "${query}"`)
  for (const { entry } of results) {
    const usage = plural(entry.usedBy, 'file')
    const privacy = entry.exported ? '' : ', not exported'
    console.log(`  ${pc.dim(entry.kind.padEnd(9))} ${pc.bold(entry.signature)}`)
    console.log(
      `  ${' '.repeat(9)} ${pc.dim(`${entry.file}:${entry.line}, used by ${usage}${privacy}`)}${entry.doc !== undefined ? pc.dim(` — ${entry.doc}`) : ''}`,
    )
  }
}
