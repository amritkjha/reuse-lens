/** Something the tool noticed but could not act on. Surfaced, never swallowed. */
export interface Diagnostic {
  level: 'info' | 'warn' | 'error'
  message: string
  file?: string
}
