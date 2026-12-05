import { describe, expect, it } from 'vitest'
import {
  analyzeChangeImpact,
  type ChangeImpactInput,
  type SourceDependencyEdge,
} from '../src/change-impact.ts'

function impactInput(overrides: Partial<ChangeImpactInput> = {}): ChangeImpactInput {
  return {
    baseRevision: 'base-sha',
    headRevision: 'head-sha',
    generatedAt: '2026-12-05T12:00:00.000Z',
    changes: [{ path: 'src/core/engine.ts', status: 'modified', additions: 20, deletions: 4 }],
    dependencies: [
      { fromPath: 'src/app/runtime.ts', toPath: 'src/core/engine.ts' },
      { fromPath: 'src/executor/worker.ts', toPath: 'src/app/runtime.ts' },
      { fromPath: 'tests/runtime.spec.ts', toPath: 'src/executor/worker.ts' },
      { fromPath: 'tests/core.spec.ts', toPath: 'src/core/engine.ts' },
    ],
    testFiles: ['tests/runtime.spec.ts', 'tests/core.spec.ts'],
    moduleRoots: [
      { name: 'src', pathPrefix: 'src' },
      { name: 'core', pathPrefix: 'src/core' },
      { name: 'app', pathPrefix: 'src/app' },
      { name: 'executor', pathPrefix: 'src/executor' },
    ],
    criticalPaths: [{ label: 'core orchestration', pathPrefix: 'src/core', weight: 20 }],
    coverage: [{ path: 'src/core/engine.ts', linesPct: 90, branchesPct: 80 }],
    ...overrides,
  }
}

describe('change impact intelligence', () => {
  it('follows reverse imports and prioritizes tests that use changed behavior', () => {
    const report = analyzeChangeImpact(impactInput())

    expect(report.complete).toBe(true)
    expect(report.summary).toEqual({
      changedFileCount: 1,
      impactedFileCount: 5,
      impactedModuleCount: 3,
      testTargetCount: 2,
      changedSourceFilesWithoutTests: 0,
    })
    expect(report.changes[0]).toMatchObject({
      path: 'src/core/engine.ts',
      module: 'core',
      dependentSourceCount: 2,
      candidateTestCount: 2,
      criticalPath: 'core orchestration',
    })
    expect(report.testsToRun.map(item => item.path)).toEqual(['tests/core.spec.ts', 'tests/runtime.spec.ts'])
    expect(report.impactedFiles.find(item => item.path === 'src/executor/worker.ts'))
      .toMatchObject({ relation: 'dependent', depth: 2, module: 'executor', isTest: false })
    expect(report.modules.map(item => item.name)).toEqual(['core', 'app', 'executor'])
  })

  it('includes a changed test file as a test target', () => {
    const report = analyzeChangeImpact(impactInput({
      changes: [{ path: 'tests/core.spec.ts', status: 'modified', additions: 3, deletions: 1 }],
    }))

    expect(report.testsToRun).toContainEqual(expect.objectContaining({
      path: 'tests/core.spec.ts',
      changedPaths: ['tests/core.spec.ts'],
    }))
    expect(report.summary.changedSourceFilesWithoutTests).toBe(0)
  })

  it('surfaces critical-path, low-coverage, and missing-test signals without failing the report', () => {
    const report = analyzeChangeImpact(impactInput({
      changes: [{ path: 'src/policy.ts', status: 'modified', additions: 2, deletions: 0 }],
      dependencies: [],
      testFiles: [],
      criticalPaths: [{ label: 'policy and authorization', pathPrefix: 'src/policy.ts', weight: 25 }],
      coverage: [{ path: 'src/policy.ts', linesPct: 40, branchesPct: 60 }],
    }))

    expect(report.complete).toBe(true)
    expect(report.summary.changedSourceFilesWithoutTests).toBe(1)
    expect(report.findings.map(item => item.ruleId)).toEqual([
      'critical-path-changed',
      'low-coverage-changed-file',
      'no-test-target-found',
    ])
    expect(report.findings[0]).toMatchObject({ severity: 'critical', confidence: 'high' })
    expect(report.changes[0]!.score).toBeGreaterThan(40)
  })

  it('reports high fan-out when a changed file has many source dependents', () => {
    const dependencies: SourceDependencyEdge[] = Array.from({ length: 5 }, (_, index) => ({
      fromPath: 'src/modules/module-' + index + '.ts',
      toPath: 'src/core/shared.ts',
    }))
    const report = analyzeChangeImpact(impactInput({
      changes: [{ path: 'src/core/shared.ts', status: 'modified' }],
      dependencies,
      testFiles: [],
      criticalPaths: [],
      coverage: [],
    }))

    expect(report.changes[0]).toMatchObject({ dependentSourceCount: 5 })
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'high-fanout-change',
      severity: 'high',
    }))
  })

  it('terminates on import cycles and keeps results deterministic', () => {
    const input = impactInput({
      changes: [{ path: 'src/alpha.ts', status: 'modified' }],
      dependencies: [
        { fromPath: 'src/beta.ts', toPath: 'src/alpha.ts' },
        { fromPath: 'src/alpha.ts', toPath: 'src/beta.ts' },
        { fromPath: 'tests/alpha.spec.ts', toPath: 'src/alpha.ts' },
      ],
      testFiles: ['tests/alpha.spec.ts'],
      moduleRoots: [{ name: 'src', pathPrefix: 'src' }],
      criticalPaths: [],
      coverage: [],
    })
    const first = analyzeChangeImpact(input)
    const second = analyzeChangeImpact(input)

    expect(first.impactedFiles.map(item => item.path)).toEqual(['src/alpha.ts', 'src/beta.ts', 'tests/alpha.spec.ts'])
    expect(first).toEqual(second)
  })

  it('normalizes Windows paths and chooses the most specific module root', () => {
    const report = analyzeChangeImpact(impactInput({
      changes: [{ path: 'src\\core\\engine.ts', status: 'modified' }],
      dependencies: [{ fromPath: 'tests\\engine.spec.ts', toPath: 'src\\core\\engine.ts' }],
      testFiles: ['tests\\engine.spec.ts'],
      moduleRoots: [
        { name: 'src', pathPrefix: 'src' },
        { name: 'core', pathPrefix: 'src\\core' },
      ],
      criticalPaths: [],
      coverage: [],
    }))

    expect(report.changes[0]!.path).toBe('src/core/engine.ts')
    expect(report.changes[0]!.module).toBe('core')
    expect(report.testsToRun[0]!.path).toBe('tests/engine.spec.ts')
  })

  it('reports large diffs as review signals', () => {
    const report = analyzeChangeImpact(impactInput({
      changes: [{ path: 'src/core/engine.ts', status: 'modified', additions: 100, deletions: 0 }],
    }))

    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'large-change',
      severity: 'medium',
      evidence: '100 lines added or removed',
    }))
  })

  it('marks invalid inputs incomplete and returns diagnostics', () => {
    const report = analyzeChangeImpact(impactInput({
      changes: [
        { path: 'src/a.ts', status: 'modified' },
        { path: 'src/a.ts', status: 'removed', additions: -1 },
      ],
      coverage: [{ path: 'src/a.ts', linesPct: 101 }],
    }))

    expect(report.complete).toBe(false)
    expect(report.diagnostics).toContain('Duplicate changed file path: src/a.ts')
    expect(report.diagnostics).toContain('Changed file additions must be a non-negative integer')
    expect(report.diagnostics).toContain('Coverage lines percentages must be between 0 and 100')
  })

  it('diagnoses malformed optional collections without throwing', () => {
    const report = analyzeChangeImpact({
      changes: [{ path: 'src/a.ts', status: 'modified' }],
      dependencies: [],
      testFiles: [],
      moduleRoots: [null],
      criticalPaths: [null],
      coverage: [null],
    } as unknown as ChangeImpactInput)

    expect(report.complete).toBe(false)
    expect(report.diagnostics).toContain('A module root has an empty name or invalid path prefix')
    expect(report.diagnostics).toContain('A critical path rule has an empty label or invalid path prefix')
    expect(report.diagnostics).toContain('Coverage evidence has an empty or invalid repository path')
  })

  it('accepts an empty diff as a complete report', () => {
    const report = analyzeChangeImpact(impactInput({ changes: [], dependencies: [], testFiles: [] }))

    expect(report.complete).toBe(true)
    expect(report.summary).toEqual({
      changedFileCount: 0,
      impactedFileCount: 0,
      impactedModuleCount: 0,
      testTargetCount: 0,
      changedSourceFilesWithoutTests: 0,
    })
  })
})
