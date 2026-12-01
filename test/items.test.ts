import { describe, expect, it } from 'vitest'
import {
  type ComponentItem,
  type FunctionItem,
  type Item,
  type TypeItem,
  extractItems,
} from '../src/extract/items.js'
import { parseSource } from '../src/parse/ast.js'

const extract = (code: string, file = 'src/Example.tsx'): Item[] =>
  extractItems(parseSource(file, code), file)

/** The one component, hook or utility in the code; types are tested on their own below. */
const one = <T extends Item>(code: string, file?: string): T => {
  const items = extract(code, file).filter((i) => i.kind !== 'type')
  expect(items).toHaveLength(1)
  return items[0] as T
}

describe('components', () => {
  it('reads destructured props, defaults and a local props interface', () => {
    const item = one<ComponentItem>(`
      interface Props { title: string; price: number; variant?: 'a' | 'b' }
      export function PricingCard({ title, price, variant = 'a' }: Props) {
        return <div>{title}</div>
      }`)
    expect(item).toMatchObject({
      kind: 'component',
      name: 'PricingCard',
      exportNames: ['PricingCard'],
      style: 'function',
      propsType: 'Props',
      signature: 'PricingCard({ title, price, variant? })',
    })
    expect(item.props).toEqual([
      { name: 'title', type: 'string' },
      { name: 'price', type: 'number' },
      { name: 'variant', optional: true, type: "'a' | 'b'" },
    ])
  })

  it('unwraps forwardRef and memo, taking props from type arguments', () => {
    const [button, card] = extract(`
      type ButtonProps = { size?: 'sm' | 'md' } & React.ComponentProps<'button'>
      export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ size, ...rest }, ref) => <button ref={ref} {...rest} />)
      export const Card = memo(function Card({ title }: { title: string }) { return <section>{title}</section> })
    `).filter((i) => i.kind !== 'type') as ComponentItem[]
    expect(button).toMatchObject({
      wrappers: ['forwardRef'],
      style: 'arrow',
      restProps: true,
      propsExtends: ["React.ComponentProps<'button'>"],
      props: [{ name: 'size', optional: true, type: "'sm' | 'md'" }],
    })
    expect(card).toMatchObject({ name: 'Card', wrappers: ['memo'], style: 'function' })
  })

  it('unwraps other wrappers, such as mobx observer, but only memo and forwardRef make a component alone', () => {
    const items = extract(`
      export const IssueRoot = observer(function IssueRoot(props: IssueRootProps) { return <div>{props.id}</div> })
      export const Save = debounce(async (value: string) => { await persist(value) }, 300)
      export const Page = lazy(() => import('./Page'))
      export const Settings = withAuth((props) => { const user = useUser(); return null })
    `).filter((i) => i.kind !== 'type')
    expect(items.map((i) => [i.name, i.kind])).toEqual([
      ['IssueRoot', 'component'],
      ['Save', 'utility'],
      ['Settings', 'component'],
    ])
    expect((items[0] as ComponentItem).wrappers).toEqual(['observer'])
    expect((items[0] as ComponentItem).propsType).toBe('IssueRootProps')
  })

  it('reads React.FC type arguments and PropsWithChildren', () => {
    const item = one<ComponentItem>(`
      type P = { label: string }
      export const Badge: React.FC<PropsWithChildren<P>> = (props) => <span>{props.label}</span>
    `)
    expect(item.props.map((p) => p.name)).toEqual(['label', 'children'])
  })

  it('collects props.x reads and destructuring of props in the body', () => {
    const item = one<ComponentItem>(`
      function Row(props) {
        const { id, ...rest } = props
        return <li id={id}>{props.label}</li>
      }`)
    expect(item.props.map((p) => p.name)).toEqual(['id', 'label'])
    expect(item.restProps).toBe(true)
    expect(item.exportNames).toEqual([])
  })

  it('records hooks called and elements rendered', () => {
    const item = one<ComponentItem>(`
      export function Search() {
        const [q, setQ] = React.useState('')
        const d = useDebounce(q)
        return <Dialog.Root><input value={d} /><Button /></Dialog.Root>
      }`)
    expect(item.hooks).toEqual(['useDebounce', 'useState'])
    expect(item.elements).toEqual(['Button', 'Dialog.Root', 'input'])
  })

  it('detects class components and this.props usage', () => {
    const item = one<ComponentItem>(
      `
      class UserList extends React.Component {
        render() {
          const { users } = this.props
          return <ul>{this.props.title}</ul>
        }
      }
      export default UserList`,
      'src/UserList.jsx',
    )
    expect(item).toMatchObject({
      style: 'class',
      exportNames: ['default'],
      signature: 'UserList({ users, title })',
    })
  })

  it('gives the default export to the component inside wrapper calls, not their config', () => {
    const items = extract(`
      function List() { return <ul /> }
      const mapState = (s) => s
      export default connect(mapState)(memo(List))
    `)
    expect(items.map((i) => [i.name, i.exportNames])).toEqual([
      ['List', ['default']],
      ['mapState', []],
    ])
  })

  it('names anonymous default exports after the file, or its folder for index files', () => {
    expect(one('export default () => <div />', 'src/user-card.tsx').name).toBe('UserCard')
    expect(one('export default function () { return <p /> }', 'src/Hero/index.tsx').name).toBe(
      'Hero',
    )
    expect(one('export default (n) => n * 2', 'src/double-it.ts').name).toBe('doubleIt')
  })

  it('applies export lists, including renames', () => {
    const items = extract(`
      function Inner() { return <i /> }
      const helper = () => 1
      export { Inner as Outer, helper }
    `)
    expect(items.map((i) => [i.name, i.exportNames])).toEqual([
      ['Inner', ['Outer']],
      ['helper', ['helper']],
    ])
  })
})

describe('hooks and utilities', () => {
  it('classifies use* functions as hooks with typed parameters and return type', () => {
    const item = one<FunctionItem>(`
      /** Debounces a value. Second sentence. */
      export function useDebounce<T>(value: T, delay = 300): T { useEffect(() => {}); return value }
    `)
    expect(item).toMatchObject({
      kind: 'hook',
      signature: 'useDebounce(value: T, delay?): T',
      returns: 'T',
      hooks: ['useEffect'],
      doc: 'Debounces a value.',
    })
  })

  it('reads arrow utilities with JSDoc on the variable statement', () => {
    const item = one<FunctionItem>(`
      /** Formats money. */
      export const formatCurrency = async (amount: number, ...rest: string[]): Promise<string> => ''
    `)
    expect(item).toMatchObject({
      kind: 'utility',
      async: true,
      doc: 'Formats money.',
      signature: 'formatCurrency(amount: number, ...rest: string[]): Promise<string>',
    })
  })

  it('treats capitalised functions without JSX as utilities', () => {
    expect(one('export function Money(n: number) { return n }').kind).toBe('utility')
  })

  it('treats capitalised functions that call hooks as components, even with no JSX', () => {
    const item = one(`
      export default function ScrollToTop() {
        const { pathname } = useLocation()
        useEffect(() => window.scrollTo(0, 0), [pathname])
        return null
      }`)
    expect(item).toMatchObject({ kind: 'component', signature: 'ScrollToTop()' })
  })

  it('skips overload signatures and non-function constants', () => {
    const items = extract(`
      export function parse(x: string): number
      export function parse(x: number): number
      export function parse(x: unknown) { return Number(x) }
      export const LIMIT = 10
    `)
    expect(items.map((i) => i.name)).toEqual(['parse'])
  })

  it('describes destructured parameters compactly', () => {
    const item = one<FunctionItem>('export function build({ a, b }, [c, ...d]) {}')
    expect(item.signature).toBe('build({ a, b }, [c, ...d])')
  })
})

describe('types', () => {
  const types = (code: string, file = 'src/types.ts') =>
    extract(code, file).filter((i): i is TypeItem => i.kind === 'type')

  it('reads interfaces with optional, method and index members, and what they extend', () => {
    const [user] = types(`
      /** A signed-in person. */
      export interface User extends Base, Timestamps {
        id: string
        email?: string | null
        roles: Array<'admin' | 'member'>
        greet(name: string): void
        [key: string]: unknown
      }`)
    expect(user).toMatchObject({
      name: 'User',
      declaration: 'interface',
      shape: 'object',
      extends: ['Base', 'Timestamps'],
      exportNames: ['User'],
      doc: 'A signed-in person.',
      signature: 'interface User { id, email?, roles, greet, [string] }',
      fields: [
        { name: 'id', type: 'string', optional: false },
        { name: 'email', type: 'null|string', optional: true },
        { name: 'roles', type: "Array<'admin'|'member'>", optional: false },
        { name: 'greet', type: '(string)=>void', optional: false },
        { name: '[string]', type: 'unknown', optional: false },
      ],
    })
  })

  it('reads object types, intersections, literal unions and enums', () => {
    const items = types(`
      export type Plan = { id: string; price: number }
      export type PaidPlan = Plan & { card: string }
      export type Status = "active" | 'paused' | 'cancelled'
      export enum Level { Low = 'low', High = 'high', Max = 3 }
      export type Id = string
      export type Maybe<T> = T | null
    `)
    expect(items.map((i) => [i.name, i.shape, i.fields.map((f) => f.name).join(' ')])).toEqual([
      ['Plan', 'object', 'id price'],
      ['PaidPlan', 'object', 'card'],
      ['Status', 'union', "'active' 'paused' 'cancelled'"],
      ['Level', 'union', "'low' 'high' 3"],
    ])
    expect(items[1]?.extends).toEqual(['Plan'])
    expect(items[2]?.signature).toBe("type Status = 'active' | 'paused' | 'cancelled'")
    expect(items[3]?.signature).toBe('enum Level { Low, High, Max }')
  })

  it('keeps types from declaration files, and nothing else', async () => {
    const { extractFacts } = await import('../src/extract/facts.js')
    const facts = extractFacts(
      'src/global.d.ts',
      'export interface Env { url: string; key: string; mode: string }\nexport declare function f(): void',
    )
    expect(facts.items.map((i) => i.name)).toEqual(['Env'])
  })

  it('records HTTP calls on components, hooks and utilities', () => {
    const [hook] = extract(
      `export function usePlan(id: string) {
        return useSWR(\`/api/plans/\${id}\`, fetcher)
      }`,
      'src/usePlan.ts',
    ) as FunctionItem[]
    expect(hook?.calls).toEqual([
      { method: 'GET', url: '/api/plans/:param', via: 'useSWR', line: 2 },
    ])
  })
})
