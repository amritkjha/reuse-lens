import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isTestOrStory } from '../discover/classify.js'
import type { Item, ItemKind } from '../extract/items.js'
import type { RepoIndex } from '../index/build.js'
import { ensureReuseDir } from '../index/cache.js'
import { MAX_CLIENT_ENDPOINTS } from '../match/endpoints.js'
import { consumersOf } from './usage.js'

export const INVENTORY_FORMAT = 1
export const INVENTORY_JSON = 'inventory.json'
export const INVENTORY_MARKDOWN = 'inventory.md'

export type InventoryEntry = Item & {
  /** Stable id: '<file>#<name>'. */
  id: string
  file: string
  workspace: string
  exported: boolean
  /** Number of non-test files that use it. */
  usedBy: number
}

export interface Inventory {
  format: number
  counts: Record<ItemKind, number> & { exported: number }
  items: InventoryEntry[]
}

const KIND_ORDER: Record<ItemKind, number> = { component: 0, hook: 1, utility: 2, type: 3 }

/** Everything reusable in the repo, with usage counts. Deterministic: sorted, no timestamps. */
export function buildInventory(index: RepoIndex): Inventory {
  const items: InventoryEntry[] = []
  for (const file of index.files.values()) {
    if (isTestOrStory(file.path)) continue
    for (const item of file.facts.items) {
      const users = new Set<string>()
      for (const name of item.exportNames) {
        for (const user of consumersOf(index, file.path, name)) users.add(user)
      }
      items.push({
        ...item,
        id: `${file.path}#${item.name}`,
        file: file.path,
        workspace: file.workspace,
        exported: item.exportNames.length > 0,
        usedBy: users.size,
      })
    }
  }
  items.sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.name.localeCompare(b.name),
  )
  return {
    format: INVENTORY_FORMAT,
    counts: {
      component: items.filter((i) => i.kind === 'component').length,
      hook: items.filter((i) => i.kind === 'hook').length,
      utility: items.filter((i) => i.kind === 'utility').length,
      type: items.filter((i) => i.kind === 'type').length,
      exported: items.filter((i) => i.exported).length,
    },
    items,
  }
}

const SECTIONS: { kind: ItemKind; title: string }[] = [
  { kind: 'component', title: 'Components' },
  { kind: 'hook', title: 'Hooks' },
  { kind: 'utility', title: 'Utilities' },
  { kind: 'type', title: 'Types' },
]

/**
 * The compact file a coding agent reads before writing new code: exported
 * items only, most used first, one line each.
 */
export function renderInventoryMarkdown(inventory: Inventory): string {
  const lines = [
    '# Reuse inventory',
    '',
    'Exported components, hooks, utilities and types in this repo, most used first.',
    'Before writing a new one, check here or run `reuse-lens search "<words>"`, and reuse or extend what exists.',
    '',
  ]
  for (const { kind, title } of SECTIONS) {
    const entries = inventory.items
      .filter((i) => i.kind === kind && i.exported)
      .sort(
        (a, b) =>
          b.usedBy - a.usedBy || a.name.localeCompare(b.name) || a.file.localeCompare(b.file),
      )
    lines.push(`## ${title} (${entries.length})`, '')
    for (const entry of entries) {
      const usage = entry.usedBy === 1 ? 'used by 1 file' : `used by ${entry.usedBy} files`
      const doc = entry.doc !== undefined ? ` — ${entry.doc}` : ''
      const calls = endpointNote(entry)
      lines.push(`- \`${entry.signature}\` ${entry.file}:${entry.line}, ${usage}${calls}${doc}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** ', calls GET /api/plans' for hooks and utilities that wrap a few endpoints. */
function endpointNote(entry: InventoryEntry): string {
  if (entry.kind !== 'hook' && entry.kind !== 'utility') return ''
  const endpoints = [...new Set(entry.calls.map((c) => `${c.method} ${c.url}`))]
  if (endpoints.length === 0 || endpoints.length > MAX_CLIENT_ENDPOINTS) return ''
  return `, calls ${endpoints.join(', ')}`
}

export type PublicEntry = Omit<InventoryEntry, 'fp'>

/**
 * The inventory as written to disk and printed: fingerprints are internal
 * matching data (64-number signatures), so they stay out of files agents read.
 */
export function publicInventory(
  inventory: Inventory,
): Omit<Inventory, 'items'> & { items: PublicEntry[] } {
  return {
    ...inventory,
    items: inventory.items.map(({ fp: _fp, ...rest }) => rest),
  }
}

/** Writes inventory.json and inventory.md into the reuse directory; returns the paths. */
export async function writeInventory(dir: string, inventory: Inventory): Promise<string[]> {
  await ensureReuseDir(dir)
  const json = join(dir, INVENTORY_JSON)
  const markdown = join(dir, INVENTORY_MARKDOWN)
  await writeFile(json, `${JSON.stringify(publicInventory(inventory), null, 2)}\n`)
  await writeFile(markdown, renderInventoryMarkdown(inventory))
  return [json, markdown]
}
