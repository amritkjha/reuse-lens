import { describe, expect, it } from 'vitest'
import { normaliseUrl } from '../src/extract/endpoints.js'
import { extractItems } from '../src/extract/items.js'
import type { InventoryEntry } from '../src/inventory/inventory.js'
import { EndpointIndex } from '../src/match/endpoints.js'
import { parseSource } from '../src/parse/ast.js'

type Expected = 'definite' | 'likely' | 'none'

interface Pair {
  name: string
  expected: Expected
  /** New code: its first component, hook or utility is the caller. */
  caller: string
  /** Existing code: every item in it is a candidate client. */
  client: string
  /** Put the client in another workspace. */
  otherWorkspace?: boolean
}

/**
 * Hand-made caller and client pairs. "definite": the caller makes exactly
 * the call that an existing, dedicated client already makes, in the same
 * workspace. Anything less certain is "likely" or nothing.
 */
const PAIRS: Pair[] = [
  // ─── definite ─────────────────────────────────────────────────────────
  {
    name: 'component fetches what an API function wraps',
    expected: 'definite',
    caller: `export function PlanPicker() {
      const [plans, setPlans] = useState([])
      useEffect(() => { fetch('/api/plans').then((r) => r.json()).then(setPlans) }, [])
      return <ul>{plans.map((p) => <li key={p.id}>{p.name}</li>)}</ul>
    }`,
    client: `export async function getPlans() { const res = await fetch('/api/plans'); return res.json() }`,
  },
  {
    name: 'fetch with a template id against axios.get with another id name',
    expected: 'definite',
    caller: `export function PlanPage({ id }) {
      useEffect(() => { fetch(\`/api/plans/\${id}\`) }, [id])
      return <div />
    }`,
    client:
      'export const getPlan = (planId: string) => axios.get(`/api/plans/${planId}`).then((r) => r.data)',
  },
  {
    name: 'POST through fetch options against axios.post',
    expected: 'definite',
    caller: `export function NewPlanForm() {
      const save = (body) => fetch('/api/plans', { method: 'POST', body: JSON.stringify(body) })
      return <form onSubmit={save} />
    }`,
    client: `export function createPlan(body) { return axios.post('/api/plans', body) }`,
  },
  {
    name: 'two hooks for one SWR key',
    expected: 'definite',
    caller: `export function useProfile() { const { data } = useSWR('/api/me', fetcher); return data }`,
    client: `export function useMe() { return useSWR('/api/me', fetcher).data }`,
  },
  {
    name: 'string concatenation against a template',
    expected: 'definite',
    caller: `export function OrderRow({ id }) {
      const load = () => fetch('/api/orders/' + id)
      return <tr onClick={load} />
    }`,
    client: 'export function getOrder(id) { return fetch(`/api/orders/${id}`) }',
  },
  {
    name: 'axios config object against a method call',
    expected: 'definite',
    caller: `export function Remove({ id }) {
      return <button onClick={() => axios({ url: \`/api/items/\${id}\`, method: 'delete' })} />
    }`,
    client: 'export function deleteItem(id) { return axios.delete(`/api/items/${id}`) }',
  },

  {
    name: 'one configured client on both sides',
    expected: 'definite',
    caller: `export function ResumeCard() {
      useEffect(() => { apiService.get('/api/resumes/status') }, [])
      return null
    }`,
    client: `export const hasResume = () => apiService.get('/api/resumes/status')`,
  },
  {
    name: 'one base-URL variable on both sides',
    expected: 'definite',
    caller:
      'export function Teams() { useEffect(() => { fetch(`${API_URL}/teams`) }, []); return null }',
    client: `export const getTeams = () => fetch(API_URL + '/teams')`,
  },

  {
    name: 'one URL constant and base on both sides',
    expected: 'definite',
    caller: `export function ClientTable() {
      useEffect(() => { axios.get(\`\${SERVER_URL}\${OPERATION.GET_ALL_CLIENT}\`).then(setRows) }, [])
      return <table />
    }`,
    client: 'export const getAllClients = () => axios.get(SERVER_URL + OPERATION.GET_ALL_CLIENT)',
  },

  {
    name: 'URL built in a local const first',
    expected: 'definite',
    caller: `export function Campaigns() {
      useEffect(() => {
        const listUrl = \`\${SERVER_URL}\${CAMPAIGN_URL.ALL_CAMPAIGN_LIST}\`
        axios.get(listUrl).then(setRows)
      }, [])
      return null
    }`,
    client:
      'export const getCampaigns = () => Axios.get(`${SERVER_URL}${CAMPAIGN_URL.ALL_CAMPAIGN_LIST}`)',
  },

  // ─── likely ───────────────────────────────────────────────────────────
  {
    name: 'base URL variable against a configured client: maybe one backend',
    expected: 'likely',
    caller: `export function UserCard({ id }) {
      useEffect(() => { fetch(\`\${API_URL}/users/\${id}\`) }, [id])
      return <div />
    }`,
    client: 'export const fetchUser = (id: string) => api.get(`/users/${id}`)',
  },
  {
    name: 'client wraps two endpoints',
    expected: 'likely',
    caller: `export function Plans() { useEffect(() => { fetch('/api/plans') }, []); return null }`,
    client: `export async function loadBilling() {
      const plans = await fetch('/api/plans')
      const invoices = await fetch('/api/invoices')
      return [plans, invoices]
    }`,
  },
  {
    name: 'paths differ only by a prefix (base URL with /api)',
    expected: 'likely',
    caller: `export function Plans() { useEffect(() => { fetch('/api/billing/plans') }, []); return null }`,
    client: `export const getPlans = () => api.get('/billing/plans')`,
  },
  {
    name: 'hook caller against a plain function client',
    expected: 'likely',
    caller: `export function usePlans() { return useSWR('/api/plans', fetcher) }`,
    client: `export async function getPlans() { return (await fetch('/api/plans')).json() }`,
  },
  {
    name: 'client in another workspace',
    expected: 'likely',
    caller: `export function Plans() { useEffect(() => { fetch('/api/plans') }, []); return null }`,
    client: `export async function getPlans() { return (await fetch('/api/plans')).json() }`,
    otherWorkspace: true,
  },

  // ─── none ─────────────────────────────────────────────────────────────
  {
    name: 'same URL, different method',
    expected: 'none',
    caller: `export function Remove({ id }) { return <button onClick={() => fetch(\`/api/plans/\${id}\`, { method: 'DELETE' })} /> }`,
    client: 'export const getPlan = (id) => fetch(`/api/plans/${id}`)',
  },
  {
    name: 'different resource',
    expected: 'none',
    caller: `export function Users() { useEffect(() => { fetch('/api/users') }, []); return null }`,
    client: `export const getPlans = () => fetch('/api/plans')`,
  },
  {
    name: 'generic path with nothing specific in it',
    expected: 'none',
    caller:
      'export function Thing({ path }) { useEffect(() => { fetch(`/api/${path}`) }, [path]); return null }',
    client: 'export const call = (p) => fetch(`/api/${p}`)',
  },
  {
    name: 'client not exported',
    expected: 'none',
    caller: `export function Plans() { useEffect(() => { fetch('/api/plans') }, []); return null }`,
    client: `async function getPlans() { return fetch('/api/plans') }\nexport const x = 1`,
  },
  {
    name: 'client is a loader for many endpoints',
    expected: 'none',
    caller: `export function Plans() { useEffect(() => { fetch('/api/plans') }, []); return null }`,
    client: `export async function loadDashboard() {
      return Promise.all([fetch('/api/plans'), fetch('/api/users'), fetch('/api/invoices'), fetch('/api/teams')])
    }`,
  },
  {
    name: 'navigation, not a request',
    expected: 'none',
    caller: `export function GoToPlans() { const router = useRouter(); return <button onClick={() => router.push('/plans')} /> }`,
    client: `export const getPlans = () => fetch('/plans')`,
  },
  {
    name: 'URL from a variable',
    expected: 'none',
    caller:
      'export function Loader({ url }) { useEffect(() => { fetch(url) }, [url]); return null }',
    client: `export const getPlans = () => fetch('/api/plans')`,
  },
  {
    name: 'two configured clients: two backends',
    expected: 'none',
    caller: `export function AdminSignIn() {
      const submit = (body) => adminApi.post('/auth/login', body)
      return <form onSubmit={submit} />
    }`,
    client: `export const login = (body) => recruiterApi.post('/auth/login', body)`,
  },
  {
    name: 'two base-URL variables: two backends',
    expected: 'none',
    caller:
      'export function Me() { useEffect(() => { fetch(`${ADMIN_API}/me`) }, []); return null }',
    client: 'export const getMe = () => fetch(`${USER_API}/me`)',
  },
  {
    name: 'different URL constants',
    expected: 'none',
    caller:
      'export function Clients() { useEffect(() => { axios.get(`${SERVER_URL}${OPERATION.GET_ALL_CLIENT}`) }, []); return null }',
    client: 'export const getAgents = () => axios.get(`${SERVER_URL}${OPERATION.GET_ALL_AGENT}`)',
  },
  {
    name: 'one URL constant on two servers',
    expected: 'none',
    caller:
      'export function Clients() { useEffect(() => { axios.get(`${SERVER_URL}${OPERATION.GET_ALL_CLIENT}`) }, []); return null }',
    client: 'export const getClients = () => axios.get(`${LEGACY_URL}${OPERATION.GET_ALL_CLIENT}`)',
  },
  {
    name: 'a local variable named like a constant',
    expected: 'none',
    caller:
      'export function Upload({ data }) { const URL = `${SERVER_URL}/upload/${data.kind}`; return <button onClick={() => axios.post(URL, data)} /> }',
    client:
      'export const saveCustomers = (rows) => { const URL = `${SERVER_URL}/customers`; return axios.post(URL, rows) }',
  },
  {
    name: 'route handler calling the same API: server side, not a client',
    expected: 'none',
    caller:
      'export async function GET() { return Response.json(await (await fetch("https://api.github.com/repos/acme/app")).json()) }',
    client:
      'export async function getRepo() { return (await fetch("https://api.github.com/repos/acme/app")).json() }',
  },
  {
    name: 'fetching a font file',
    expected: 'none',
    caller:
      'export function Stamp() { useEffect(() => { fetch("/fonts/noto-sans.ttf") }, []); return null }',
    client: 'export const loadFont = () => fetch("/fonts/noto-sans.ttf")',
  },
  {
    name: 'reading a search param by a constant key',
    expected: 'none',
    caller:
      'export function Pane() { const params = useSearchParams(); const tab = params.get(TABS_QUERY_PARAM); return <div>{tab}</div> }',
    client:
      'export function usePaneTab() { const searchParams = useSearchParams(); return searchParams.get(TABS_QUERY_PARAM) }',
  },
  {
    name: 'a large job that calls the endpoint once is not a client of it',
    expected: 'none',
    caller:
      'export function Revalidate() { useEffect(() => { fetch(`${process.env.NEXTAUTH_URL}/api/revalidate?secret=x`) }, []); return null }',
    client: `export async function processDocument(doc) {
      const pages = await convert(doc.file)
      for (const page of pages) { await storage.put(page.key, page.data); await db.page.create({ data: { docId: doc.id, number: page.number } }) }
      await db.document.update({ where: { id: doc.id }, data: { pages: pages.length, status: 'ready', processedAt: new Date() } })
      const versions = await db.version.findMany({ where: { docId: doc.id } })
      for (const v of versions) { if (v.isPrimary) await db.version.update({ where: { id: v.id }, data: { ready: true, pages: pages.length } }) }
      await notify(doc.ownerId, { type: 'document-ready', id: doc.id, title: doc.title, pages: pages.length })
      await analytics.track({ event: 'document_processed', properties: { id: doc.id, pages: pages.length, size: doc.size } })
      await fetch(\`\${process.env.NEXTAUTH_URL}/api/revalidate?secret=x\`)
      return { id: doc.id, pages: pages.length }
    }`,
  },
  {
    name: 'a base path with a variable path is not an endpoint',
    expected: 'none',
    caller:
      'export function Runs({ path }) { useEffect(() => { fetch(`${BASE_PATH}${path}`) }, [path]); return null }',
    client: 'export const request = (p) => fetch(`${BASE_PATH}${p}`)',
  },
  {
    name: 'a hook wrapping several endpoints against a dedicated client',
    expected: 'likely',
    caller: `export function useExplorerSession(id) {
      const ticket = useQuery({ queryFn: () => apiRequest.post(\`/api/v1/pam/accounts/\${id}/ticket\`) })
      const mfa = useQuery({ queryFn: () => apiRequest.get(\`/api/v2/mfa-sessions/\${id}/status\`) })
      return { ticket, mfa }
    }`,
    client:
      'export function useMfaStatus(id) { return useQuery({ queryFn: () => apiRequest.get(`/api/v2/mfa-sessions/${id}/status`) }) }',
  },
  {
    name: 'third-party host against the app API',
    expected: 'none',
    caller: `export function Pay() { useEffect(() => { fetch('https://api.stripe.com/v1/customers') }, []); return null }`,
    client: `export const listCustomers = () => api.get('/v1/customers')`,
  },
]

function entries(code: string, file: string, workspace: string): InventoryEntry[] {
  return extractItems(parseSource(file, code), file)
    .filter((i) => i.kind !== 'type')
    .map((item) => ({
      ...item,
      id: `${file}#${item.name}`,
      file,
      workspace,
      exported: item.exportNames.length > 0,
      usedBy: 0,
    }))
}

function run(pair: Pair) {
  const callers = entries(pair.caller, 'src/new.tsx', '')
  const clients = entries(pair.client, 'src/api.ts', pair.otherWorkspace === true ? 'other' : '')
  const caller = callers[0]!
  const match = new EndpointIndex([...callers, ...clients]).matchesFor(caller)[0]
  return {
    name: pair.name,
    expected: pair.expected,
    actual: (match?.tier ?? 'none') as Expected,
    endpoint: match?.endpoint ?? '-',
    evidence: match?.evidence.join('; ') ?? '',
  }
}

describe('hand-made endpoint pairs', () => {
  const results = PAIRS.map(run)

  it('covers all three expectations', () => {
    for (const tier of ['definite', 'likely', 'none'] as const) {
      expect(PAIRS.filter((p) => p.expected === tier).length).toBeGreaterThanOrEqual(4)
    }
  })

  it('never reports "definite" for a pair that is not one', () => {
    expect(results.filter((r) => r.actual === 'definite' && r.expected !== 'definite')).toEqual([])
  })

  it('gets every pair right', () => {
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([])
  })

  it('treats two wrappers in one file as deliberate: likely, not definite', () => {
    const items = entries(
      `export function saveRegistration(body) { return fetch(REGISTRATIONS_URL, { method: 'POST', body }) }
       export function sendRegistrationOnExit(body) { return fetch(REGISTRATIONS_URL, { method: 'POST', body, keepalive: true }) }`,
      'src/registrations.ts',
      '',
    )
    const [match] = new EndpointIndex(items).matchesFor(items[0]!)
    expect(match).toMatchObject({ tier: 'likely', endpoint: 'POST /@REGISTRATIONS_URL' })
  })

  it('explains itself', () => {
    const table = results
      .map(
        (r) =>
          `${r.expected.padEnd(8)} ${r.actual.padEnd(8)} ${r.name}: ${r.endpoint}; ${r.evidence}`,
      )
      .join('\n')
    expect(table).toMatchSnapshot()
  })
})

describe('URL normalisation', () => {
  it.each([
    ['/api/plans', '/api/plans'],
    ['/api/plans/', '/api/plans'],
    ['/api/plans?page=2', '/api/plans'],
    ['/api/plans/\uE000', '/api/plans/:param'],
    ['/api/plans/\uE000/features', '/api/plans/:param/features'],
    ['\uE000/users/\uE000', '/users/:param'],
    ['/users/:id', '/users/:param'],
    ['/users/{id}', '/users/:param'],
    ['/users/[id]', '/users/:param'],
    ['/files/\uE000.json', '/files/:param'],
    ['https://API.example.com/v1/users', '//api.example.com/v1/users'],
    ['/\uE000', undefined],
    ['users', undefined],
    ['\uE000', undefined],
    ['https://example.com', undefined],
  ])('%s -> %s', (raw, expected) => {
    expect(normaliseUrl(raw)).toBe(expected)
  })
})
