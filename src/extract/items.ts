import ts from 'typescript'
import { type Fingerprint, fingerprint, typeFingerprint } from '../match/fingerprint.js'
import { hasDefaultModifier, hasExportModifier } from '../parse/ast.js'
import { type EndpointCall, endpointCalls } from './endpoints.js'

export type ItemKind = 'component' | 'hook' | 'utility' | 'type'

export interface Span {
  start: number
  end: number
}

export interface PropInfo {
  name: string
  /** True when declared with `?` or given a default value. */
  optional?: boolean
  type?: string
}

export interface ParamInfo {
  name: string
  optional?: boolean
  rest?: boolean
  type?: string
}

/** A field of an object type, or a member of a union or enum. Lifted from repo-atlas (FieldSummary). */
export interface FieldInfo {
  /** Field name; for a union or enum member, its value as written: 'active', 404. */
  name: string
  /** Written type, normalised: no spaces, union members sorted. Empty for union members. */
  type: string
  optional: boolean
}

interface ItemBase {
  kind: ItemKind
  /** Declared name, or one derived from the file name for anonymous default exports. */
  name: string
  /** Names other modules can import it by; 'default' for the default export. Empty if private. */
  exportNames: string[]
  span: Span
  /** 1-based first and last line. */
  line: number
  endLine: number
  /** One-line, human-readable call signature. */
  signature: string
  /** First sentence of its JSDoc, if any. */
  doc?: string
  /** Normalised summary of the body, for finding rebuilds. */
  fp: Fingerprint
}

export interface ComponentItem extends ItemBase {
  kind: 'component'
  style: 'function' | 'arrow' | 'class'
  /** Higher-order wrappers it is declared inside, outermost first: memo, forwardRef. */
  wrappers: string[]
  props: PropInfo[]
  /** The declared props type as written, e.g. "ButtonProps". */
  propsType?: string
  /** Props types it extends that are not declared in the same file. */
  propsExtends: string[]
  /** True when it spreads remaining props (`...rest`). */
  restProps: boolean
  /** Hooks it calls, sorted. */
  hooks: string[]
  /** JSX element names it renders, sorted: intrinsic ('div') and components ('Card'). */
  elements: string[]
  /** HTTP calls it makes, in source order. */
  calls: EndpointCall[]
}

export interface FunctionItem extends ItemBase {
  kind: 'hook' | 'utility'
  params: ParamInfo[]
  returns?: string
  async: boolean
  /** Hooks it calls, sorted. Always empty for utilities that follow the rules of hooks. */
  hooks: string[]
  /** HTTP calls it makes, in source order. */
  calls: EndpointCall[]
}

export interface TypeItem extends ItemBase {
  kind: 'type'
  declaration: 'interface' | 'type' | 'enum'
  /** object: an interface or object type; union: a union of literals, or an enum. */
  shape: 'object' | 'union'
  /** In declaration order. */
  fields: FieldInfo[]
  /** Named types it extends or intersects with, as written. */
  extends: string[]
  /** Set when a component in the same file takes it as its props, whatever its name. */
  usedAsProps?: true
}

export type Item = ComponentItem | FunctionItem | TypeItem

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression

interface Context {
  source: ts.SourceFile
  file: string
  /** Top-level declared names in the file, for fingerprints' same-file references. */
  moduleNames: Set<string>
  localTypes: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>
}

/** Wrappers that make whatever they wrap a component. */
const WRAPPERS = new Set(['memo', 'forwardRef', 'React.memo', 'React.forwardRef'])
/**
 * Calls taking a function first that do not wrap a declaration: lazy imports,
 * hooks, timers and config helpers. Any other `x(fn)` (observer, withAuth,
 * debounce) is unwrapped to the function inside.
 */
const NOT_WRAPPERS = new Set([
  'lazy',
  'React.lazy',
  'dynamic',
  'loadable',
  'useCallback',
  'useMemo',
  'useEffect',
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
  'queueMicrotask',
  'defineConfig',
])
const CLASS_BASES = new Set([
  'Component',
  'PureComponent',
  'React.Component',
  'React.PureComponent',
])
const FC_TYPES = new Set([
  'FC',
  'React.FC',
  'FunctionComponent',
  'React.FunctionComponent',
  'VFC',
  'React.VFC',
])
const HOOK_NAME = /^use[A-Z0-9]/
const MAX_TYPE_TEXT = 48
const MAX_SIGNATURE = 200
const MAX_SHOWN_PROPS = 8

/**
 * Top-level components, hooks and utilities declared in one file. A pure
 * function of the syntax tree: no type checker, no other files.
 *
 * Component detection grew out of repo-atlas (analyzers/react-components.ts,
 * findComponents); this adds memo and forwardRef wrappers, class components,
 * props, hooks called and elements rendered.
 */
export function extractItems(source: ts.SourceFile, file: string): Item[] {
  const ctx: Context = {
    source,
    file,
    localTypes: collectLocalTypes(source),
    moduleNames: topLevelNames(source),
  }
  const found: { item: Item; localName?: string }[] = []
  const localExports = new Map<string, Set<string>>()
  const wrappedDefaults = new Set<string>()
  const addLocalExport = (local: string, exported: string) => {
    let set = localExports.get(local)
    if (set === undefined) {
      set = new Set()
      localExports.set(local, set)
    }
    set.add(exported)
  }

  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.body === undefined) continue // overload signature
      const local = statement.name?.text
      const name = local ?? defaultNameFor(file, containsJsx(statement))
      const exportNames = hasExportModifier(statement)
        ? [hasDefaultModifier(statement) ? 'default' : name]
        : []
      found.push({
        item: fromFunction(ctx, {
          name,
          fn: statement,
          wrappers: [],
          typeHints: [],
          spanNode: statement,
          docNode: statement,
          exportNames,
        }),
        ...(local !== undefined ? { localName: local } : {}),
      })
    } else if (ts.isVariableStatement(statement)) {
      const exported = hasExportModifier(statement)
      const { declarations } = statement.declarationList
      for (const declaration of declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue
        const unwrapped = unwrapFunction(declaration.initializer, source)
        if (unwrapped === undefined) continue
        const name = declaration.name.text
        found.push({
          item: fromFunction(ctx, {
            name,
            fn: unwrapped.fn,
            wrappers: unwrapped.wrappers,
            typeHints: [unwrapped.propsTypeArg, fcPropsType(declaration.type, source)],
            spanNode: declarations.length === 1 ? statement : declaration,
            docNode: declaration,
            exportNames: exported ? [name] : [],
          }),
          localName: name,
        })
      }
    } else if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      const item = fromType(ctx, statement)
      if (item !== undefined) found.push({ item, localName: statement.name.text })
    } else if (ts.isClassDeclaration(statement)) {
      const item = fromClass(ctx, statement)
      if (item !== undefined)
        found.push({ item, ...(statement.name ? { localName: statement.name.text } : {}) })
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const unwrapped = unwrapFunction(statement.expression, source)
      if (unwrapped !== undefined) {
        const name = unwrapped.fn.name?.text ?? defaultNameFor(file, containsJsx(unwrapped.fn))
        found.push({
          item: fromFunction(ctx, {
            name,
            fn: unwrapped.fn,
            wrappers: unwrapped.wrappers,
            typeHints: [unwrapped.propsTypeArg],
            spanNode: statement,
            docNode: statement,
            exportNames: ['default'],
          }),
        })
      } else {
        const expression = skipOuter(statement.expression)
        if (ts.isIdentifier(expression)) addLocalExport(expression.text, 'default')
        // memo(Foo) | connect(mapState)(Foo) | withRouter(memo(Foo)): only a component
        // passed through the wrappers takes the default; config arguments do not.
        else for (const target of wrappedIdentifiers(expression)) wrappedDefaults.add(target)
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier === undefined &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        addLocalExport(element.propertyName?.text ?? element.name.text, element.name.text)
      }
    }
  }

  // A type a component in this file takes as its props is a props type, named so or not.
  const propsTypes = new Set<string>()
  for (const { item } of found) {
    if (item.kind === 'component' && item.propsType !== undefined) {
      // `ButtonProps`, `PropsWithChildren<P>`, `A & B`; not names inside an inline `{ … }`.
      let text = item.propsType
      while (/\{[^{}]*\}/.test(text)) text = text.replace(/\{[^{}]*\}/g, '')
      for (const name of text.match(/[A-Za-z_$][\w$]*/g) ?? []) propsTypes.add(name)
    }
  }
  return found.map(({ item: raw, localName }) => {
    const item: Item =
      raw.kind === 'type' && propsTypes.has(raw.name) ? { ...raw, usedAsProps: true } : raw
    if (localName === undefined) return item
    const extra = new Set(localExports.get(localName))
    if (item.kind === 'component' && wrappedDefaults.has(localName)) extra.add('default')
    if (extra.size === 0) return item
    return { ...item, exportNames: [...new Set([...item.exportNames, ...extra])].sort() }
  })
}

interface FunctionInput {
  name: string
  fn: FunctionNode
  wrappers: string[]
  typeHints: (ts.TypeNode | undefined)[]
  spanNode: ts.Node
  docNode: ts.Node
  exportNames: string[]
}

function fromFunction(ctx: Context, input: FunctionInput): Item {
  const { source } = ctx
  const { name, fn, wrappers } = input
  const base = baseFields(ctx, input.name, input.spanNode, input.docNode, input.exportNames)
  const { hooks, elements } = bodyFacts(fn, source)

  const isHook = HOOK_NAME.test(name)
  // A capitalised function that calls hooks must be a component (the rules of hooks
  // allow no other caller), even when it renders nothing, like a ScrollToTop.
  const isComponent =
    !isHook &&
    /^[A-Z]/.test(name) &&
    (containsJsx(fn) ||
      wrappers.some((w) => WRAPPERS.has(w) || WRAPPERS.has(`React.${w}`)) ||
      hooks.length > 0)

  const fp = fingerprint(fn, source, name, isComponent, withoutSelf(ctx.moduleNames, name))

  if (isComponent) {
    const props = componentProps(ctx, fn, input.typeHints)
    return {
      kind: 'component',
      ...base,
      fp,
      signature: componentSignature(name, props.props, props.rest, fn.parameters.length > 0),
      style: ts.isArrowFunction(fn) ? 'arrow' : 'function',
      wrappers,
      props: props.props,
      ...(props.propsType !== undefined ? { propsType: props.propsType } : {}),
      propsExtends: props.extends,
      restProps: props.rest,
      hooks,
      elements,
      calls: endpointCalls(fn, source),
    }
  }

  const params = fn.parameters.map((p) => paramInfo(p, source))
  const returns = fn.type === undefined ? undefined : typeText(fn.type, source)
  return {
    kind: isHook ? 'hook' : 'utility',
    ...base,
    fp,
    signature: functionSignature(name, params, returns),
    params,
    ...(returns !== undefined ? { returns } : {}),
    async: ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false,
    hooks,
    calls: endpointCalls(fn, source),
  }
}

function fromClass(ctx: Context, node: ts.ClassDeclaration): ComponentItem | undefined {
  const { source, file } = ctx
  const heritage = node.heritageClauses
    ?.filter((c) => c.token === ts.SyntaxKind.ExtendsKeyword)
    .flatMap((c) => c.types)[0]
  if (heritage === undefined || !CLASS_BASES.has(heritage.expression.getText(source)))
    return undefined

  const name = node.name?.text ?? defaultNameFor(file, true)
  const exportNames = hasExportModifier(node) ? [hasDefaultModifier(node) ? 'default' : name] : []
  const props = new Map<string, PropInfo>()
  const types = { extends: [] as string[] }
  const propsTypeNode = heritage.typeArguments?.[0]
  if (propsTypeNode !== undefined) collectTypeMembers(ctx, propsTypeNode, props, types.extends, 0)
  let rest = false
  const isThisProps = (e: ts.Expression) =>
    ts.isPropertyAccessExpression(e) &&
    e.expression.kind === ts.SyntaxKind.ThisKeyword &&
    e.name.text === 'props'
  rest = collectPropUsage(node, isThisProps, props) || rest

  const { elements } = bodyFacts(node, source)
  const list = [...props.values()]
  return {
    kind: 'component',
    ...baseFields(ctx, name, node, node, exportNames),
    signature: componentSignature(name, list, rest, true),
    style: 'class',
    fp: fingerprint(node, source, name, true, withoutSelf(ctx.moduleNames, name)),
    wrappers: [],
    props: list,
    ...(propsTypeNode !== undefined ? { propsType: typeText(propsTypeNode, source) } : {}),
    propsExtends: types.extends,
    restProps: rest,
    hooks: [],
    elements,
    calls: endpointCalls(node, source),
  }
}

// ─── Types ────────────────────────────────────────────────────────────────

const MAX_TYPE_FIELD = 160
const MAX_SHOWN_MEMBERS = 6

/**
 * An interface, an object type (alone or intersected with named types), a
 * union of literals, or an enum. Other aliases (`type Id = string`, mapped
 * and conditional types) describe no shape of their own and are skipped.
 */
function fromType(
  ctx: Context,
  node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.EnumDeclaration,
): TypeItem | undefined {
  const { source } = ctx
  const name = node.name.text
  let declaration: TypeItem['declaration']
  let shape: TypeItem['shape'] = 'object'
  let fields: FieldInfo[] = []
  const extendsNames: string[] = []

  if (ts.isInterfaceDeclaration(node)) {
    declaration = 'interface'
    fields = typeFields(node.members, source)
    for (const clause of node.heritageClauses ?? []) {
      for (const t of clause.types) extendsNames.push(t.getText(source))
    }
  } else if (ts.isEnumDeclaration(node)) {
    declaration = 'enum'
    shape = 'union'
    fields = node.members.map((m) => ({
      name:
        m.initializer !== undefined &&
        (ts.isStringLiteral(m.initializer) || ts.isNumericLiteral(m.initializer))
          ? literalText(m.initializer)
          : propertyNameText(m.name, source),
      type: '',
      optional: false,
    }))
  } else {
    declaration = 'type'
    let t = node.type
    while (ts.isParenthesizedTypeNode(t)) t = t.type
    if (ts.isTypeLiteralNode(t)) {
      fields = typeFields(t.members, source)
    } else if (ts.isIntersectionTypeNode(t)) {
      for (const part of t.types) {
        if (ts.isTypeLiteralNode(part)) fields.push(...typeFields(part.members, source))
        else extendsNames.push(part.getText(source))
      }
    } else if (ts.isUnionTypeNode(t) && t.types.every(isLiteralType)) {
      shape = 'union'
      fields = t.types.map((member) => ({
        name: literalText((member as ts.LiteralTypeNode).literal),
        type: '',
        optional: false,
      }))
    }
  }
  if (fields.length === 0) return undefined

  const exportNames = hasExportModifier(node) ? [hasDefaultModifier(node) ? 'default' : name] : []
  return {
    kind: 'type',
    ...baseFields(ctx, name, node, node, exportNames),
    signature: typeSignature(node, name, declaration, shape, fields, source),
    fp: typeFingerprint(shape, fields),
    declaration,
    shape,
    fields,
    extends: extendsNames,
  }
}

function typeFields(members: ts.NodeArray<ts.TypeElement>, source: ts.SourceFile): FieldInfo[] {
  const fields: FieldInfo[] = []
  for (const member of members) {
    if (ts.isPropertySignature(member)) {
      fields.push({
        name: propertyNameText(member.name, source),
        type: member.type !== undefined ? normType(member.type, source) : 'any',
        optional: member.questionToken !== undefined,
      })
    } else if (ts.isMethodSignature(member)) {
      const params = member.parameters
        .map((p) => (p.type !== undefined ? normType(p.type, source) : 'any'))
        .join(',')
      const returns = member.type !== undefined ? normType(member.type, source) : 'void'
      fields.push({
        name: propertyNameText(member.name, source),
        type: `(${params})=>${returns}`,
        optional: member.questionToken !== undefined,
      })
    } else if (ts.isIndexSignatureDeclaration(member)) {
      const key = member.parameters[0]?.type
      fields.push({
        name: `[${key !== undefined ? normType(key, source) : 'string'}]`,
        type: normType(member.type, source),
        optional: false,
      })
    }
  }
  return fields
}

function isLiteralType(node: ts.TypeNode): boolean {
  return (
    ts.isLiteralTypeNode(node) &&
    (ts.isStringLiteral(node.literal) ||
      ts.isNumericLiteral(node.literal) ||
      ts.isNoSubstitutionTemplateLiteral(node.literal))
  )
}

function literalText(node: ts.Node): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return `'${node.text}'`
  if (ts.isNumericLiteral(node)) return node.text
  if (ts.isPrefixUnaryExpression(node)) return node.getText()
  return node.getText()
}

/** Written type without formatting: no spaces around punctuation, union members sorted, single quotes. */
function normType(node: ts.TypeNode, source: ts.SourceFile): string {
  let t = node
  while (ts.isParenthesizedTypeNode(t)) t = t.type
  const text = ts.isUnionTypeNode(t)
    ? t.types
        .map((m) => normType(m, source))
        .sort()
        .join('|')
    : t
        .getText(source)
        .replace(/\s+/g, ' ')
        .replace(/\s*([<>(){}[\],:;|&=?])\s*/g, '$1')
        .replace(/;}/g, '}')
        .replace(/"/g, "'")
        .trim()
  return text.length <= MAX_TYPE_FIELD ? text : text.slice(0, MAX_TYPE_FIELD)
}

function typeSignature(
  node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.EnumDeclaration,
  name: string,
  declaration: TypeItem['declaration'],
  shape: TypeItem['shape'],
  fields: FieldInfo[],
  source: ts.SourceFile,
): string {
  if (ts.isEnumDeclaration(node)) {
    const names = node.members.map((m) => propertyNameText(m.name, source))
    const shown = names.slice(0, MAX_SHOWN_MEMBERS).join(', ')
    return truncate(
      `enum ${name} { ${shown}${names.length > MAX_SHOWN_MEMBERS ? ', …' : ''} }`,
      MAX_SIGNATURE,
    )
  }
  if (shape === 'union') {
    const shown = fields.slice(0, MAX_SHOWN_MEMBERS).map((f) => f.name)
    if (fields.length > MAX_SHOWN_MEMBERS) shown.push('…')
    return truncate(`type ${name} = ${shown.join(' | ')}`, MAX_SIGNATURE)
  }
  const shown = fields.slice(0, MAX_SHOWN_PROPS).map((f) => `${f.name}${f.optional ? '?' : ''}`)
  if (fields.length > MAX_SHOWN_PROPS) shown.push('…')
  const keyword = declaration === 'interface' ? 'interface' : 'type'
  return truncate(`${keyword} ${name} { ${shown.join(', ')} }`, MAX_SIGNATURE)
}

function baseFields(
  ctx: Context,
  name: string,
  spanNode: ts.Node,
  docNode: ts.Node,
  exportNames: string[],
): Omit<ItemBase, 'kind' | 'signature' | 'fp'> {
  const { source } = ctx
  const start = spanNode.getStart(source)
  const end = spanNode.getEnd()
  const doc = docOf(docNode) ?? (docNode === spanNode ? undefined : docOf(spanNode))
  return {
    name,
    exportNames: [...exportNames].sort(),
    span: { start, end },
    line: source.getLineAndCharacterOfPosition(start).line + 1,
    endLine: source.getLineAndCharacterOfPosition(end).line + 1,
    ...(doc !== undefined ? { doc } : {}),
  }
}

// ─── Functions and wrappers ───────────────────────────────────────────────

interface Unwrapped {
  fn: ts.ArrowFunction | ts.FunctionExpression
  wrappers: string[]
  /** Props type argument from forwardRef<Ref, Props>. */
  propsTypeArg?: ts.TypeNode
}

function skipOuter(expr: ts.Expression): ts.Expression {
  let e = expr
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    e = e.expression
  }
  return e
}

function unwrapFunction(expr: ts.Expression, source: ts.SourceFile): Unwrapped | undefined {
  const e = skipOuter(expr)
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { fn: e, wrappers: [] }
  if (!ts.isCallExpression(e)) return undefined
  const callee = e.expression.getText(source)
  const [first] = e.arguments
  const isNamed = ts.isIdentifier(e.expression) || ts.isPropertyAccessExpression(e.expression)
  if (!isNamed || NOT_WRAPPERS.has(callee) || first === undefined) return undefined
  const inner = unwrapFunction(first, source)
  if (inner === undefined) return undefined
  const wrapper = callee.replace(/^React\./, '')
  const typeArg = wrapper === 'forwardRef' ? e.typeArguments?.[1] : undefined
  const propsTypeArg = inner.propsTypeArg ?? typeArg
  return {
    fn: inner.fn,
    wrappers: [wrapper, ...inner.wrappers],
    ...(propsTypeArg !== undefined ? { propsTypeArg } : {}),
  }
}

/**
 * Identifiers passed as arguments of the outermost call, following nested
 * wrapper calls: connect(mapState)(Foo) -> [Foo]; withRouter(memo(Foo)) -> [Foo].
 * Arguments of the callee itself (mapState above) are configuration, not the
 * wrapped component, so they are skipped.
 */
function wrappedIdentifiers(expr: ts.Expression): string[] {
  const e = skipOuter(expr)
  if (ts.isIdentifier(e)) return [e.text]
  if (!ts.isCallExpression(e)) return []
  return e.arguments.flatMap((a) => wrappedIdentifiers(a))
}

/** Props type from `const X: React.FC<Props> = ...`. */
function fcPropsType(
  type: ts.TypeNode | undefined,
  source: ts.SourceFile,
): ts.TypeNode | undefined {
  if (type === undefined || !ts.isTypeReferenceNode(type)) return undefined
  return FC_TYPES.has(type.typeName.getText(source)) ? type.typeArguments?.[0] : undefined
}

// ─── Props ────────────────────────────────────────────────────────────────

function componentProps(
  ctx: Context,
  fn: FunctionNode,
  typeHints: (ts.TypeNode | undefined)[],
): { props: PropInfo[]; propsType?: string; extends: string[]; rest: boolean } {
  const props = new Map<string, PropInfo>()
  const extendsList: string[] = []
  const first = fn.parameters[0]
  if (first === undefined) return { props: [], extends: [], rest: false }

  const typeNode = first.type ?? typeHints.find((t) => t !== undefined)
  if (typeNode !== undefined) collectTypeMembers(ctx, typeNode, props, extendsList, 0)

  let rest = false
  if (ts.isObjectBindingPattern(first.name)) {
    rest = addBindingNames(first.name, props, ctx.source)
  } else if (ts.isIdentifier(first.name) && fn.body !== undefined) {
    const param = first.name.text
    rest = collectPropUsage(fn.body, (e) => ts.isIdentifier(e) && e.text === param, props)
  }

  return {
    props: [...props.values()],
    ...(typeNode !== undefined ? { propsType: typeText(typeNode, ctx.source) } : {}),
    extends: [...new Set(extendsList)],
    rest,
  }
}

/** Adds destructured names; returns true if there is a ...rest element. */
function addBindingNames(
  pattern: ts.ObjectBindingPattern,
  props: Map<string, PropInfo>,
  source: ts.SourceFile,
): boolean {
  let rest = false
  for (const element of pattern.elements) {
    if (element.dotDotDotToken !== undefined) {
      rest = true
      continue
    }
    const key = element.propertyName ?? element.name
    const name = propertyNameText(key, source)
    const existing = props.get(name)
    if (existing === undefined) {
      props.set(name, { name, ...(element.initializer !== undefined ? { optional: true } : {}) })
    } else if (element.initializer !== undefined) {
      existing.optional = true
    }
  }
  return rest
}

/** `props.x` reads and `const { x } = props` destructuring; returns true on `...rest`. */
function collectPropUsage(
  root: ts.Node,
  isPropsRef: (e: ts.Expression) => boolean,
  props: Map<string, PropInfo>,
): boolean {
  let rest = false
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && isPropsRef(node.expression)) {
      const name = node.name.text
      if (!props.has(name)) props.set(name, { name })
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isPropsRef(node.initializer) &&
      ts.isObjectBindingPattern(node.name)
    ) {
      rest = addBindingNames(node.name, props, node.getSourceFile()) || rest
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return rest
}

function collectTypeMembers(
  ctx: Context,
  node: ts.TypeNode,
  props: Map<string, PropInfo>,
  extendsList: string[],
  depth: number,
): void {
  if (depth > 4) return
  const { source } = ctx
  if (ts.isTypeLiteralNode(node)) {
    addMembers(node.members, props, source)
  } else if (ts.isIntersectionTypeNode(node)) {
    for (const t of node.types) collectTypeMembers(ctx, t, props, extendsList, depth + 1)
  } else if (ts.isParenthesizedTypeNode(node)) {
    collectTypeMembers(ctx, node.type, props, extendsList, depth + 1)
  } else if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText(source)
    const [firstArg] = node.typeArguments ?? []
    if (name.replace(/^React\./, '') === 'PropsWithChildren' && firstArg !== undefined) {
      collectTypeMembers(ctx, firstArg, props, extendsList, depth + 1)
      if (!props.has('children')) props.set('children', { name: 'children', optional: true })
      return
    }
    const declaration = ctx.localTypes.get(name)
    if (declaration === undefined) {
      extendsList.push(typeText(node, source))
    } else if (ts.isInterfaceDeclaration(declaration)) {
      for (const heritage of declaration.heritageClauses?.flatMap((c) => c.types) ?? []) {
        const parent = ctx.localTypes.get(heritage.expression.getText(source))
        if (parent !== undefined && ts.isInterfaceDeclaration(parent)) {
          addMembers(parent.members, props, source)
        } else if (parent !== undefined) {
          collectTypeMembers(ctx, parent.type, props, extendsList, depth + 1)
        } else {
          extendsList.push(typeText(heritage, source))
        }
      }
      addMembers(declaration.members, props, source)
    } else {
      collectTypeMembers(ctx, declaration.type, props, extendsList, depth + 1)
    }
  }
}

function addMembers(
  members: ts.NodeArray<ts.TypeElement>,
  props: Map<string, PropInfo>,
  source: ts.SourceFile,
): void {
  for (const member of members) {
    if (!(ts.isPropertySignature(member) || ts.isMethodSignature(member))) continue
    const name = propertyNameText(member.name, source)
    const type = ts.isMethodSignature(member)
      ? 'function'
      : member.type !== undefined
        ? typeText(member.type, source)
        : undefined
    props.set(name, {
      name,
      ...(member.questionToken !== undefined ? { optional: true } : {}),
      ...(type !== undefined ? { type } : {}),
    })
  }
}

/** Functions, classes and variables declared at the top of the file (value names only). */
function topLevelNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  for (const statement of source.statements) {
    if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      names.add(statement.name.text)
    } else if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.add(d.name.text)
      }
    }
  }
  return names
}

function withoutSelf(names: ReadonlySet<string>, self: string): Set<string> {
  const out = new Set(names)
  out.delete(self)
  return out
}

function collectLocalTypes(
  source: ts.SourceFile,
): Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration> {
  const types = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>()
  for (const statement of source.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      types.set(statement.name.text, statement)
    }
  }
  return types
}

// ─── Body facts ───────────────────────────────────────────────────────────

function bodyFacts(root: ts.Node, source: ts.SourceFile): { hooks: string[]; elements: string[] } {
  const hooks = new Set<string>()
  const elements = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (ts.isIdentifier(callee) && HOOK_NAME.test(callee.text)) hooks.add(callee.text)
      else if (
        ts.isPropertyAccessExpression(callee) &&
        HOOK_NAME.test(callee.name.text) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'React'
      ) {
        hooks.add(callee.name.text)
      }
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      elements.add(node.tagName.getText(source))
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return { hooks: [...hooks].sort(), elements: [...elements].sort() }
}

/** Lifted from repo-atlas (analyzers/react-components.ts). */
export function containsJsx(node: ts.Node): boolean {
  let found = false
  const recur = (n: ts.Node): void => {
    if (found) return
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true
      return
    }
    ts.forEachChild(n, recur)
  }
  recur(node)
  return found
}

// ─── Text helpers ─────────────────────────────────────────────────────────

function paramInfo(param: ts.ParameterDeclaration, source: ts.SourceFile): ParamInfo {
  const name = ts.isIdentifier(param.name) ? param.name.text : bindingText(param.name, source)
  const optional = param.questionToken !== undefined || param.initializer !== undefined
  return {
    name,
    ...(optional ? { optional: true } : {}),
    ...(param.dotDotDotToken !== undefined ? { rest: true } : {}),
    ...(param.type !== undefined ? { type: typeText(param.type, source) } : {}),
  }
}

function bindingText(pattern: ts.BindingName, source: ts.SourceFile): string {
  if (ts.isIdentifier(pattern)) return pattern.text
  const elements: readonly ts.Node[] = pattern.elements
  const names = elements
    .filter((e): e is ts.BindingElement => ts.isBindingElement(e))
    .map((e) => (e.dotDotDotToken !== undefined ? '...' : '') + bindingText(e.name, source))
  return ts.isObjectBindingPattern(pattern) ? `{ ${names.join(', ')} }` : `[${names.join(', ')}]`
}

function propertyNameText(name: ts.PropertyName | ts.BindingName, source: ts.SourceFile): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    return name.text
  return name.getText(source)
}

function typeText(node: ts.Node, source: ts.SourceFile): string {
  return truncate(node.getText(source).replace(/\s+/g, ' ').trim(), MAX_TYPE_TEXT)
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function componentSignature(
  name: string,
  props: PropInfo[],
  rest: boolean,
  hasParams: boolean,
): string {
  if (!hasParams) return `${name}()`
  if (props.length === 0 && !rest) return `${name}(props)`
  const shown = props.slice(0, MAX_SHOWN_PROPS).map((p) => `${p.name}${p.optional ? '?' : ''}`)
  if (props.length > MAX_SHOWN_PROPS) shown.push('…')
  if (rest) shown.push('...rest')
  return truncate(`${name}({ ${shown.join(', ')} })`, MAX_SIGNATURE)
}

function functionSignature(name: string, params: ParamInfo[], returns: string | undefined): string {
  const list = params.map(
    (p) =>
      `${p.rest ? '...' : ''}${p.name}${p.optional && !p.rest ? '?' : ''}${p.type !== undefined ? `: ${p.type}` : ''}`,
  )
  return truncate(
    `${name}(${list.join(', ')})${returns !== undefined ? `: ${returns}` : ''}`,
    MAX_SIGNATURE,
  )
}

function docOf(node: ts.Node): string | undefined {
  for (const entry of ts.getJSDocCommentsAndTags(node)) {
    if (!ts.isJSDoc(entry) || entry.comment === undefined) continue
    const text = ts.getTextOfJSDocComment(entry.comment)?.replace(/\s+/g, ' ').trim()
    if (text === undefined || text === '') continue
    const sentence = text.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? text
    return truncate(sentence, 140)
  }
  return undefined
}

/** 'src/user-card.tsx' -> 'UserCard'; 'src/format/index.ts' -> 'format'. */
function defaultNameFor(file: string, pascal: boolean): string {
  const parts = file.split('/')
  let base = (parts.pop() ?? file).replace(/\.[^.]+$/, '').replace(/\.(d|stories|test|spec)$/, '')
  if (base === 'index') base = parts.pop() ?? base
  const words = base.split(/[^A-Za-z0-9]+/).filter((w) => w !== '')
  const joined = words
    .map((w, i) => (i === 0 && !pascal ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join('')
  return joined === '' ? 'default' : joined
}
