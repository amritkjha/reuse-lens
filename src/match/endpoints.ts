import type { EndpointCall } from '../extract/endpoints.js'
import { isSpecific } from '../extract/endpoints.js'
import type { InventoryEntry } from '../inventory/inventory.js'
import { type Match, byStrength, isWiring } from './match.js'

/**
 * A hook or function wrapping more endpoints than this is an API module or a
 * page-level loader, not a client for any one of them.
 */
export const MAX_CLIENT_ENDPOINTS = 3

/**
 * A client is a thin wrapper. A function this large that happens to call one
 * endpoint (a job that pings a webhook at the end) is not a client of it.
 */
export const MAX_CLIENT_SIZE = 200

/** Server route modules: they serve endpoints, they are not clients of them. */
const SERVER_ROUTE = /(^|\/)pages\/api\/|(^|\/)app\/(.*\/)?route\.[cm]?[jt]sx?$/

type CallerEntry = InventoryEntry & { calls: EndpointCall[] }

function hasCalls(entry: InventoryEntry): entry is CallerEntry {
  // A route handler calling an API is the server side of an endpoint, not a client of one.
  return (
    entry.kind !== 'type' &&
    entry.calls.length > 0 &&
    !isWiring(entry.name) &&
    !SERVER_ROUTE.test(entry.file)
  )
}

/** 'GET /api/plans/:param' */
export function endpointKey(call: Pick<EndpointCall, 'method' | 'url'>): string {
  return `${call.method} ${call.url}`
}

function endpointsOf(entry: CallerEntry): Set<string> {
  return new Set(entry.calls.map(endpointKey))
}

function hostOf(url: string): string {
  return /^\/\/([^/]+)/.exec(url)?.[1] ?? ''
}

/** Path segments without the host, for suffix comparison. */
function segments(url: string): string[] {
  return url
    .replace(/^\/\/[^/]+/, '')
    .split('/')
    .filter((s) => s !== '')
}

/** Lookup key: method and the last two path segments. */
function suffixKey(method: string, url: string): string {
  return `${method} ${segments(url).slice(-2).join('/')}`
}

/**
 * Exported hooks and utilities that wrap an endpoint (clients), indexed so a
 * raw call can be checked against them. Matching rules:
 *
 * - definite: the same method and URL pattern; the client wraps that endpoint
 *   and nothing else; both are in one workspace; the pattern names something
 *   specific; and the caller is a component, or the same kind as the client
 *   (two hooks, or two functions, for one endpoint).
 * - likely: any other client of the same endpoint, or a URL that differs
 *   only by a prefix (`/api/plans` and `/plans`, as with a base URL).
 */
export class EndpointIndex {
  readonly #bySuffix = new Map<string, CallerEntry[]>()
  readonly #endpoints = new Map<string, Set<string>>()
  readonly #callers: CallerEntry[]

  constructor(entries: readonly InventoryEntry[]) {
    this.#callers = entries.filter(hasCalls)
    for (const entry of this.#callers) {
      const endpoints = endpointsOf(entry)
      this.#endpoints.set(entry.id, endpoints)
      if (!isClient(entry, endpoints)) continue
      const keys = new Set(entry.calls.map((c) => suffixKey(c.method, c.url)))
      for (const key of keys) {
        const list = this.#bySuffix.get(key)
        if (list === undefined) this.#bySuffix.set(key, [entry])
        else list.push(entry)
      }
    }
  }

  /** Clients that `entry`'s calls could use instead, strongest first, one match per client. */
  matchesFor(entry: InventoryEntry): Match[] {
    if (!hasCalls(entry)) return []
    const own = this.#endpoints.get(entry.id) ?? endpointsOf(entry)
    const callerIsClient = isClient(entry, own)
    const best = new Map<string, Match>()
    for (const call of entry.calls) {
      for (const client of this.#bySuffix.get(suffixKey(call.method, call.url)) ?? []) {
        if (client.id === entry.id) continue
        const match = this.#compare(entry, call, client, callerIsClient)
        if (match === undefined) continue
        const previous = best.get(client.id)
        if (previous === undefined || byStrength(match, previous) < 0) best.set(client.id, match)
      }
    }
    return [...best.values()].sort(byStrength)
  }

  /** Every caller and client pair, each pair once, strongest first. */
  all(): Match[] {
    const pairs = new Map<string, Match>()
    for (const entry of this.#callers) {
      for (const match of this.matchesFor(entry)) {
        const key = `${match.a}\0${match.b}`
        const previous = pairs.get(key)
        if (previous === undefined || byStrength(match, previous) < 0) pairs.set(key, match)
      }
    }
    return [...pairs.values()].sort(byStrength)
  }

  #compare(
    caller: CallerEntry,
    call: EndpointCall,
    client: CallerEntry,
    callerIsClient: boolean,
  ): Match | undefined {
    const endpoints = this.#endpoints.get(client.id)!
    const wanted = endpointKey(call)
    // The client's own call to this endpoint decides the base.
    const theirs = client.calls.find((c) => endpointKey(c) === wanted)
    const exact = theirs !== undefined
    let suffixOf: string | undefined
    if (!exact) {
      // /api/plans against /plans: the same endpoint behind a base URL that includes /api.
      const mine = segments(call.url)
      for (const c of client.calls) {
        // Another host is another API, however alike the paths.
        if (c.method !== call.method || hostOf(c.url) !== hostOf(call.url)) continue
        const theirs = segments(c.url)
        const [shorter, longer] = mine.length <= theirs.length ? [mine, theirs] : [theirs, mine]
        if (
          shorter.length >= 2 &&
          shorter.join('/') === longer.slice(longer.length - shorter.length).join('/') &&
          isSpecific(`/${shorter.join('/')}`) &&
          compareBases(call.base, c.base) !== 'different'
        ) {
          suffixOf = endpointKey(c)
          break
        }
      }
      if (suffixOf === undefined) return undefined
    }
    if (!isSpecific(call.url)) return undefined
    const bases = exact ? compareBases(call.base, theirs.base) : 'unknown'
    if (bases === 'different') return undefined

    const dedicated = endpoints.size === 1
    // Two wrappers side by side in one file (a save and a save-on-exit) are deliberate.
    // Two wrappers side by side in one file (a save and a save-on-exit) are
    // deliberate; a hook or function wrapping several endpoints is a larger
    // unit, not a second copy of this client.
    const ownEndpoints = this.#endpoints.get(caller.id)?.size ?? 0
    const sameKind =
      caller.kind === 'component' ||
      (caller.kind === client.kind && caller.file !== client.file && ownEndpoints === 1)
    const definite =
      exact && bases === 'same' && dedicated && sameKind && caller.workspace === client.workspace
    const [a, b] = caller.id < client.id ? [caller.id, client.id] : [client.id, caller.id]
    const evidence = [
      exact ? `both call ${wanted}` : `${wanted} and ${suffixOf} differ only by a prefix`,
    ]
    if (dedicated) evidence.push(`${client.name} wraps only this endpoint`)
    else evidence.push(`${client.name} wraps ${endpoints.size} endpoints`)
    if (exact && bases === 'unknown') {
      evidence.push(`resolved against ${describeBase(call.base)} and ${describeBase(theirs.base)}`)
    }
    if (caller.workspace !== client.workspace) evidence.push('in different workspaces')
    if (callerIsClient) evidence.push(`${caller.name} is itself a client of it`)
    return {
      a,
      b,
      kind: 'endpoint',
      tier: definite ? 'definite' : 'likely',
      score: exact ? 1 : 0.9,
      reason: 'endpoint',
      evidence,
      endpoint: wanted,
      existing: client.id,
    }
  }
}

/**
 * same: one base, or none on both sides. different: two configured clients,
 * or two base-URL expressions, that differ: two backends. unknown: one side
 * names a base and the other does not, or one uses a client and the other a
 * variable; they may or may not be the same backend.
 */
export function compareBases(
  a: string | undefined,
  b: string | undefined,
): 'same' | 'different' | 'unknown' {
  if (a === b) return 'same'
  if (a === undefined || b === undefined) return 'unknown'
  const kind = (x: string) => x.slice(0, x.indexOf(':'))
  return kind(a) === kind(b) ? 'different' : 'unknown'
}

function describeBase(base: string | undefined): string {
  if (base === undefined) return 'a plain path'
  const kind = base.slice(0, base.indexOf(':'))
  const name = base.slice(base.indexOf(':') + 1)
  return kind === 'instance' ? `the ${name} client` : name
}

/** An exported hook or utility wrapping a few endpoints at most. */
function isClient(entry: CallerEntry, endpoints: ReadonlySet<string>): boolean {
  return (
    entry.exported &&
    (entry.kind === 'hook' || entry.kind === 'utility') &&
    endpoints.size <= MAX_CLIENT_ENDPOINTS &&
    entry.fp.size <= MAX_CLIENT_SIZE
  )
}
