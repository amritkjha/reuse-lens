import { relative } from 'node:path'
import { performance } from 'node:perf_hooks'
import pc from 'picocolors'
import { buildInventory, publicInventory, writeInventory } from '../../inventory/inventory.js'
import { type IndexFlags, loadIndex, n, plural, reuseDir } from '../shared.js'

export interface InventoryCommandOptions extends IndexFlags {
  json?: boolean
  /** Commander sets this to false for --no-write. */
  write?: boolean
  top?: string
  verbose?: boolean
}

const VERBOSE_LIMIT = 20

/** Indexes the repo, writes inventory.json and inventory.md, and prints a summary. */
export async function inventoryCommand(path: string, opts: InventoryCommandOptions): Promise<void> {
  const started = performance.now()
  const index = await loadIndex(path, opts)
  const inventory = buildInventory(index)
  const durationMs = Math.round(performance.now() - started)

  const written = opts.write === false ? [] : await writeInventory(reuseDir(path, opts), inventory)

  if (opts.json === true) {
    console.log(JSON.stringify(publicInventory(inventory), null, 2))
    return
  }

  const { stats } = index
  const frameworks =
    index.frameworks
      .map((f) => `${f.name}${f.version !== undefined ? ` ${f.version}` : ''}`)
      .join(', ') || 'none detected'
  const workspaces =
    index.workspaces.length > 1
      ? `, ${plural(index.workspaces.length - 1, 'workspace package')}`
      : ''
  const { counts } = inventory

  console.log(pc.bold('reuse-lens inventory'))
  console.log(`  frameworks  ${frameworks}${workspaces}`)
  console.log(
    `  indexed     ${plural(stats.sourceFiles, 'source file')}: ${n(stats.parsed)} parsed, ${n(stats.fromCache)} from cache, ${n(stats.identical)} identical to another file, ${n(stats.skipped)} skipped, in ${n(durationMs)} ms`,
  )
  console.log(
    `  imports     ${n(stats.imports.total)}: ${n(stats.imports.inRepo)} in repo, ${n(stats.imports.packages)} packages, ${n(stats.imports.assets)} assets, ${n(stats.imports.unresolved)} unresolved`,
  )
  console.log(
    `  found       ${plural(counts.component, 'component')}, ${plural(counts.hook, 'hook')}, ${plural(counts.utility, 'utility', 'utilities')}, ${plural(counts.type, 'type')}; ${n(counts.exported)} exported`,
  )

  const top = Number.parseInt(opts.top ?? '5', 10)
  const mostUsed = inventory.items
    .filter((i) => i.exported && i.usedBy > 0)
    .sort((a, b) => b.usedBy - a.usedBy || a.name.localeCompare(b.name))
    .slice(0, Number.isNaN(top) ? 5 : top)
  if (mostUsed.length > 0) {
    const width = Math.max(...mostUsed.map((i) => i.name.length))
    mostUsed.forEach((item, i) => {
      const label = i === 0 ? '  most used   ' : '              '
      console.log(
        `${label}${item.name.padEnd(width)}  ${pc.dim(`${item.file}:${item.line}`)}  ${plural(item.usedBy, 'file')}`,
      )
    })
  }
  if (written.length > 0) {
    console.log(`  wrote       ${written.map(displayPath).join(', ')}`)
  }

  if (opts.verbose === true) {
    const infos = index.diagnostics.filter((d) => d.level === 'info')
    for (const d of infos.slice(0, VERBOSE_LIMIT)) {
      console.error(pc.dim(`  ${d.file !== undefined ? `${d.file}: ` : ''}${d.message}`))
    }
    if (infos.length > VERBOSE_LIMIT) {
      console.error(pc.dim(`  … and ${infos.length - VERBOSE_LIMIT} more`))
    }
  } else if (stats.imports.unresolved > 0) {
    console.log(pc.dim('  run with --verbose to list unresolved imports'))
  }
}

/** Relative to the working directory when inside it, absolute otherwise. */
function displayPath(path: string): string {
  const rel = relative(process.cwd(), path)
  return rel === '' || rel.startsWith('..') ? path : rel
}
