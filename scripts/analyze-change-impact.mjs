import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { analyzeChangeImpact } from '../src/change-impact.ts'

const root = process.cwd()
const outputPath = resolve(root, 'test-results/change-impact-report.json')
const sourceRoots = ['src', 'tests'].map(path => resolve(root, path))
const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

function runGit(args, allowFailure = false) {
  const result = spawnSync('git', args, {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) throw new Error('Could not start git: ' + result.error.message)
  if (result.status !== 0 && !allowFailure) {
    const detail = (result.stderr || result.stdout || '').trim().slice(-4000)
    throw new Error('git ' + args.join(' ') + ' failed with exit code ' + result.status + ':\n' + detail)
  }
  return { status: result.status ?? 1, output: result.stdout ?? '', error: result.error }
}

function relativePath(path) {
  return relative(root, path).split(sep).join('/')
}

function insideRepository(path) {
  const rel = relativePath(path)
  return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)
}

async function collectSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const paths = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const fullPath = resolve(directory, entry.name)
    if (entry.isDirectory()) {
      paths.push(...await collectSourceFiles(fullPath))
    } else if (
      entry.isFile() &&
      sourceExtensions.has(entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase()) &&
      !/\.d\.(?:ts|mts|cts)$/i.test(entry.name)
    ) {
      paths.push(fullPath)
    }
  }
  return paths
}

function readCompilerOptions() {
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json')
  if (!configPath) throw new Error('Could not find tsconfig.json')
  const config = ts.readConfigFile(configPath, ts.sys.readFile)
  if (config.error) {
    const message = ts.flattenDiagnosticMessageText(config.error.messageText, '\n')
    throw new Error('Could not read tsconfig.json: ' + message)
  }
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath))
  if (parsed.errors.length > 0) {
    const message = parsed.errors.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n')).join('\n')
    throw new Error('Could not parse tsconfig.json: ' + message)
  }
  return parsed.options
}

function relativeImportGuess(importerPath, specifier, knownPaths) {
  if (!specifier.startsWith('.')) return null
  const base = resolve(root, dirname(importerPath), specifier)
  const extension = base.slice(base.lastIndexOf('.')).toLowerCase()
  const stem = sourceExtensions.has(extension) ? base.slice(0, -extension.length) : base
  const candidates = [
    base,
    stem + '.ts',
    stem + '.tsx',
    stem + '.mts',
    stem + '.cts',
    stem + '.js',
    stem + '.jsx',
    resolve(stem, 'index.ts'),
    resolve(stem, 'index.tsx'),
    resolve(stem, 'index.mts'),
    resolve(stem, 'index.js'),
    resolve(stem, 'index.jsx'),
  ]
  const known = candidates.find(candidate => insideRepository(candidate) && knownPaths.has(relativePath(candidate)))
  if (known) return relativePath(known)
  const fallback = candidates.find(candidate => insideRepository(candidate))
  return fallback ? relativePath(fallback) : null
}

function collectDependencyEdges(files, compilerOptions) {
  const knownPaths = new Set(files.map(file => file.path))
  const edges = []
  for (const file of files) {
    const scriptKind = file.path.endsWith('.tsx') || file.path.endsWith('.jsx')
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, scriptKind)

    const addSpecifier = value => {
      if (!value || (!ts.isStringLiteralLike(value) && !ts.isNoSubstitutionTemplateLiteral(value))) return
      const resolved = ts.resolveModuleName(value.text, resolve(root, file.path), compilerOptions, ts.sys)
        .resolvedModule?.resolvedFileName
      if (resolved && insideRepository(resolved)) {
        const dependencyPath = relativePath(resolved)
        if (knownPaths.has(dependencyPath)) {
          edges.push({ fromPath: file.path, toPath: dependencyPath })
          return
        }
      }
      const guess = relativeImportGuess(file.path, value.text, knownPaths)
      if (guess) edges.push({ fromPath: file.path, toPath: guess })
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
  }
  return edges
}

function parseNameStatus(output) {
  const fields = output.split('\0').filter(Boolean)
  const changes = []
  const statusMap = { A: 'added', M: 'modified', D: 'removed', T: 'type-changed', U: 'unknown' }
  for (let index = 0; index < fields.length;) {
    const status = fields[index++] ?? 'unknown'
    const firstPath = fields[index++]
    if (!firstPath) continue
    if (status.startsWith('R') || status.startsWith('C')) {
      const nextPath = fields[index++]
      if (nextPath) changes.push({ path: nextPath, previousPath: firstPath, status: status.startsWith('R') ? 'renamed' : 'copied' })
    } else {
      changes.push({ path: firstPath, status: statusMap[status[0]] ?? 'unknown' })
    }
  }
  return changes
}

function parseNumstat(output) {
  const counts = new Map()
  for (const entry of output.split('\0')) {
    if (!entry) continue
    const firstTab = entry.indexOf('\t')
    const secondTab = entry.indexOf('\t', firstTab + 1)
    if (firstTab < 0 || secondTab < 0) continue
    const additions = entry.slice(0, firstTab)
    const deletions = entry.slice(firstTab + 1, secondTab)
    const path = entry.slice(secondTab + 1)
    if (!path) continue
    counts.set(path, {
      additions: /^\d+$/.test(additions) ? Number(additions) : 0,
      deletions: /^\d+$/.test(deletions) ? Number(deletions) : 0,
    })
  }
  return counts
}

function resolveRevisions() {
  const headInput = process.env.CHANGE_IMPACT_HEAD_SHA || process.env.GITHUB_SHA
  const headResult = headInput
    ? runGit(['rev-parse', '--verify', headInput + '^{commit}'], true)
    : runGit(['rev-parse', '--verify', 'HEAD^{commit}'])
  const head = headResult.output.trim()
  if (headResult.status !== 0 || !head) throw new Error('Could not resolve the change-impact head revision')

  let base = process.env.CHANGE_IMPACT_BASE_SHA?.trim() ?? ''
  if (!base || /^0+$/.test(base)) {
    const previous = runGit(['rev-parse', '--verify', head + '^'], true)
    base = previous.status === 0 ? previous.output.trim() : ''
  } else {
    const verified = runGit(['rev-parse', '--verify', base + '^{commit}'], true)
    if (verified.status !== 0) {
      throw new Error('Could not resolve base revision ' + base + '; fetch complete Git history before running change-impact analysis')
    }
    base = verified.output.trim()
  }
  return { base, head }
}

function readChanges(base, head) {
  const nameArgs = base
    ? ['diff', '--no-ext-diff', '--no-renames', '--name-status', '-z', base + '...' + head]
    : ['diff-tree', '--root', '--no-commit-id', '--no-renames', '--name-status', '-r', '-z', head]
  const statArgs = base
    ? ['diff', '--no-ext-diff', '--no-renames', '--numstat', '-z', base + '...' + head]
    : ['diff-tree', '--root', '--no-commit-id', '--no-renames', '--numstat', '-r', '-z', head]
  const names = runGit(nameArgs).output
  const stats = parseNumstat(runGit(statArgs).output)
  return parseNameStatus(names).map(change => ({
    ...change,
    ...(stats.get(change.path) ?? { additions: 0, deletions: 0 }),
  }))
}

async function readCoverageEvidence() {
  const filePath = resolve(root, 'coverage/coverage-summary.json')
  let text
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
  const summary = JSON.parse(text)
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
    throw new Error('coverage/coverage-summary.json must contain an object')
  }

  return Object.entries(summary)
    .filter(([path]) => path !== 'total')
    .map(([path, metrics]) => {
      const fullPath = isAbsolute(path) ? path : resolve(root, path)
      return {
        path: insideRepository(fullPath) ? relativePath(fullPath) : path,
        linesPct: typeof metrics?.lines?.pct === 'number' ? metrics.lines.pct : null,
        branchesPct: typeof metrics?.branches?.pct === 'number' ? metrics.branches.pct : null,
      }
    })
}

function discoverModuleRoots(files) {
  const names = new Set(['src'])
  for (const file of files) {
    const parts = file.path.split('/')
    if (parts[0] === 'src' && parts[1]) names.add(parts[1])
  }
  return [...names].sort().map(name => ({
    name,
    pathPrefix: name === 'src' ? 'src' : 'src/' + name,
  }))
}

async function main() {
  const [sourcePaths, testPaths] = await Promise.all(sourceRoots.map(collectSourceFiles))
  const paths = [...sourcePaths, ...testPaths].sort((a, b) => a.localeCompare(b))
  const files = await Promise.all(paths.map(async fullPath => ({
    path: relativePath(fullPath),
    content: await readFile(fullPath, 'utf8'),
  })))
  if (sourcePaths.length === 0) throw new Error('No source files were found under src/')
  if (testPaths.length === 0) throw new Error('No test files were found under tests/')

  const compilerOptions = readCompilerOptions()
  const dependencies = collectDependencyEdges(files, compilerOptions)
  const { base, head } = resolveRevisions()
  const changes = readChanges(base, head)
  const coverage = await readCoverageEvidence()
  const moduleRoots = discoverModuleRoots(files)
  const testFiles = files.map(file => file.path).filter(path => /(?:^|\/)[^/]+\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(path))

  const report = analyzeChangeImpact({
    changes,
    dependencies,
    testFiles,
    moduleRoots,
    criticalPaths: [
      { label: 'core orchestration', pathPrefix: 'src/core', weight: 25 },
      { label: 'worker execution', pathPrefix: 'src/executor', weight: 22 },
      { label: 'runtime composition', pathPrefix: 'src/app/runtime.ts', weight: 20 },
      { label: 'external source integrations', pathPrefix: 'src/sources', weight: 20 },
      { label: 'policy and authorization', pathPrefix: 'src/policy.ts', weight: 22 },
    ],
    coverage,
    ...(base ? { baseRevision: base } : {}),
    headRevision: head,
    generatedAt: new Date().toISOString(),
  })

  await mkdir(resolve(root, 'test-results'), { recursive: true })
  await writeFile(outputPath, JSON.stringify({
    schemaVersion: 1,
    analysis: 'static-import graph and changed paths',
    sourceFilesScanned: sourcePaths.length,
    testFilesScanned: testPaths.length,
    dependencyEdges: dependencies.length,
    coverageFilesUsed: coverage.length,
    report,
  }, null, 2) + '\n', 'utf8')

  console.log(
    '[change-impact] ' + report.summary.changedFileCount + ' changed file(s); ' +
    report.summary.impactedFileCount + ' impacted file(s); ' +
    report.summary.testTargetCount + ' suggested test file(s); ' +
    report.summary.impactedModuleCount + ' impacted module(s).',
  )
  console.log('[change-impact] Report written to test-results/change-impact-report.json')
  if (!report.complete) {
    console.error('[change-impact] The impact report is incomplete:')
    for (const diagnostic of report.diagnostics) console.error('- ' + diagnostic)
    process.exitCode = 1
  }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[change-impact] Could not analyze repository changes: ' + message)
  process.exitCode = 1
})
