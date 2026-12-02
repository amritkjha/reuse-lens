#!/usr/bin/env node
// PostToolUse hook: after Claude writes or edits a source file, run reuse-lens guard
// and tell Claude about rebuilds in that file. Advisory: it always exits 0, and
// says nothing when there is nothing to say or reuse is not available.
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const SOURCE = /\.(tsx?|jsx?|mjs|cjs)$/
const MAX_FINDINGS = 5

const input = await readStdin()
const file = input?.tool_input?.file_path
const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input?.cwd ?? process.cwd())
if (typeof file !== 'string' || !SOURCE.test(file) || file.includes(`${sep}node_modules${sep}`))
  process.exit(0)
const rel = relative(root, resolve(root, file)).split(sep).join('/')
if (rel.startsWith('..')) process.exit(0)

const reuse = findReuse(root)
if (reuse === undefined) process.exit(0)

// In a git repo, check only new or changed items; otherwise the whole file.
const inGit =
  existsSync(join(root, '.git')) ||
  (await run('git', ['rev-parse', '--is-inside-work-tree'], root)).ok
const args = inGit
  ? ['guard', '--path', root, '--format', 'json']
  : ['guard', rel, '--path', root, '--format', 'json']
const result = await run(reuse.command, [...reuse.args, ...args], root)
let report
try {
  report = JSON.parse(result.stdout)
} catch {
  process.exit(0) // guard failed or printed nothing useful; never get in Claude's way
}

const findings = (report.findings ?? []).filter(
  (f) => f.file === rel && f.allowed === undefined && f.dismissed !== true,
)
if (findings.length === 0) process.exit(0)

const lines = [`reuse-lens guard found existing code that ${rel} rebuilds:`]
for (const f of findings.slice(0, MAX_FINDINGS)) {
  const m = f.matches.find((x) => x.allowed === undefined) ?? f.matches[0]
  const mark = f.tier === 'definite' ? '✗ definite' : '! likely'
  lines.push(
    `${mark}: ${f.name} (line ${f.line}) ${m.summary.replace(` (${m.file}:${m.line})`, '')}, in ${m.file}:${m.line}. Suggested: ${f.suggestion}.`,
  )
  if (f.judge?.verdict)
    lines.push(
      `  judge: ${f.judge.verdict}, ${f.judge.reason}${f.judge.suggestion ? ` Suggested: ${f.judge.suggestion}` : ''}`,
    )
}
if (findings.length > MAX_FINDINGS)
  lines.push(`… and ${findings.length - MAX_FINDINGS} more; run reuse-lens guard to see all.`)
lines.push(
  'Definite findings fail CI: switch to the existing code and delete the copy. For likely ones, reuse the existing code if it fits.',
  'If a copy is deliberate, add `// reuse-ignore: <reason>` directly above its declaration.',
)

// systemMessage is shown to the person; additionalContext goes to Claude.
const first = findings[0]
const firstMatch = first.matches.find((x) => x.allowed === undefined) ?? first.matches[0]
const more = findings.length > 1 ? ` (+${findings.length - 1} more)` : ''
process.stdout.write(
  JSON.stringify({
    systemMessage: `reuse-lens: ${first.name} in ${rel} rebuilds ${firstMatch.file}:${firstMatch.line} (${first.tier})${more}`,
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: lines.join('\n') },
  }),
)

// Opt-in record of what the hook told Claude, for benchmarks: Claude Code's
// transcripts do not include a hook's additionalContext.
if (process.env.REUSE_LENS_HOOK_LOG) {
  try {
    appendFileSync(
      process.env.REUSE_LENS_HOOK_LOG,
      `${JSON.stringify({ file: rel, findings: findings.length, message: lines.join('\n') })}\n`,
    )
  } catch {}
}

/** REUSE_LENS_BIN (a path or command), the project's own install, then the PATH. */
function findReuse(dir) {
  const fromEnv = process.env.REUSE_LENS_BIN
  if (fromEnv) {
    return fromEnv.endsWith('.js') || fromEnv.endsWith('.mjs')
      ? { command: process.execPath, args: [fromEnv] }
      : { command: fromEnv, args: [] }
  }
  const local = join(
    dir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'reuse-lens.cmd' : 'reuse-lens',
  )
  if (existsSync(local)) return { command: local, args: [] }
  const onPath = (process.env.PATH ?? '')
    .split(process.platform === 'win32' ? ';' : ':')
    .some((p) =>
      existsSync(join(p, process.platform === 'win32' ? 'reuse-lens.cmd' : 'reuse-lens')),
    )
  return onPath ? { command: 'reuse-lens', args: [] } : undefined
}

function run(command, args, cwd) {
  return new Promise((done) => {
    execFile(
      command,
      args,
      { cwd, maxBuffer: 16 * 1024 * 1024, timeout: 55_000 },
      (error, stdout) => {
        done({ ok: error === null || typeof error.code === 'number', stdout: String(stdout ?? '') })
      },
    )
  })
}

async function readStdin() {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
