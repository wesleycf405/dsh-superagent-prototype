import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { analyzeVersionInventory, compareVersionInventories } from '../src/version-intelligence.ts'

const root = process.cwd()
const generatedAt = new Date().toISOString()
const outputPath = resolve(root, 'test-results/version-intelligence-report.json')

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    shell: process.platform === 'win32',
  })
  if (result.error) throw new Error('Could not start ' + command + ': ' + result.error.message)
  return result
}

function readGitFile(revision, path) {
  if (!revision || /^0+$/.test(revision)) return null
  const result = run('git', ['show', revision + ':' + path])
  return result.status === 0 ? result.stdout : null
}

function parseManifest(text, label) {
  if (!text) throw new Error(label + ' package.json is unavailable')
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(label + ' package.json is invalid: ' + (error instanceof Error ? error.message : String(error)))
  }
}

function workflowVersion(text, key) {
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z-]+):\s*["']?([^\s'"#]+)/)
    if (match?.[1] === key) return match[2]
  }
  return null
}

function manifestPnpmVersion(manifest) {
  const match = typeof manifest.packageManager === 'string'
    ? manifest.packageManager.match(/^pnpm@(.+)$/)
    : null
  return match?.[1] ?? null
}

function pnpmRuntimeVersion() {
  const result = run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['--version'])
  if (result.status !== 0) {
    throw new Error('pnpm --version failed: ' + (result.stderr || result.stdout || '').trim())
  }
  return (result.stdout ?? '').trim()
}

function declarations(manifest) {
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
  const result = []
  for (const section of sections) {
    const values = manifest[section] ?? {}
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue
    for (const [name, specifier] of Object.entries(values).sort(([a], [b]) => a.localeCompare(b))) {
      if (typeof specifier === 'string' && specifier.trim()) result.push({ section, name, specifier })
    }
  }
  return result
}

function resolvedVersions(dependencyReport, section, name) {
  const packages = dependencyReport?.report?.packages
  if (!Array.isArray(packages)) return null
  const versions = [...new Set(packages
    .filter(pkg => pkg?.name === name && pkg.direct === true && Array.isArray(pkg.sections) && pkg.sections.includes(section))
    .map(pkg => pkg.version)
    .filter(version => typeof version === 'string' && version.trim()))].sort()
  return versions.length ? versions.join(', ') : null
}

function buildRecords(manifest, workflow, dependencyReport, runtime) {
  const nodePin = workflowVersion(workflow, 'node-version')
  const workflowPnpmPin = workflowVersion(workflow, 'version')
  const declaredPnpm = manifestPnpmVersion(manifest)
  const records = [
    {
      key: 'runtime:node',
      category: 'runtime',
      name: 'Node.js',
      declaredVersion: nodePin,
      resolvedVersion: runtime?.node ?? null,
      source: '.github/workflows/ci.yml and process.version',
    },
    {
      key: 'package-manager:pnpm:manifest',
      category: 'package-manager',
      name: 'pnpm runtime',
      declaredVersion: declaredPnpm,
      resolvedVersion: runtime?.pnpm ?? null,
      source: 'package.json packageManager and pnpm --version',
    },
    {
      key: 'package-manager:pnpm:workflow',
      category: 'package-manager',
      name: 'pnpm CI pin',
      declaredVersion: declaredPnpm,
      resolvedVersion: workflowPnpmPin,
      source: 'package.json packageManager and .github/workflows/ci.yml',
    },
    {
      key: 'constraint:node',
      category: 'constraint',
      name: 'Node.js engine range',
      declaredVersion: typeof manifest.engines?.node === 'string' ? manifest.engines.node : null,
      resolvedVersion: runtime?.node ?? null,
      source: 'package.json engines.node and process.version',
    },
  ]

  for (const entry of declarations(manifest)) {
    records.push({
      key: 'dependency:' + entry.section + ':' + entry.name,
      category: 'dependency',
      name: entry.name,
      declaredVersion: entry.specifier,
      resolvedVersion: resolvedVersions(dependencyReport, entry.section, entry.name),
      source: 'package.json and test-results/dependency-report.json',
    })
  }
  return records
}

try {
  const [manifestText, workflow] = await Promise.all([
    readFile(resolve(root, 'package.json'), 'utf8'),
    readFile(resolve(root, '.github/workflows/ci.yml'), 'utf8'),
  ])
  const manifest = parseManifest(manifestText, 'Current')
  const dependencyReport = JSON.parse(await readFile(resolve(root, 'test-results/dependency-report.json'), 'utf8'))
  if (!Array.isArray(dependencyReport?.report?.packages)) {
    throw new Error('The dependency report is missing its resolved package inventory')
  }

  const nodePin = workflowVersion(workflow, 'node-version')
  const workflowPnpmPin = workflowVersion(workflow, 'version')
  if (!nodePin || !workflowPnpmPin || !manifestPnpmVersion(manifest)) {
    throw new Error('Could not read the Node.js and pnpm pins from the manifest and CI workflow')
  }

  const actualNode = process.version.replace(/^v/, '')
  const actualPnpm = pnpmRuntimeVersion()
  const headRevision = process.env.CHANGE_IMPACT_HEAD_SHA || process.env.GITHUB_SHA || null
  const baseRevision = process.env.CHANGE_IMPACT_BASE_SHA || null
  const current = analyzeVersionInventory({
    ...(headRevision ? { revision: headRevision } : {}),
    generatedAt,
    records: buildRecords(manifest, workflow, dependencyReport, { node: actualNode, pnpm: actualPnpm }),
  })
  if (!current.complete) throw new Error('Current version inventory is invalid: ' + current.diagnostics.join('; '))

  let baseline = null
  let comparison = null
  const baseManifestText = readGitFile(baseRevision, 'package.json')
  const baseWorkflow = readGitFile(baseRevision, '.github/workflows/ci.yml')
  if (baseManifestText) {
    try {
      const baseManifest = parseManifest(baseManifestText, 'Base')
      baseline = analyzeVersionInventory({
        ...(baseRevision ? { revision: baseRevision } : {}),
        generatedAt,
        records: buildRecords(baseManifest, baseWorkflow ?? '', null, null),
      })
      comparison = compareVersionInventories(baseline, current)
    } catch (error) {
      console.warn('[versions] Baseline comparison unavailable: ' + (error instanceof Error ? error.message : String(error)))
    }
    if (!baseWorkflow) console.warn('[versions] Base CI workflow is unavailable; comparing manifest declarations only.')
  } else {
    console.warn('[versions] Base package manifest is unavailable; reporting the current inventory only.')
  }

  await mkdir(resolve(root, 'test-results'), { recursive: true })
  await writeFile(outputPath, JSON.stringify({
    schemaVersion: 1,
    packageManager: 'pnpm',
    registryQueried: false,
    generatedAt,
    baselineAvailable: baseline !== null,
    baselineWorkflowAvailable: Boolean(baseWorkflow),
    baseline,
    current,
    comparison,
  }, null, 2) + '\n', 'utf8')

  console.log(
    '[versions] Node.js ' + actualNode + '; pnpm ' + actualPnpm + '; ' +
    current.counts.records + ' version observations; ' + current.counts.findings + ' version drift finding(s).',
  )
  if (comparison) {
    console.log(
      '[versions] Baseline comparison: ' + comparison.counts.changed + ' changed; ' +
      comparison.counts.added + ' added; ' + comparison.counts.removed + ' removed; ' +
      comparison.counts.incomparable + ' incomparable.',
    )
  }
  console.log('[versions] Report written to ' + relative(root, outputPath))
  console.log('[versions] Registry checks not performed; no current, support, or security claims are made.')
} catch (error) {
  console.error('[versions] Could not analyze version intelligence: ' + (error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
}
