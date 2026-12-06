import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { analyzeOperations } from '../src/operations-intelligence.ts'

const root = process.cwd()
const generatedAt = new Date().toISOString()
const outputPath = resolve(root, 'test-results/operations-intelligence-report.json')

async function loadJson(path) {
  try {
    return { available: true, value: JSON.parse(await readFile(resolve(root, path), 'utf8')), error: null }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { available: false, value: null, error: 'Report file was not produced' }
    }
    return { available: true, value: null, error: error instanceof Error ? error.message : String(error) }
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function unwrap(loaded) {
  return object(loaded.value) && object(loaded.value.report) ? loaded.value.report : null
}

function evidence(id, name, path, loaded, report, metrics, successful = null) {
  const diagnostics = []
  if (loaded.error) diagnostics.push(loaded.error)
  if (!object(report)) diagnostics.push('Expected structured report data was not found')
  if (object(report) && Array.isArray(report.diagnostics)) diagnostics.push(...report.diagnostics.filter(value => typeof value === 'string'))
  return {
    id, name, path,
    available: loaded.available,
    complete: object(report) && report.complete === true,
    successful,
    generatedAt: object(report) && typeof report.generatedAt === 'string' ? report.generatedAt : null,
    revision: object(report) && typeof report.revision === 'string'
      ? report.revision
      : (object(report) && typeof report.headRevision === 'string' ? report.headRevision : null),
    baseRevision: object(report) && typeof report.baseRevision === 'string' ? report.baseRevision : null,
    metrics: object(report) ? metrics(report) : {},
    diagnostics,
  }
}

try {
  const paths = [
    'coverage/coverage-summary.json',
    'test-results/intelligence-summary.json',
    'test-results/code-quality-report.json',
    'test-results/dependency-report.json',
    'test-results/change-impact-report.json',
    'test-results/version-intelligence-report.json',
    'test-results/documentation-report.json',
  ]
  const files = await Promise.all(paths.map(loadJson))
  const [coverageFile, testsFile, qualityFile, dependencyFile, impactFile, versionFile, docsFile] = files
  const coverage = object(coverageFile.value) ? coverageFile.value : null
  const tests = unwrap(testsFile)
  const quality = unwrap(qualityFile)
  const dependency = unwrap(dependencyFile)
  const impactEnvelope = object(impactFile.value) ? impactFile.value : null
  const impact = object(impactEnvelope?.report) ? impactEnvelope.report : null
  const versionEnvelope = object(versionFile.value) ? versionFile.value : null
  const versions = object(versionEnvelope?.current) ? versionEnvelope.current : null
  const versionDelta = object(versionEnvelope?.comparison) ? versionEnvelope.comparison : null
  const docs = unwrap(docsFile)

  const total = object(coverage?.total) ? coverage.total : null
  const coverageMetric = key => object(total?.[key]) ? total[key] : null
  const coverageComplete = ['lines', 'statements', 'functions', 'branches']
    .every(key => typeof coverageMetric(key)?.pct === 'number')
  const coverageEvidence = {
    id: 'coverage',
    name: 'Coverage',
    path: paths[0],
    available: coverageFile.available,
    complete: coverageComplete,
    successful: null,
    generatedAt: null,
    revision: null,
    baseRevision: null,
    metrics: {
      files: coverage ? Math.max(0, Object.keys(coverage).length - 1) : null,
      linePct: num(coverageMetric('lines')?.pct),
      statementPct: num(coverageMetric('statements')?.pct),
      functionPct: num(coverageMetric('functions')?.pct),
      branchPct: num(coverageMetric('branches')?.pct),
    },
    diagnostics: coverageFile.error ? [coverageFile.error] : (coverageComplete ? [] : ['Coverage metrics are missing']),
  }

  const reports = [
    coverageEvidence,
    evidence('tests', 'Test run', paths[1], testsFile, tests, report => ({
      files: num(report.files),
      passed: num(report.testCounts?.passed),
      failed: num(report.testCounts?.failed),
      pending: num(report.testCounts?.pending),
      todo: num(report.testCounts?.todo),
      durationMs: num(report.durationMs),
    }), tests?.successful === true),
    evidence('code-quality', 'Code quality', paths[2], qualityFile, quality, report => ({
      files: num(report.fileCount),
      lines: num(report.totalLines),
      score: num(report.averageQualityScore),
      findings: Array.isArray(report.findings) ? report.findings.length : null,
    })),
    evidence('dependencies', 'Dependencies', paths[3], dependencyFile, dependency, report => ({
      packages: num(report.counts?.resolvedPackages),
      direct: num(report.counts?.declaredDirect),
      unresolvedDirect: num(report.counts?.unresolvedDirect),
      unresolvedTransitive: num(report.counts?.unresolvedTransitive),
      versionSplits: num(report.counts?.duplicateVersions),
    })),
    evidence('change-impact', 'Change impact', paths[4], impactFile, impact, report => ({
      changedFiles: num(report.summary?.changedFileCount),
      impactedFiles: num(report.summary?.impactedFileCount),
      testTargets: num(report.summary?.testTargetCount),
      impactedModules: num(report.summary?.impactedModuleCount),
      sourceFilesWithoutTests: num(report.summary?.changedSourceFilesWithoutTests),
    })),
    evidence('versions', 'Versions', paths[5], versionFile, versions, report => ({
      observations: num(report.counts?.records),
      driftFindings: num(report.counts?.findings),
      baselineChanges: num(versionDelta?.counts?.changed),
      baselineUncompared: num(versionDelta?.counts?.incomparable),
    })),
    evidence('documentation', 'Documentation', paths[6], docsFile, docs, report => ({
      markdownFiles: num(report.counts?.documents),
      internalLinks: num(report.counts?.internalLinks),
      brokenPaths: num(report.counts?.brokenLinks),
      missingAnchors: num(report.counts?.missingAnchors),
      templateLinks: num(report.counts?.placeholderLinks),
    })),
  ]

  const executionRevision = process.env.GITHUB_SHA || undefined
  const analysisHeadRevision = process.env.CHANGE_IMPACT_HEAD_SHA || undefined
  const report = analyzeOperations({
    generatedAt,
    ...(executionRevision ? { executionRevision } : {}),
    ...(analysisHeadRevision ? { analysisHeadRevision } : {}),
    reports,
  })
  await mkdir(resolve(root, 'test-results'), { recursive: true })
  await writeFile(outputPath, JSON.stringify({ schemaVersion: 1, report }, null, 2) + '\n', 'utf8')
  console.log('[operations] ' + report.counts.readyReports + '/' + report.counts.expectedReports + ' reports ready; status ' + report.overallStatus + '.')
  for (const entry of report.reports) {
    console.log('[operations] ' + entry.id + ': ' + entry.status + ' (' + entry.path + ')' + (entry.revision ? '; revision ' + entry.revision : ''))
  }
  console.log('[operations] Trend comparison unavailable without a previous report snapshot.')
  console.log('[operations] Report written to ' + relative(root, outputPath))
  for (const diagnostic of report.diagnostics) console.error('[operations] ' + diagnostic)
  if (!report.complete || report.overallStatus !== 'ready') process.exitCode = 1
} catch (error) {
  console.error('[operations] Could not aggregate CI reports: ' + (error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
}
