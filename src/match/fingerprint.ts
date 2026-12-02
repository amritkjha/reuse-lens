import { createHash } from 'node:crypto'
import ts from 'typescript'
import type { FieldInfo } from '../extract/items.js'
import { fnv1a, minhash, shingles } from './minhash.js'

/**
 * A comparable summary of one function or class body, stored with each item.
 * Built from a normalised token stream, so formatting, comments, type
 * annotations and local names do not affect it.
 */
export interface Fingerprint {
  /** Tokens in the normalised stream: a size measure, independent of formatting. */
  size: number
  /** Hash with local names made positional and literal values kept. */
  exact: string
  /** Hash with literal values abstracted as well. */
  loose: string
  /**
   * Hash with only visible text abstracted (JSX text and attributes such as
   * placeholder or alt); data literals like URLs, keys and SVG paths are kept.
   */
  copy: string
  /** MinHash signature of 4-token windows of the loose stream. */
  signature: number[]
  /** Number of distinct windows behind the signature; turns similarity into containment. */
  shingles: number
  /**
   * Names the code uses from outside itself, sorted: imports and globals,
   * property and attribute names, JSX tags. What the code talks about, as
   * opposed to how it is shaped.
   */
  vocab: string[]
  /** Components only: the JSX element tree in compact form, e.g. "section(h3 div div)". */
  skeleton?: string
  /**
   * Names of other top-level declarations in the same file that the code
   * uses, sorted. Two copies calling helpers of the same name in their own
   * files may still behave differently.
   */
  moduleRefs?: string[]
}

const SHINGLE_SIZE = 4

/** JSX attributes whose string values are text a user reads, not data. */
const COPY_ATTRIBUTES = new Set([
  'placeholder',
  'title',
  'alt',
  'label',
  'aria-label',
  'aria-description',
  'description',
  'helperText',
  'tooltip',
])
const MAX_SKELETON = 160

/** The global object under its browser and universal names: `window.setTimeout` is `setTimeout`. */
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self'])

/** Modifiers that describe the declaration, not the code. */
const IGNORED_KEYWORDS = new Set([
  ts.SyntaxKind.ExportKeyword,
  ts.SyntaxKind.DefaultKeyword,
  ts.SyntaxKind.DeclareKeyword,
])

type FunctionLike =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration

/**
 * Fingerprints a function (or class) body.
 *
 * Normalisation rules, each covered by a pair in test/match-pairs.test.ts:
 * - Names declared inside the body (parameters, variables, inner functions)
 *   become positional placeholders; the item's own name becomes SELF.
 * - Names from outside (imports, globals) and property names stay as written,
 *   because they carry meaning: localStorage is not sessionStorage.
 * - A global read through the global object is the bare global:
 *   `window.setTimeout` is `setTimeout`.
 * - Type annotations, type arguments, `as`, `!` and parentheses are dropped.
 * - Every function form is one token, and a concise arrow body counts as a
 *   block with one return statement.
 * - Literal values are kept in `exact` and abstracted in `loose`.
 */
export function fingerprint(
  node: ts.Node,
  source: ts.SourceFile,
  ownName: string | undefined,
  isComponent: boolean,
  moduleNames: ReadonlySet<string> = new Set(),
): Fingerprint {
  const locals = collectLocals(node)
  const moduleRefs = new Set<string>()
  const positions = new Map<string, number>()
  const exact: string[] = []
  const loose: string[] = []
  const copy: string[] = []
  const vocab = new Set<string>()
  /** e: exact token; l: loose token; c: copy token (defaults to the exact one). */
  const push = (e: string, l = e, c = e) => {
    exact.push(e)
    loose.push(l)
    copy.push(c)
  }
  const pushName = (token: string) => {
    push(token)
    if (!token.startsWith('$') && token !== 'SELF') vocab.add(token)
  }

  const identifier = (id: ts.Identifier): string => {
    const parent = id.parent
    if (ts.isPropertyAccessExpression(parent) && parent.name === id) return `.${id.text}`
    if (
      (ts.isPropertyAssignment(parent) ||
        ts.isPropertyDeclaration(parent) ||
        ts.isMethodDeclaration(parent) ||
        ts.isGetAccessorDeclaration(parent) ||
        ts.isSetAccessorDeclaration(parent) ||
        ts.isEnumMember(parent)) &&
      parent.name === id
    ) {
      return `k:${id.text}`
    }
    if (ts.isBindingElement(parent) && parent.propertyName === id) return `k:${id.text}`
    if (ts.isJsxAttribute(parent) && parent.name === id) return `a:${id.text}`
    if (locals.has(id.text)) {
      let position = positions.get(id.text)
      if (position === undefined) {
        position = positions.size + 1
        positions.set(id.text, position)
      }
      return `$${position}`
    }
    if (ownName !== undefined && id.text === ownName) return 'SELF'
    if (moduleNames.has(id.text)) moduleRefs.add(id.text)
    return id.text
  }

  const emitFunction = (fn: FunctionLike): void => {
    push('FN')
    const modifiers = ts.canHaveModifiers(fn) ? ts.getModifiers(fn) : undefined
    if (modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) push('async')
    if ('asteriskToken' in fn && fn.asteriskToken !== undefined) push('gen')
    for (const parameter of fn.parameters) emit(parameter)
    const body = fn.body
    if (body === undefined) return
    if (ts.isBlock(body)) {
      emit(body)
    } else {
      push('Block')
      push('ReturnStatement')
      emit(body)
    }
  }

  const emit = (n: ts.Node): void => {
    if (ts.isTypeNode(n) || ts.isTypeParameterDeclaration(n) || ts.isHeritageClause(n)) return
    if (ts.isDecorator(n) || IGNORED_KEYWORDS.has(n.kind)) return
    if (
      ts.isParenthesizedExpression(n) ||
      ts.isNonNullExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isTypeAssertionExpression(n)
    ) {
      emit(n.expression)
      return
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      GLOBAL_OBJECTS.has(n.expression.text) &&
      !locals.has(n.expression.text) &&
      ts.isIdentifier(n.name)
    ) {
      pushName(n.name.text)
      return
    }
    if (ts.isIdentifier(n)) {
      pushName(identifier(n))
      return
    }
    if (ts.isPrivateIdentifier(n)) {
      push(`#${n.text}`)
      return
    }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const parent = n.parent
      const isCopy = ts.isJsxAttribute(parent) && COPY_ATTRIBUTES.has(parent.name.getText(source))
      push(`s:${n.text}`, 'S', isCopy ? 'X' : `s:${n.text}`)
      return
    }
    if (ts.isNumericLiteral(n) || ts.isBigIntLiteral(n)) {
      push(`n:${n.text}`, 'N')
      return
    }
    if (ts.isRegularExpressionLiteral(n)) {
      push(`r:${n.text}`, 'R')
      return
    }
    if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      push(`t:${n.text}`, 'T')
      return
    }
    if (ts.isJsxText(n)) {
      const text = n.text.trim()
      if (text !== '') push(`x:${text}`, 'X', 'X')
      return
    }
    if (
      ts.isFunctionDeclaration(n) ||
      ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) ||
      ts.isConstructorDeclaration(n) ||
      ts.isGetAccessorDeclaration(n) ||
      ts.isSetAccessorDeclaration(n)
    ) {
      emitFunction(n)
      return
    }
    if (ts.isMethodDeclaration(n)) {
      emit(n.name)
      emitFunction(n)
      return
    }
    if (ts.isShorthandPropertyAssignment(n)) {
      // { currency } is { currency: currency }
      push('PropertyAssignment')
      pushName(`k:${n.name.text}`)
      pushName(identifier(n.name))
      if (n.objectAssignmentInitializer !== undefined) emit(n.objectAssignmentInitializer)
      return
    }
    const kind = ts.SyntaxKind[n.kind] ?? String(n.kind)
    push(kind)
    if (hasStatementBody(n)) {
      // `for (...) x()` is `for (...) { x() }`; same for if, else and while.
      ts.forEachChild(n, (child) => {
        if (isBodyOf(n, child) && !ts.isBlock(child)) push('Block')
        emit(child)
      })
      return
    }
    ts.forEachChild(n, emit)
  }

  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    push('CLASS')
    for (const member of node.members) emit(member)
  } else if (isFunctionLike(node)) {
    emitFunction(node)
  } else {
    emit(node)
  }

  const windows = shingles(loose, SHINGLE_SIZE)
  return {
    size: loose.length,
    exact: hash(exact),
    loose: hash(loose),
    copy: hash(copy),
    signature: minhash(windows),
    shingles: windows.size,
    vocab: [...vocab].sort(),
    ...(isComponent ? { skeleton: jsxSkeleton(node, source) } : {}),
    ...(moduleRefs.size > 0 ? { moduleRefs: [...moduleRefs].sort() } : {}),
  }
}

function hasStatementBody(node: ts.Node): boolean {
  return (
    ts.isIfStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  )
}

function isBodyOf(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isIfStatement(parent))
    return child === parent.thenStatement || child === parent.elseStatement
  if (
    ts.isForStatement(parent) ||
    ts.isForOfStatement(parent) ||
    ts.isForInStatement(parent) ||
    ts.isWhileStatement(parent) ||
    ts.isDoStatement(parent)
  ) {
    return child === parent.statement
  }
  return false
}

function isFunctionLike(node: ts.Node): node is FunctionLike {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  )
}

/**
 * Fingerprint of a type's shape: field names with their written types. The
 * signature is over whole fields, so similarity is the share of fields two
 * types have in common. Field order and optionality do not matter, except in
 * `exact`, which keeps optionality.
 */
export function typeFingerprint(
  shape: 'object' | 'union',
  fields: readonly FieldInfo[],
): Fingerprint {
  const tokens = fields.map((f) => (shape === 'union' ? f.name : `${f.name}:${f.type}`))
  const set = new Set(tokens.map((t) => fnv1a(t)))
  const names = [...new Set(fields.map((f) => f.name))].sort()
  return {
    size: fields.length,
    exact: hash([
      shape,
      ...fields.map((f) => `${f.name}${f.optional ? '?' : ''}:${f.type}`).sort(),
    ]),
    loose: hash([shape, ...names]),
    copy: hash([shape, ...[...tokens].sort()]),
    signature: minhash(set),
    shingles: set.size,
    vocab: names,
  }
}

function hash(tokens: readonly string[]): string {
  return createHash('sha256').update(tokens.join('\u0001')).digest('hex').slice(0, 16)
}

/** Every name bound inside `root`: parameters, variables, inner functions and classes. */
function collectLocals(root: ts.Node): Set<string> {
  const locals = new Set<string>()
  const addBinding = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) {
      locals.add(name.text)
      return
    }
    const elements: readonly ts.Node[] = name.elements
    for (const element of elements) if (ts.isBindingElement(element)) addBinding(element.name)
  }
  const visit = (n: ts.Node): void => {
    if (ts.isParameter(n) || ts.isVariableDeclaration(n)) addBinding(n.name)
    else if (
      n !== root &&
      (ts.isFunctionDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isClassDeclaration(n) ||
        ts.isClassExpression(n)) &&
      n.name !== undefined
    ) {
      locals.add(n.name.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(root)
  return locals
}

/** Outermost JSX trees rendered by the node, as "tag(child child)", joined by " | ". */
function jsxSkeleton(node: ts.Node, source: ts.SourceFile): string {
  const roots: string[] = []
  const render = (n: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment): string => {
    const tag = ts.isJsxFragment(n)
      ? '<>'
      : ts.isJsxElement(n)
        ? n.openingElement.tagName.getText(source)
        : n.tagName.getText(source)
    if (!ts.isJsxElement(n) && !ts.isJsxFragment(n)) return tag
    const children: string[] = []
    const collect = (c: ts.Node): void => {
      if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c) || ts.isJsxFragment(c)) {
        children.push(render(c))
        return
      }
      ts.forEachChild(c, collect)
    }
    for (const child of n.children) collect(child)
    return children.length > 0 ? `${tag}(${children.join(' ')})` : tag
  }
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      roots.push(render(n))
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  const text = roots.join(' | ')
  return text.length <= MAX_SKELETON ? text : `${text.slice(0, MAX_SKELETON - 1)}…`
}
