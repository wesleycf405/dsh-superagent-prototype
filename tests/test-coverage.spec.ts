import { describe, expect, it } from 'vitest'
import { buildCoverageReport, compareCoverageReports, findCoverageScenarioGaps, prioritizeCoverageGaps } from '../src/test-coverage.ts'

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

describe('risk-based coverage prioritization', () => {
  it('ranks uncovered files by explicit risk signals and gives reasons for each score', () => {
    const report = buildCoverageReport(summary({
      'src/security.ts': fileSummary(0, 0, 0, 0),
      'src/ui.ts': fileSummary(0, 0, 0, 0),
      'src/healthy.ts': fileSummary(10, 10, 5, 8),
    }))
    const ranked = prioritizeCoverageGaps(report, [
      { path: 'src/ui.ts', impact: 1, changeFrequency: 1, securitySensitive: false, integrationCritical: false, relatedFailures: 0 },
      { path: 'src/healthy.ts', impact: 5, changeFrequency: 5, securitySensitive: true, integrationCritical: true, relatedFailures: 5 },
      { path: 'src/security.ts', impact: 5, changeFrequency: 5, securitySensitive: true, integrationCritical: true, relatedFailures: 5 },
    ])

    expect(ranked.map(item => [item.path, item.score, item.level])).toEqual([
      ['src/security.ts', 100, 'critical'],
      ['src/ui.ts', 27, 'low'],
    ])
    expect(ranked[0]?.reasons).toContain('Security-sensitive behavior')
    expect(ranked[0]?.reasons).toContain('Critical external integration')
    expect(ranked[0]?.uncovered.branches).toBe(8)
  })

  it('weights uncovered branches more heavily than the same-sized line gap', () => {
    const report = buildCoverageReport(summary({
      'src/branch-heavy.ts': {
        lines: metric(9, 10),
        statements: metric(9, 10),
        functions: metric(4, 5),
        branches: metric(0, 8),
      },
      'src/line-heavy.ts': {
        lines: metric(0, 10),
        statements: metric(9, 10),
        functions: metric(4, 5),
        branches: metric(8, 8),
      },
    }))
    const ranked = prioritizeCoverageGaps(report, [
      { path: 'src/line-heavy.ts', impact: 3, changeFrequency: 3, securitySensitive: false, integrationCritical: false, relatedFailures: 0 },
      { path: 'src/branch-heavy.ts', impact: 3, changeFrequency: 3, securitySensitive: false, integrationCritical: false, relatedFailures: 0 },
    ])

    expect(ranked[0]?.path).toBe('src/branch-heavy.ts')
    expect(ranked[0]?.coverageGapPct).toBeGreaterThan(ranked[1]?.coverageGapPct ?? 0)
  })

  it('rejects incomplete reports rather than treating missing data as low risk', () => {
    const input = summary({ 'src/valid.ts': fileSummary(8, 7, 4, 6) })
    const report = buildCoverageReport({ ...input, 'src/broken.ts': { lines: { total: 2, covered: 3 } } })
    expect(() => prioritizeCoverageGaps(report, [])).toThrow('Cannot prioritize an incomplete coverage report')
  })

  it('rejects duplicate, missing, and invalid risk profiles', () => {
    const report = buildCoverageReport(summary({ 'src/a.ts': fileSummary(8, 7, 4, 6) }))
    const profile = { path: 'src/a.ts', impact: 3, changeFrequency: 3, securitySensitive: false, integrationCritical: false, relatedFailures: 0 }
    expect(() => prioritizeCoverageGaps(report, [profile, profile])).toThrow('Duplicate coverage risk profile')
    expect(() => prioritizeCoverageGaps(report, [{ ...profile, path: 'src/missing.ts' }])).toThrow('does not match a report file')
    expect(() => prioritizeCoverageGaps(report, [{ ...profile, impact: 6 }])).toThrow('impact must be an integer from 1 to 5')
  })

  it('sorts equal scores by path and omits fully covered files', () => {
    const report = buildCoverageReport(summary({
      'src/z.ts': fileSummary(8, 7, 4, 6),
      'src/a.ts': fileSummary(8, 7, 4, 6),
      'src/full.ts': fileSummary(10, 10, 5, 8),
    }))
    const ranked = prioritizeCoverageGaps(report, [
      { path: 'src/z.ts', impact: 2, changeFrequency: 2, securitySensitive: false, integrationCritical: false, relatedFailures: 0 },
      { path: 'src/full.ts', impact: 5, changeFrequency: 5, securitySensitive: true, integrationCritical: true, relatedFailures: 5 },
      { path: 'src/a.ts', impact: 2, changeFrequency: 2, securitySensitive: false, integrationCritical: false, relatedFailures: 0 },
    ])
    expect(ranked.map(item => item.path)).toEqual(['src/a.ts', 'src/z.ts'])
  })
})
