import { posix } from 'node:path'

export type ChangeImpactStatus = 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'type-changed' | 'unknown'
export type ChangeImpactSeverity = 'critical' | 'high' | 'medium' | 'low'

export interface ChangeImpactChange {
  path: string
  status: ChangeImpactStatus
  additions?: number
  deletions?: number
  previousPath?: string
}

export interface SourceDependencyEdge {
  fromPath: string
  toPath: string
}

export interface ChangeImpactModuleRoot {
  name: string
  pathPrefix: string
}

export interface ChangeImpactCriticalPath {
  label: string
  pathPrefix: string
  weight?: number
}

export interface ChangeImpactCoverageEvidence {
  path: string
  linesPct?: number | null
  branchesPct?: number | null
}

export interface ChangeImpactInput {
  changes: readonly ChangeImpactChange[]
  dependencies?: readonly SourceDependencyEdge[]
  testFiles?: readonly string[]
  moduleRoots?: readonly ChangeImpactModuleRoot[]
  criticalPaths?: readonly ChangeImpactCriticalPath[]
  coverage?: readonly ChangeImpactCoverageEvidence[]
  baseRevision?: string
  headRevision?: string
  generatedAt?: string
}

export interface ChangedPathImpact {
  path: string
  status: ChangeImpactStatus
  additions: number
  deletions: number
  module: string | null
  score: number
  severity: ChangeImpactSeverity
  dependentSourceCount: number
  candidateTestCount: number
  coveragePct: number | null
  criticalPath: string | null
  reasons: string[]
}

export interface ImpactedFile {
  path: string
  relation: 'changed' | 'dependent'
  depth: number
  module: string | null
  isTest: boolean
  score: number
  severity: ChangeImpactSeverity
  changedPaths: string[]
}

export interface ChangeImpactTestTarget {
  path: string
  changedPaths: string[]
  priorityScore: number
  severity: ChangeImpactSeverity
  reason: string
}

export interface ChangeImpactModule {
  name: string
  changedFileCount: number
  dependentFileCount: number
  testTargetCount: number
  score: number
  severity: ChangeImpactSeverity
}

export interface ChangeImpactFinding {
  id: string
  path: string
  ruleId: string
  severity: ChangeImpactSeverity
  message: string
  evidence: string
  recommendation: string
  confidence: 'high' | 'medium' | 'low'
}

export interface ChangeImpactReport {
  baseRevision?: string
  headRevision?: string
  generatedAt: string
  complete: boolean
  summary: {
    changedFileCount: number
    impactedFileCount: number
    impactedModuleCount: number
    testTargetCount: number
    changedSourceFilesWithoutTests: number
  }
  changes: ChangedPathImpact[]
  impactedFiles: ImpactedFile[]
  testsToRun: ChangeImpactTestTarget[]
  modules: ChangeImpactModule[]
  findings: ChangeImpactFinding[]
  diagnostics: string[]
}

interface NormalizedChange extends ChangeImpactChange {
  path: string
  additions: number
  deletions: number
}

interface RelatedPath {
  path: string
  depth: number
}

const STATUSES: ChangeImpactStatus[] = ['added', 'modified', 'removed', 'renamed', 'copied', 'type-changed', 'unknown']
const SEVERITIES: ChangeImpactSeverity[] = ['critical', 'high', 'medium', 'low']

function normalizePath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const slashed = value.trim().replace(/\\/g, '/').replace(/^\.\/+/, '')
  if (!slashed || slashed.startsWith('/') || /^[a-zA-Z]:\//.test(slashed)) return null
  const normalized = posix.normalize(slashed)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null
  return normalized
}

function isCodePath(path: string): boolean {
  return /^src\/.+\.(?:[cm]?[jt]sx?)$/i.test(path)
}

function looksLikeTest(path: string): boolean {
  return /(?:^|\/)[^/]+\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(path)
}

function isTestPath(path: string, explicitTests: ReadonlySet<string>): boolean {
  return explicitTests.has(path) || looksLikeTest(path)
}

function severityFor(score: number): ChangeImpactSeverity {
  if (score >= 80) return 'critical'
  if (score >= 60) return 'high'
  if (score >= 35) return 'medium'
  return 'low'
}

function severityOrder(severity: ChangeImpactSeverity): number {
  return SEVERITIES.indexOf(severity)
}

function pathMatches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/')
}

function moduleFor(path: string, roots: readonly ChangeImpactModuleRoot[]): string | null {
  const root = roots.find(item => pathMatches(path, item.pathPrefix))
  return root?.name ?? null
}

function validPercentage(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

function coveragePercentage(evidence: ChangeImpactCoverageEvidence | undefined): number | null {
  if (!evidence) return null
  const lines = validPercentage(evidence.linesPct) ? evidence.linesPct : null
  const branches = validPercentage(evidence.branchesPct) ? evidence.branchesPct : null
  if (lines === null && branches === null) return null
  const value = lines !== null && branches !== null
    ? lines * 0.7 + branches * 0.3
    : lines ?? branches
  if (value === null) return null
  return Math.round(value * 100) / 100
}

function validateInput(input: ChangeImpactInput): string[] {
  const diagnostics: string[] = []
  if (!input || typeof input !== 'object') return ['Change impact input must be an object']
  if (!Array.isArray(input.changes)) diagnostics.push('Change list must be an array')

  const changePaths = new Set<string>()
  for (const change of Array.isArray(input.changes) ? input.changes : []) {
    const path = normalizePath(change?.path)
    if (!path) diagnostics.push('A changed file has an empty or invalid repository path')
    else if (changePaths.has(path)) diagnostics.push('Duplicate changed file path: ' + path)
    else changePaths.add(path)

    if (!change || !STATUSES.includes(change.status)) diagnostics.push('A changed file has an invalid status')
    for (const [label, value] of [['additions', change?.additions], ['deletions', change?.deletions]] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        diagnostics.push('Changed file ' + label + ' must be a non-negative integer')
      }
    }
    if (change?.previousPath !== undefined && !normalizePath(change.previousPath)) {
      diagnostics.push('A renamed file has an invalid previous path')
    }
  }

  const dependencies = input.dependencies ?? []
  if (!Array.isArray(dependencies)) diagnostics.push('Dependency edges must be an array')
  else {
    for (const edge of dependencies) {
      if (!normalizePath(edge?.fromPath) || !normalizePath(edge?.toPath)) {
        diagnostics.push('A source dependency edge has an empty or invalid path')
      }
    }
  }

  const testFiles = input.testFiles ?? []
  if (!Array.isArray(testFiles)) diagnostics.push('Test file paths must be an array')
  else {
    for (const path of testFiles) {
      if (!normalizePath(path)) diagnostics.push('A test file has an empty or invalid repository path')
    }
  }

  const roots = input.moduleRoots ?? []
  if (!Array.isArray(roots)) diagnostics.push('Module roots must be an array')
  else {
    for (const root of roots) {
      if (!root || typeof root.name !== 'string' || !root.name.trim() || !normalizePath(root.pathPrefix)) {
        diagnostics.push('A module root has an empty name or invalid path prefix')
      }
    }
  }

  const criticalPaths = input.criticalPaths ?? []
  if (!Array.isArray(criticalPaths)) diagnostics.push('Critical path rules must be an array')
  else {
    for (const rule of criticalPaths) {
      if (!rule || typeof rule.label !== 'string' || !rule.label.trim() || !normalizePath(rule.pathPrefix)) {
        diagnostics.push('A critical path rule has an empty label or invalid path prefix')
      }
      if (rule?.weight !== undefined && (!Number.isInteger(rule.weight) || rule.weight < 1 || rule.weight > 25)) {
        diagnostics.push('Critical path weights must be integers from 1 to 25')
      }
    }
  }

  const coverage = input.coverage ?? []
  if (!Array.isArray(coverage)) diagnostics.push('Coverage evidence must be an array')
  else {
    const seenCoveragePaths = new Set<string>()
    for (const item of coverage) {
      const path = normalizePath(item?.path)
      if (!path) diagnostics.push('Coverage evidence has an empty or invalid repository path')
      else if (seenCoveragePaths.has(path)) diagnostics.push('Duplicate coverage evidence path: ' + path)
      else seenCoveragePaths.add(path)
      for (const [label, value] of [['lines', item?.linesPct], ['branches', item?.branchesPct]] as const) {
        if (value !== undefined && value !== null && !validPercentage(value)) {
          diagnostics.push('Coverage ' + label + ' percentages must be between 0 and 100')
        }
      }
    }
  }

  if (input.generatedAt !== undefined && (typeof input.generatedAt !== 'string' || !Number.isFinite(Date.parse(input.generatedAt)))) {
    diagnostics.push('generatedAt must be a valid date')
  }
  return [...new Set(diagnostics)]
}

function collectDependents(path: string, reverse: ReadonlyMap<string, ReadonlySet<string>>): RelatedPath[] {
  const found: RelatedPath[] = []
  const seen = new Set<string>([path])
  const queue: RelatedPath[] = [{ path, depth: 0 }]
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!
    const importers = [...(reverse.get(current.path) ?? [])].sort((a, b) => a.localeCompare(b))
    for (const importer of importers) {
      if (seen.has(importer)) continue
      seen.add(importer)
      const related = { path: importer, depth: current.depth + 1 }
      found.push(related)
      queue.push(related)
    }
  }
  return found
}

function addFinding(
  findings: ChangeImpactFinding[],
  path: string,
  ruleId: string,
  severity: ChangeImpactSeverity,
  message: string,
  evidence: string,
  recommendation: string,
  confidence: ChangeImpactFinding['confidence'],
): void {
  findings.push({
    id: ruleId + ':' + path,
    path,
    ruleId,
    severity,
    message,
    evidence,
    recommendation,
    confidence,
  })
}

/**
 * Ranks changed paths and suggests test targets from the reverse source-import
 * graph. Scores and findings are review aids; they are not release gates.
 */
export function analyzeChangeImpact(input: ChangeImpactInput): ChangeImpactReport {
  const diagnostics = validateInput(input)
  const rawChanges = Array.isArray(input?.changes) ? input.changes : []
  const normalizedChanges: NormalizedChange[] = []
  for (const change of rawChanges) {
    const path = normalizePath(change?.path)
    if (!path || !STATUSES.includes(change.status)) continue
    normalizedChanges.push({
      ...change,
      path,
      additions: change.additions ?? 0,
      deletions: change.deletions ?? 0,
    })
  }
  normalizedChanges.sort((a, b) => a.path.localeCompare(b.path))

  const reverse = new Map<string, Set<string>>()
  for (const edge of Array.isArray(input?.dependencies) ? input.dependencies : []) {
    const fromPath = normalizePath(edge?.fromPath)
    const toPath = normalizePath(edge?.toPath)
    if (!fromPath || !toPath) continue
    const importers = reverse.get(toPath) ?? new Set<string>()
    importers.add(fromPath)
    reverse.set(toPath, importers)
  }

  const explicitTests = new Set<string>()
  for (const path of Array.isArray(input?.testFiles) ? input.testFiles : []) {
    const normalized = normalizePath(path)
    if (normalized) explicitTests.add(normalized)
  }
  const roots = (Array.isArray(input?.moduleRoots) ? input.moduleRoots : [])
    .map(root => ({ name: typeof root?.name === 'string' ? root.name : '', pathPrefix: normalizePath(root?.pathPrefix) }))
    .filter((root): root is { name: string; pathPrefix: string } => Boolean(root.pathPrefix))
    .sort((a, b) => b.pathPrefix.length - a.pathPrefix.length || a.name.localeCompare(b.name))
  const criticalPaths = (Array.isArray(input?.criticalPaths) ? input.criticalPaths : [])
    .map(rule => ({
      label: typeof rule?.label === 'string' ? rule.label : '',
      pathPrefix: normalizePath(rule?.pathPrefix),
      weight: typeof rule?.weight === 'number' && Number.isInteger(rule.weight) && rule.weight >= 1 && rule.weight <= 25 ? rule.weight : 15,
    }))
    .filter((rule): rule is { label: string; pathPrefix: string; weight: number } => Boolean(rule.pathPrefix))
    .sort((a, b) => b.weight - a.weight || b.pathPrefix.length - a.pathPrefix.length || a.label.localeCompare(b.label))
  const coverageByPath = new Map<string, ChangeImpactCoverageEvidence>()
  for (const item of Array.isArray(input?.coverage) ? input.coverage : []) {
    const path = normalizePath(item?.path)
    if (path && !coverageByPath.has(path)) coverageByPath.set(path, item)
  }

  const changes: ChangedPathImpact[] = []
  const testsByChange = new Map<string, Map<string, number>>()
  const dependentsByChange = new Map<string, RelatedPath[]>()
  const findings: ChangeImpactFinding[] = []

  for (const change of normalizedChanges) {
    const dependents = collectDependents(change.path, reverse)
    dependentsByChange.set(change.path, dependents)
    const isSource = isCodePath(change.path)
    const sourceDependents = dependents.filter(item => isCodePath(item.path) && !isTestPath(item.path, explicitTests))
    const testDepths = new Map<string, number>()
    if (isTestPath(change.path, explicitTests)) testDepths.set(change.path, 0)
    for (const item of dependents) {
      if (isTestPath(item.path, explicitTests)) {
        testDepths.set(item.path, Math.min(testDepths.get(item.path) ?? Number.POSITIVE_INFINITY, item.depth))
      }
    }
    testsByChange.set(change.path, testDepths)

    const evidence = coverageByPath.get(change.path)
    const coveragePct = coveragePercentage(evidence)
    const changedLines = change.additions + change.deletions
    const sizeScore = Math.min(20, Math.ceil(changedLines / 10))
    const fanOutScore = Math.min(25, sourceDependents.length * 5)
    const lowCoverageScore = coveragePct === null
      ? 0
      : Math.min(15, Math.round((Math.max(0, 80 - coveragePct) / 80) * 15))
    const missingTestsScore = isSource && testDepths.size === 0 ? 10 : 0
    const criticalPath = criticalPaths.find(rule => pathMatches(change.path, rule.pathPrefix)) ?? null
    const score = Math.min(100, 10 + sizeScore + fanOutScore + lowCoverageScore + missingTestsScore + (criticalPath?.weight ?? 0))
    const reasons = ['Changed path: ' + change.status]
    if (changedLines > 0) reasons.push(change.additions + ' line(s) added and ' + change.deletions + ' removed')
    if (sourceDependents.length > 0) reasons.push(sourceDependents.length + ' dependent source file(s)')
    if (testDepths.size > 0) reasons.push(testDepths.size + ' candidate test file(s) found through imports')
    if (missingTestsScore > 0) reasons.push('No test target found through the detected import graph')
    if (criticalPath) reasons.push('Critical path: ' + criticalPath.label)
    if (coveragePct !== null) reasons.push('Weighted line/branch coverage evidence: ' + coveragePct.toFixed(2) + '%')

    const impact: ChangedPathImpact = {
      path: change.path,
      status: change.status,
      additions: change.additions,
      deletions: change.deletions,
      module: moduleFor(change.path, roots),
      score,
      severity: severityFor(score),
      dependentSourceCount: sourceDependents.length,
      candidateTestCount: testDepths.size,
      coveragePct,
      criticalPath: criticalPath?.label ?? null,
      reasons,
    }
    changes.push(impact)

    if (criticalPath) {
      addFinding(
        findings,
        change.path,
        'critical-path-changed',
        criticalPath.weight >= 25 ? 'critical' : 'high',
        'A configured critical path changed',
        criticalPath.label + ' (' + change.path + ')',
        'Prioritize integration and failure-path checks for this area.',
        'high',
      )
    }
    if (sourceDependents.length >= 3) {
      addFinding(
        findings,
        change.path,
        'high-fanout-change',
        sourceDependents.length >= 5 ? 'high' : 'medium',
        'The changed source file has several downstream dependents',
        sourceDependents.length + ' source file(s) import it directly or transitively',
        'Review the dependent modules and include focused integration tests.',
        'high',
      )
    }
    if (isSource && testDepths.size === 0) {
      addFinding(
        findings,
        change.path,
        'no-test-target-found',
        'medium',
        'No test target was found through the detected imports',
        'No test file in the scanned graph depends on this changed source path',
        'Add or identify tests for the changed behavior; dynamic imports and aliases may not be visible to the scanner.',
        'medium',
      )
    }
    if (coveragePct !== null && coveragePct < 70) {
      addFinding(
        findings,
        change.path,
        'low-coverage-changed-file',
        'medium',
        'The changed source file has low measured line/branch coverage',
        'Weighted line/branch coverage is ' + coveragePct.toFixed(2) + '%',
        'Review uncovered lines and branches and add behavior-focused tests where useful.',
        'medium',
      )
    }
    if (changedLines >= 100) {
      addFinding(
        findings,
        change.path,
        'large-change',
        'medium',
        'The changed path has a large line-count change',
        changedLines + ' lines added or removed',
        'Review the change in smaller behavioral sections and confirm its test coverage.',
        'high',
      )
    }
  }

  const impactByPath = new Map<string, {
    path: string
    relation: 'changed' | 'dependent'
    depth: number
    module: string | null
    isTest: boolean
    score: number
    changedPaths: Set<string>
  }>()
  for (const change of changes) {
    const related = [{ path: change.path, depth: 0 }, ...(dependentsByChange.get(change.path) ?? [])]
    for (const item of related) {
      const isTest = isTestPath(item.path, explicitTests)
      const candidateScore = Math.max(0, change.score - item.depth * 2)
      const prior = impactByPath.get(item.path)
      if (prior) {
        prior.relation = prior.relation === 'changed' || item.depth === 0 ? 'changed' : 'dependent'
        prior.depth = Math.min(prior.depth, item.depth)
        prior.score = Math.max(prior.score, candidateScore)
        prior.changedPaths.add(change.path)
      } else {
        impactByPath.set(item.path, {
          path: item.path,
          relation: item.depth === 0 ? 'changed' : 'dependent',
          depth: item.depth,
          module: moduleFor(item.path, roots),
          isTest,
          score: candidateScore,
          changedPaths: new Set([change.path]),
        })
      }
    }
  }

  const impactedFiles: ImpactedFile[] = [...impactByPath.values()]
    .map(item => ({
      path: item.path,
      relation: item.relation,
      depth: item.depth,
      module: item.module,
      isTest: item.isTest,
      score: item.score,
      severity: severityFor(item.score),
      changedPaths: [...item.changedPaths].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => b.score - a.score || a.depth - b.depth || a.path.localeCompare(b.path))

  const testTargetsByPath = new Map<string, { changedPaths: Set<string>; priorityScore: number }>()
  for (const change of changes) {
    for (const [path, depth] of testsByChange.get(change.path) ?? []) {
      const prior = testTargetsByPath.get(path) ?? { changedPaths: new Set<string>(), priorityScore: 0 }
      prior.changedPaths.add(change.path)
      prior.priorityScore = Math.max(prior.priorityScore, Math.max(0, change.score - depth * 2))
      testTargetsByPath.set(path, prior)
    }
  }
  const testsToRun: ChangeImpactTestTarget[] = [...testTargetsByPath.entries()]
    .map(([path, item]) => ({
      path,
      changedPaths: [...item.changedPaths].sort((a, b) => a.localeCompare(b)),
      priorityScore: item.priorityScore,
      severity: severityFor(item.priorityScore),
      reason: 'Imports changed behavior directly or through a dependent source file',
    }))
    .sort((a, b) => b.priorityScore - a.priorityScore || a.path.localeCompare(b.path))

  const moduleData = new Map<string, { changed: Set<string>; dependents: Set<string>; tests: Set<string>; score: number }>()
  const ensureModule = (name: string) => {
    const value = moduleData.get(name) ?? { changed: new Set<string>(), dependents: new Set<string>(), tests: new Set<string>(), score: 0 }
    moduleData.set(name, value)
    return value
  }
  for (const item of impactedFiles) {
    if (!item.module || item.isTest) continue
    const group = ensureModule(item.module)
    if (item.relation === 'changed') group.changed.add(item.path)
    else group.dependents.add(item.path)
    group.score = Math.max(group.score, item.score)
  }
  for (const change of changes) {
    if (!change.module) continue
    const group = ensureModule(change.module)
    for (const path of testsByChange.get(change.path)?.keys() ?? []) group.tests.add(path)
  }
  const modules: ChangeImpactModule[] = [...moduleData.entries()]
    .map(([name, item]) => ({
      name,
      changedFileCount: item.changed.size,
      dependentFileCount: item.dependents.size,
      testTargetCount: item.tests.size,
      score: item.score,
      severity: severityFor(item.score),
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))

  const changedSourceFilesWithoutTests = changes.filter(change =>
    isCodePath(change.path) && (testsByChange.get(change.path)?.size ?? 0) === 0,
  ).length

  findings.sort((a, b) =>
    severityOrder(a.severity) - severityOrder(b.severity) ||
    a.path.localeCompare(b.path) ||
    a.ruleId.localeCompare(b.ruleId),
  )

  return {
    ...(typeof input?.baseRevision === 'string' && input.baseRevision ? { baseRevision: input.baseRevision } : {}),
    ...(typeof input?.headRevision === 'string' && input.headRevision ? { headRevision: input.headRevision } : {}),
    generatedAt: typeof input?.generatedAt === 'string' ? input.generatedAt : new Date().toISOString(),
    complete: diagnostics.length === 0,
    summary: {
      changedFileCount: changes.length,
      impactedFileCount: impactedFiles.length,
      impactedModuleCount: modules.length,
      testTargetCount: testsToRun.length,
      changedSourceFilesWithoutTests,
    },
    changes,
    impactedFiles,
    testsToRun,
    modules,
    findings,
    diagnostics,
  }
}
