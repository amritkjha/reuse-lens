import ts from 'typescript'

/** Lifted from repo-atlas (model/attributes.ts), without the router-only 'ALL'. */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS'

/** One HTTP call written in the code: `fetch('/api/plans')`, `api.post(`/users/${id}`)`. */
export interface EndpointCall {
  method: HttpMethod
  /** Normalised URL pattern: '/api/plans/:param', or '//api.example.com/v1/users' with a literal host. */
  url: string
  /** The callee as written, shortened: 'fetch', 'axios.get', 'api.post', 'useSWR'. */
  via: string
  /**
   * Where the URL is resolved against, when the code says: 'instance:api' for
   * a configured client (`api.get('/x')`), 'var:API_URL' for a base-URL
   * expression (`fetch(`${API_URL}/x`)`). Left out for plain paths. Two
   * different bases are two backends, however alike the paths.
   */
  base?: string
  line: number
}

/** Libraries called directly: their method calls carry no configured base URL. */
const LIBRARIES = new Set(['axios', 'ky', 'got', 'ofetch', 'superagent'])

/**
 * Receivers named like an HTTP client. `x.get(KEY)` is also how search
 * params, maps, headers and form data are read, so a bare constant counts as
 * a URL only when the receiver looks like a client (or is a fetch function).
 */
const CLIENT_NAME = /api|http|client|axios|request|fetch|service|ky$/i

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options'])

/** Callees that take a URL first and send a request (GET unless an options object says otherwise). */
const FETCHERS = new Set([
  'fetch',
  '$fetch',
  'ofetch',
  'ky',
  'axios',
  'request',
  'useSWR',
  'useSWRImmutable',
  'useSWRInfinite',
])
/** fetcher, fetchJson, useFetch, useFetcher: common names for thin fetch wrappers. */
const FETCHER_NAME = /^(use)?fetch(er|json)?$/i

const PARAM = '\uE000'
const MAX_CALLS = 50

/**
 * HTTP calls made anywhere inside `root`, in source order. Calls whose URL is
 * entirely a variable (`fetch(url)`) are left out: there is no endpoint to
 * compare, and they are usually the generic wrapper itself.
 */
export function endpointCalls(root: ts.Node, source: ts.SourceFile): EndpointCall[] {
  const calls: EndpointCall[] = []
  const locals = declaredNames(root)
  const consts = localConsts(root)
  const visit = (node: ts.Node): void => {
    if (calls.length >= MAX_CALLS) return
    if (ts.isCallExpression(node)) {
      const call = readCall(node, source, locals, consts)
      if (call !== undefined) calls.push(call)
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return calls
}

/** Names declared inside `root`: a local `const URL = …` is not a shared constant. */
function declaredNames(root: ts.Node): Set<string> {
  const names = new Set<string>()
  const add = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text)
    else for (const element of name.elements) if (ts.isBindingElement(element)) add(element.name)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) add(node.name)
    ts.forEachChild(node, visit)
  }
  visit(root)
  return names
}

/** `const url = …` inside `root`, by name: a URL is often built one line above the call. */
function localConsts(root: ts.Node): Map<string, ts.Expression> {
  const consts = new Map<string, ts.Expression>()
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Const) !== 0) {
      for (const d of node.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer !== undefined)
          consts.set(d.name.text, d.initializer)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return consts
}

function readCall(
  node: ts.CallExpression,
  source: ts.SourceFile,
  locals: ReadonlySet<string>,
  consts: ReadonlyMap<string, ts.Expression> = new Map(),
): EndpointCall | undefined {
  const callee = node.expression
  const [first, second] = node.arguments
  let method: HttpMethod | undefined
  let urlNode: ts.Expression | undefined
  let via: string
  let instance: string | undefined
  let constantUrl = true

  if (ts.isIdentifier(callee)) {
    if (!FETCHERS.has(callee.text) && !FETCHER_NAME.test(callee.text)) return undefined
    via = callee.text
    if (first !== undefined && ts.isObjectLiteralExpression(first)) {
      // axios({ url, method })
      urlNode = property(first, 'url')
      method = methodFrom(property(first, 'method')) ?? 'GET'
    } else {
      urlNode = first
      method =
        (second !== undefined && ts.isObjectLiteralExpression(second)
          ? methodFrom(property(second, 'method'))
          : undefined) ?? 'GET'
    }
  } else if (ts.isPropertyAccessExpression(callee)) {
    const name = callee.name.text
    const receiver = receiverName(callee.expression, source)
    via = `${receiver}.${name}`
    if (!LIBRARIES.has(receiver.toLowerCase())) instance = receiver
    constantUrl = LIBRARIES.has(receiver.toLowerCase()) || CLIENT_NAME.test(receiver)
    if (METHODS.has(name)) {
      method = name.toUpperCase() as HttpMethod
      urlNode = first
    } else if (name === 'request' && first !== undefined && ts.isObjectLiteralExpression(first)) {
      urlNode = property(first, 'url')
      method = methodFrom(property(first, 'method')) ?? 'GET'
    } else {
      return undefined
    }
  } else {
    return undefined
  }

  if (urlNode === undefined) return undefined
  const resolved = resolveUrl(urlNode, source, locals, consts, constantUrl)
  if (resolved === undefined) return undefined
  const base = instance !== undefined ? `instance:${instance}` : resolved.base
  return {
    method,
    url: resolved.url,
    via,
    ...(base !== undefined ? { base } : {}),
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
  }
}

function property(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propName(p.name) === name) return p.initializer
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name
  }
  return undefined
}

function propName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined
}

function methodFrom(node: ts.Expression | undefined): HttpMethod | undefined {
  if (
    node === undefined ||
    !(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
  ) {
    return undefined
  }
  const upper = node.text.toUpperCase()
  return METHODS.has(node.text.toLowerCase()) ? (upper as HttpMethod) : undefined
}

function receiverName(expr: ts.Expression, source: ts.SourceFile): string {
  if (ts.isIdentifier(expr)) return expr.text
  if (expr.kind === ts.SyntaxKind.ThisKeyword) return 'this'
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text
  if (ts.isCallExpression(expr)) return `${receiverName(expr.expression, source)}()`
  return '…'
}

/** Flattens string pieces: literal text, with PARAM wherever an expression goes. */
type Part = { text: string } | { expr: ts.Expression }

/** How many local consts deep a URL is followed: `const base = …; const url = base + …`. */
const MAX_CONST_DEPTH = 2

/**
 * A URL expression as literal text and embedded expressions, in order. A
 * local const is replaced by its initializer, so `const url = `${A}/x`;
 * fetch(url)` reads as `fetch(`${A}/x`)`.
 */
function parts(expr: ts.Expression, consts: ReadonlyMap<string, ts.Expression>, depth = 0): Part[] {
  let e = expr
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [{ text: e.text }]
  if (ts.isTemplateExpression(e)) {
    const out: Part[] = [{ text: e.head.text }]
    for (const span of e.templateSpans) {
      out.push(...parts(span.expression, consts, depth), { text: span.literal.text })
    }
    return out
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [...parts(e.left, consts, depth), ...parts(e.right, consts, depth)]
  }
  if (ts.isIdentifier(e) && depth < MAX_CONST_DEPTH) {
    const initializer = consts.get(e.text)
    if (initializer !== undefined) return parts(initializer, consts, depth + 1)
  }
  return [{ expr: e }]
}

/** A constant naming where URLs start, not an endpoint: BASE_PATH, API_URL, HOST… */
const BASE_CONSTANT =
  /^(BASE|BASE_PATH|BASE_URL|API|API_URL|API_BASE|API_BASE_URL|API_ROOT|HOST|ORIGIN|DOMAIN|ROOT|ROOT_URL|PREFIX|SERVER|SERVER_URL|BACKEND_URL|APP_URL)$|_BASE(_URL|_PATH)?$/

/** OPERATION.GET_ALL_CLIENT, USERS_URL, API_ROUTES.users: a named URL constant. */
const URL_CONSTANT = /^[A-Z][A-Z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/

/**
 * The URL a call targets, normalised, and the base it names. A URL with a
 * literal path becomes a path pattern. A URL built from a named constant
 * (`${SERVER_URL}${OPERATION.GET_ALL_CLIENT}`) becomes '/@OPERATION.GET_ALL_CLIENT':
 * the same constant is the same endpoint, wherever it is used.
 */
export function resolveUrl(
  expr: ts.Expression,
  source: ts.SourceFile,
  locals: ReadonlySet<string> = new Set(),
  consts: ReadonlyMap<string, ts.Expression> = new Map(),
  /** Whether a URL that is only a named constant counts; see CLIENT_NAME. */
  constantUrl = true,
): { url: string; base?: string } | undefined {
  const isConstant = (name: string) =>
    URL_CONSTANT.test(name) &&
    !locals.has(name.split('.')[0]!) &&
    !BASE_CONSTANT.test(name.split('.').pop()!)
  const ps = parts(expr, consts)
  if (!ps.some((p) => 'text' in p && p.text !== '') && ps.length === 1) {
    // A lone expression: only a named constant identifies an endpoint.
    const only = ps[0] as { expr: ts.Expression }
    const name = only.expr.getText(source).replace(/\s+/g, '')
    return constantUrl && isConstant(name) ? { url: `/@${name}` } : undefined
  }
  const text = (p: Part) => ('text' in p ? p.text : PARAM)
  const plain = normaliseUrl(ps.map(text).join(''))
  if (plain !== undefined) {
    const first = ps.find((p) => !('text' in p && p.text === ''))
    const variable =
      first !== undefined && 'expr' in first
        ? first.expr.getText(source).replace(/\s+/g, '')
        : undefined
    return { url: plain, ...(variable !== undefined ? { base: `var:${variable}` } : {}) }
  }
  let last = -1
  ps.forEach((p, i) => {
    if ('expr' in p && isConstant(p.expr.getText(source).replace(/\s+/g, ''))) last = i
  })
  if (last < 0) return undefined
  const name = (ps[last] as { expr: ts.Expression }).expr.getText(source).replace(/\s+/g, '')
  const url = normaliseUrl(
    `/@${name}${ps
      .slice(last + 1)
      .map(text)
      .join('')}`,
  )
  if (url === undefined) return undefined
  const before = ps
    .slice(0, last)
    .map((p) => ('text' in p ? p.text : p.expr.getText(source).replace(/\s+/g, '')))
    .join('')
  return { url, ...(before !== '' ? { base: `var:${before}` } : {}) }
}

const GENERIC_SEGMENT = /^(api|v\d+|rest|graphql)$/i

/** Fonts, images, styles, scripts and media: fetched as files, not called as endpoints. */
const STATIC_FILE =
  /\.(ttf|otf|woff2?|eot|png|jpe?g|gif|webp|avif|svg|ico|bmp|css|js|mjs|map|wasm|mp3|mp4|webm|wav|ogg|pdf|txt|csv|glb|gltf|lottie)$/i

/**
 * Normalises URL text (PARAM where an expression goes) to a comparable
 * pattern, or undefined when it does not look like a URL. Expressions become
 * ':param', a leading expression before the first '/' is a base URL and
 * dropped, query strings are dropped, a literal host is kept. Written
 * placeholders (':id', '{id}', '[id]') count as parameters too.
 */
export function normaliseUrl(raw: string): string | undefined {
  let text = raw
  const cut = text.search(/[?#]/)
  if (cut >= 0) text = text.slice(0, cut)

  let host = ''
  const origin = /^https?:\/\/([^/\uE000]+)/i.exec(text)
  if (origin !== null) {
    host = `//${origin[1]!.toLowerCase()}`
    text = text.slice(origin[0].length)
  } else {
    // A base URL from a variable: `${API_URL}/users`, BASE + '/users'.
    text = text.replace(/^\uE000+/, '')
    if (!text.startsWith('/')) return undefined
  }
  if (host === '' && !text.startsWith('/')) return undefined

  const segments = text
    .split('/')
    .filter((s) => s !== '')
    .map((s) => (s.includes(PARAM) || /^(:\w+|\{\w+\}|\[\.{0,3}\w+\])$/.test(s) ? ':param' : s))
  if (!segments.some((s) => s !== ':param')) return undefined
  if (STATIC_FILE.test(segments[segments.length - 1]!)) return undefined
  return `${host}/${segments.join('/')}`
}

/** Whether the pattern names something specific, beyond '/api' or '/v1'. */
export function isSpecific(url: string): boolean {
  const path = url.replace(/^\/\/[^/]+/, '')
  return path.split('/').some((s) => s !== '' && s !== ':param' && !GENERIC_SEGMENT.test(s))
}
