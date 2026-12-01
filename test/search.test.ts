import { beforeAll, describe, expect, it } from 'vitest'
import { buildIndex } from '../src/index/build.js'
import { type Inventory, buildInventory } from '../src/inventory/inventory.js'
import { search, stem, words } from '../src/search/search.js'
import { fixture } from './helpers.js'

let inventory: Inventory

beforeAll(async () => {
  inventory = buildInventory(await buildIndex(fixture('vite-react-app'), { useCache: false }))
})

const names = (query: string, options = {}) =>
  search(inventory, query, options).map((r) => r.entry.name)

describe('words', () => {
  it.each([
    ['formatDate', ['format', 'date']],
    ['parseURLParams', ['parse', 'url', 'params']],
    ['use-debounce_value', ['use', 'debounce', 'value']],
    ['Button2Group', ['button2', 'group']],
  ])('%s -> %j', (input, expected) => {
    expect(words(input)).toEqual(expected)
  })
})

describe('search', () => {
  it('finds the formatter for "date format"', () => {
    expect(names('date format')[0]).toBe('formatDate')
  })

  it('ignores filler words in natural questions', () => {
    expect(names('is there an existing date formatter?')[0]).toBe('formatDate')
  })

  it('prefers a name made only of the query words', () => {
    expect(names('card').slice(0, 2)).toEqual(['Card', 'PricingCard'])
  })

  it('uses kind words as a filter', () => {
    expect(names('hook')).toEqual(['useDebounce', 'useFetch', 'useDelay']) // ties broken by usage
    expect(names('fetch hook')).toEqual(['useFetch'])
  })

  it('matches JSDoc text and synonyms', () => {
    expect(names('money')).toEqual(['formatCurrency'])
    expect(names('btn')[0]).toBe('Button')
  })

  it('hides private items unless asked', () => {
    expect(names('pad')).toEqual([])
    expect(names('pad', { includePrivate: true })).toEqual(['pad'])
  })

  it('returns nothing when nothing fits', () => {
    expect(names('websocket reconnect')).toEqual([])
  })

  it('respects the limit', () => {
    expect(names('format', { limit: 2 })).toHaveLength(2)
  })
})

describe('stem', () => {
  it.each([
    ['formatter', 'format'],
    ['formatting', 'format'],
    ['format', 'format'],
    ['debounced', 'debounc'],
    ['debounce', 'debounc'],
    ['dates', 'dat'],
  ])('%s -> %s', (input, expected) => {
    expect(stem(input)).toBe(expected)
  })
})

describe('search precision', () => {
  it('does not let a short name word swallow a longer query word', () => {
    // 'form' must not match 'format'
    const results = search(
      {
        format: 1,
        counts: { component: 1, hook: 0, utility: 0, type: 0, exported: 1 },
        items: [entry('LeadForm')],
      },
      'format',
    )
    expect(results).toEqual([])
  })

  it('weights rare words above common ones', () => {
    const items = ['failureCopy', 'entryCopy', 'leaveCopy', 'copyToClipboard'].map((n) => entry(n))
    const inventory = {
      format: 1,
      counts: { component: 0, hook: 0, utility: 4, type: 0, exported: 4 },
      items,
    }
    expect(search(inventory, 'copy to clipboard').map((r) => r.entry.name)).toEqual([
      'copyToClipboard',
    ])
    // with no clipboard helper at all, the common word alone is not enough
    expect(search({ ...inventory, items: items.slice(0, 3) }, 'copy to clipboard')).toEqual([])
  })
})

function entry(name: string): Inventory['items'][number] {
  return {
    kind: 'utility',
    name,
    exportNames: [name],
    span: { start: 0, end: 1 },
    line: 1,
    endLine: 1,
    signature: `${name}()`,
    params: [],
    async: false,
    hooks: [],
    calls: [],
    fp: { size: 0, exact: name, loose: name, copy: name, signature: [], shingles: 0, vocab: [] },
    id: `src/${name}.ts#${name}`,
    file: `src/${name}.ts`,
    workspace: '',
    exported: true,
    usedBy: 0,
  }
}
