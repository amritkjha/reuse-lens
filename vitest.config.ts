import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Fixtures contain their own *.test.tsx files as analysis input; never run them.
    include: ['test/**/*.test.ts'],
  },
})
