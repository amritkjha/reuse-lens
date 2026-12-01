/** `// reuse-ignore: reason`, `/* reuse-ignore reason *\/` or a JSDoc line `@reuse-ignore reason`. */
const DIRECTIVE = /@?reuse-ignore\b[\s:–—-]*(.*)$/

export type IgnoreDirective = { reason: string } | { missingReason: true }

/**
 * Looks for an ignore comment in the comment block directly above a
 * declaration (no blank line in between), or at the end of its first line.
 * `line` is 1-based, as stored on items.
 */
export function findIgnore(lines: readonly string[], line: number): IgnoreDirective | undefined {
  const own = lines[line - 1]
  const trailing = own === undefined ? undefined : trailingComment(own)
  if (trailing !== undefined) {
    const found = parse(trailing)
    if (found !== undefined) return found
  }
  for (let i = line - 2; i >= 0; i -= 1) {
    const text = lines[i]!.trim()
    const isComment =
      text.startsWith('//') || text.startsWith('/*') || text.startsWith('*') || text.endsWith('*/')
    if (!isComment && !text.startsWith('@')) return undefined
    if (!isComment) continue // a decorator between comment and declaration
    const found = parse(text)
    if (found !== undefined) return found
  }
  return undefined
}

function trailingComment(line: string): string | undefined {
  const at = line.lastIndexOf('//')
  if (at > 0 && line.slice(at).includes('reuse-ignore')) return line.slice(at)
  const block = line.lastIndexOf('/*')
  if (block > 0 && line.slice(block).includes('reuse-ignore')) return line.slice(block)
  return undefined
}

function parse(comment: string): IgnoreDirective | undefined {
  const match = DIRECTIVE.exec(comment)
  if (match === null) return undefined
  const reason = (match[1] ?? '')
    .replace(/\*\/\s*$/, '')
    .replace(/\}\s*$/, '')
    .trim()
  return reason === '' ? { missingReason: true } : { reason }
}
