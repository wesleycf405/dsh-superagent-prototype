import { describe, expect, it } from 'vitest'
import { buildCoverageReport, compareCoverageReports, findCoverageScenarioGaps } from '../src/test-coverage.ts'

function metric(covered: number, total: number) {
  return { total, covered, skipped: 0, pct: total === 0 ? 100 : covered / total * 100 }
}

function fileSummary(lines: number, statements: number, functions: number, branches: number) {
  return {
    lines: metric(lines, 10),
    statements: metric(statements, 10),
    functions: metric(functions, 5),
    branches: metric(branches, 8),
  }
}

function summary(files: Record<string, ReturnType<typeof fileSummary>>) {
  const values = Object.values(files)
  const total = Object.fromEntries(['lines', 'statements', 'functions', 'branches'].map(name => {
    const metrics = values.map(value => value[name as keyof ReturnType<typeof fileSummary>])
    const covered = metrics.reduce((sum, item) => sum + item.covered, 0)
    const count = metrics.reduce((sum, item) => sum + item.total, 0)
    return [name, metric(covered, count)]
  }))
  return { total, ...files }
}

describe('test coverage intelligence', () => {
  it('aggregates Istanbul metrics and maps files to the most specific module root', () => {
    const report = buildCoverageReport(summary({
      'src/core/engine.ts': fileSummary(8, 7, 4, 6),
      'src/core/parts/tickets.ts': fileSummary(6, 5, 3, 4),
      'src/app/store.ts': fileSummary(5, 4, 2, 3),
    }), {
      revision: 'abc123',
      rootDir: '/workspace/project',
      moduleRoots: [
        { name: 'Core', pathPrefix: 'src/core' },
        { name: 'Tickets', pathPrefix: 'src/core/parts' },
        { name: 'Application', pathPrefix: 'src/app' },
      ],
    })

    expect(report.complete).toBe(true)
    expect(report.revision).toBe('abc123')
    expect(report.metrics.lines).toMatchObject({ total: 30, covered: 19, pct: 63.33 })
    expect(report.files.map(file => file.module)).toEqual(['Application', 'Core', 'Tickets'])
    expect(report.modules.map(module => module.name)).toEqual(['Application', 'Core', 'Tickets'])
  })

  it('marks malformed file entries as incomplete instead of hiding them', () => {
    const input = summary({ 'src/valid.ts': fileSummary(8, 7, 4, 6) })
    const report = buildCoverageReport({ ...input, 'src/broken.ts': { lines: { total: 2, covered: 3 } } })
    expect(report.complete).toBe(false)
    expect(report.fileCount).toBe(1)
    expect(report.diagnostics).toContain('Ignored invalid coverage entry: src/broken.ts')
  })

  it('detects a declared total that conflicts with per-file data', () => {
    const input = summary({ 'src/valid.ts': fileSummary(8, 7, 4, 6) })
    const report = buildCoverageReport({
      ...input,
      total: { ...input.total, lines: metric(2, 10) },
    })
    expect(report.complete).toBe(false)
    expect(report.diagnostics).toContain('The declared total does not match the sum of per-file coverage entries')
  })

  it('compares reports by path and returns percentage-point deltas', () => {
    const before = buildCoverageReport(summary({
      'src/kept.ts': fileSummary(5, 5, 2, 4),
      'src/removed.ts': fileSummary(5, 5, 2, 4),
    }), { revision: 'before' })
    const after = buildCoverageReport(summary({
      'src/kept.ts': fileSummary(8, 7, 3, 6),
      'src/added.ts': fileSummary(4, 3, 2, 3),
    }), { revision: 'after' })

    const comparison = compareCoverageReports(before, after)
    expect(comparison.beforeRevision).toBe('before')
    expect(comparison.afterRevision).toBe('after')
    expect(comparison.metrics.lines.percentagePoints).toBe(10)
    expect(comparison.files.map(file => [file.path, file.status])).toEqual([
      ['src/added.ts', 'added'],
      ['src/kept.ts', 'changed'],
      ['src/removed.ts', 'removed'],
    ])
  })

  it('finds missing scenario links and references to test files that do not exist', () => {
    const gaps = findCoverageScenarioGaps([
      { id: 'permission-denied', description: 'Rejects unauthorized changes', testFiles: [] },
      { id: 'retry-path', description: 'Retries a transient failure', testFiles: ['tests/retry.spec.ts'] },
      { id: 'happy-path', description: 'Completes a normal request', testFiles: ['tests/happy.spec.ts'] },
    ], ['tests/happy.spec.ts'])

    expect(gaps).toEqual([
      { id: 'permission-denied', description: 'Rejects unauthorized changes', reason: 'no-test-linked', missingTestFiles: [] },
      { id: 'retry-path', description: 'Retries a transient failure', reason: 'linked-test-not-found', missingTestFiles: ['tests/retry.spec.ts'] },
    ])
  })

  it('throws when the report has no valid top-level total', () => {
    expect(() => buildCoverageReport({ 'src/a.ts': {} })).toThrow('Coverage summary must be an object with a total entry')
  })
})
