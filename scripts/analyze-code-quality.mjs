import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { analyzeCodeQuality } from '../src/code-quality.ts'

const root = process.cwd()
const sourceRoot = resolve(root, 'src')
const outputPath = resolve(root, 'test-results/code-quality-report.json')

async function collectSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const paths = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const fullPath = resolve(directory, entry.name)
    if (entry.isDirectory()) {
      paths.push(...await collectSourceFiles(fullPath))
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      paths.push(fullPath)
    }
  }
  return paths
}

try {
  const paths = await collectSourceFiles(sourceRoot)
  const files = await Promise.all(paths.map(async fullPath => ({
    path: relative(root, fullPath).split(sep).join('/'),
    content: await readFile(fullPath, 'utf8'),
  })))
  const report = analyzeCodeQuality(files, {
    ...(process.env.GITHUB_SHA ? { revision: process.env.GITHUB_SHA } : {}),
  })

  await mkdir(resolve(root, 'test-results'), { recursive: true })
  await writeFile(outputPath, JSON.stringify({ schemaVersion: 1, report }, null, 2) + '\n', 'utf8')

  console.log(
    `[code-quality] Analyzed ${report.fileCount} source files and ${report.totalLines} lines; ` +
    `${report.findings.length} review finding(s); weighted quality indicator ${report.averageQualityScore}/100.`,
  )
  for (const [severity, count] of Object.entries(report.severityCounts)) {
    if (count > 0) console.log(`[code-quality] ${severity}: ${count}`)
  }
  console.log(`[code-quality] Report written to ${relative(root, outputPath)}`)
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[code-quality] Could not analyze source files: ${message}`)
  process.exitCode = 1
}
