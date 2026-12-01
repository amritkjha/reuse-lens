/**
 * Generated and minified source: written by tools, not people, so a
 * duplicate inside it is never a rebuild to fix by hand. Found by path, by a
 * marker in the first lines, or by the shape of minified text.
 */
const GENERATED_PATH =
  /(^|\/)(__generated__|generated)\/|\.generated\.[cm]?[jt]sx?$|\.gen\.[cm]?[jt]sx?$/
const GENERATED_MARKER =
  /@generated\b|\bDO NOT EDIT\b|\bauto-?generated\b|automatically generated|this file (was|is) generated/i
const HEADER_CHARS = 1_500
/** Minified: long text whose lines average more than this many characters. */
const MINIFIED_LINE = 300
const MINIFIED_MIN_CHARS = 5_000

export function generatedReason(path: string, text: string): string | undefined {
  if (GENERATED_PATH.test(path)) return 'generated file (by its path)'
  if (GENERATED_MARKER.test(text.slice(0, HEADER_CHARS)))
    return 'generated file (marked in its header)'
  if (text.length >= MINIFIED_MIN_CHARS) {
    const lines = text.split('\n').length
    if (text.length / lines > MINIFIED_LINE) return 'minified file'
  }
  return undefined
}
