import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const repo = fileURLToPath(new URL('..', import.meta.url))
const hook = join(repo, 'plugin/scripts/post-edit.mjs')

/** A stand-in for the reuse CLI that prints a fixed guard report. */
async function fakeReuse(dir: string, report: object): Promise<string> {
  const bin = join(dir, 'fake-reuse.mjs')
  await writeFile(
    bin,
    `process.stdout.write(${JSON.stringify(JSON.stringify(report))}); process.exit(1)\n`,
  )
  await chmod(bin, 0o755)
  return bin
}

function runHook(
  input: object,
  env: Record<string, string>,
): Promise<{ code: number; stdout: string }> {
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      [hook],
      { env: { ...process.env, ...env } },
      (error, stdout) => {
        done({ code: error === null ? 0 : (error.code as number), stdout })
      },
    )
    child.stdin!.end(JSON.stringify(input))
  })
}

const REPORT = {
  findings: [
    {
      name: 'useDelay',
      file: 'src/hooks/useDelay.ts',
      line: 4,
      tier: 'definite',
      suggestion: 'use useDebounce(value, delay)',
      matches: [
        {
          file: 'src/hooks/useDebounce.ts',
          line: 4,
          summary: 'same behaviour as useDebounce (src/hooks/useDebounce.ts:4)',
        },
      ],
    },
    {
      name: 'Other',
      file: 'src/Other.tsx',
      line: 1,
      tier: 'likely',
      suggestion: 'use <X />',
      matches: [{ file: 'src/X.tsx', line: 1, summary: '70% match with X (src/X.tsx:1)' }],
    },
  ],
}

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reuse-plugin-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('post-edit hook', () => {
  it('tells Claude about rebuilds in the edited file only, through additionalContext', async () => {
    const bin = await fakeReuse(dir, REPORT)
    const { code, stdout } = await runHook(
      {
        tool_name: 'Write',
        cwd: dir,
        tool_input: { file_path: join(dir, 'src/hooks/useDelay.ts') },
      },
      { REUSE_LENS_BIN: bin, CLAUDE_PROJECT_DIR: dir },
    )
    expect(code).toBe(0)
    const out = JSON.parse(stdout)
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse')
    const text: string = out.hookSpecificOutput.additionalContext
    expect(text).toContain(
      '✗ definite: useDelay (line 4) same behaviour as useDebounce, in src/hooks/useDebounce.ts:4',
    )
    expect(text).toContain('Suggested: use useDebounce(value, delay).')
    expect(text).toContain('// reuse-ignore: <reason>')
    expect(text).not.toContain('Other')
    expect(out.systemMessage).toBe(
      'reuse-lens: useDelay in src/hooks/useDelay.ts rebuilds src/hooks/useDebounce.ts:4 (definite)',
    )
  })

  it('records what it told Claude when REUSE_LENS_HOOK_LOG is set', async () => {
    const bin = await fakeReuse(dir, REPORT)
    const log = join(dir, 'hook.log')
    await runHook(
      {
        tool_name: 'Write',
        cwd: dir,
        tool_input: { file_path: join(dir, 'src/hooks/useDelay.ts') },
      },
      { REUSE_LENS_BIN: bin, CLAUDE_PROJECT_DIR: dir, REUSE_LENS_HOOK_LOG: log },
    )
    const entry = JSON.parse((await readFile(log, 'utf8')).trim())
    expect(entry).toMatchObject({ file: 'src/hooks/useDelay.ts', findings: 1 })
    expect(entry.message).toContain('✗ definite: useDelay')
  })

  it('stays silent for non-source files, clean files, and when reuse is unavailable', async () => {
    const bin = await fakeReuse(dir, REPORT)
    const quiet = async (file: string, env: Record<string, string>) =>
      (
        await runHook(
          { tool_name: 'Edit', cwd: dir, tool_input: { file_path: join(dir, file) } },
          { CLAUDE_PROJECT_DIR: dir, ...env },
        )
      ).stdout
    expect(await quiet('README.md', { REUSE_LENS_BIN: bin })).toBe('')
    expect(await quiet('src/lib/format.ts', { REUSE_LENS_BIN: bin })).toBe('')
    expect(await quiet('src/hooks/useDelay.ts', { REUSE_LENS_BIN: join(dir, 'missing.mjs') })).toBe(
      '',
    )
  })
})

describe('plugin files', () => {
  it('are valid JSON with the fields Claude Code needs', async () => {
    const plugin = JSON.parse(
      await readFile(join(repo, 'plugin/.claude-plugin/plugin.json'), 'utf8'),
    )
    expect(plugin.name).toBe('reuse-lens')
    const market = JSON.parse(await readFile(join(repo, '.claude-plugin/marketplace.json'), 'utf8'))
    expect(market.plugins[0]).toMatchObject({ name: 'reuse-lens', source: './plugin' })
    const hooks = JSON.parse(await readFile(join(repo, 'plugin/hooks/hooks.json'), 'utf8'))
    expect(hooks.hooks.PostToolUse[0].matcher).toBe('Write|Edit|MultiEdit')
  })

  it('skills have a name and a description in their frontmatter', async () => {
    for (const skill of ['reuse-before-writing', 'audit']) {
      const text = await readFile(join(repo, `plugin/skills/${skill}/SKILL.md`), 'utf8')
      const front = parse(text.split('---')[1]!) as { name: string; description: string }
      expect(front.name).toBe(skill)
      expect(front.description.length).toBeGreaterThan(40)
    }
  })

  it('the GitHub Action passes inputs through env, not inline in scripts', async () => {
    const action = parse(await readFile(join(repo, 'action.yml'), 'utf8')) as {
      runs: { steps: { run: string }[] }
    }
    for (const step of action.runs.steps) expect(step.run).not.toContain('${{')
  })
})
