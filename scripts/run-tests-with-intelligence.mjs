import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { buildTestRunReport } from '../src/test-intelligence.ts'

const root = process.cwd()
const outputDir = resolve(root, 'test-results')
const rawReportPath = resolve(root, '.vitest/json/output.json')
const summaryPath = resolve(outputDir, 'intelligence-summary.json')

await Promise.all([
  mkdir(outputDir, { recursive: true }),
  mkdir(dirname(rawReportPath), { recursive: true }),
])
await Promise.all([rm(rawReportPath, { force: true }), rm(summaryPath, { force: true })])

console.log('[test-intelligence] Running Vitest with coverage and JSON reporting...')
const run = spawnSync('pnpm', ['exec', 'vitest', 'run', '--coverage'], {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

let exitCode = run.error ? 1 : (run.status ?? 1)
if (run.error) console.error(`[test-intelligence] Could not start Vitest: ${run.error.message}`)

try {
  const input = JSON.parse(await readFile(rawReportPath, 'utf8'))
  const report = buildTestRunReport(input, {
    ...(process.env.GITHUB_SHA ? { revision: process.env.GITHUB_SHA } : {}),
  })
  await writeFile(summaryPath, JSON.stringify({ schemaVersion: 1, report }, null, 2) + '\n', 'utf8')

  console.log(
    `[test-intelligence] ${report.testCounts.passed}/${report.testCounts.total} passed; ` +
    `${report.testCounts.failed} failed; ${report.testCounts.pending} pending; ` +
    `${report.testCounts.todo} todo across ${report.files} files.`,
  )
  if (!report.complete) {
    console.error('[test-intelligence] The JSON report is incomplete:')
    for (const diagnostic of report.diagnostics) console.error(`- ${diagnostic}`)
    if (exitCode === 0) exitCode = 1
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[test-intelligence] Could not analyze Vitest JSON report: ${message}`)
  if (exitCode === 0) exitCode = 1
}

process.exitCode = exitCode
