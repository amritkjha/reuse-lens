import { describe, expect, it } from 'vitest'
import { extractItems } from '../src/extract/items.js'
import type { InventoryEntry } from '../src/inventory/inventory.js'
import { compare } from '../src/match/match.js'
import { parseSource } from '../src/parse/ast.js'

type Expected = 'definite' | 'likely' | 'none'

interface Pair {
  name: string
  expected: Expected
  a: string
  b: string
}

/**
 * Hand-made type pairs. "definite" means the new type adds nothing: same
 * fields, same types, same parents. Anything that changes the contract is
 * at most "likely".
 */
const PAIRS: Pair[] = [
  // ─── definite ─────────────────────────────────────────────────────────
  {
    name: 'interface renamed',
    expected: 'definite',
    a: 'export interface Plan { id: string; name: string; price: number; currency: string; features: string[] }',
    b: 'export interface BillingPlan { id: string; name: string; price: number; currency: string; features: string[] }',
  },
  {
    name: 'interface against object type, fields reordered and reformatted',
    expected: 'definite',
    a: 'export interface User { id: string; email: string; role: "admin" | "member"; createdAt: Date; name: string }',
    b: `export type Account = {
      createdAt: Date,
      name: string,
      role: 'member' | 'admin',
      email: string,
      id: string,
    }`,
  },
  {
    name: 'same method and index signatures',
    expected: 'definite',
    a: 'export interface Store { get(key: string): string | undefined; set(key: string, value: string): void; clear(): void; size: number; [name: string]: unknown }',
    b: 'export interface Cache { get(k: string): undefined | string; set(k: string, v: string): void; clear(): void; size: number; [field: string]: unknown }',
  },
  {
    name: 'literal union reordered',
    expected: 'definite',
    a: "export type Status = 'active' | 'paused' | 'cancelled' | 'expired' | 'trial'",
    b: "export type PlanState = 'expired' | 'trial' | 'active' | 'cancelled' | 'paused'",
  },
  {
    name: 'enum against literal union with the same values',
    expected: 'definite',
    a: "export enum Status { Active = 'active', Paused = 'paused', Cancelled = 'cancelled', Expired = 'expired', Trial = 'trial' }",
    b: "export type SubscriptionStatus = 'active' | 'paused' | 'cancelled' | 'expired' | 'trial'",
  },
  {
    name: 'same parents and own fields',
    expected: 'definite',
    a: 'export interface Order extends Timestamps { id: string; total: number; currency: string; items: Item[]; status: string }',
    b: 'export interface Purchase extends Timestamps { id: string; total: number; currency: string; items: Item[]; status: string }',
  },
  {
    name: 'intersection against interface with the same parent',
    expected: 'definite',
    a: 'export type Invoice = Timestamps & { id: string; amount: number; dueAt: Date; paid: boolean; customerId: string }',
    b: 'export interface Bill extends Timestamps { id: string; amount: number; dueAt: Date; paid: boolean; customerId: string }',
  },
  {
    name: 'same shape in a type with a generic field',
    expected: 'definite',
    a: 'export interface Page { items: Array<Row>; total: number; page: number; pageSize: number; hasMore: boolean }',
    b: 'export interface Paginated { items: Array<Row>; total: number; page: number; pageSize: number; hasMore: boolean }',
  },

  // ─── likely ───────────────────────────────────────────────────────────
  {
    name: 'generic four-field shape: identical, but too common to block on',
    expected: 'likely',
    a: 'export interface FrameBounds { x: number; y: number; width: number; height: number }',
    b: 'export interface MinimapViewport { x: number; y: number; width: number; height: number }',
  },
  {
    name: 'identical but only three fields',
    expected: 'likely',
    a: 'export interface Point { x: number; y: number; z: number }',
    b: 'export interface Vector { x: number; y: number; z: number }',
  },
  {
    name: 'same field names, one type differs',
    expected: 'likely',
    a: 'export interface Plan { id: string; name: string; price: number; currency: string }',
    b: 'export interface PlanDto { id: string; name: string; price: string; currency: string }',
  },
  {
    name: 'superset: adds two fields',
    expected: 'likely',
    a: 'export interface User { id: string; name: string; email: string; avatar: string }',
    b: 'export interface Member { id: string; name: string; email: string; avatar: string; role: string; joinedAt: Date }',
  },
  {
    name: 'subset: three of five fields',
    expected: 'likely',
    a: 'export interface Product { id: string; title: string; price: number; stock: number; sku: string }',
    b: 'export interface ProductSummary { id: string; title: string; price: number }',
  },
  {
    name: 'five of six fields shared, one swapped',
    expected: 'likely',
    a: 'export interface Lead { id: string; name: string; email: string; phone: string; source: string; owner: string }',
    b: 'export interface Prospect { id: string; name: string; email: string; phone: string; source: string; stage: string }',
  },
  {
    name: 'optional markers differ',
    expected: 'likely',
    a: 'export interface Address { line1: string; line2?: string; city: string; pin: string }',
    b: 'export interface ShippingAddress { line1: string; line2: string; city: string; pin: string }',
  },
  {
    name: 'same own fields, different parents',
    expected: 'likely',
    a: 'export interface Order extends Timestamps { id: string; total: number; currency: string; items: Item[] }',
    b: 'export interface Cart { id: string; total: number; currency: string; items: Item[] }',
  },
  {
    name: 'three-member union',
    expected: 'likely',
    a: "export type Size = 'sm' | 'md' | 'lg'",
    b: "export type ButtonSize = 'sm' | 'md' | 'lg'",
  },

  // ─── none ─────────────────────────────────────────────────────────────
  {
    name: 'two fields only',
    expected: 'none',
    a: 'export interface Option { label: string; value: string }',
    b: 'export interface Choice { label: string; value: string }',
  },
  {
    name: 'different things sharing id, name and createdAt',
    expected: 'none',
    a: 'export interface Team { id: string; name: string; createdAt: Date; members: User[]; plan: Plan; owner: User }',
    b: 'export interface Project { id: string; name: string; createdAt: Date; repo: string; branch: string; status: string }',
  },
  {
    name: 'props types with the same fields',
    expected: 'none',
    a: 'export interface ButtonProps { label: string; onClick: () => void; disabled?: boolean; variant: string }',
    b: 'export interface LinkButtonProps { label: string; onClick: () => void; disabled?: boolean; variant: string }',
  },
  {
    name: 'lowercase props types, as in copied component folders',
    expected: 'none',
    a: 'export interface props { rows: Row[]; pageNo: number; onSelect: () => void; loading: boolean }',
    b: 'export interface props { rows: Row[]; pageNo: number; onSelect: () => void; loading: boolean }',
  },
  {
    name: 'props types not named Props, taken by a component',
    expected: 'none',
    a: 'export interface IssueAttachmentRoot { workspaceSlug: string; projectId: string; issueId: string; disabled: boolean }\nexport function IssueAttachments(props: IssueAttachmentRoot) { useState(0); return null }',
    b: 'export interface IssueLinkRoot { workspaceSlug: string; projectId: string; issueId: string; disabled: boolean }\nexport function IssueLinks(props: IssueLinkRoot) { useState(0); return null }',
  },
  {
    name: 'union inside a larger union',
    expected: 'none',
    a: "export type Size = 'sm' | 'md' | 'lg'",
    b: "export type Spacing = 'xs' | 'sm' | 'md' | 'lg' | 'xl'",
  },
  {
    name: 'small subset of a large type',
    expected: 'none',
    a: 'export interface User { id: string; name: string; email: string; phone: string; city: string; role: string; plan: string; avatar: string }',
    b: 'export interface Mention { id: string; name: string; avatar: string }',
  },
  {
    name: 'union against object type',
    expected: 'none',
    a: "export type Keys = 'id' | 'name' | 'email' | 'role'",
    b: 'export interface Row { id: string; name: string; email: string; role: string }',
  },
  {
    name: 'same names, all types different',
    expected: 'none',
    a: 'export interface Range { start: number; end: number; step: number }',
    b: 'export interface DateRange { start: Date; end: Date; step: string }',
  },
]

function toEntry(code: string, side: 'a' | 'b'): InventoryEntry {
  const file = `src/${side}.ts`
  const items = extractItems(parseSource(file, code), file).filter((i) => i.kind === 'type')
  if (items.length !== 1) throw new Error(`expected one type in ${side}, got ${items.length}`)
  const item = items[0]!
  return { ...item, id: `${file}#${item.name}`, file, workspace: '', exported: true, usedBy: 0 }
}

function run(pair: Pair) {
  const match = compare(toEntry(pair.a, 'a'), toEntry(pair.b, 'b'))
  return {
    name: pair.name,
    expected: pair.expected,
    actual: (match?.tier ?? 'none') as Expected,
    reason: match?.reason ?? '-',
    evidence: match?.evidence[0] ?? '',
  }
}

describe('hand-made type pairs', () => {
  const results = PAIRS.map(run)

  it('covers all three expectations', () => {
    for (const tier of ['definite', 'likely', 'none'] as const) {
      expect(PAIRS.filter((p) => p.expected === tier).length).toBeGreaterThanOrEqual(6)
    }
  })

  it('never reports "definite" for a pair that is not one', () => {
    expect(results.filter((r) => r.actual === 'definite' && r.expected !== 'definite')).toEqual([])
  })

  it('gets every pair right', () => {
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([])
  })

  it('does not match a declaration file against the module it declares', () => {
    const code =
      'export interface Column { key: string; title: string; width: number; sortable: boolean; align: string }'
    const at = (file: string) => {
      const entry = toEntry(code, 'a')
      return { ...entry, file, id: `${file}#Column` }
    }
    expect(compare(at('src/Table.d.ts'), at('src/Table.tsx'))).toBeUndefined()
    expect(compare(at('src/Table.d.ts'), at('src/Grid.tsx'))?.tier).toBe('definite')
  })

  it('explains itself', () => {
    const table = results
      .map(
        (r) =>
          `${r.expected.padEnd(8)} ${r.actual.padEnd(8)} ${r.reason.padEnd(8)} ${r.name}: ${r.evidence}`,
      )
      .join('\n')
    expect(table).toMatchSnapshot()
  })
})
