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
  /** Defaults to .tsx */
  ext?: string
}

/**
 * Hand-made pairs that define what the matcher should and should not report.
 * "definite" pairs are rebuilds no reviewer would dispute; "likely" pairs are
 * near-duplicates worth a look; "none" pairs only look alike.
 */
const PAIRS: Pair[] = [
  // ─── definite: the same code, renamed or reformatted ───────────────────
  {
    name: 'utility with renamed variables',
    expected: 'definite',
    ext: '.ts',
    a: `export function formatPrice(amount: number, currency: string) {
      const rounded = Math.round(amount * 100) / 100
      return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(rounded)
    }`,
    b: `export function formatCost(value: number, cur: string) {
      const r = Math.round(value * 100) / 100
      return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur }).format(r)
    }`,
  },
  {
    name: 'utility reformatted with comments',
    expected: 'definite',
    ext: '.ts',
    a: `export function chunk<T>(items: T[], size: number): T[][] {
      const out: T[][] = []
      for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
      return out
    }`,
    b: `// Splits a list into groups.
    export function chunk<T>(items: T[], size: number): T[][] {
      const out: T[][] = [] // result
      for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size))
      }
      return out
    }`,
  },
  {
    name: 'typed TypeScript and untyped JavaScript',
    expected: 'definite',
    a: `export function slugify(text: string): string {
      return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    }`,
    b: `export function toSlug(t) {
      return t.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    }`,
    ext: '.ts',
  },
  {
    name: 'arrow with concise body and function declaration',
    expected: 'definite',
    ext: '.ts',
    a: `export const initials = (name: string) => name.split(' ').map((p) => p[0]).join('').toUpperCase()`,
    b: `export function getInitials(fullName: string) {
      return fullName.split(' ').map(function (part) { return part[0] }).join('').toUpperCase()
    }`,
  },
  {
    name: 'hook calling window.setTimeout against one calling setTimeout',
    expected: 'definite',
    ext: '.ts',
    a: `export function useDebounce<T>(value: T, delay = 300) {
      const [debounced, setDebounced] = useState(value)
      useEffect(() => {
        const id = setTimeout(() => setDebounced(value), delay)
        return () => clearTimeout(id)
      }, [value, delay])
      return debounced
    }`,
    b: `export const useDelayedValue = <T,>(value: T, delay = 300): T => {
      const [delayed, setDelayed] = useState(value)
      useEffect(() => {
        const timeout = window.setTimeout(() => setDelayed(value), delay)
        return () => window.clearTimeout(timeout)
      }, [value, delay])
      return delayed
    }`,
  },
  {
    name: 'hook with renamed locals',
    expected: 'definite',
    ext: '.ts',
    a: `export function useDebounce<T>(value: T, delay = 300) {
      const [debounced, setDebounced] = useState(value)
      useEffect(() => {
        const id = setTimeout(() => setDebounced(value), delay)
        return () => clearTimeout(id)
      }, [value, delay])
      return debounced
    }`,
    b: `export function useDebouncedValue<V>(input: V, wait = 300) {
      const [current, setCurrent] = useState(input)
      useEffect(() => {
        const timer = setTimeout(() => setCurrent(input), wait)
        return () => clearTimeout(timer)
      }, [input, wait])
      return current
    }`,
  },
  {
    name: 'component with renamed props',
    expected: 'definite',
    a: `export function PricingCard({ title, price }: { title: string; price: number }) {
      return (
        <Card className="pricing">
          <h3>{title}</h3>
          <p className="price">{formatCurrency(price)}</p>
          <Button>Choose</Button>
        </Card>
      )
    }`,
    b: `export function PlanCard({ name, cost }: { name: string; cost: number }) {
      return (
        <Card className="pricing">
          <h3>{name}</h3>
          <p className="price">{formatCurrency(cost)}</p>
          <Button>Choose</Button>
        </Card>
      )
    }`,
  },
  {
    name: 'memo-wrapped and plain component',
    expected: 'definite',
    a: `export const Avatar = memo(function Avatar({ src, alt }: Props) {
      return <img className="avatar" src={src} alt={alt} loading="lazy" />
    })`,
    b: `export function UserAvatar({ src, alt }) {
      return <img className="avatar" src={src} alt={alt} loading="lazy" />
    }`,
  },
  // Small identical code is reported, but as likely: it behaves the same, yet a
  // one-liner is not worth blocking a commit over (THRESHOLDS.minDefiniteExactSize).
  {
    name: 'a second cn helper',
    expected: 'likely',
    ext: '.ts',
    a: 'export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)) }',
    b: 'export const classNames = (...args: ClassValue[]) => twMerge(clsx(args))',
  },
  {
    name: 'empty states that differ only in text',
    expected: 'definite',
    a: `export function EmptyOrders() {
      return (
        <div className="empty">
          <img src="/empty.svg" alt="" />
          <h2>No orders yet</h2>
          <p>Orders you place will show up here.</p>
          <Button onClick={() => navigate('/shop')}>Start shopping</Button>
        </div>
      )
    }`,
    b: `export function EmptyInvoices() {
      return (
        <div className="empty">
          <img src="/empty.svg" alt="" />
          <h2>No invoices yet</h2>
          <p>Invoices for your payments will show up here.</p>
          <Button onClick={() => navigate('/shop')}>Go to billing</Button>
        </div>
      )
    }`,
  },
  {
    name: 'empty states that differ in text and in the route they link to',
    expected: 'likely',
    a: `export function EmptyOrders() {
      return (
        <div className="empty">
          <img src="/empty.svg" alt="" />
          <h2>No orders yet</h2>
          <p>Orders you place will show up here.</p>
          <Button onClick={() => navigate('/shop')}>Start shopping</Button>
        </div>
      )
    }`,
    b: `export function EmptyInvoices() {
      return (
        <div className="empty">
          <img src="/empty.svg" alt="" />
          <h2>No invoices yet</h2>
          <p>Invoices for your payments will show up here.</p>
          <Button onClick={() => navigate('/billing')}>Go to billing</Button>
        </div>
      )
    }`,
  },
  {
    name: 'search fields differing only in placeholder and label',
    expected: 'definite',
    a: `export function UserSearch({ value, onChange }) {
      return (
        <label className="search">
          <span className="sr-only">Search users</span>
          <SearchIcon aria-hidden />
          <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Search users" />
          {value ? <button aria-label="Clear search" onClick={() => onChange('')}>×</button> : null}
        </label>
      )
    }`,
    b: `export function JobSearch({ query, setQuery }) {
      return (
        <label className="search">
          <span className="sr-only">Search jobs</span>
          <SearchIcon aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a role" />
          {query ? <button aria-label="Reset" onClick={() => setQuery('')}>×</button> : null}
        </label>
      )
    }`,
  },
  {
    name: 'the same icon copied into two files',
    expected: 'definite',
    a: `export function RefreshIcon() {
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      )
    }`,
    b: `export function RetryGlyph() {
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      )
    }`,
  },
  {
    name: 'recursive utility under another name',
    expected: 'definite',
    ext: '.ts',
    a: `export function flatten(list: unknown[]): unknown[] {
      return list.reduce<unknown[]>((acc, x) => acc.concat(Array.isArray(x) ? flatten(x) : x), [])
    }`,
    b: `export function flattenDeep(arr: unknown[]): unknown[] {
      return arr.reduce<unknown[]>((out, v) => out.concat(Array.isArray(v) ? flattenDeep(v) : v), [])
    }`,
  },

  // ─── likely: near-duplicates worth a look ─────────────────────────────
  // Found on real repos: small functions that differ only in a data literal
  // (a URL, a key, a locale) are deliberate variants of a pattern far more
  // often than rebuilds, so they are not reported (THRESHOLDS.minLiteralSize).
  {
    name: 'small utility differing only in a locale literal',
    expected: 'none',
    ext: '.ts',
    a: `export function formatDate(d: Date) {
      return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    }`,
    b: `export function formatDateUS(d: Date) {
      return d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' })
    }`,
  },
  {
    name: 'utility with one extra guard',
    expected: 'likely',
    ext: '.ts',
    a: `export function validatePhone(phone: string) {
      const digits = phone.replace(/\\D/g, '')
      const isIndia = digits.startsWith('91') || digits.length === 10
      const valid = isIndia ? /^(91)?[6-9]\\d{9}$/.test(digits) : digits.length >= 8
      return { valid, isIndia, empty: digits.length === 0 }
    }`,
    b: `export function validateIndianPhone(phone: string) {
      if (!phone) return { valid: false, isIndia: true, empty: true }
      const digits = phone.replace(/\\D/g, '')
      const isIndia = digits.startsWith('91') || digits.length === 10
      const valid = isIndia ? /^(91)?[6-9]\\d{9}$/.test(digits) : digits.length >= 8
      return { valid, isIndia, empty: digits.length === 0 }
    }`,
  },
  {
    name: 'fetch hook with an abort controller added',
    expected: 'likely',
    ext: '.ts',
    a: `export function useFetch<T>(url: string) {
      const [data, setData] = useState<T | null>(null)
      const [error, setError] = useState<Error | null>(null)
      const [loading, setLoading] = useState(true)
      useEffect(() => {
        setLoading(true)
        fetch(url)
          .then((res) => res.json())
          .then(setData, setError)
          .finally(() => setLoading(false))
      }, [url])
      return { data, error, loading }
    }`,
    b: `export function useApi<T>(endpoint: string) {
      const [data, setData] = useState<T | null>(null)
      const [error, setError] = useState<Error | null>(null)
      const [loading, setLoading] = useState(true)
      useEffect(() => {
        const controller = new AbortController()
        setLoading(true)
        fetch(endpoint, { signal: controller.signal })
          .then((res) => res.json())
          .then(setData, setError)
          .finally(() => setLoading(false))
        return () => controller.abort()
      }, [endpoint])
      return { data, error, loading }
    }`,
  },
  {
    name: 'agent rebuild of a pricing card with an extra badge',
    expected: 'likely',
    a: `export function PricingCard({ title, price, variant = 'default', onSelect }: Props) {
      return (
        <Card title={title} footer={<Button onClick={onSelect}>Choose</Button>}>
          <p className={\`price price-\${variant}\`}>{formatCurrency(price)}</p>
        </Card>
      )
    }`,
    b: `export function PlanCard({ planName, amount, compact, onChoose }: PlanCardProps) {
      return (
        <Card title={planName} footer={<Button onClick={onChoose}>Choose plan</Button>}>
          {compact ? null : <Badge>Popular</Badge>}
          <p className={\`price price-\${compact ? 'compact' : 'default'}\`}>{formatCurrency(amount)}</p>
        </Card>
      )
    }`,
  },
  {
    name: 'list component with one extra element',
    expected: 'likely',
    a: `export function UserList({ users, onSelect }) {
      return (
        <ul className="list">
          {users.map((u) => (
            <li key={u.id} onClick={() => onSelect(u)}>
              <Avatar src={u.avatar} />
              <span>{u.name}</span>
            </li>
          ))}
        </ul>
      )
    }`,
    b: `export function MemberList({ members, onPick }) {
      return (
        <ul className="list">
          {members.map((m) => (
            <li key={m.id} onClick={() => onPick(m)}>
              <Avatar src={m.avatar} />
              <span>{m.name}</span>
              <Badge>{m.role}</Badge>
            </li>
          ))}
        </ul>
      )
    }`,
  },
  {
    name: 'same list layout over different fields',
    expected: 'likely',
    a: `export function UserRows({ users }) {
      return (
        <table className="rows">
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>{formatDate(u.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    }`,
    b: `export function CustomerRows({ customers }) {
      return (
        <table className="rows">
          <tbody>
            {customers.map((c) => (
              <tr key={c.id}>
                <td>{c.fullName}</td>
                <td>{c.contactEmail}</td>
                <td>{formatDate(c.joinedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    }`,
  },
  {
    name: 'storage hooks for localStorage and sessionStorage',
    expected: 'likely',
    ext: '.ts',
    a: `export function useLocalStorage<T>(key: string, initial: T) {
      const [value, setValue] = useState<T>(() => {
        const raw = localStorage.getItem(key)
        return raw === null ? initial : (JSON.parse(raw) as T)
      })
      useEffect(() => {
        localStorage.setItem(key, JSON.stringify(value))
      }, [key, value])
      return [value, setValue] as const
    }`,
    b: `export function useSessionStorage<T>(key: string, initial: T) {
      const [value, setValue] = useState<T>(() => {
        const raw = sessionStorage.getItem(key)
        return raw === null ? initial : (JSON.parse(raw) as T)
      })
      useEffect(() => {
        sessionStorage.setItem(key, JSON.stringify(value))
      }, [key, value])
      return [value, setValue] as const
    }`,
  },
  {
    name: 'loop utility with an extra condition',
    expected: 'likely',
    ext: '.ts',
    a: `export function groupBy<T>(items: T[], key: (item: T) => string) {
      const groups: Record<string, T[]> = {}
      for (const item of items) {
        const k = key(item)
        if (!groups[k]) groups[k] = []
        groups[k].push(item)
      }
      return groups
    }`,
    b: `export function groupItemsBy<T>(list: T[], getKey: (item: T) => string) {
      const result: Record<string, T[]> = {}
      for (const entry of list) {
        const k = getKey(entry)
        if (k === '') continue
        if (!result[k]) result[k] = []
        result[k].push(entry)
      }
      return result
    }`,
  },
  {
    name: 'modal headers differing in text and one prop',
    expected: 'likely',
    a: `export function DeleteDialog({ open, onClose, onConfirm }) {
      return (
        <Dialog open={open} onOpenChange={onClose}>
          <DialogContent>
            <DialogTitle>Delete this item?</DialogTitle>
            <DialogDescription>This cannot be undone.</DialogDescription>
            <Button variant="destructive" onClick={onConfirm}>Delete</Button>
          </DialogContent>
        </Dialog>
      )
    }`,
    b: `export function ArchiveDialog({ open, onClose, onConfirm, count }) {
      return (
        <Dialog open={open} onOpenChange={onClose}>
          <DialogContent>
            <DialogTitle>Archive {count} items?</DialogTitle>
            <DialogDescription>You can restore them later.</DialogDescription>
            <Button onClick={onConfirm}>Archive</Button>
          </DialogContent>
        </Dialog>
      )
    }`,
  },
  // Data literals change behaviour (INR vs USD here; different regexes in the
  // validators found on a real repo), so this is never definite, at any size.
  {
    name: 'formatters differing only in data literals',
    expected: 'likely',
    ext: '.ts',
    a: `export function formatAmount(amount: number, locale = 'en-IN') {
      if (!Number.isFinite(amount)) return '-'
      const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
      const text = formatter.format(Math.abs(amount))
      return amount < 0 ? \`(\${text})\` : text
    }`,
    b: `export function formatBalance(value: number, locale = 'en-US') {
      if (!Number.isFinite(value)) return 'n/a'
      const f = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
      const out = f.format(Math.abs(value))
      return value < 0 ? \`-\${out}\` : out
    }`,
  },

  // ─── stage 8: rules from the benchmark's labelled sample ──────────────
  {
    name: 'identical wrappers calling same-named helpers of their own files',
    expected: 'likely',
    ext: '.ts',
    a: `function relationalQuery(id) { return prisma.event.findMany({ where: { websiteId: id } }) }
    function clickhouseQuery(id) { return clickhouse.query('SELECT * FROM events WHERE id = {id}', { id }) }
    export async function getWebsiteEvents(websiteId: string) {
      return runQuery({ [PRISMA]: () => relationalQuery(websiteId), [CLICKHOUSE]: () => clickhouseQuery(websiteId) })
    }`,
    b: `function relationalQuery(id) { return prisma.replay.findMany({ where: { sessionId: id } }) }
    function clickhouseQuery(id) { return clickhouse.query('SELECT * FROM replays WHERE id = {id}', { id }) }
    export async function getSessionReplays(sessionId: string) {
      return runQuery({ [PRISMA]: () => relationalQuery(sessionId), [CLICKHOUSE]: () => clickhouseQuery(sessionId) })
    }`,
  },
  {
    name: 'redux makeMapStateToProps in two containers',
    expected: 'none',
    ext: '.ts',
    a: `export const makeMapStateToProps = () => {
      const getAccount = makeGetAccount()
      const mapStateToProps = (state, props) => ({ account: getAccount(state, props.id), locked: state.getIn(['meta', 'locked']) })
      return mapStateToProps
    }`,
    b: `export const makeMapStateToProps = () => {
      const getAccount = makeGetAccount()
      const mapStateToProps = (state, { id }) => ({ account: getAccount(state, id), locked: state.getIn(['meta', 'locked']) })
      return mapStateToProps
    }`,
  },
  // ─── none: styled wrappers and react-pdf icons (added in stage 6) ─────
  {
    name: 'styled wrappers around different elements',
    expected: 'none',
    a: `export const DialogTitle = React.forwardRef(({ className, ...props }, ref) => (
      <DialogPrimitive.Title ref={ref} className={cn('text-lg font-semibold leading-none tracking-tight', className)} {...props} />
    ))`,
    b: `export const TabsList = React.forwardRef(({ className, ...props }, ref) => (
      <TabsPrimitive.List ref={ref} className={cn('inline-flex h-10 items-center justify-center rounded-md bg-muted p-1', className)} {...props} />
    ))`,
  },
  {
    name: 'react-pdf icons with different paths',
    expected: 'none',
    a: `export function CheckIcon({ size = 12 }) {
      return <Svg width={size} height={size} viewBox="0 0 24 24"><Path d="M20 6 9 17l-5-5" stroke="#000" strokeWidth={2} fill="none" /></Svg>
    }`,
    b: `export function LinkIcon({ size = 12 }) {
      return <Svg width={size} height={size} viewBox="0 0 24 24"><Path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07" stroke="#000" strokeWidth={2} fill="none" /></Svg>
    }`,
  },
  // ─── none: look alike, are not the same ───────────────────────────────
  {
    name: 'API wrappers differing only in the URL',
    expected: 'none',
    ext: '.ts',
    a: `export async function getMySupportTickets() {
      const res = await api.get('/support/tickets/mine')
      return res.data
    }`,
    b: `export async function getSupportStatuses() {
      const res = await api.get('/support/statuses')
      return res.data
    }`,
  },
  {
    name: 'two different SVG icons of the same shape',
    expected: 'none',
    a: `export function ClockIcon() {
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 3" />
        </svg>
      )
    }`,
    b: `export function PersonIcon() {
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 8 0 0 1 16 0" />
        </svg>
      )
    }`,
  },
  {
    name: 'an icon and a pill that is mostly an icon',
    expected: 'none',
    a: `export function CheckIcon() {
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="M5 12l5 5L20 7" />
        </svg>
      )
    }`,
    b: `export function SuccessPill({ label }) {
      return (
        <span className="pill pill-success">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M5 12l5 5L20 7" />
          </svg>
          {label}
        </span>
      )
    }`,
  },
  {
    name: 'redux wiring repeated in two components',
    expected: 'none',
    ext: '.js',
    a: 'export const mapDispatchToProps = (dispatch) => bindActionCreators({ setFilters, fetchRows, resetPage }, dispatch)',
    b: 'export const mapDispatchToProps = (d) => bindActionCreators({ setFilters, fetchRows, resetPage }, d)',
  },
  {
    name: 'currency and date formatters',
    expected: 'none',
    ext: '.ts',
    a: `export function formatCurrency(amount: number, currency = 'INR') {
      return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount)
    }`,
    b: `export function formatDate(date: Date, locale = 'en-GB') {
      return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })
    }`,
  },
  {
    name: 'debounce and throttle hooks',
    expected: 'none',
    ext: '.ts',
    a: `export function useDebounce<T>(value: T, delay = 300) {
      const [debounced, setDebounced] = useState(value)
      useEffect(() => {
        const id = setTimeout(() => setDebounced(value), delay)
        return () => clearTimeout(id)
      }, [value, delay])
      return debounced
    }`,
    b: `export function useThrottle<T>(value: T, interval = 300) {
      const [throttled, setThrottled] = useState(value)
      const last = useRef(Date.now())
      useEffect(() => {
        const now = Date.now()
        if (now - last.current >= interval) {
          last.current = now
          setThrottled(value)
          return
        }
        const id = setTimeout(() => {
          last.current = Date.now()
          setThrottled(value)
        }, interval - (now - last.current))
        return () => clearTimeout(id)
      }, [value, interval])
      return throttled
    }`,
  },
  {
    name: 'card and modal components',
    expected: 'none',
    a: `export function InfoCard({ title, children }) {
      return (
        <section className="card">
          <h3>{title}</h3>
          <div className="card-body">{children}</div>
        </section>
      )
    }`,
    b: `export function ConfirmModal({ open, message, onConfirm, onCancel }) {
      if (!open) return null
      return createPortal(
        <div className="overlay" onClick={onCancel}>
          <div role="dialog" onClick={(e) => e.stopPropagation()}>
            <p>{message}</p>
            <button onClick={onConfirm}>OK</button>
            <button onClick={onCancel}>Cancel</button>
          </div>
        </div>,
        document.body,
      )
    }`,
  },
  // Same policy as the cn pair: identical, so reported; tiny, so only likely.
  {
    name: 'tiny identical one-liners',
    expected: 'likely',
    ext: '.ts',
    a: 'export const isEmpty = (s: string) => s.length === 0',
    b: 'export const noItems = (a: unknown[]) => a.length === 0',
  },
  {
    name: 'sum and product reducers',
    expected: 'none',
    ext: '.ts',
    a: 'export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)',
    b: 'export const product = (xs: number[]) => xs.reduce((a, b) => a * b, 1)',
  },
  {
    name: 'login and contact forms',
    expected: 'none',
    a: `export function LoginForm({ onSubmit }) {
      const [email, setEmail] = useState('')
      const [password, setPassword] = useState('')
      return (
        <form onSubmit={(e) => { e.preventDefault(); onSubmit({ email, password }) }}>
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Button type="submit">Log in</Button>
          <a href="/forgot">Forgot password?</a>
        </form>
      )
    }`,
    b: `export function ContactForm({ onSend }) {
      const [message, setMessage] = useState('')
      const [topic, setTopic] = useState('general')
      const tooShort = message.trim().length < 10
      return (
        <form onSubmit={(e) => { e.preventDefault(); if (!tooShort) onSend({ topic, message }) }}>
          <Select value={topic} onValueChange={setTopic} options={TOPICS} />
          <Textarea rows={6} value={message} onChange={(e) => setMessage(e.target.value)} />
          {tooShort ? <p className="hint">Please write a little more.</p> : null}
          <Button type="submit" disabled={tooShort}>Send</Button>
        </form>
      )
    }`,
  },
  {
    name: 'sort by date and sort by name',
    expected: 'none',
    ext: '.ts',
    a: `export function sortByDate<T extends { createdAt: string }>(items: T[]) {
      return [...items].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    }`,
    b: `export function sortByName<T extends { name: string }>(items: T[]) {
      return [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    }`,
  },
  {
    name: 'button and icon button',
    expected: 'none',
    a: `export function Button({ variant = 'primary', children, ...rest }) {
      return <button className={cn('btn', \`btn-\${variant}\`)} {...rest}>{children}</button>
    }`,
    b: `export function IconButton({ icon: Icon, label, size = 16, ...rest }) {
      return (
        <button aria-label={label} className="icon-btn" {...rest}>
          <Icon width={size} height={size} aria-hidden />
        </button>
      )
    }`,
  },
  {
    name: 'two deep-clone strategies',
    expected: 'none',
    ext: '.ts',
    a: 'export function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) }',
    b: `export function cloneDeep<T>(value: T): T {
      if (typeof structuredClone === 'function') return structuredClone(value)
      if (value === null || typeof value !== 'object') return value
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneDeep(v)])) as T
    }`,
  },
  {
    name: 'same skeleton, different purpose: stat tile and quote block',
    expected: 'none',
    a: `export function StatTile({ label, value, trend }) {
      const up = trend > 0
      return (
        <div className="tile">
          <span className="tile-label">{label}</span>
          <strong className="tile-value">{value.toLocaleString()}</strong>
          <span className={up ? 'up' : 'down'}>{up ? '+' : ''}trend%</span>
        </div>
      )
    }`,
    b: `export function QuoteBlock({ quote, author }) {
      return (
        <div className="quote">
          <span className="quote-mark">“</span>
          <strong>{quote}</strong>
          <span className="author">— author</span>
        </div>
      )
    }`,
  },
]

function toEntry(code: string, ext: string, side: 'a' | 'b'): InventoryEntry {
  const file = `src/${side}${ext}`
  const items = extractItems(parseSource(file, code), file).filter((i) => i.exportNames.length > 0)
  if (items.length !== 1)
    throw new Error(`expected one exported item in ${side}, got ${items.length}`)
  const item = items[0]!
  return { ...item, id: `${file}#${item.name}`, file, workspace: '', exported: true, usedBy: 0 }
}

function run(pair: Pair) {
  const ext = pair.ext ?? '.tsx'
  const a = toEntry(pair.a, ext, 'a')
  const b = toEntry(pair.b, ext, 'b')
  const match = compare(a, b)
  return {
    name: pair.name,
    expected: pair.expected,
    actual: (match?.tier ?? 'none') as Expected,
    score: match?.score ?? 0,
    reason: match?.reason ?? '-',
    sizes: [a.fp.size, b.fp.size],
  }
}

describe('hand-made pairs', () => {
  const results = PAIRS.map(run)

  it('has about thirty pairs across all three expectations', () => {
    expect(PAIRS.length).toBeGreaterThanOrEqual(30)
    for (const tier of ['definite', 'likely', 'none'] as const) {
      expect(PAIRS.filter((p) => p.expected === tier).length).toBeGreaterThanOrEqual(8)
    }
  })

  it('never reports "definite" for a pair that is not one', () => {
    const falseDefinite = results.filter(
      (r) => r.actual === 'definite' && r.expected !== 'definite',
    )
    expect(falseDefinite).toEqual([])
  })

  it('never reports a "none" pair at all', () => {
    expect(results.filter((r) => r.expected === 'none' && r.actual !== 'none')).toEqual([])
  })

  it('finds every definite pair as definite', () => {
    expect(results.filter((r) => r.expected === 'definite' && r.actual !== 'definite')).toEqual([])
  })

  it('finds most likely pairs', () => {
    const likely = results.filter((r) => r.expected === 'likely')
    const found = likely.filter((r) => r.actual !== 'none')
    expect(found.length / likely.length).toBeGreaterThanOrEqual(0.75)
  })

  it('scores identically across runs', () => {
    expect(PAIRS.map(run)).toEqual(results)
  })

  it('records the full results table', () => {
    const table = results.map(
      (r) =>
        `${r.expected.padEnd(8)} -> ${r.actual.padEnd(8)} ${r.score.toFixed(2)} ${r.reason.padEnd(8)} [${r.sizes.join(', ')}] ${r.name}`,
    )
    expect(table).toMatchSnapshot()
  })
})
