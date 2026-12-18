import path from 'node:path'

import { scanFixtureDirectory } from '../src/core/fixtureSanitizer.js'

const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve('tests/fixtures')
const violations = scanFixtureDirectory(targetDir)

if (violations.length > 0) {
  console.error(`Fixture check failed with ${violations.length} violation(s):`)
  for (const v of violations) {
    const loc = v.line !== null ? `:${v.line}` : ''
    console.error(`  - ${v.file}${loc} [${v.rule}] ${v.message}`)
  }
  process.exit(1)
}

console.log(`Fixture check passed (${targetDir})`)
