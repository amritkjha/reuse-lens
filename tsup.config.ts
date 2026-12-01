import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { bin: 'src/cli/bin.ts' },
  format: ['esm'],
  sourcemap: true,
  clean: true,
  target: 'node22',
})
