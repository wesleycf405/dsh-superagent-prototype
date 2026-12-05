import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'
import { analyzeDependencyGraph, buildDependencyAnalysisInput } from '../src/dependency-intelligence.ts'

const root = process.cwd()
const sourceRoot = resolve(root, 'src')
const outputPath = resolve(root, 'test-results/dependency-report.json')
const manifestPath = resolve(root, 'package.json')
const generatedAt = new Date().toISOString()
const builtins = new Set(builtinModules.flatMap(name => [name, name.replace(/^node:/, '')]))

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

function packageNameFromSpecifier(specifier) {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('#') ||
    specifier.startsWith('node:')
  ) return null
  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  return name && !builtins.has(name) ? name : null
}

function countImportsByPackage(files) {
  const sources = new Map()
  for (const file of files) {
    const scriptKind = file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, scriptKind)
    const names = new Set()

    const addSpecifier = value => {
      if (!value || (!ts.isStringLiteralLike(value) && !ts.isNoSubstitutionTemplateLiteral(value))) return
      const name = packageNameFromSpecifier(value.text)
      if (name) names.add(name)
    }

    const visit = node => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier) addSpecifier(node.moduleSpecifier)
      } else if (ts.isImportTypeNode(node)) {
        addSpecifier(node.argument.literal)
      } else if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1) {
          addSpecifier(node.arguments[0])
        } else if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'require' &&
          node.arguments.length === 1
        ) {
          addSpecifier(node.arguments[0])
        }
      }
      node.forEachChild(visit)
    }
    visit(source)

    for (const name of names) {
      const count = sources.get(name) ?? 0
      sources.set(name, count + 1)
    }
  }
  return Object.fromEntries([...sources.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

function runPnpmList() {
  const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const result = spawnSync(command, ['list', '--json', '--long', '--depth', 'Infinity', '--lockfile-only', '--exclude-peers'], {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  })
  if (result.error) throw new Error(`Could not start pnpm list: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().slice(-6000)
    throw new Error(`pnpm list failed with exit code ${result.status}:\n${detail}`)
  }
  const output = (result.stdout ?? '').trim()
  if (!output) throw new Error('pnpm list returned an empty JSON document')
  try {
    return JSON.parse(output)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`pnpm list returned invalid JSON: ${message}\n${output.slice(0, 2000)}`)
  }
}

try {
  const [manifestText, sourcePaths] = await Promise.all([
    readFile(manifestPath, 'utf8'),
    collectSourceFiles(sourceRoot),
  ])
  const manifest = JSON.parse(manifestText)
  const files = await Promise.all(sourcePaths.map(async fullPath => ({
    path: relative(root, fullPath).split(sep).join('/'),
    content: await readFile(fullPath, 'utf8'),
  })))

  console.log('[dependencies] Reading the resolved package tree from pnpm-lock.yaml...')
  const listing = runPnpmList()
  const staticImports = countImportsByPackage(files)
  const input = buildDependencyAnalysisInput(manifest, listing, staticImports, generatedAt)
  const report = analyzeDependencyGraph(input, {
    ...(process.env.GITHUB_SHA ? { revision: process.env.GITHUB_SHA } : {}),
    generatedAt,
  })

  await mkdir(resolve(root, 'test-results'), { recursive: true })
  await writeFile(outputPath, JSON.stringify({
    schemaVersion: 1,
    packageManager: 'pnpm',
    registryQueried: false,
    sourceFilesScanned: files.length,
    staticImportPackages: Object.keys(staticImports).length,
    report,
  }, null, 2) + '\n', 'utf8')

  console.log(
    `[dependencies] ${report.counts.resolvedPackages} packages; ` +
    `${report.counts.declaredDirect} direct declarations; ` +
    `${report.counts.transitiveEdges} transitive edges; ` +
    `${report.counts.duplicateVersions} additional installed versions.`,
  )
  for (const [severity, count] of Object.entries(
    report.findings.reduce((counts, finding) => {
      counts[finding.severity] = (counts[finding.severity] ?? 0) + 1
      return counts
    }, {}),
  ).sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`[dependencies] ${severity}: ${count}`)
  }
  console.log(`[dependencies] Report written to ${relative(root, outputPath)}`)
  console.log(`[dependencies] Registry checks not performed; ${report.registryEvidence.supplied} timestamped evidence item(s) supplied.`)

  if (!report.complete) {
    console.error('[dependencies] Required dependency graph resolution is incomplete:')
    for (const diagnostic of report.diagnostics) console.error(`- ${diagnostic}`)
    process.exitCode = 1
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[dependencies] Could not analyze the package graph: ${message}`)
  process.exitCode = 1
}
