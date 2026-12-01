import ts from 'typescript'

/** One module a file imports, with the names it takes from it. */
export interface ImportFact {
  specifier: string
  /**
   * Imported names as exported by the target: 'default', '*' for namespace,
   * dynamic and require imports, or a named export. Empty for side-effect imports.
   */
  names: string[]
}

export interface ReexportName {
  /** Name as exported by the target module. */
  local: string
  /** Name this file exports it under. */
  exported: string
}

/** A module this file re-exports from: everything (`export *`) or specific names. */
export interface ReexportFact {
  specifier: string
  star?: true
  names?: ReexportName[]
}

export interface ModuleFacts {
  imports: ImportFact[]
  reexports: ReexportFact[]
}

/**
 * Imports and re-exports with the names involved, so usage can be counted per
 * export rather than per file, and followed through barrel files.
 *
 * Replaces the stage 1 extractor, which used ts.preProcessFile and so saw
 * specifiers but not names.
 */
export function extractModuleFacts(source: ts.SourceFile, content: string): ModuleFacts {
  const imports = new Map<string, Set<string>>()
  const reexports = new Map<string, ReexportFact>()
  /** Local binding -> where it was imported from, for `import X ...; export { X }` barrels. */
  const bindings = new Map<string, { specifier: string; imported: string }>()

  const addImport = (specifier: string, names: string[]) => {
    let set = imports.get(specifier)
    if (set === undefined) {
      set = new Set()
      imports.set(specifier, set)
    }
    for (const name of names) set.add(name)
  }

  const addReexport = (specifier: string, name: ReexportName | '*') => {
    let fact = reexports.get(specifier)
    if (fact === undefined) {
      fact = { specifier }
      reexports.set(specifier, fact)
    }
    if (name === '*') {
      fact.star = true
    } else {
      fact.names ??= []
      fact.names.push(name)
    }
  }

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text
      const clause = statement.importClause
      const names: string[] = []
      if (clause?.name !== undefined) {
        names.push('default')
        bindings.set(clause.name.text, { specifier, imported: 'default' })
      }
      const named = clause?.namedBindings
      if (named !== undefined && ts.isNamespaceImport(named)) {
        names.push('*')
      } else if (named !== undefined) {
        for (const element of named.elements) {
          const imported = element.propertyName?.text ?? element.name.text
          names.push(imported)
          bindings.set(element.name.text, { specifier, imported })
        }
      }
      addImport(specifier, names)
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteral(statement.moduleReference.expression)
    ) {
      addImport(statement.moduleReference.expression.text, ['*'])
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      if (
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const specifier = statement.moduleSpecifier.text
        if (clause === undefined) addReexport(specifier, '*')
        else if (ts.isNamespaceExport(clause))
          addImport(specifier, ['*']) // `export * as ns from`
        else {
          for (const element of clause.elements) {
            addReexport(specifier, {
              local: element.propertyName?.text ?? element.name.text,
              exported: element.name.text,
            })
          }
        }
      } else if (clause !== undefined && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const binding = bindings.get(element.propertyName?.text ?? element.name.text)
          if (binding !== undefined) {
            addReexport(binding.specifier, { local: binding.imported, exported: element.name.text })
          }
        }
      }
    } else if (
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      ts.isIdentifier(statement.expression)
    ) {
      const binding = bindings.get(statement.expression.text)
      if (binding !== undefined) {
        addReexport(binding.specifier, { local: binding.imported, exported: 'default' })
      }
    }
  }

  // Dynamic import() and require() can sit anywhere; only walk when the text suggests one.
  if (content.includes('import(') || content.includes('require(')) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const [first] = node.arguments
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
        if (
          (isDynamicImport || isRequire) &&
          first !== undefined &&
          ts.isStringLiteralLike(first)
        ) {
          addImport(first.text, ['*'])
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  return {
    imports: [...imports].map(([specifier, names]) => ({ specifier, names: [...names].sort() })),
    reexports: [...reexports.values()],
  }
}
