import ts from 'typescript'

/**
 * Syntax-only parsing helpers. No type checker and no cross-file program:
 * every fact the tool extracts depends on one file's text, which is what lets
 * results be cached per file.
 *
 * Lifted from repo-atlas (parsing/ast.ts). Its AstCache class is replaced by
 * parseSource(): the per-file fact cache in src/index now plays that role.
 */
export function parseSource(file: string, content: string): ts.SourceFile {
  return ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKindOf(file))
}

export function scriptKindOf(file: string): ts.ScriptKind {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (file.endsWith('.ts') || file.endsWith('.mts') || file.endsWith('.cts'))
    return ts.ScriptKind.TS
  return ts.ScriptKind.JS
}

/** Exported names of function-like declarations, including `export default`. */
export function exportedFunctionNames(source: ts.SourceFile): Map<string, ts.Node> {
  const result = new Map<string, ts.Node>()
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      if (hasExportModifier(statement)) result.set(statement.name.text, statement)
    } else if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.initializer !== undefined &&
          (ts.isArrowFunction(declaration.initializer) ||
            ts.isFunctionExpression(declaration.initializer))
        ) {
          result.set(declaration.name.text, declaration)
        }
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      result.set('default', statement)
    }
  }
  return result
}

export function hasExportModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false
}

export function hasDefaultModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false
}

/** Walk every node in a source file, depth-first. */
export function walk(source: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const recur = (node: ts.Node): void => {
    visit(node)
    ts.forEachChild(node, recur)
  }
  recur(source)
}

export function spanOf(node: ts.Node, source: ts.SourceFile): { start: number; end: number } {
  return { start: node.getStart(source), end: node.getEnd() }
}
