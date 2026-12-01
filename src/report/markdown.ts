/**
 * Tiny deterministic markdown builders. Lifted from repo-atlas
 * (packages/docs/src/markdown.ts); `list` renamed `bullets`, and `code`
 * escapes backticks.
 */

export function heading(level: number, text: string): string {
  return `${'#'.repeat(level)} ${text}\n`
}

export function table(headers: string[], rows: string[][]): string {
  if (rows.length === 0) return '_None found._\n'
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  return [
    line(headers),
    line(headers.map(() => '---')),
    ...rows.map((row) => line(row.map(escapeCell))),
    '',
  ].join('\n')
}

export function bullets(items: string[]): string {
  if (items.length === 0) return '_None found._\n'
  return `${items.map((item) => `- ${item}`).join('\n')}\n`
}

export function codeBlock(language: string, content: string): string {
  return `\`\`\`${language}\n${content}\n\`\`\`\n`
}

export function code(text: string): string {
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``
}

function escapeCell(cell: string): string {
  return cell.replaceAll('|', '\\|').replaceAll('\n', ' ')
}
