#!/usr/bin/env node
// Summarises a `claude -p --output-format stream-json` transcript from demo/run.sh:
// the tool calls in order, whether the reuse hook's message reached Claude,
// Claude's final answer, and the files the run left behind.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const [transcript, app] = process.argv.slice(2)
const events = readFileSync(transcript, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line))

const init = events.find((e) => e.type === 'system' && e.subtype === 'init')
console.log(`model ${init?.model}; plugins ${(init?.plugins ?? []).map((p) => p.name).join(', ')}`)

let step = 0
for (const e of events) {
  if (e.type !== 'assistant') continue
  for (const block of e.message?.content ?? []) {
    if (block.type !== 'tool_use') continue
    step += 1
    const input = block.input ?? {}
    const what = input.file_path ?? input.command ?? input.pattern ?? input.skill ?? ''
    console.log(`${String(step).padStart(2)}. ${block.name} ${what}`)
  }
}

// The hook's additionalContext shows up somewhere in the stream; find it by its text.
const raw = readFileSync(transcript, 'utf8')
const hookMessages = raw
  .split('\n')
  .filter((l) => l.includes('reuse-lens guard found existing code')).length
console.log(`hook messages seen in the transcript: ${hookMessages}`)

const result = events.findLast((e) => e.type === 'result')
console.log(`result: ${result?.is_error ? 'error, ' : ''}${(result?.result ?? '').slice(0, 600)}`)

const status = execFileSync('git', ['status', '--short'], { cwd: app, encoding: 'utf8' }).trim()
console.log(`files changed:\n${status || '(none)'}`)
try {
  const guard = execFileSync('reuse-lens', ['guard', '--path', app], { cwd: app, encoding: 'utf8' })
  console.log(`reuse-lens guard afterwards:\n${guard.trim()}`)
} catch (error) {
  console.log(`reuse-lens guard afterwards:\n${String(error.stdout ?? '').trim()}`)
}
