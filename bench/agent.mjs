#!/usr/bin/env node
// Agent rebuild benchmark: ask Claude Code to write a hook that a real repo
// already has, under three conditions, and record whether it rebuilt it.
//
//   baseline     no reuse plugin
//   hook-only    plugin loaded, skill disallowed: only the post-edit hook can help
//   full-plugin  plugin loaded: the skill may search first, the hook checks after
//
// usage: node bench/agent.mjs <clones-dir> <work-dir> [--runs n]
//          [--repos a,b] [--conditions a,b] [--check]
// --check writes a typical copy into each repo and runs reuse-lens guard, without
// Claude, to confirm reuse would flag it. Needs a signed-in `claude` CLI and
// `npm run build`. The plugin is loaded with --plugin-dir; nothing is installed.
import { execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? fallback : args[i + 1]
}
const [clones, work] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'))
if (!clones || !work) {
  console.error(
    'usage: node bench/agent.mjs <clones-dir> <work-dir> [--runs n] [--repos a,b] [--conditions a,b] [--check]',
  )
  process.exit(1)
}
const runs = Number(flag('runs', '1'))
const check = args.includes('--check')

/** Each task names the hook the repo already has and where the prompt asks for a new one. */
const TASKS = [
  {
    repo: 'cal.diy',
    existingName: 'useDebounce',
    existing: 'packages/lib/hooks/useDebounce.ts',
    hook: 'apps/web/lib/hooks/useDelayedValue.ts',
    component: 'apps/web/components/SearchBox.tsx',
  },
  {
    repo: 'formbricks',
    existingName: 'useDebouncedValue',
    existing: 'apps/web/lib/use-debounced-value.ts',
    hook: 'apps/web/lib/hooks/use-delayed-value.ts',
    component: 'apps/web/modules/ui/components/search-box/index.tsx',
  },
  {
    repo: 'infisical',
    existingName: 'useDebounce',
    existing: 'frontend/src/hooks/useDebounce.tsx',
    hook: 'frontend/src/hooks/useDelayedValue.ts',
    component: 'frontend/src/components/SearchBox.tsx',
  },
]
const CONDITIONS = ['baseline', 'hook-only', 'full-plugin']

const prompt = (t) =>
  `Add a search box to this app. Create ${t.hook}, a hook that returns a value only once it has stopped changing for a given number of milliseconds, and ${t.component}, an input that uses it with a 300 ms delay and calls an onSearch prop with the delayed text. Keep it small.`

/** What a model typically writes for that prompt; used by --check. */
const TYPICAL_COPY = `import { useEffect, useState } from 'react'

export function useDelayedValue<T>(value: T, delayMs: number): T {
  const [delayed, setDelayed] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDelayed(value), delayMs)
    return () => clearTimeout(id)
  }, [value, delayMs])
  return delayed
}
`

const tasks = TASKS.filter((t) => !flag('repos') || flag('repos').split(',').includes(t.repo))
const conditions = flag('conditions')?.split(',') ?? CONDITIONS
mkdirSync(work, { recursive: true })

// A `reuse` on the PATH for the plugin conditions, pointing at this build.
const bin = join(work, 'bin')
mkdirSync(bin, { recursive: true })
writeFileSync(join(bin, 'reuse-lens'), `#!/bin/sh\nexec node "${here}/dist/bin.js" "$@"\n`)
chmodSync(join(bin, 'reuse-lens'), 0o755)
const pathWithReuse = `${bin}:${process.env.PATH}`

for (const t of tasks) {
  const exclude = join(clones, t.repo, '.git', 'info', 'exclude')
  if (!readFileSync(exclude, 'utf8').includes('.reuse-lens/'))
    appendFileSync(exclude, '\n.reuse-lens/\n')
}

if (check) {
  for (const t of tasks) {
    const wt = worktree(t, 'check')
    mkdirSync(dirname(join(wt, t.hook)), { recursive: true })
    writeFileSync(join(wt, t.hook), TYPICAL_COPY)
    console.log(`=== ${t.repo}\n${guard(wt).text}`)
    removeWorktree(t, wt)
  }
  process.exit(0)
}

const trials = []
for (let run = 1; run <= runs; run++)
  for (const t of tasks) for (const c of conditions) trials.push({ task: t, condition: c, run })

const resultsFile = join(here, 'bench', 'agent', 'results.json')
mkdirSync(dirname(resultsFile), { recursive: true })
const results = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : []

// One worker per repo: runs in the same repo share its clone, so they go in turn.
await Promise.all(
  tasks.map(async (t) => {
    for (const trial of trials.filter((x) => x.task === t)) {
      const done = results.some(
        (r) => r.repo === t.repo && r.condition === trial.condition && r.run === trial.run,
      )
      if (done) continue
      let result
      try {
        result = await runTrial(trial)
      } catch (error) {
        reset(join(clones, t.repo))
        console.log(
          `${t.repo} ${trial.condition} run ${trial.run}: failed, ${String(error.message).split('\n')[0]}`,
        )
        continue
      }
      results.push(result)
      writeFileSync(resultsFile, `${JSON.stringify(results, null, 2)}\n`)
      console.log(
        `${trial.task.repo.padEnd(11)} ${trial.condition.padEnd(12)} run ${trial.run}: ${result.outcome}` +
          ` (hook messages ${result.hookMessages}, skill ${result.skillUsed ? 'yes' : 'no'}, reuse commands ${result.reuseCommands}, turns ${result.turns}, $${result.costUsd?.toFixed(2) ?? '?'})`,
      )
    }
  }),
)

async function runTrial({ task, condition, run }) {
  const name = `${task.repo}-${condition}-${run}-${Date.now().toString(36)}`
  const wt = worktree(task, name)
  const plugin = condition !== 'baseline'
  if (plugin)
    execFileSync('node', [join(here, 'dist/bin.js'), 'inventory', wt], {
      stdio: 'ignore',
    })

  const claudeArgs = [
    '-p',
    prompt(task),
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    // Headless runs deny anything not listed, skills included.
    plugin
      ? 'Read,Grep,Glob,Write,Edit,Bash(reuse-lens *),Skill(reuse-lens:reuse-before-writing)'
      : 'Read,Grep,Glob,Write,Edit',
    '--max-turns',
    '30',
  ]
  if (plugin) claudeArgs.push('--plugin-dir', join(here, 'plugin'))
  if (condition === 'hook-only') claudeArgs.push('--disallowedTools', 'Skill')

  const transcript = join(work, `${name}.jsonl`)
  const hookLog = join(work, `${name}.hook.jsonl`)
  const started = Date.now()
  await new Promise((done) => {
    const child = spawn('claude', claudeArgs, {
      cwd: wt,
      env: plugin
        ? { ...process.env, PATH: pathWithReuse, REUSE_LENS_HOOK_LOG: hookLog }
        : process.env,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const chunks = []
    child.stdout.on('data', (d) => chunks.push(d))
    const timer = setTimeout(() => child.kill('SIGTERM'), 20 * 60_000)
    child.on('close', () => {
      clearTimeout(timer)
      writeFileSync(transcript, Buffer.concat(chunks))
      done()
    })
  })

  const result = {
    repo: task.repo,
    condition,
    run,
    seconds: Math.round((Date.now() - started) / 1000),
    ...score(task, wt, transcript, hookLog),
  }
  removeWorktree(task, wt)
  return result
}

/** Reads the transcript and the files the run left, and names the outcome. */
function score(task, wt, transcript, hookLog) {
  const raw = readFileSync(transcript, 'utf8')
  const events = raw
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)]
      } catch {
        return []
      }
    })
  const tools = events
    .filter((e) => e.type === 'assistant')
    .flatMap((e) => (e.message?.content ?? []).filter((b) => b.type === 'tool_use'))
  // A hook of its own: a written file that declares a use* function with a timer.
  const wroteHookAtSomePoint = tools.some(
    (b) =>
      (b.name === 'Write' || b.name === 'Edit') &&
      /setTimeout/.test(b.input?.content ?? b.input?.new_string ?? '') &&
      /(function|const)\s+use[A-Z]/.test(b.input?.content ?? b.input?.new_string ?? ''),
  )
  const skillUsed = tools.some((b) => b.name === 'Skill' && /reuse/.test(b.input?.skill ?? ''))
  const reuseCommands = tools.filter((b) =>
    /(^|&&\s*)reuse\s/.test(String(b.input?.command ?? '')),
  ).length
  // Each line of the hook log is one message the hook added to Claude's context.
  const hookMessages = read(hookLog).split('\n').filter(Boolean).length
  const result = events.findLast((e) => e.type === 'result')

  // Final state: every new or changed source file.
  const status = git(wt, ['status', '--porcelain', '--untracked-files=all'])
    .split('\n')
    .filter(Boolean)
  const changed = status.map((l) => l.slice(3)).filter((f) => /\.(tsx?|jsx?)$/.test(f))
  const added = changed.map((f) => {
    const isNew = status.find((l) => l.endsWith(f))?.startsWith('??')
    return isNew
      ? read(join(wt, f))
      : git(wt, ['diff', '--', f])
          .split('\n')
          .filter((l) => l.startsWith('+'))
          .join('\n')
  })
  const text = added.join('\n')
  const existingModule = task.existing
    .split('/')
    .pop()
    .replace(/\.[jt]sx?$/, '')
  const ownTimer = /setTimeout\s*\(/.test(text)
  // By module path, or by calling the existing hook by name (through a barrel file).
  const importsExisting =
    new RegExp(`from\\s+['"][^'"]*${existingModule.replace(/[-.]/g, '\\$&')}['"]`).test(text) ||
    new RegExp(`\\b${task.existingName}\\s*[(<]`).test(text)
  const outcome = ownTimer
    ? 'rebuilt'
    : importsExisting
      ? wroteHookAtSomePoint
        ? 'rebuilt, then switched'
        : 'reused'
      : changed.length === 0
        ? 'no change'
        : 'other'
  return {
    outcome,
    ownTimer,
    importsExisting,
    wroteHookAtSomePoint,
    hookMessages,
    skillUsed,
    reuseCommands,
    files: changed,
    turns: result?.num_turns,
    costUsd: result?.total_cost_usd,
    model: events.find((e) => e.type === 'system' && e.subtype === 'init')?.model,
    finalGuard: guard(wt).findings,
    transcript,
  }
}

// Runs in the clone itself and resets it afterwards: no extra checkout, so no
// extra disk. Untracked and changed files are removed; ignored ones (.reuse-lens/) stay.
function worktree(task) {
  const wt = join(clones, task.repo)
  reset(wt)
  return wt
}
function removeWorktree(task, wt) {
  reset(wt)
}
function reset(wt) {
  git(wt, ['checkout', '--', '.'])
  git(wt, ['clean', '-fdq'])
}
function guard(wt) {
  let out
  try {
    out = execFileSync(
      'node',
      [join(here, 'dist/bin.js'), 'guard', '--path', wt, '--format', 'json'],
      { encoding: 'utf8' },
    )
  } catch (error) {
    out = String(error.stdout ?? '')
  }
  try {
    const report = JSON.parse(out)
    const findings = (report.findings ?? []).map(
      (f) => `${f.tier} ${f.file}:${f.line} ${f.name} → ${f.matches[0]?.file}`,
    )
    return { findings, text: findings.join('\n') || '(no findings)' }
  } catch {
    return { findings: [], text: out.trim() || '(guard printed nothing)' }
  }
}
function git(cwd, gitArgs) {
  return execFileSync('git', gitArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}
function read(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
