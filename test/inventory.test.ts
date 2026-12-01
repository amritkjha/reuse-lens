import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildIndex } from '../src/index/build.js'
import {
  buildInventory,
  publicInventory,
  renderInventoryMarkdown,
  writeInventory,
} from '../src/inventory/inventory.js'
import { fixture, tempDir, tempRepo } from './helpers.js'

const inventoryOf = async (name: string) =>
  buildInventory(await buildIndex(fixture(name), { useCache: false }))

describe('inventory snapshots', () => {
  it.each(['vite-react-app', 'next-app-router', 'monorepo-pnpm'])(
    '%s is stable across runs and matches its snapshot',
    async (name) => {
      const first = await inventoryOf(name)
      const second = await inventoryOf(name)
      expect(JSON.stringify(second)).toBe(JSON.stringify(first))
      expect(publicInventory(first)).toMatchSnapshot()
    },
  )

  it('produces the same inventory from a warm cache as from a cold run', async () => {
    const cache = await tempDir()
    try {
      const cold = buildInventory(
        await buildIndex(fixture('vite-react-app'), { cacheDir: cache.dir }),
      )
      const warm = buildInventory(
        await buildIndex(fixture('vite-react-app'), { cacheDir: cache.dir }),
      )
      expect(warm).toEqual(cold)
    } finally {
      await cache.cleanup()
    }
  })
})

describe('usage counts', () => {
  it('counts users through barrels and ignores tests and stories', async () => {
    const inventory = await inventoryOf('vite-react-app')
    const usedBy = Object.fromEntries(inventory.items.map((i) => [i.name, i.usedBy]))
    expect(usedBy).toMatchObject({
      Button: 2, // PricingCard and PlanCard via components/ui/index.ts; tests and stories do not count
      Card: 2,
      PricingCard: 2,
      useDebounce: 1,
      formatDate: 1,
      formatTime: 0,
      App: 1, // default import from main.tsx
      UserList: 0,
    })
  })

  it('counts each export of a file separately', async () => {
    const repo = await tempRepo({
      'package.json': '{"dependencies":{"react":"18.3.1"}}',
      'src/lib.ts': 'export const a = () => 1\nexport const b = () => 2\n',
      'src/one.ts': "import { a } from './lib'\n",
      'src/two.ts': "import { a, b } from './lib'\n",
      'src/three.ts': "import * as lib from './lib'\n",
      'src/barrel.ts': "export * from './lib'\n",
      'src/four.ts': "import { b } from './barrel'\n",
    })
    try {
      const inventory = buildInventory(await buildIndex(repo.dir, { useCache: false }))
      const usedBy = Object.fromEntries(inventory.items.map((i) => [i.name, i.usedBy]))
      expect(usedBy).toEqual({ a: 3, b: 3 })
    } finally {
      await repo.cleanup()
    }
  })

  it('skips items declared in test and story files', async () => {
    const inventory = await inventoryOf('vite-react-app')
    expect(inventory.items.some((i) => /\.(test|stories)\./.test(i.file))).toBe(false)
  })
})

describe('agent markdown', () => {
  it('lists exported items only, most used first, with location and usage', async () => {
    const markdown = renderInventoryMarkdown(await inventoryOf('vite-react-app'))
    expect(markdown).toContain('## Components (9)')
    expect(markdown).toContain('## Types (3)')
    expect(markdown).toContain(
      '- `interface Plan { id, name, price, currency, features }` src/types/plan.ts:2, used by 1 file — A plan as the billing API returns it.',
    )
    expect(markdown).toContain(
      '- `getPlans(): Promise<Plan[]>` src/api/plans.ts:4, used by 0 files, calls GET /api/plans — Loads every plan on offer.',
    )
    expect(markdown).not.toContain('BillingPlan') // not exported
    expect(markdown).toContain(
      '- `PricingCard({ title, price, variant?, onSelect? })` src/components/PricingCard.tsx:11, used by 2 files',
    )
    expect(markdown).not.toContain('PlanRow') // not exported
    expect(markdown).not.toContain('pad(') // not exported
    expect(markdown.indexOf('PricingCard(')).toBeLessThan(markdown.indexOf('`PlanCard(')) // 2 users before 0
  })

  it('writes both files into a self-ignoring directory', async () => {
    const dir = await tempDir()
    try {
      const paths = await writeInventory(dir.dir, await inventoryOf('vite-react-app'))
      expect(paths.map((w) => w.slice(dir.dir.length + 1))).toEqual([
        'inventory.json',
        'inventory.md',
      ])
      const written = JSON.parse(await readFile(join(dir.dir, 'inventory.json'), 'utf8'))
      expect(written.format).toBe(1)
      expect(written.items.some((i: { fp?: unknown }) => i.fp !== undefined)).toBe(false)
      expect(await readFile(join(dir.dir, '.gitignore'), 'utf8')).toBe('*\n')
    } finally {
      await dir.cleanup()
    }
  })
})
