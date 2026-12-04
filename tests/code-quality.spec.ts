import { describe, expect, it } from 'vitest'
import { analyzeCodeQuality, type CodeQualityInputFile } from '../src/code-quality.ts'

const clean = (path: string, content: string): CodeQualityInputFile => ({ path, content })

describe('code quality intelligence', () => {
  it('measures file and function size, decision complexity, nesting, and parameter count', () => {
    const report = analyzeCodeQuality([
      clean('src/core/example.ts', [
        'export function decide(a: number, b: number, c: number, d: number, e: number, f: number, g: number) {',
        '  if (a > 0 && b > 0) {',
        '    for (let i = 0; i < c; i += 1) {',
        '      if (d > 0) return e',
        '    }',
        '  }',
        '  return f + g',
        '}',
      ].join('\n')),
    ], { generatedAt: '2026-12-04T00:00:00.000Z' })

    const file = report.files[0]!
    const fn = file.functions[0]!
    expect(report.complete).toBe(true)
    expect(report.fileCount).toBe(1)
    expect(report.totalLines).toBe(8)
    expect(file.module).toBe('src/core')
    expect(fn.name).toBe('decide')
    expect(fn.lines).toBe(8)
    expect(fn.parameters).toBe(7)
    expect(fn.cyclomaticComplexity).toBe(5)
    expect(fn.maximumNestingDepth).toBe(3)
    expect(file.metrics.functionCount).toBe(1)
    expect(file.metrics.maximumCyclomaticComplexity).toBe(5)
    expect(file.findings.map(finding => finding.ruleId)).toContain('many-parameters')
    expect(report.generatedAt).toBe('2026-12-04T00:00:00.000Z')
  })

  it('reports explicit any, non-null assertions, console calls, debugger statements, and follow-up markers', () => {
    const report = analyzeCodeQuality([
      clean('src/app/unsafe.ts', [
        '// TODO: replace temporary type escape',
        'export function read(value: any) {',
        '  console.log(value)',
        '  debugger',
        '  return value!.name',
        '}',
      ].join('\n')),
    ])
    const file = report.files[0]!
    expect(file.metrics.explicitAnyCount).toBe(1)
    expect(file.metrics.nonNullAssertionCount).toBe(1)
    expect(file.metrics.consoleCallCount).toBe(1)
    expect(file.metrics.debuggerCount).toBe(1)
    expect(file.metrics.todoCount).toBe(1)
    expect(file.findings.map(finding => finding.ruleId)).toEqual(expect.arrayContaining([
      'explicit-any',
      'non-null-assertion',
      'console-call',
      'debugger-statement',
      'follow-up-marker',
    ]))
  })

  it('detects TypeScript and ESLint suppressions separately', () => {
    const report = analyzeCodeQuality([
      clean('src/infra/suppressed.ts', [
        '// @ts-nocheck',
        '// @ts-ignore legacy shape',
        '// eslint-disable no-console',
        'export const value: any = 1',
      ].join('\n')),
    ])
    expect(report.files[0]?.metrics.suppressionCount).toBe(3)
    expect(report.files[0]?.findings.map(finding => finding.ruleId)).toEqual(expect.arrayContaining([
      'typescript-no-check',
      'typescript-ignore',
      'eslint-disable',
    ]))
  })

  it('flags overly long files and functions with configurable thresholds', () => {
    const body = Array.from({ length: 7 }, (_, index) => `  const value${index} = ${index}`).join('\n')
    const report = analyzeCodeQuality([
      clean('src/app/large.ts', `export function large() {\n${body}\n  return value6\n}\n${'\n'.repeat(3)}`),
    ], {
      thresholds: {
        longFileLines: 5,
        veryLongFileLines: 20,
        longFunctionLines: 4,
        veryLongFunctionLines: 20,
      },
    })
    expect(report.files[0]?.findings.map(finding => finding.ruleId)).toEqual(expect.arrayContaining([
      'long-file',
      'long-function',
    ]))
  })

  it('detects a possible repeated block across files with cautious confidence', () => {
    const repeated = [
      'export function transform(value: string) {',
      '  const normalized = value.trim()',
      '  const lowered = normalized.toLowerCase()',
      '  const result = lowered.replaceAll("-", "_")',
      '  return result',
      '}',
    ].join('\n')
    const report = analyzeCodeQuality([
      clean('src/app/first.ts', repeated),
      clean('src/infra/second.ts', repeated),
    ], { thresholds: { duplicateWindowLines: 5 } })

    const duplicates = report.findings.filter(finding => finding.ruleId === 'possible-duplicate-block')
    expect(duplicates.length).toBeGreaterThanOrEqual(2)
    expect(duplicates.every(finding => finding.confidence === 'low')).toBe(true)
    expect(duplicates[0]?.relatedPath).toBeTruthy()
    expect(duplicates[0]?.severity).toBe('low')
  })

  it('reports parser syntax issues with a source location', () => {
    const report = analyzeCodeQuality([
      clean('src/app/broken.ts', 'export function broken( { return 1 }'),
    ])
    expect(report.findings.some(finding => finding.ruleId === 'syntax-diagnostic')).toBe(true)
    expect(report.complete).toBe(true)
  })

  it('groups files by module and returns deterministic sorted reports', () => {
    const files = [
      clean('src/zeta/file.ts', 'export const value = 1'),
      clean('src/core/file.ts', 'export const other = 2'),
      clean('src/core/second.ts', 'export const third = 3'),
    ]
    const first = analyzeCodeQuality(files, { revision: 'r1', generatedAt: 'fixed' })
    const second = analyzeCodeQuality([...files].reverse(), { revision: 'r1', generatedAt: 'fixed' })
    expect(first).toEqual(second)
    expect(first.modules.map(module => module.name)).toEqual(['src/core', 'src/zeta'])
    expect(first.modules[0]?.fileCount).toBe(2)
    expect(first.revision).toBe('r1')
  })

  it('returns a clean full score for an empty input set', () => {
    const report = analyzeCodeQuality([])
    expect(report.complete).toBe(true)
    expect(report.fileCount).toBe(0)
    expect(report.totalLines).toBe(0)
    expect(report.averageQualityScore).toBe(100)
    expect(report.findings).toEqual([])
  })

  it('rejects duplicate paths, unsupported extensions, and invalid thresholds', () => {
    expect(() => analyzeCodeQuality([
      clean('src/a.ts', 'export const a = 1'),
      clean('src/a.ts', 'export const b = 2'),
    ])).toThrow('Duplicate code quality file path')
    expect(() => analyzeCodeQuality([clean('src/a.js', 'const a = 1')])).toThrow('Unsupported code quality file extension')
    expect(() => analyzeCodeQuality([], { thresholds: { complexityHigh: 10, complexityWarning: 10 } }))
      .toThrow('complexityHigh must be greater than complexityWarning')
    expect(() => analyzeCodeQuality([], { thresholds: { longFileLines: 0 } }))
      .toThrow('must be a positive integer')
  })
})
