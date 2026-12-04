/**
 * Test-run intelligence for Jest-compatible JSON reports emitted by Vitest.
 *
 * This module is deliberately pure: it validates a report, classifies its
 * observed outcomes, compares two runs, and flags potential flaky tests across
 * multiple runs. It does not execute tests or mutate source/test files.
 */

export type TestCaseStatus = 'passed' | 'failed' | 'pending' | 'todo'
export type TestSuiteStatus = 'passed' | 'failed' | 'pending' | 'unknown'

export interface TestLocation {
  line: number
  column: number
}

export interface TestCaseResult {
  id: string
  file: string
  fullName: string
  title: string
  status: TestCaseStatus
  durationMs: number | null
  failureMessages: string[]
  location: TestLocation | null
}

export interface TestSuiteResult {
  file: string
  status: TestSuiteStatus
  total: number
  passed: number
  failed: number
  pending: number
  todo: number
  durationMs: number | null
  message: string
}

export interface TestCounts {
  total: number
  passed: number
  failed: number
  pending: number
  todo: number
}

export interface TestSuiteCounts {
  total: number
  passed: number
  failed: number
  pending: number
}

/** Vitest's nested describe/suite counters; these are not the same as test file results. */
export interface FrameworkSuiteCounts {
  total: number
  passed: number
  failed: number
  pending: number
}

export interface TestRunReport {
  revision?: string
  generatedAt: string
  complete: boolean
  successful: boolean
  reportedSuccess: boolean
  startedAt: number
  testCounts: TestCounts
  /** Counts of result files, one result per test file. */
  suiteCounts: TestSuiteCounts
  /** Counts of nested suites as reported by Vitest; may be greater than the file count. */
  frameworkSuiteCounts: FrameworkSuiteCounts
  durationMs: number | null
  files: number
  cases: TestCaseResult[]
  suites: TestSuiteResult[]
  diagnostics: string[]
}

export interface BuildTestRunOptions {
  revision?: string
  generatedAt?: string
  rootDir?: string
}

export type TestCaseChangeStatus = 'added' | 'removed' | 'regression' | 'resolved' | 'changed' | 'unchanged'

export interface TestCaseChange {
  id: string
  file: string
  fullName: string
  before: TestCaseStatus | null
  after: TestCaseStatus | null
  status: TestCaseChangeStatus
  failureMessages: string[]
}

export interface TestRunComparison {
  beforeRevision?: string
  afterRevision?: string
  before: TestCounts
  after: TestCounts
  failedDelta: number
  newFailures: TestCaseChange[]
  resolvedFailures: TestCaseChange[]
  added: TestCaseChange[]
  removed: TestCaseChange[]
  otherChanges: TestCaseChange[]
}

export interface PotentiallyFlakyTest {
  id: string
  file: string
  fullName: string
  runsObserved: number
  passedRuns: number
  failedRuns: number
  statuses: Array<'passed' | 'failed'>
  assessment: 'potentially-flaky'
  reason: string
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function count(value: unknown, field: string, diagnostics: string[]): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    diagnostics.push(`Invalid or missing test report count: ${field}`)
    return 0
  }
  return value
}

function optionalCount(value: unknown, field: string, diagnostics: string[]): number {
  return value === undefined ? 0 : count(value, field, diagnostics)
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

function nullableDuration(value: unknown, label: string, diagnostics: string[]): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    diagnostics.push(`Invalid test duration: ${label}`)
    return null
  }
  return value
}

function caseStatus(value: unknown): TestCaseStatus | undefined {
  if (value === 'passed' || value === 'failed' || value === 'todo') return value
  if (value === 'pending' || value === 'skipped' || value === 'disabled') return 'pending'
  return undefined
}

function suiteStatus(value: unknown): TestSuiteStatus | undefined {
  if (value === 'passed' || value === 'failed' || value === 'pending') return value
  return undefined
}

function sumCounts(cases: readonly TestCaseResult[]): TestCounts {
  return cases.reduce<TestCounts>((counts, test) => {
    counts.total += 1
    counts[test.status] += 1
    return counts
  }, { total: 0, passed: 0, failed: 0, pending: 0, todo: 0 })
}

function suiteCountTotals(suites: readonly TestSuiteResult[]): TestSuiteCounts {
  return suites.reduce<TestSuiteCounts>((counts, suite) => {
    counts.total += 1
    if (suite.status === 'passed') counts.passed += 1
    else if (suite.status === 'failed') counts.failed += 1
    else if (suite.status === 'pending') counts.pending += 1
    return counts
  }, { total: 0, passed: 0, failed: 0, pending: 0 })
}

function equalCounts(actual: TestCounts, reported: TestCounts): boolean {
  return (['total', 'passed', 'failed', 'pending', 'todo'] as const).every(key => actual[key] === reported[key])
}

/**
 * Validates and summarizes the JSON reporter result emitted by Vitest.
 * Count mismatches or unknown result states make the report incomplete.
 */
export function buildTestRunReport(input: unknown, options: BuildTestRunOptions = {}): TestRunReport {
  if (!isRecord(input) || !Array.isArray(input.testResults)) {
    throw new TypeError('Vitest JSON report must contain a testResults array')
  }
  if (typeof input.success !== 'boolean') throw new TypeError('Vitest JSON report must contain a boolean success field')

  const diagnostics: string[] = []
  const reportedTests: TestCounts = {
    total: count(input.numTotalTests, 'numTotalTests', diagnostics),
    passed: count(input.numPassedTests, 'numPassedTests', diagnostics),
    failed: count(input.numFailedTests, 'numFailedTests', diagnostics),
    pending: count(input.numPendingTests, 'numPendingTests', diagnostics),
    todo: optionalCount(input.numTodoTests, 'numTodoTests', diagnostics),
  }
  const reportedSuites: TestSuiteCounts = {
    total: count(input.numTotalTestSuites, 'numTotalTestSuites', diagnostics),
    passed: count(input.numPassedTestSuites, 'numPassedTestSuites', diagnostics),
    failed: count(input.numFailedTestSuites, 'numFailedTestSuites', diagnostics),
    pending: count(input.numPendingTestSuites, 'numPendingTestSuites', diagnostics),
  }
  const startedAt = typeof input.startTime === 'number' && Number.isFinite(input.startTime) && input.startTime >= 0
    ? input.startTime
    : 0
  if (startedAt === 0) diagnostics.push('Vitest JSON report has no valid startTime')

  const cases: TestCaseResult[] = []
  const suites: TestSuiteResult[] = []
  const duplicateIds = new Map<string, number>()

  for (const [suiteIndex, rawSuite] of input.testResults.entries()) {
    if (!isRecord(rawSuite) || typeof rawSuite.name !== 'string' || !rawSuite.name.trim()) {
      diagnostics.push(`Ignored invalid test suite at index ${suiteIndex}`)
      continue
    }
    if (!Array.isArray(rawSuite.assertionResults)) {
      diagnostics.push(`Test suite has no assertionResults array: ${rawSuite.name}`)
      continue
    }
    const file = normalizePath(rawSuite.name, options.rootDir)
    const status = suiteStatus(rawSuite.status)
    if (!status) diagnostics.push(`Unknown test suite status for ${file}: ${String(rawSuite.status)}`)
    const suiteMessage = typeof rawSuite.message === 'string' ? rawSuite.message : ''
    const suiteCases: TestCaseResult[] = []

    for (const [caseIndex, rawCase] of rawSuite.assertionResults.entries()) {
      if (!isRecord(rawCase) || typeof rawCase.title !== 'string' || !rawCase.title.trim()) {
        diagnostics.push(`Ignored invalid test case in ${file} at index ${caseIndex}`)
        continue
      }
      const status = caseStatus(rawCase.status)
      if (!status) {
        diagnostics.push(`Unknown test case status for ${file}: ${String(rawCase.status)}`)
        continue
      }
      const fullName = typeof rawCase.fullName === 'string' && rawCase.fullName.trim()
        ? rawCase.fullName.trim()
        : [...(Array.isArray(rawCase.ancestorTitles) ? rawCase.ancestorTitles.filter((title): title is string => typeof title === 'string') : []), rawCase.title].join(' > ')
      const rawLocation = isRecord(rawCase.location) ? rawCase.location : undefined
      const location = rawLocation &&
        Number.isInteger(rawLocation.line) && (rawLocation.line as number) > 0 &&
        Number.isInteger(rawLocation.column) && (rawLocation.column as number) > 0
        ? { line: rawLocation.line as number, column: rawLocation.column as number }
        : null
      const baseId = `${file}::${fullName}${location ? `@${location.line}:${location.column}` : ''}`
      const occurrence = (duplicateIds.get(baseId) ?? 0) + 1
      duplicateIds.set(baseId, occurrence)
      const failureMessages = Array.isArray(rawCase.failureMessages)
        ? rawCase.failureMessages.filter((message): message is string => typeof message === 'string')
        : []
      const testCase: TestCaseResult = {
        id: occurrence === 1 ? baseId : `${baseId}#${occurrence}`,
        file,
        fullName,
        title: rawCase.title,
        status,
        durationMs: nullableDuration(rawCase.duration, `${file}::${fullName}`, diagnostics),
        failureMessages,
        location,
      }
      cases.push(testCase)
      suiteCases.push(testCase)
    }

    const testCounts = sumCounts(suiteCases)
    suites.push({
      file,
      status: status ?? 'unknown',
      total: testCounts.total,
      passed: testCounts.passed,
      failed: testCounts.failed,
      pending: testCounts.pending,
      todo: testCounts.todo,
      durationMs: rawSuite.startTime !== undefined && rawSuite.endTime !== undefined
        ? nullableDuration((rawSuite.endTime as number) - (rawSuite.startTime as number), file, diagnostics)
        : null,
      message: suiteMessage,
    })
  }

  cases.sort((a, b) => a.file.localeCompare(b.file) || a.fullName.localeCompare(b.fullName) || a.id.localeCompare(b.id))
  suites.sort((a, b) => a.file.localeCompare(b.file))
  const actualTests = sumCounts(cases)
  const actualSuites = suiteCountTotals(suites)
  if (!equalCounts(actualTests, reportedTests)) {
    diagnostics.push('Reported test totals do not match the collected assertion results')
  }
  if (reportedSuites.total !== reportedSuites.passed + reportedSuites.failed + reportedSuites.pending) {
    diagnostics.push('Vitest nested suite totals do not add up to the reported suite count')
  }
  const hasFailures = actualTests.failed > 0 || actualSuites.failed > 0 || reportedSuites.failed > 0
  if (input.success === true && hasFailures) {
    diagnostics.push('Vitest reports success despite failed tests or suites')
  }

  const endTimes = input.testResults
    .filter(isRecord)
    .map(suite => suite.endTime)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const durationMs = startedAt > 0 && endTimes.length > 0 ? Math.max(0, Math.max(...endTimes) - startedAt) : null

  return {
    ...(options.revision ? { revision: options.revision } : {}),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    complete: diagnostics.length === 0,
    successful: input.success && !hasFailures && diagnostics.length === 0,
    reportedSuccess: input.success,
    startedAt,
    testCounts: actualTests,
    suiteCounts: actualSuites,
    frameworkSuiteCounts: reportedSuites,
    durationMs,
    files: suites.length,
    cases,
    suites,
    diagnostics,
  }
}

function requireComplete(reports: readonly TestRunReport[]): void {
  if (reports.some(report => !report.complete)) {
    throw new Error('Cannot compare or classify incomplete test run reports')
  }
}

function caseMap(report: TestRunReport): Map<string, TestCaseResult> {
  return new Map(report.cases.map(test => [test.id, test]))
}

/** Compares two complete runs and highlights newly failing and resolved test cases. */
export function compareTestRunReports(before: TestRunReport, after: TestRunReport): TestRunComparison {
  requireComplete([before, after])
  const oldCases = caseMap(before)
  const newCases = caseMap(after)
  const ids = [...new Set([...oldCases.keys(), ...newCases.keys()])].sort()
  const changes: TestCaseChange[] = ids.map(id => {
    const oldTest = oldCases.get(id)
    const newTest = newCases.get(id)
    let status: TestCaseChangeStatus
    if (!oldTest) status = 'added'
    else if (!newTest) status = 'removed'
    else if (oldTest.status !== 'failed' && newTest.status === 'failed') status = 'regression'
    else if (oldTest.status === 'failed' && newTest.status === 'passed') status = 'resolved'
    else if (oldTest.status !== newTest.status) status = 'changed'
    else status = 'unchanged'
    const test = newTest ?? oldTest!
    return {
      id,
      file: test.file,
      fullName: test.fullName,
      before: oldTest?.status ?? null,
      after: newTest?.status ?? null,
      status,
      failureMessages: newTest?.failureMessages ?? oldTest?.failureMessages ?? [],
    }
  })
  return {
    ...(before.revision ? { beforeRevision: before.revision } : {}),
    ...(after.revision ? { afterRevision: after.revision } : {}),
    before: before.testCounts,
    after: after.testCounts,
    failedDelta: after.testCounts.failed - before.testCounts.failed,
    newFailures: changes.filter(change => change.status === 'regression'),
    resolvedFailures: changes.filter(change => change.status === 'resolved'),
    added: changes.filter(change => change.status === 'added'),
    removed: changes.filter(change => change.status === 'removed'),
    otherChanges: changes.filter(change => change.status === 'changed' || change.status === 'unchanged'),
  }
}

/**
 * Flags possible flakiness only when the same test has both passed and failed
 * across enough complete runs. A mixed result is a review signal, not proof.
 */
export function detectPotentiallyFlakyTests(
  reports: readonly TestRunReport[],
  minimumRuns = 3,
): PotentiallyFlakyTest[] {
  if (!Number.isInteger(minimumRuns) || minimumRuns < 2) {
    throw new RangeError('minimumRuns must be an integer of at least 2')
  }
  requireComplete(reports)
  const history = new Map<string, { test: TestCaseResult; statuses: Array<'passed' | 'failed'> }>()
  for (const report of reports) {
    for (const test of report.cases) {
      if (test.status !== 'passed' && test.status !== 'failed') continue
      const entry = history.get(test.id) ?? { test, statuses: [] }
      entry.statuses.push(test.status)
      history.set(test.id, entry)
    }
  }
  return [...history.values()]
    .filter(entry => entry.statuses.length >= minimumRuns && entry.statuses.includes('passed') && entry.statuses.includes('failed'))
    .map(entry => ({
      id: entry.test.id,
      file: entry.test.file,
      fullName: entry.test.fullName,
      runsObserved: entry.statuses.length,
      passedRuns: entry.statuses.filter(status => status === 'passed').length,
      failedRuns: entry.statuses.filter(status => status === 'failed').length,
      statuses: entry.statuses,
      assessment: 'potentially-flaky' as const,
      reason: 'This test passed in some complete runs and failed in others; inspect environment sensitivity and shared state.',
    }))
    .sort((a, b) => b.failedRuns - a.failedRuns || a.file.localeCompare(b.file) || a.fullName.localeCompare(b.fullName))
}
