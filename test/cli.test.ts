import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProgram } from '../src/cli/program.js'
import { fixture, tempDir } from './helpers.js'

describe('cli skeleton', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  it('exposes the four commands', () => {
    const names = createProgram().commands.map((c) => c.name())
    expect(names).toEqual(['inventory', 'search', 'guard', 'audit'])
  })

  it('lists every command in help output', () => {
    const help = createProgram().helpInformation()
    for (const name of ['inventory', 'search', 'guard', 'audit']) {
      expect(help).toContain(name)
    }
  })

  it('inventory reports files, cache use and imports', async () => {
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    const cache = await tempDir()
    try {
      await createProgram().parseAsync(
        ['inventory', fixture('next-app-router'), '--cache-dir', cache.dir],
        { from: 'user' },
      )
    } finally {
      await cache.cleanup()
    }
    const output = stdout.mock.calls.map((c) => String(c[0])).join('\n')
    expect(output).toContain('Next.js 15.3.2')
    expect(output).toMatch(/\d+ source files: \d+ parsed, 0 from cache/)
    expect(output).toContain('0 unresolved')
    expect(output).toMatch(/found {7}\d+ components?, \d+ hooks?, \d+ utilit/)
    expect(output).toContain('inventory.json')
    expect(process.exitCode).toBeUndefined()
  })

  it('search prints matches with location and usage', async () => {
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    await createProgram().parseAsync(
      ['search', 'date format', '--path', fixture('vite-react-app'), '--no-cache'],
      { from: 'user' },
    )
    const output = stdout.mock.calls.map((c) => String(c[0])).join('\n')
    expect(output).toContain('formatDate(date: Date, locale?): string')
    expect(output).toContain('src/lib/format.ts:2, used by 1 file')
  })

  it('search says so when nothing matches', async () => {
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    await createProgram().parseAsync(
      ['search', 'websocket reconnect', '--path', fixture('vite-react-app'), '--no-cache'],
      { from: 'user' },
    )
    expect(String(stdout.mock.calls[0]?.[0])).toContain('No existing match')
  })

  it('search rejects an unknown kind', async () => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    await createProgram().parseAsync(['search', 'x', '--kind', 'widget'], { from: 'user' })
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("unknown --kind 'widget'"))
    expect(process.exitCode).toBe(1)
  })

  it('inventory warns when the repo is not a React project', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    await createProgram().parseAsync(
      ['inventory', fixture('monorepo-pnpm/packages/api'), '--no-cache', '--no-write'],
      {
        from: 'user',
      },
    )
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('No React or Next.js'))
  })
})
