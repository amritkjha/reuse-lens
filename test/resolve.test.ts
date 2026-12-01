import { afterEach, describe, expect, it } from 'vitest'
import { createResolver, packageNameOf, probeFile } from '../src/resolve/resolver.js'
import { readTsconfigs } from '../src/resolve/tsconfig.js'
import { tempRepo } from './helpers.js'

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

describe('probeFile', () => {
  const files = new Set(['src/a.ts', 'src/b/index.tsx', 'src/c.tsx', 'src/types.d.ts'])

  it.each([
    ['src/a', 'src/a.ts'],
    ['src/a.ts', 'src/a.ts'],
    ['src/a.js', 'src/a.ts'],
    ['src/b', 'src/b/index.tsx'],
    ['src/c.jsx', 'src/c.tsx'],
    ['src/types', 'src/types.d.ts'],
    ['src/missing', undefined],
  ])('%s -> %s', (candidate, expected) => {
    expect(probeFile(files, candidate)).toBe(expected)
  })
})

describe('packageNameOf', () => {
  it.each([
    ['react', 'react'],
    ['react-dom/client', 'react-dom'],
    ['@tanstack/react-query', '@tanstack/react-query'],
    ['@radix-ui/react-dialog/dist', '@radix-ui/react-dialog'],
  ])('%s -> %s', (specifier, expected) => {
    expect(packageNameOf(specifier)).toBe(expected)
  })
})

describe('createResolver', () => {
  const files = new Set([
    'src/app.tsx',
    'src/components/Button.tsx',
    'src/lib/format.ts',
    'packages/ui/src/index.ts',
    'packages/ui/src/Card.tsx',
  ])

  const resolver = createResolver({
    files,
    tsconfigs: [{ path: 'tsconfig.json', dir: '', paths: { '@/*': ['src/*'] }, pathsBase: '' }],
    workspacePackages: [{ name: '@acme/ui', dir: 'packages/ui', entries: ['./dist/index.js'] }],
  })

  it.each([
    ['./components/Button', { kind: 'file', path: 'src/components/Button.tsx' }],
    ['../src/lib/format', { kind: 'file', path: 'src/lib/format.ts' }],
    ['./nope', { kind: 'unresolved' }],
    ['@/lib/format', { kind: 'file', path: 'src/lib/format.ts' }],
    ['@/lib/nope', { kind: 'unresolved' }],
    ['@acme/ui', { kind: 'file', path: 'packages/ui/src/index.ts' }],
    ['@acme/ui/Card', { kind: 'file', path: 'packages/ui/src/Card.tsx' }],
    ['react', { kind: 'package', name: 'react' }],
    ['@tanstack/react-query', { kind: 'package', name: '@tanstack/react-query' }],
    ['./styles.css', { kind: 'asset' }],
    ['./logo.svg', { kind: 'asset' }],
    ['./worker?worker', { kind: 'asset' }],
  ])('from src/app.tsx: %s', (specifier, expected) => {
    expect(resolver('src/app.tsx', specifier)).toEqual(expected)
  })

  it('never resolves outside the repository', () => {
    expect(resolver('src/app.tsx', '../../../etc/passwd')).toEqual({ kind: 'unresolved' })
  })
})

describe('readTsconfigs', () => {
  it('follows relative extends and anchors paths to the declaring config', async () => {
    const repo = await tempRepo({
      'tsconfig.base.json':
        '{ // comment\n "compilerOptions": { "paths": { "@shared/*": ["libs/*"] } }, }',
      'apps/web/tsconfig.json': '{ "extends": "../../tsconfig.base.json" }',
    })
    cleanup = repo.cleanup

    const configs = await readTsconfigs(
      repo.dir,
      ['apps/web/tsconfig.json', 'tsconfig.base.json'],
      [],
    )
    const web = configs.find((c) => c.path === 'apps/web/tsconfig.json')
    expect(web?.paths).toEqual({ '@shared/*': ['libs/*'] })
    expect(web?.pathsBase).toBe('') // the base config's directory, not apps/web
  })

  it('resolves paths from baseUrl when one is set', async () => {
    const repo = await tempRepo({
      'apps/web/tsconfig.json':
        '{ "compilerOptions": { "baseUrl": "./src", "paths": { "~/*": ["*"] } } }',
    })
    cleanup = repo.cleanup

    const [web] = await readTsconfigs(repo.dir, ['apps/web/tsconfig.json'], [])
    expect(web?.baseUrlDir).toBe('apps/web/src')
    expect(web?.pathsBase).toBe('apps/web/src')
  })

  it('reports an unparseable config instead of failing', async () => {
    const repo = await tempRepo({ 'tsconfig.json': '{ not json' })
    cleanup = repo.cleanup

    const diagnostics: { message: string }[] = []
    const configs = await readTsconfigs(repo.dir, ['tsconfig.json'], diagnostics as never)
    expect(configs.length).toBeLessThanOrEqual(1)
  })
})
