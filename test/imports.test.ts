import { describe, expect, it } from 'vitest'
import { extractModuleFacts } from '../src/extract/imports.js'
import { parseSource } from '../src/parse/ast.js'

const facts = (code: string) => extractModuleFacts(parseSource('src/a.tsx', code), code)

describe('extractModuleFacts', () => {
  it('records the names each import takes', () => {
    const { imports } = facts(`
      import React, { useState as useS } from 'react'
      import * as utils from './utils'
      import type { User } from './types'
      import './styles.css'
      import { a } from './x'
      import { b } from './x'
    `)
    expect(imports).toEqual([
      { specifier: 'react', names: ['default', 'useState'] },
      { specifier: './utils', names: ['*'] },
      { specifier: './types', names: ['User'] },
      { specifier: './styles.css', names: [] },
      { specifier: './x', names: ['a', 'b'] },
    ])
  })

  it('records direct and two-step barrel re-exports', () => {
    const { reexports, imports } = facts(`
      export * from './all'
      export { Button, Card as Panel } from './ui'
      export { default as Hero } from './Hero'
      import Modal from './Modal'
      import { useX } from './hooks'
      export { Modal, useX as useY }
      export * as icons from './icons'
    `)
    expect(reexports).toEqual([
      { specifier: './all', star: true },
      {
        specifier: './ui',
        names: [
          { local: 'Button', exported: 'Button' },
          { local: 'Card', exported: 'Panel' },
        ],
      },
      { specifier: './Hero', names: [{ local: 'default', exported: 'Hero' }] },
      { specifier: './Modal', names: [{ local: 'default', exported: 'Modal' }] },
      { specifier: './hooks', names: [{ local: 'useX', exported: 'useY' }] },
    ])
    expect(imports.find((i) => i.specifier === './icons')).toEqual({
      specifier: './icons',
      names: ['*'],
    })
  })

  it('records dynamic import() and require() as namespace imports', () => {
    const { imports } = facts(`
      const Page = lazy(() => import('./pages/Page'))
      const cfg = require('./config')
    `)
    expect(imports).toEqual([
      { specifier: './pages/Page', names: ['*'] },
      { specifier: './config', names: ['*'] },
    ])
  })
})
