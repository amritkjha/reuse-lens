import { afterEach, describe, expect, it } from 'vitest'
import { discover, isSourceFile } from '../src/discover/discover.js'
import { fixture, tempRepo } from './helpers.js'

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

describe('discover', () => {
  it('respects .gitignore and built-in ignores', async () => {
    const repo = await tempRepo({
      '.gitignore': 'secret.ts\n',
      'secret.ts': 'export {}\n',
      'keep.ts': 'export {}\n',
      'node_modules/x/index.js': '',
      'dist/out.js': '',
      '.reuse-lens/cache.json': '{}',
    })
    cleanup = repo.cleanup

    const { sourceFiles } = await discover(repo.dir)
    expect(sourceFiles).toEqual(['keep.ts'])
  })

  it('applies nested .gitignore files to their own subtree only', async () => {
    const repo = await tempRepo({
      'sub/.gitignore': 'generated.ts\n',
      'sub/generated.ts': '',
      'generated.ts': '',
    })
    cleanup = repo.cleanup

    const { sourceFiles } = await discover(repo.dir)
    expect(sourceFiles).toEqual(['generated.ts'])
  })

  it('separates source files from manifests and compiler configs, and skips the rest', async () => {
    const repo = await tempRepo({
      'package.json': '{}',
      'tsconfig.json': '{}',
      'tsconfig.app.json': '{}',
      'jsconfig.json': '{}',
      'README.md': '# hi',
      'src/styles.css': '',
      'src/a.tsx': '',
      'src/b.mjs': '',
      'vendor/lib.min.js': '',
    })
    cleanup = repo.cleanup

    const result = await discover(repo.dir)
    expect(result.sourceFiles).toEqual(['src/a.tsx', 'src/b.mjs'])
    expect(result.configFiles).toEqual([
      'jsconfig.json',
      'package.json',
      'tsconfig.app.json',
      'tsconfig.json',
    ])
  })

  it('honors extra exclude patterns', async () => {
    const repo = await tempRepo({ 'src/a.ts': '', 'src/legacy/b.ts': '' })
    cleanup = repo.cleanup

    const { sourceFiles } = await discover(repo.dir, ['src/legacy/'])
    expect(sourceFiles).toEqual(['src/a.ts'])
  })

  it('detects pnpm workspace packages', async () => {
    const { workspaces } = await discover(fixture('monorepo-pnpm'))
    expect(workspaces.map((w) => [w.path, w.packageName])).toEqual([
      ['', undefined],
      ['packages/api', '@acme/api'],
      ['packages/ui', '@acme/ui'],
      ['packages/web', '@acme/web'],
    ])
  })
})

describe('isSourceFile', () => {
  it.each([
    ['a.ts', true],
    ['a.tsx', true],
    ['a.d.ts', true],
    ['a.cjs', true],
    ['a.min.js', false],
    ['a.css', false],
    ['a.json', false],
  ])('%s -> %s', (path, expected) => {
    expect(isSourceFile(path)).toBe(expected)
  })
})
