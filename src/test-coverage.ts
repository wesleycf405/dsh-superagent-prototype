/**
 * Pure coverage-report analysis for Istanbul/Vitest JSON summary reports.
 *
 * This module does not run tests or instrument code. It validates and aggregates
 * reports produced by a separately configured coverage provider.
 */

export const COVERAGE_METRICS = ['lines', 'statements', 'functions', 'branches'] as const
export type CoverageMetricName = typeof COVERAGE_METRICS[number]

export interface CoverageMetric {
  total: number
  covered: number
  skipped: number
  pct: number | null
}

export type CoverageMetricSet = Record<CoverageMetricName, CoverageMetric>

export interface CoverageFile {
  path: string
  module: string | null
  metrics: CoverageMetricSet
}

export interface CoverageModule {
  name: string
  fileCount: number
  metrics: CoverageMetricSet
}

export interface CoverageReport {
  revision?: string
  generatedAt: string
  complete: boolean
  fileCount: number
  unmappedFileCount: number
  metrics: CoverageMetricSet
  files: CoverageFile[]
  modules: CoverageModule[]
  diagnostics: string[]
}

export interface CoverageModuleRoot {
  name: string
  pathPrefix: string
}

export interface BuildCoverageOptions {
  revision?: string
  generatedAt?: string
  rootDir?: string
  moduleRoots?: readonly CoverageModuleRoot[]
}

export interface CoverageMetricDelta {
  percentagePoints: number | null
  before: CoverageMetric
  after: CoverageMetric
}

export interface CoverageFileDelta {
  path: string
  status: 'added' | 'removed' | 'changed' | 'unchanged'
  metrics: Record<CoverageMetricName, CoverageMetricDelta | null>
}

export interface CoverageComparison {
  beforeRevision?: string
  afterRevision?: string
  metrics: Record<CoverageMetricName, CoverageMetricDelta>
  files: CoverageFileDelta[]
}

export interface CoverageScenario {
  id: string
  description: string
  testFiles: readonly string[]
}

export interface CoverageScenarioGap {
  id: string
  description: string
  reason: 'no-test-linked' | 'linked-test-not-found'
  missingTestFiles: string[]
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizePath(value: string, rootDir?: string): string {
  let path = value.replace(/\\/g, '/').replace(/^\.\//, '')
  if (rootDir) {
    const root = rootDir.replace(/\\/g, '/').replace(/\/$/, '')
    if (path === root) path = ''
    else if (path.startsWith(`${root}/`)) path = path.slice(root.length + 1)
  }
  return path.replace(/\/+/g, '/')
}

function metricFrom(value: unknown): CoverageMetric | undefined {
  if (!isRecord(value)) return undefined
  const total = value.total
  const covered = value.covered
  const skipped = value.skipped ?? 0
  if (![total, covered, skipped].every(item => typeof item === 'number' && Number.isInteger(item) && item >= 0)) return undefined
  if ((covered as number) > (total as number) || (skipped as number) > (total as number)) return undefined
  return {
    total: total as number,
    covered: covered as number,
    skipped: skipped as number,
    pct: (total as number) === 0 ? null : Math.round(((covered as number) / (total as number)) * 10000) / 100,
  }
}

function metricSetFrom(value: unknown): CoverageMetricSet | undefined {
  if (!isRecord(value)) return undefined
  const entries = COVERAGE_METRICS.map(name => metricFrom(value[name]))
  if (entries.some(entry => entry === undefined)) return undefined
  return Object.fromEntries(COVERAGE_METRICS.map((name, index) => [name, entries[index]!])) as CoverageMetricSet
}

function emptyMetricSet(): CoverageMetricSet {
  return Object.fromEntries(COVERAGE_METRICS.map(name => [name, { total: 0, covered: 0, skipped: 0, pct: null }])) as CoverageMetricSet
}

function aggregate(files: readonly CoverageFile[]): CoverageMetricSet {
  const result = emptyMetricSet()
  for (const file of files) {
    for (const name of COVERAGE_METRICS) {
      result[name].total += file.metrics[name].total
      result[name].covered += file.metrics[name].covered
      result[name].skipped += file.metrics[name].skipped
    }
  }
  for (const name of COVERAGE_METRICS) {
    const metric = result[name]
    metric.pct = metric.total === 0 ? null : Math.round((metric.covered / metric.total) * 10000) / 100
  }
  return result
}

function sameCounts(left: CoverageMetricSet, right: CoverageMetricSet): boolean {
  return COVERAGE_METRICS.every(name => left[name].total === right[name].total && left[name].covered === right[name].covered && left[name].skipped === right[name].skipped)
}

function moduleForPath(path: string, roots: readonly CoverageModuleRoot[]): string | null {
  const matches = roots
    .map(root => ({ ...root, pathPrefix: normalizePath(root.pathPrefix).replace(/\/$/, '') }))
    .filter(root => path === root.pathPrefix || path.startsWith(`${root.pathPrefix}/`))
    .sort((a, b) => b.pathPrefix.length - a.pathPrefix.length)
  return matches[0]?.name ?? null
}

/**
 * Validates and aggregates an Istanbul-compatible coverage-summary JSON object.
 * Invalid file rows are reported as diagnostics and make the report incomplete.
 */
export function buildCoverageReport(input: unknown, options: BuildCoverageOptions = {}): CoverageReport {
  if (!isRecord(input) || !isRecord(input.total)) {
    throw new TypeError('Coverage summary must be an object with a total entry')
  }

  const diagnostics: string[] = []
  const declaredTotal = metricSetFrom(input.total)
  if (!declaredTotal) throw new TypeError('Coverage summary total must contain valid lines, statements, functions, and branches metrics')

  const files: CoverageFile[] = []
  for (const [rawPath, rawMetrics] of Object.entries(input)) {
    if (rawPath === 'total') continue
    const path = normalizePath(rawPath, options.rootDir)
    const metrics = metricSetFrom(rawMetrics)
    if (!path || !metrics) {
      diagnostics.push(`Ignored invalid coverage entry: ${rawPath || '(empty path)'}`)
      continue
    }
    files.push({ path, module: moduleForPath(path, options.moduleRoots ?? []), metrics })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))

  if (files.length === 0) diagnostics.push('No valid per-file coverage entries were found')
  const metrics = aggregate(files)
  if (files.length > 0 && !sameCounts(metrics, declaredTotal)) {
    diagnostics.push('The declared total does not match the sum of per-file coverage entries')
  }

  const moduleMap = new Map<string, CoverageFile[]>()
  for (const file of files) {
    if (!file.module) continue
    const group = moduleMap.get(file.module) ?? []
    group.push(file)
    moduleMap.set(file.module, group)
  }
  const modules = [...moduleMap.entries()]
    .map(([name, entries]) => ({ name, fileCount: entries.length, metrics: aggregate(entries) }))
    .sort((a, b) => a.name.localeCompare(b.name))

  return {
    ...(options.revision ? { revision: options.revision } : {}),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    complete: diagnostics.length === 0,
    fileCount: files.length,
    unmappedFileCount: files.filter(file => file.module === null).length,
    metrics,
    files,
    modules,
    diagnostics,
  }
}

function delta(before: CoverageMetric, after: CoverageMetric): CoverageMetricDelta {
  return {
    before,
    after,
    percentagePoints: before.pct === null || after.pct === null ? null : Math.round((after.pct - before.pct) * 100) / 100,
  }
}

/** Compares two reports by file path and reports percentage-point changes. */
export function compareCoverageReports(before: CoverageReport, after: CoverageReport): CoverageComparison {
  const beforeFiles = new Map(before.files.map(file => [file.path, file]))
  const afterFiles = new Map(after.files.map(file => [file.path, file]))
  const paths = [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])].sort()
  const files = paths.map(path => {
    const oldFile = beforeFiles.get(path)
    const newFile = afterFiles.get(path)
    const metrics = Object.fromEntries(COVERAGE_METRICS.map(name => [
      name,
      oldFile && newFile ? delta(oldFile.metrics[name], newFile.metrics[name]) : null,
    ])) as Record<CoverageMetricName, CoverageMetricDelta | null>
    const countsChanged = oldFile && newFile && COVERAGE_METRICS.some(name =>
      oldFile.metrics[name].total !== newFile.metrics[name].total ||
      oldFile.metrics[name].covered !== newFile.metrics[name].covered ||
      oldFile.metrics[name].skipped !== newFile.metrics[name].skipped)
    const status: CoverageFileDelta['status'] = !oldFile ? 'added' : !newFile ? 'removed' : countsChanged ? 'changed' : 'unchanged'
    return { path, status, metrics }
  })
  return {
    ...(before.revision ? { beforeRevision: before.revision } : {}),
    ...(after.revision ? { afterRevision: after.revision } : {}),
    metrics: Object.fromEntries(COVERAGE_METRICS.map(name => [name, delta(before.metrics[name], after.metrics[name])])) as Record<CoverageMetricName, CoverageMetricDelta>,
    files,
  }
}

/**
 * Finds scenario mappings that have no linked test or point to absent test files.
 * A linked file is evidence of a test reference, not proof that assertions are adequate.
 */
export function findCoverageScenarioGaps(
  scenarios: readonly CoverageScenario[],
  discoveredTestFiles: readonly string[],
  rootDir?: string,
): CoverageScenarioGap[] {
  const discovered = new Set(discoveredTestFiles.map(path => normalizePath(path, rootDir)))
  const gaps: CoverageScenarioGap[] = []
  for (const scenario of scenarios) {
    const linked = scenario.testFiles.map(path => normalizePath(path, rootDir)).filter(Boolean)
    if (linked.length === 0) {
      gaps.push({ id: scenario.id, description: scenario.description, reason: 'no-test-linked', missingTestFiles: [] })
      continue
    }
    const missingTestFiles = linked.filter(path => !discovered.has(path))
    if (missingTestFiles.length > 0) {
      gaps.push({ id: scenario.id, description: scenario.description, reason: 'linked-test-not-found', missingTestFiles })
    }
  }
  return gaps
}

export interface CoverageRiskProfile {
  path: string
  /** Expected impact if this file's behavior fails, on a 1–5 scale. */
  impact: number
  /** Recent change frequency, on a 1–5 scale. */
  changeFrequency: number
  securitySensitive: boolean
  integrationCritical: boolean
  /** Related failures or incidents observed in the chosen review window. */
  relatedFailures: number
}

export type CoverageRiskLevel = 'critical' | 'high' | 'moderate' | 'low'

export interface PrioritizedCoverageGap {
  path: string
  module: string | null
  score: number
  level: CoverageRiskLevel
  coverageGapPct: number
  uncovered: Record<CoverageMetricName, number>
  reasons: string[]
}

const GAP_WEIGHTS: Record<CoverageMetricName, number> = {
  lines: 15,
  statements: 15,
  functions: 15,
  branches: 55,
}

function coverageGapPct(metrics: CoverageMetricSet): number {
  let weightedGap = 0
  let availableWeight = 0
  for (const name of COVERAGE_METRICS) {
    const metric = metrics[name]
    if (metric.total === 0) continue
    availableWeight += GAP_WEIGHTS[name]
    weightedGap += ((metric.total - metric.covered) / metric.total) * GAP_WEIGHTS[name]
  }
  return availableWeight === 0 ? 0 : Math.round((weightedGap / availableWeight) * 10000) / 100
}

function validateRiskProfile(profile: CoverageRiskProfile): void {
  if (!profile.path.trim()) throw new TypeError('Coverage risk profile path must not be empty')
  if (!Number.isInteger(profile.impact) || profile.impact < 1 || profile.impact > 5) {
    throw new RangeError(`Coverage risk impact must be an integer from 1 to 5: ${profile.path}`)
  }
  if (!Number.isInteger(profile.changeFrequency) || profile.changeFrequency < 1 || profile.changeFrequency > 5) {
    throw new RangeError(`Coverage risk change frequency must be an integer from 1 to 5: ${profile.path}`)
  }
  if (typeof profile.securitySensitive !== 'boolean' || typeof profile.integrationCritical !== 'boolean') {
    throw new TypeError(`Coverage risk flags must be booleans: ${profile.path}`)
  }
  if (!Number.isInteger(profile.relatedFailures) || profile.relatedFailures < 0) {
    throw new RangeError(`Coverage risk related failures must be a non-negative integer: ${profile.path}`)
  }
}

/**
 * Ranks only files with uncovered items and an explicit risk profile.
 * The 0–100 score is an explainable prioritization aid, never a release gate.
 */
export function prioritizeCoverageGaps(
  report: CoverageReport,
  profiles: readonly CoverageRiskProfile[],
): PrioritizedCoverageGap[] {
  if (!report.complete) throw new Error('Cannot prioritize an incomplete coverage report')
  const files = new Map(report.files.map(file => [normalizePath(file.path), file]))
  const seen = new Set<string>()
  const ranked: PrioritizedCoverageGap[] = []

  for (const profile of profiles) {
    validateRiskProfile(profile)
    const path = normalizePath(profile.path)
    if (seen.has(path)) throw new Error(`Duplicate coverage risk profile: ${path}`)
    seen.add(path)
    const file = files.get(path)
    if (!file) throw new Error(`Coverage risk profile does not match a report file: ${path}`)

    const uncovered = Object.fromEntries(COVERAGE_METRICS.map(name => [
      name,
      Math.max(0, file.metrics[name].total - file.metrics[name].covered),
    ])) as Record<CoverageMetricName, number>
    if (COVERAGE_METRICS.every(name => uncovered[name] === 0)) continue

    const gapPct = coverageGapPct(file.metrics)
    const failureFactor = Math.min(profile.relatedFailures, 5)
    const score = Math.round((
      (profile.impact / 5) * 20 +
      (profile.changeFrequency / 5) * 15 +
      (profile.securitySensitive ? 15 : 0) +
      (profile.integrationCritical ? 15 : 0) +
      (failureFactor / 5) * 15 +
      (gapPct / 100) * 20
    ) * 100) / 100
    const level: CoverageRiskLevel = score >= 80 ? 'critical' : score >= 60 ? 'high' : score >= 35 ? 'moderate' : 'low'
    const reasons: string[] = []
    if (profile.impact >= 4) reasons.push(`High functional impact (${profile.impact}/5)`)
    if (profile.changeFrequency >= 4) reasons.push(`Frequent changes (${profile.changeFrequency}/5)`)
    if (profile.securitySensitive) reasons.push('Security-sensitive behavior')
    if (profile.integrationCritical) reasons.push('Critical external integration')
    if (profile.relatedFailures > 0) reasons.push(`${profile.relatedFailures} related failure(s) in the selected review window`)
    if (uncovered.branches > 0) reasons.push(`${uncovered.branches} uncovered branch(es)`)
    reasons.push(`Weighted coverage gap: ${gapPct.toFixed(2)}%`)

    ranked.push({ path, module: file.module, score, level, coverageGapPct: gapPct, uncovered, reasons })
  }

  return ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
}
