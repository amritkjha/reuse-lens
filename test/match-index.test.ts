import { beforeAll, describe, expect, it } from 'vitest'
import { buildIndex } from '../src/index/build.js'
import { type Inventory, buildInventory } from '../src/inventory/inventory.js'
import { EndpointIndex } from '../src/match/endpoints.js'
import { MatchIndex, compare, containment } from '../src/match/match.js'
import { fixture } from './helpers.js'

let inventory: Inventory
const id = (name: string) => inventory.items.find((i) => i.name === name)!.id

beforeAll(async () => {
  inventory = buildInventory(await buildIndex(fixture('vite-react-app'), { useCache: false }))
})

describe('MatchIndex on the Vite fixture', () => {
  it('finds the two planted rebuilds and nothing else', () => {
    const pairs = new MatchIndex(inventory.items).all().map((m) => [
      m.tier,
      m.reason,
      [m.a, m.b]
        .map((x) => x.split('#')[1])
        .sort()
        .join(' ~ '),
    ])
    expect(pairs).toEqual([
      ['definite', 'renamed', 'BillingPlan ~ Plan'],
      ['definite', 'renamed', 'useDebounce ~ useDelay'],
      ['likely', 'similar', 'PlanCard ~ PricingCard'],
    ])
  })

  it('finds the planted raw call to an endpoint that getPlans already wraps', () => {
    const matches = new EndpointIndex(inventory.items).all()
    expect(matches).toEqual([
      expect.objectContaining({
        a: 'src/api/plans.ts#getPlans',
        b: 'src/features/billing/PlanPicker.tsx#PlanPicker',
        kind: 'endpoint',
        tier: 'definite',
        endpoint: 'GET /api/plans',
        existing: 'src/api/plans.ts#getPlans',
      }),
    ])
  })

  it('looks up matches for a single item, strongest first', () => {
    const index = new MatchIndex(inventory.items)
    const planCard = inventory.items.find((i) => i.name === 'PlanCard')!
    const matches = index.matchesFor(planCard)
    expect(matches.map((m) => (m.a === planCard.id ? m.b : m.a))).toEqual([id('PricingCard')])
    expect(matches[0]?.evidence[0]).toMatch(/% of the smaller one's structure appears in the other/)
    expect(matches[0]?.evidence).toContain('both render Button, Card')
  })

  it('gives the same answer for every candidate the bucket lookup finds and a full comparison', () => {
    const index = new MatchIndex(inventory.items)
    const viaBuckets = index.all().map((m) => `${m.a}|${m.b}|${m.tier}|${m.score}`)
    const brute: string[] = []
    for (let i = 0; i < inventory.items.length; i += 1) {
      for (let j = i + 1; j < inventory.items.length; j += 1) {
        const m = compare(inventory.items[i]!, inventory.items[j]!)
        if (m !== undefined) brute.push(`${m.a}|${m.b}|${m.tier}|${m.score}`)
      }
    }
    expect([...viaBuckets].sort()).toEqual(brute.sort())
  })

  it('is deterministic across runs', async () => {
    const again = buildInventory(await buildIndex(fixture('vite-react-app'), { useCache: false }))
    expect(new MatchIndex(again.items).all()).toEqual(new MatchIndex(inventory.items).all())
  })
})

describe('containment', () => {
  it('is 1 for identical sets and stays within 0 to 1', () => {
    expect(containment(1, 50, 50)).toBe(1)
    expect(containment(0, 50, 80)).toBe(0)
    expect(containment(0.5, 40, 80)).toBeLessThanOrEqual(1)
    expect(containment(0.9, 0, 10)).toBe(0)
  })
})
