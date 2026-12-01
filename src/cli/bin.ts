#!/usr/bin/env node
import { createProgram } from './program.js'

createProgram()
  .parseAsync()
  .catch((error: unknown) => {
    console.error(String(error))
    process.exitCode = 1
  })
