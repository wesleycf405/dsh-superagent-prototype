import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { analyzeDocumentation } from '../src/documentation-intelligence.ts'

const root = process.cwd()
const outputPath = resolve(root, 'test-results/documentation-report.json')
const skippedDirectories = new Set(['.git', 'node_modules', 'coverage', '.vitest', 'lib', '.artifacts', 'test-results'])

async function collectMarkdown(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const paths = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory() && skippedDirectories.has(entry.name)) continue
    const fullPath = resolve(directory, entry.name)
    if (entry.isDirectory()) paths.push(...await collectMarkdown(fullPath))
    else if (entry.isFile() && /\.(?:md|markdown)$/i.test(entry.name)) paths.push(fullPath)
  }
  return paths
}

function trackedFiles() {
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    shell: process.platform === 'win32',
  })
  if (result.error) throw new Error('Could not start git ls-files: ' + result.error.message)
  if (result.status !== 0) throw new Error('git ls-files failed: ' + (result.stderr || result.stdout || '').trim())
  return (result.stdout ?? '').split('\0').filter(Boolean)
}

try {
  const paths = await collectMarkdown(root)
  const documents = await Promise.all(paths.map(async fullPath => ({
    path: relative(root, fullPath).split(sep).join('/'),
    content: await readFile(fullPath, 'utf8'),
  })))
  const revision = process.env.CHANGE_IMPACT_HEAD_SHA || process.env.GITHUB_SHA || undefined
  const report = analyzeDocumentation({
    ...(revision ? { revision } : {}),
    generatedAt: new Date().toISOString(),
    documents,
    repositoryFiles: trackedFiles(),
  })
  await mkdir(resolve(root, 'test-results'), { recursive: true })
  await writeFile(outputPath, JSON.stringify({ schemaVersion: 1, report }, null, 2) + '\n', 'utf8')

  console.log(
    '[docs] ' + report.counts.documents + ' Markdown files; ' +
    report.counts.internalLinks + ' internal links; ' +
    report.counts.brokenLinks + ' broken paths; ' +
    report.counts.missingAnchors + ' missing anchors; ' +
    report.counts.placeholderLinks + ' template links skipped.',
  )
  console.log('[docs] Report written to ' + relative(root, outputPath))
  for (const diagnostic of report.diagnostics) console.error('[docs] ' + diagnostic)
  if (!report.complete) process.exitCode = 1
} catch (error) {
  console.error('[docs] Could not analyze documentation: ' + (error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
}
