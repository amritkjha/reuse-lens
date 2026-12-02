#!/usr/bin/env node
// Independent AI reviewers for the audit benchmark. Each reviewer labels every
// blind pair of a round from the same rubric the draft labels used, without
// seeing the drafts, the tool or the tier. bench/score.mjs then reports how
// often the reviewers agree, and the precision by majority vote.
//
// usage: node bench/crosscheck.mjs --round <n> --reviewer <sonnet|haiku|opus> [--jobs 4] [--batch 10]
// Runs through a signed-in `claude` CLI. Writes bench/round<n>/labels-<reviewer>.json
// (labels and short notes only, no code). Re-running fills in missing pairs only.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? fallback : args[i + 1]
}
const round = flag('round')
const reviewer = flag('reviewer')
const jobs = Number(flag('jobs', '4'))
const batchSize = Number(flag('batch', '10'))
if (!round || !reviewer) {
  console.error(
    'usage: node bench/crosscheck.mjs --round <n> --reviewer <sonnet|haiku|opus> [--jobs 4] [--batch 10]',
  )
  process.exit(2)
}

const dir = join(here, `round${round}`)
const pairs = JSON.parse(readFileSync(join(dir, 'blind.local.json'), 'utf8'))
const outFile = join(dir, `labels-${reviewer}.json`)
const labels = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : {}
const LABELS = new Set(['genuine', 'variant', 'false'])

// The draft labellers' rubric, word for word, minus their file handling.
const RUBRIC = `You are labelling pairs of code for a duplicate-detection benchmark. Work blind and consistently.

Each pair has an \`id\`, a \`repo\` (an open-source React/Next.js app), and two sides \`a\` and \`b\`, each with \`file\`, \`start\`, \`end\` (line numbers) and \`code\` (the lines; very long sides are cut at 80 lines and say so). You do not know which tool reported the pair or how confident it was; do not guess.

For each pair, decide one label:
- "genuine": the two should be one thing. Consolidating them (one calls or replaces the other, or both use one shared function/component/type) is clearly the right change, and a reviewer would agree. Examples: the same helper pasted into two files; a component copied and renamed; two identical type declarations; a raw fetch to an endpoint that an existing client function already wraps; two components identical apart from visible text.
- "variant": deliberate siblings of one pattern. They could share code (a parameter, a factory, a base component), but each serves its own purpose and keeping both is defensible. Examples: CreateXDialog and DeleteXDialog built the same way; undo/redo or row/column mirror functions; a family of settings pages with the same layout; filter configs differing in their field.
- "false": not worth a reviewer's time. Examples: framework boilerplate (route exports, providers, config objects), import blocks, generated code, small lookalikes that do different things, fragments that only share syntax (a run of JSX props, a switch skeleton).

Judge only from the code shown. If a side is cut off, judge from what is shown and say so in the note. Keep notes short and factual (at most 20 words), naming what makes it genuine, variant or false.

Do not use any tools. Reply with only a JSON object mapping every pair id to {"label": "genuine" | "variant" | "false", "note": "..."}, with every id exactly as given, and nothing else.`

const cwd = join(tmpdir(), 'reuse-lens-crosscheck') // empty, so no project instructions load
mkdirSync(cwd, { recursive: true })

const todo = () => pairs.filter((p) => !LABELS.has(labels[p.id]?.label))
for (let attempt = 1; attempt <= 3 && todo().length > 0; attempt++) {
  const pending = todo()
  const batches = []
  for (let i = 0; i < pending.length; i += batchSize) batches.push(pending.slice(i, i + batchSize))
  console.log(
    `round ${round}, ${reviewer}: ${pending.length} pairs in ${batches.length} batches (attempt ${attempt})`,
  )
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(jobs, batches.length) }, async () => {
      while (next < batches.length) {
        const batch = batches[next++]
        const got = await ask(batch).catch((error) => {
          console.log(`  batch failed: ${String(error.message).split('\n')[0]}`)
          return {}
        })
        for (const p of batch) {
          const l = got[p.id]
          if (l && LABELS.has(l.label))
            labels[p.id] = {
              label: l.label,
              note: String(l.note ?? '').slice(0, 200),
              by: reviewer,
            }
        }
        writeFileSync(outFile, `${JSON.stringify(labels, null, 2)}\n`)
      }
    }),
  )
}
const missing = todo().length
console.log(
  `round ${round}, ${reviewer}: ${pairs.length - missing}/${pairs.length} labelled${missing ? `, ${missing} missing` : ''}`,
)

function ask(batch) {
  const input = `${RUBRIC}\n\nPairs:\n${JSON.stringify(batch, null, 1)}`
  return new Promise((done, fail) => {
    const child = spawn(
      'claude',
      ['-p', '--model', reviewer, '--output-format', 'json', '--max-turns', '1'],
      { cwd, stdio: ['pipe', 'pipe', 'pipe'] },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    const timer = setTimeout(() => child.kill('SIGTERM'), 10 * 60_000)
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const text = JSON.parse(out).result ?? ''
        const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
        done(JSON.parse(json))
      } catch {
        fail(new Error(err.trim() || out.slice(0, 200) || 'no output'))
      }
    })
    child.stdin.end(input)
  })
}
