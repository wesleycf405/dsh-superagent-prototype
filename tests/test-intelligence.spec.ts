import { describe, expect, it } from 'vitest'
import {
  buildTestRunReport,
  compareTestRunReports,
  detectPotentiallyFlakyTests,
  type TestCaseStatus,
} from '../src/test-intelligence.ts'

interface RawCase {
  title: string
  status: TestCaseStatus
  duration?: number
  failureMessages?: string[]
  ancestorTitles?: string[]
  location?: { line: number; column: number }
}

interface RawSuite {
  name: string
  status: 'passed' | 'failed' | 'pending'
  assertionResults: RawCase[]
  message?: string
  startTime?: number
  endTime?: number
}

function rawCase(title: string, status: TestCaseStatus = 'passed', extra: Partial<RawCase> = {}): RawCase {
  return { title, status, duration: 4, ancestorTitles: ['Example suite'], ...extra }
}

function vitestJson(suites: RawSuite[]) {
  const all = suites.flatMap(suite => suite.assertionResults)
  const passed = all.filter(test => test.status === 'passed').length
  const failed = all.filter(test => test.status === 'failed').length
  const pending = all.filter(test => test.status === 'pending').length
  const todo = all.filter(test => test.status === 'todo').length
  const suitePassed = suites.filter(suite => suite.status === 'passed').length
  const suiteFailed = suites.filter(suite => suite.status === 'failed').length
  const suitePending = suites.filter(suite => suite.status === 'pending').length
  return {
    numTotalTestSuites: suites.length,
    numPassedTestSuites: suitePassed,
    numFailedTestSuites: suiteFailed,
    numPendingTestSuites: suitePending,
    numTotalTests: all.length,
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: pending,
    numTodoTests: todo,
    startTime: 1000,
    success: failed === 0 && suiteFailed === 0,
    testResults: suites,
  }
}

function report(cases: RawCase[], revision: string, file = '/repo/tests/example.spec.ts') {
  const statuses = cases.map(test => test.status)
  const suiteStatus = statuses.includes('failed') ? 'failed' : statuses.every(status => status === 'pending' || status === 'todo') ? 'pending' : 'passed'
  return buildTestRunReport(vitestJson([{
    name: file,
    status: suiteStatus,
    assertionResults: cases,
    startTime: 1000,
    endTime: 1050,
  }]), { revision, rootDir: '/repo' })
}

describe('automated test intelligence', () => {
  it('parses a Vitest JSON report into sorted file and case summaries', () => {
    const input = vitestJson([
      {
        name: '/repo/tests/zeta.spec.ts',
        status: 'failed',
        startTime: 1000,
        endTime: 1040,
        message: 'one assertion failed',
        assertionResults: [
          rawCase('fails on invalid input', 'failed', { failureMessages: ['expected 400, received 200'], location: { line: 12, column: 3 } }),
          rawCase('works with valid input'),
        ],
      },
      {
        name: '/repo/tests/alpha.spec.ts',
        status: 'pending',
        startTime: 1000,
        endTime: 1010,
        assertionResults: [
          rawCase('skipped scenario', 'pending'),
          rawCase('not implemented scenario', 'todo'),
        ],
      },
    ])

    const result = buildTestRunReport(input, { revision: 'abc123', rootDir: '/repo' })
    expect(result.complete).toBe(true)
    expect(result.successful).toBe(false)
    expect(result.revision).toBe('abc123')
    expect(result.testCounts).toEqual({ total: 4, passed: 1, failed: 1, pending: 1, todo: 1 })
    expect(result.suiteCounts).toEqual({ total: 2, passed: 0, failed: 1, pending: 1 })
    expect(result.frameworkSuiteCounts).toEqual({ total: 2, passed: 0, failed: 1, pending: 1 })
    expect(result.files).toBe(2)
    expect(result.durationMs).toBe(40)
    expect(result.cases.map(test => test.file)).toEqual([
      'tests/alpha.spec.ts',
      'tests/alpha.spec.ts',
      'tests/zeta.spec.ts',
      'tests/zeta.spec.ts',
    ])
    expect(result.cases.find(test => test.status === 'failed')).toMatchObject({
      fullName: 'Example suite > fails on invalid input',
      failureMessages: ['expected 400, received 200'],
      location: { line: 12, column: 3 },
    })
  })

  it('marks count mismatches and contradictory success states as incomplete', () => {
    const input = vitestJson([{
      name: '/repo/tests/a.spec.ts',
      status: 'failed',
      assertionResults: [rawCase('broken test', 'failed')],
    }])
    const result = buildTestRunReport({
      ...input,
      success: true,
      numFailedTests: 0,
      numPassedTests: 1,
    })
    expect(result.complete).toBe(false)
    expect(result.successful).toBe(false)
    expect(result.diagnostics).toContain('Reported test totals do not match the collected assertion results')
    expect(result.diagnostics).toContain('Vitest reports success despite failed tests or suites')
  })

  it('rejects malformed top-level reports and records unknown test states', () => {
    expect(() => buildTestRunReport({})).toThrow('must contain a testResults array')
    const input = vitestJson([{
      name: '/repo/tests/a.spec.ts',
      status: 'passed',
      assertionResults: [{ title: 'unknown', status: 'mystery' } as unknown as RawCase],
    }])
    const result = buildTestRunReport(input)
    expect(result.complete).toBe(false)
    expect(result.diagnostics.some(message => message.includes('Unknown test case status'))).toBe(true)
  })

  it('compares complete runs and separates regressions from resolved failures', () => {
    const before = report([
      rawCase('stable test'),
      rawCase('regression test'),
      rawCase('resolved test', 'failed', { failureMessages: ['old error'] }),
      rawCase('removed test'),
    ], 'before')
    const after = report([
      rawCase('stable test'),
      rawCase('regression test', 'failed', { failureMessages: ['new error'] }),
      rawCase('resolved test'),
      rawCase('new test'),
    ], 'after')

    const comparison = compareTestRunReports(before, after)
    expect(comparison.beforeRevision).toBe('before')
    expect(comparison.afterRevision).toBe('after')
    expect(comparison.failedDelta).toBe(0)
    expect(comparison.newFailures.map(test => test.fullName)).toEqual(['Example suite > regression test'])
    expect(comparison.newFailures[0]?.failureMessages).toEqual(['new error'])
    expect(comparison.resolvedFailures.map(test => test.fullName)).toEqual(['Example suite > resolved test'])
    expect(comparison.added.map(test => test.fullName)).toEqual(['Example suite > new test'])
    expect(comparison.removed.map(test => test.fullName)).toEqual(['Example suite > removed test'])
  })

  it('detects potentially flaky tests only after mixed outcomes across enough runs', () => {
    const first = report([rawCase('occasionally breaks', 'passed'), rawCase('always breaks', 'failed')], 'one')
    const second = report([rawCase('occasionally breaks', 'failed'), rawCase('always breaks', 'failed')], 'two')
    const third = report([rawCase('occasionally breaks', 'passed'), rawCase('always breaks', 'failed')], 'three')
    const fourth = report([rawCase('occasionally breaks', 'pending')], 'four')

    const results = detectPotentiallyFlakyTests([first, second, third], 3)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      fullName: 'Example suite > occasionally breaks',
      runsObserved: 3,
      passedRuns: 2,
      failedRuns: 1,
      assessment: 'potentially-flaky',
    })
    expect(detectPotentiallyFlakyTests([first, second], 3)).toEqual([])
    expect(detectPotentiallyFlakyTests([first, second, third, fourth], 3)).toHaveLength(1)
  })

  it('refuses incomplete history and invalid minimum run settings', () => {
    const valid = report([rawCase('works')], 'valid')
    const malformed = buildTestRunReport({ testResults: [], success: true })
    expect(() => detectPotentiallyFlakyTests([valid, malformed], 2)).toThrow('incomplete test run reports')
    expect(() => detectPotentiallyFlakyTests([valid], 1)).toThrow('minimumRuns must be an integer of at least 2')
    expect(() => compareTestRunReports(valid, malformed)).toThrow('incomplete test run reports')
  })

  it('uses stable IDs for matching tests and disambiguates duplicate titles', () => {
    const first = report([
      rawCase('same title', 'passed', { location: { line: 5, column: 2 } }),
      rawCase('same title', 'failed', { location: { line: 5, column: 2 } }),
    ], 'first')
    const second = report([
      rawCase('same title', 'passed', { location: { line: 5, column: 2 } }),
      rawCase('same title', 'passed', { location: { line: 5, column: 2 } }),
    ], 'second')
    expect(first.cases[0]?.id).not.toBe(first.cases[1]?.id)
    expect(compareTestRunReports(first, second).newFailures).toHaveLength(0)
  })
})
