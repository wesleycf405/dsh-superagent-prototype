import * as ts from 'typescript'

export type CodeQualitySeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'
export type CodeQualityCategory =
  | 'complexity'
  | 'maintainability'
  | 'safety'
  | 'performance'
  | 'duplication'
  | 'cleanup'
  | 'syntax'

export interface CodeQualityInputFile {
  path: string
  content: string
}

export interface CodeQualityFinding {
  id: string
  ruleId: string
  path: string
  line: number
  column: number
  severity: CodeQualitySeverity
  category: CodeQualityCategory
  message: string
  evidence: string
  recommendation: string
  relatedPath?: string
  confidence: 'high' | 'medium' | 'low'
}

export interface CodeQualityFunctionMetrics {
  name: string
  line: number
  endLine: number
  lines: number
  parameters: number
  cyclomaticComplexity: number
  maximumNestingDepth: number
}

export interface CodeQualityFileMetrics {
  totalLines: number
  codeLines: number
  blankLines: number
  commentLines: number
  functionCount: number
  averageFunctionLines: number
  maximumFunctionLines: number
  maximumCyclomaticComplexity: number
  maximumNestingDepth: number
  explicitAnyCount: number
  nonNullAssertionCount: number
  suppressionCount: number
  consoleCallCount: number
  debuggerCount: number
  todoCount: number
}

export interface CodeQualityFileReport {
  path: string
  module: string
  qualityScore: number
  metrics: CodeQualityFileMetrics
  functions: CodeQualityFunctionMetrics[]
  findings: CodeQualityFinding[]
}

export interface CodeQualitySeverityCounts {
  critical: number
  high: number
  medium: number
  low: number
  info: number
}

export interface CodeQualityModuleSummary {
  name: string
  fileCount: number
  totalLines: number
  qualityScore: number
  findings: CodeQualitySeverityCounts
}

export interface CodeQualityReport {
  revision?: string
  generatedAt: string
  complete: boolean
  fileCount: number
  totalLines: number
  averageQualityScore: number
  severityCounts: CodeQualitySeverityCounts
  modules: CodeQualityModuleSummary[]
  files: CodeQualityFileReport[]
  findings: CodeQualityFinding[]
}

export interface CodeQualityThresholds {
  longFileLines: number
  veryLongFileLines: number
  longFunctionLines: number
  veryLongFunctionLines: number
  complexityWarning: number
  complexityHigh: number
  nestingWarning: number
  nestingHigh: number
  maximumParameters: number
  duplicateWindowLines: number
}

export interface AnalyzeCodeQualityOptions {
  revision?: string
  generatedAt?: string
  thresholds?: Partial<CodeQualityThresholds>
}

const DEFAULT_THRESHOLDS: CodeQualityThresholds = {
  longFileLines: 500,
  veryLongFileLines: 900,
  longFunctionLines: 50,
  veryLongFunctionLines: 100,
  complexityWarning: 10,
  complexityHigh: 20,
  nestingWarning: 4,
  nestingHigh: 6,
  maximumParameters: 6,
  duplicateWindowLines: 5,
}

const SEVERITY_WEIGHT: Record<CodeQualitySeverity, number> = {
  critical: 20,
  high: 12,
  medium: 6,
  low: 2,
  info: 0,
}

const SEVERITIES: CodeQualitySeverity[] = ['critical', 'high', 'medium', 'low', 'info']

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
}

function isNestingNode(node: ts.Node): boolean {
  return ts.isIfStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isSwitchStatement(node) ||
    ts.isCatchClause(node)
}

function isDecisionNode(node: ts.Node): boolean {
  if (
    ts.isIfStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isCatchClause(node) ||
    ts.isConditionalExpression(node)
  ) return true
  if (ts.isCaseClause(node)) return true
  return ts.isBinaryExpression(node) && (
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  )
}

function sourceLine(source: ts.SourceFile, position: number): number {
  return source.getLineAndCharacterOfPosition(position).line + 1
}

function sourceColumn(source: ts.SourceFile, position: number): number {
  return source.getLineAndCharacterOfPosition(position).character + 1
}

function functionName(node: ts.FunctionLikeDeclaration, index: number): string {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text
  if (node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) return node.parent.name.text
  if (node.parent && ts.isPropertyAssignment(node.parent) && (ts.isIdentifier(node.parent.name) || ts.isStringLiteral(node.parent.name))) return node.parent.name.text
  return `anonymous-${index + 1}`
}

function collectFunctionMetrics(source: ts.SourceFile): CodeQualityFunctionMetrics[] {
  const nodes: ts.FunctionLikeDeclaration[] = []
  const collect = (node: ts.Node): void => {
    if (isFunctionLike(node) && node.body) nodes.push(node)
    node.forEachChild(collect)
  }
  collect(source)

  return nodes.map((fn, index) => {
    const start = fn.getStart(source)
    const end = fn.getEnd()
    let complexity = 1
    let maximumNestingDepth = 0

    const inspect = (node: ts.Node, depth: number): void => {
      if (node !== fn && isFunctionLike(node)) return
      if (isDecisionNode(node)) complexity += 1
      const nextDepth = depth + (isNestingNode(node) ? 1 : 0)
      maximumNestingDepth = Math.max(maximumNestingDepth, nextDepth)
      node.forEachChild(child => inspect(child, nextDepth))
    }
    if (fn.body) inspect(fn.body, 0)

    const line = sourceLine(source, start)
    const endLine = sourceLine(source, end)
    return {
      name: functionName(fn, index),
      line,
      endLine,
      lines: Math.max(1, endLine - line + 1),
      parameters: fn.parameters.length,
      cyclomaticComplexity: complexity,
      maximumNestingDepth,
    }
  })
}

function countOccurrences(source: ts.SourceFile): {
  explicitAnyCount: number
  nonNullAssertionCount: number
  consoleCallCount: number
  debuggerCount: number
} {
  let explicitAnyCount = 0
  let nonNullAssertionCount = 0
  let consoleCallCount = 0
  let debuggerCount = 0

  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) explicitAnyCount += 1
    if (ts.isNonNullExpression(node)) nonNullAssertionCount += 1
    if (ts.isDebuggerStatement(node)) debuggerCount += 1
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'console'
    ) consoleCallCount += 1
    node.forEachChild(visit)
  }
  visit(source)
  return { explicitAnyCount, nonNullAssertionCount, consoleCallCount, debuggerCount }
}

function getModule(path: string): string {
  const parts = path.split('/')
  if (parts[0] === 'src' && parts.length > 2) return `src/${parts[1]}`
  if (parts[0] === 'src') return 'src/root'
  return parts.length > 1 ? parts.slice(0, -1).join('/') : 'root'
}

function severityCounts(findings: readonly CodeQualityFinding[]): CodeQualitySeverityCounts {
  const counts: CodeQualitySeverityCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
  for (const finding of findings) counts[finding.severity] += 1
  return counts
}

function qualityScore(findings: readonly CodeQualityFinding[]): number {
  const penalty = findings.reduce((total, finding) => total + SEVERITY_WEIGHT[finding.severity], 0)
  return Math.max(0, 100 - penalty)
}

function validateThresholds(thresholds: CodeQualityThresholds): void {
  for (const [name, value] of Object.entries(thresholds)) {
    if (!Number.isInteger(value) || value < 1) throw new RangeError(`Code quality threshold ${name} must be a positive integer`)
  }
  if (thresholds.veryLongFileLines <= thresholds.longFileLines) throw new RangeError('veryLongFileLines must be greater than longFileLines')
  if (thresholds.veryLongFunctionLines <= thresholds.longFunctionLines) throw new RangeError('veryLongFunctionLines must be greater than longFunctionLines')
  if (thresholds.complexityHigh <= thresholds.complexityWarning) throw new RangeError('complexityHigh must be greater than complexityWarning')
  if (thresholds.nestingHigh <= thresholds.nestingWarning) throw new RangeError('nestingHigh must be greater than nestingWarning')
}

function addFinding(
  findings: CodeQualityFinding[],
  path: string,
  source: ts.SourceFile,
  ruleId: string,
  severity: CodeQualitySeverity,
  category: CodeQualityCategory,
  message: string,
  evidence: string,
  recommendation: string,
  position = 0,
  relatedPath?: string,
  confidence: CodeQualityFinding['confidence'] = 'high',
): void {
  findings.push({
    id: `${path}:${ruleId}:${position}`,
    ruleId,
    path,
    line: sourceLine(source, position),
    column: sourceColumn(source, position),
    severity,
    category,
    message,
    evidence,
    recommendation,
    ...(relatedPath ? { relatedPath } : {}),
    confidence,
  })
}

function scanComments(
  path: string,
  source: ts.SourceFile,
  content: string,
  findings: CodeQualityFinding[],
): { suppressionCount: number; todoCount: number } {
  let suppressionCount = 0
  let todoCount = 0
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    source.languageVariant,
    content,
  )
  let token = scanner.scan()
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
      const text = scanner.getTokenText()
      const position = scanner.getTokenPos()
      if (/@ts-nocheck\b/.test(text)) {
        suppressionCount += 1
        addFinding(findings, path, source, 'typescript-no-check', 'high', 'safety',
          'TypeScript checking is disabled for this file', text.trim(),
          'Remove the file-wide suppression and fix or narrowly type the affected code.', position)
      } else if (/@ts-ignore\b/.test(text)) {
        suppressionCount += 1
        addFinding(findings, path, source, 'typescript-ignore', 'high', 'safety',
          'A TypeScript diagnostic is being suppressed', text.trim(),
          'Prefer a precise type fix; where suppression is unavoidable, use a documented and narrowly scoped expectation.', position)
      }
      if (/eslint-disable(?:\s|$)/.test(text)) {
        suppressionCount += 1
        addFinding(findings, path, source, 'eslint-disable', 'medium', 'maintainability',
          'Lint rules are being disabled in a comment', text.trim(),
          'Limit the suppression to the smallest possible statement and document its reason.', position)
      }
      if (/\b(TODO|FIXME|HACK)\b/i.test(text)) {
        todoCount += 1
        const marker = text.match(/\b(?:TODO|FIXME|HACK)\b/i)?.[0] ?? 'TODO'
        addFinding(findings, path, source, 'follow-up-marker', 'info', 'cleanup',
          'A follow-up marker remains in the source', text.trim(),
          'Confirm whether the task is still needed and link it to a tracked issue or remove the marker.', position)
        void marker
      }
    }
    token = scanner.scan()
  }
  return { suppressionCount, todoCount }
}

function analyzeFile(
  file: CodeQualityInputFile,
  thresholds: CodeQualityThresholds,
): CodeQualityFileReport {
  const scriptKind = file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, scriptKind)
  const findings: CodeQualityFinding[] = []
  const functions = collectFunctionMetrics(source)
  const occurrences = countOccurrences(source)
  const commentMetrics = scanComments(file.path, source, file.content, findings)
  const lines = file.content.length === 0 ? [] : file.content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const totalLines = lines.length
  const blankLines = lines.filter(line => line.trim().length === 0).length
  const commentLines = lines.filter(line => /^\s*(\/\/|\/\*|\*|\*\/)/.test(line)).length
  const codeLines = totalLines - blankLines - commentLines
  const averageFunctionLines = functions.length
    ? Math.round((functions.reduce((sum, fn) => sum + fn.lines, 0) / functions.length) * 100) / 100
    : 0
  const maximumFunctionLines = Math.max(0, ...functions.map(fn => fn.lines))
  const maximumCyclomaticComplexity = Math.max(0, ...functions.map(fn => fn.cyclomaticComplexity))
  const maximumNestingDepth = Math.max(0, ...functions.map(fn => fn.maximumNestingDepth))

  if (totalLines > thresholds.veryLongFileLines) {
    addFinding(findings, file.path, source, 'very-long-file', 'high', 'maintainability',
      'Source file is unusually large', `${totalLines} lines`,
      'Consider separating independent responsibilities into smaller modules.')
  } else if (totalLines > thresholds.longFileLines) {
    addFinding(findings, file.path, source, 'long-file', 'medium', 'maintainability',
      'Source file is larger than the configured guideline', `${totalLines} lines`,
      'Review whether the file contains multiple responsibilities that can be separated.')
  }

  functions.forEach(fn => {
    if (fn.lines > thresholds.veryLongFunctionLines) {
      addFinding(findings, file.path, source, 'very-long-function', 'high', 'maintainability',
        'Function is unusually long', `${fn.name} spans ${fn.lines} lines`,
        'Break the function into named, testable steps while keeping behavior unchanged.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    } else if (fn.lines > thresholds.longFunctionLines) {
      addFinding(findings, file.path, source, 'long-function', 'medium', 'maintainability',
        'Function is longer than the configured guideline', `${fn.name} spans ${fn.lines} lines`,
        'Review whether separate responsibilities can be extracted into small helpers.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    }
    if (fn.cyclomaticComplexity > thresholds.complexityHigh) {
      addFinding(findings, file.path, source, 'high-complexity', 'high', 'complexity',
        'Function has many independent decision paths', `${fn.name} complexity ${fn.cyclomaticComplexity}`,
        'Reduce branching by extracting cohesive decisions and covering each path with focused tests.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    } else if (fn.cyclomaticComplexity > thresholds.complexityWarning) {
      addFinding(findings, file.path, source, 'complexity', 'medium', 'complexity',
        'Function has elevated decision complexity', `${fn.name} complexity ${fn.cyclomaticComplexity}`,
        'Consider simplifying the decision flow and adding tests for boundary branches.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    }
    if (fn.maximumNestingDepth > thresholds.nestingHigh) {
      addFinding(findings, file.path, source, 'deep-nesting', 'high', 'complexity',
        'Function has deeply nested control flow', `${fn.name} nesting depth ${fn.maximumNestingDepth}`,
        'Use guard clauses or extract nested logic into focused helpers.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    } else if (fn.maximumNestingDepth > thresholds.nestingWarning) {
      addFinding(findings, file.path, source, 'nested-control-flow', 'medium', 'complexity',
        'Function has several nested control-flow levels', `${fn.name} nesting depth ${fn.maximumNestingDepth}`,
        'Consider guard clauses or named helpers to make the main path easier to follow.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    }
    if (fn.parameters > thresholds.maximumParameters) {
      addFinding(findings, file.path, source, 'many-parameters', 'low', 'maintainability',
        'Function has many parameters', `${fn.name} accepts ${fn.parameters} parameters`,
        'Consider grouping related options into a typed object, without obscuring simple call sites.', source.getPositionOfLineAndCharacter(fn.line - 1, 0))
    }
  })

  if (occurrences.explicitAnyCount > 0) {
    addFinding(findings, file.path, source, 'explicit-any', 'medium', 'safety',
      'Explicit any types reduce compile-time guarantees', `${occurrences.explicitAnyCount} explicit any type occurrence(s)`,
      'Prefer a concrete type or unknown with validation at the boundary.')
  }
  if (occurrences.nonNullAssertionCount > 0) {
    addFinding(findings, file.path, source, 'non-null-assertion', 'low', 'safety',
      'Non-null assertions bypass nullability checks', `${occurrences.nonNullAssertionCount} non-null assertion(s)`,
      'Use a guard, a validated helper, or an explicit invariant at the boundary.')
  }
  if (occurrences.consoleCallCount > 0) {
    addFinding(findings, file.path, source, 'console-call', 'medium', 'cleanup',
      'Console calls are present in source code', `${occurrences.consoleCallCount} console call(s)`,
      'Use the project logger or remove temporary diagnostic output where appropriate.')
  }
  if (occurrences.debuggerCount > 0) {
    addFinding(findings, file.path, source, 'debugger-statement', 'high', 'cleanup',
      'Debugger statements remain in source code', `${occurrences.debuggerCount} debugger statement(s)`,
      'Remove debugging statements before shipping code.')
  }

  const syntaxCheck = ts.transpileModule(file.content, {
    fileName: file.path,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2024,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  for (const diagnostic of syntaxCheck.diagnostics ?? []) {
    const position = diagnostic.start ?? 0
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
    addFinding(findings, file.path, source, 'syntax-diagnostic', 'high', 'syntax',
      'TypeScript parser reported a syntax problem', message,
      'Resolve the syntax issue and run the typecheck and relevant tests.', position)
  }

  const metrics: CodeQualityFileMetrics = {
    totalLines,
    codeLines,
    blankLines,
    commentLines,
    functionCount: functions.length,
    averageFunctionLines,
    maximumFunctionLines,
    maximumCyclomaticComplexity,
    maximumNestingDepth,
    explicitAnyCount: occurrences.explicitAnyCount,
    nonNullAssertionCount: occurrences.nonNullAssertionCount,
    suppressionCount: commentMetrics.suppressionCount,
    consoleCallCount: occurrences.consoleCallCount,
    debuggerCount: occurrences.debuggerCount,
    todoCount: commentMetrics.todoCount,
  }
  return {
    path: file.path,
    module: getModule(file.path),
    qualityScore: qualityScore(findings),
    metrics,
    functions,
    findings,
  }
}

interface DuplicateOccurrence {
  path: string
  line: number
}

function duplicateOccurrences(
  files: readonly CodeQualityInputFile[],
  windowSize: number,
): Map<string, DuplicateOccurrence[]> {
  const index = new Map<string, DuplicateOccurrence[]>()
  for (const file of files) {
    if (/(^|\/)(tests?|fixtures)(\/|$)/i.test(file.path)) continue
    const lines = file.content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
      .map((text, i) => ({ text: text.trim().replace(/\s+/g, ' '), line: i + 1 }))
      .filter(item => item.text.length >= 8 && !item.text.startsWith('//') && !item.text.startsWith('*'))
    for (let start = 0; start + windowSize <= lines.length; start += 1) {
      const block = lines.slice(start, start + windowSize)
      const fingerprint = block.map(item => item.text).join('\n')
      if (block.every(item => /^[{}()[\];,]+$/.test(item.text))) continue
      const values = index.get(fingerprint) ?? []
      values.push({ path: file.path, line: block[0]!.line })
      index.set(fingerprint, values)
    }
  }
  return index
}

function addDuplicateFindings(
  files: CodeQualityFileReport[],
  inputFiles: readonly CodeQualityInputFile[],
  windowSize: number,
): void {
  const occurrences = duplicateOccurrences(inputFiles, windowSize)
  const reportByPath = new Map(files.map(file => [file.path, file]))
  for (const locations of occurrences.values()) {
    const distinctPaths = [...new Set(locations.map(location => location.path))]
    if (distinctPaths.length < 2) continue
    for (const location of locations) {
      const file = reportByPath.get(location.path)
      const other = locations.find(candidate => candidate.path !== location.path)
      if (!file || !other) continue
      if (file.findings.some(finding => finding.ruleId === 'possible-duplicate-block' &&
        finding.line >= location.line - windowSize && finding.line <= location.line + windowSize)) continue
      file.findings.push({
        id: `${location.path}:possible-duplicate-block:${location.line}`,
        ruleId: 'possible-duplicate-block',
        path: location.path,
        line: location.line,
        column: 1,
        severity: 'low',
        category: 'duplication',
        message: 'A block of source lines is repeated in another file',
        evidence: `${windowSize} consecutive non-empty source lines also appear in ${other.path}.`,
        recommendation: 'Review whether the repeated behavior should be shared; keep duplication when it improves isolation or clarity.',
        relatedPath: other.path,
        confidence: 'low',
      })
    }
  }
}

function comparePaths(files: readonly CodeQualityInputFile[]): void {
  const seen = new Set<string>()
  for (const file of files) {
    if (!file.path.trim()) throw new TypeError('Code quality file path must not be empty')
    if (seen.has(file.path)) throw new Error(`Duplicate code quality file path: ${file.path}`)
    if (!/\.(?:ts|tsx)$/.test(file.path)) throw new TypeError(`Unsupported code quality file extension: ${file.path}`)
    if (typeof file.content !== 'string') throw new TypeError(`Code quality file content must be text: ${file.path}`)
    seen.add(file.path)
  }
}

/**
 * Runs deterministic TypeScript AST checks over an explicit in-memory file set.
 * Findings are heuristics and review signals, not proof of a defect or vulnerability.
 */
export function analyzeCodeQuality(
  inputFiles: readonly CodeQualityInputFile[],
  options: AnalyzeCodeQualityOptions = {},
): CodeQualityReport {
  comparePaths(inputFiles)
  const thresholds: CodeQualityThresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds }
  validateThresholds(thresholds)
  const sortedInput = [...inputFiles].sort((a, b) => a.path.localeCompare(b.path))
  const files = sortedInput.map(file => analyzeFile(file, thresholds))
  addDuplicateFindings(files, sortedInput, thresholds.duplicateWindowLines)
  for (const file of files) {
    file.findings.sort((a, b) => a.line - b.line || a.ruleId.localeCompare(b.ruleId))
    file.qualityScore = qualityScore(file.findings)
  }
  const findings = files.flatMap(file => file.findings).sort((a, b) =>
    SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
    a.path.localeCompare(b.path) || a.line - b.line || a.ruleId.localeCompare(b.ruleId),
  )
  const counts = severityCounts(findings)
  const totalLines = files.reduce((sum, file) => sum + file.metrics.totalLines, 0)
  const scoreWeight = files.reduce((sum, file) => sum + Math.max(1, file.metrics.totalLines), 0)
  const averageQualityScore = scoreWeight === 0 ? 100 : Math.round(
    files.reduce((sum, file) => sum + file.qualityScore * Math.max(1, file.metrics.totalLines), 0) / scoreWeight * 100,
  ) / 100
  const moduleMap = new Map<string, CodeQualityFileReport[]>()
  for (const file of files) {
    const group = moduleMap.get(file.module) ?? []
    group.push(file)
    moduleMap.set(file.module, group)
  }
  const modules = [...moduleMap.entries()].map(([name, moduleFiles]) => {
    const moduleFindings = moduleFiles.flatMap(file => file.findings)
    const lines = moduleFiles.reduce((sum, file) => sum + file.metrics.totalLines, 0)
    const weight = moduleFiles.reduce((sum, file) => sum + Math.max(1, file.metrics.totalLines), 0)
    return {
      name,
      fileCount: moduleFiles.length,
      totalLines: lines,
      qualityScore: Math.round(moduleFiles.reduce((sum, file) => sum + file.qualityScore * Math.max(1, file.metrics.totalLines), 0) / weight * 100) / 100,
      findings: severityCounts(moduleFindings),
    }
  }).sort((a, b) => a.name.localeCompare(b.name))

  return {
    ...(options.revision ? { revision: options.revision } : {}),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    complete: true,
    fileCount: files.length,
    totalLines,
    averageQualityScore,
    severityCounts: counts,
    modules,
    files,
    findings,
  }
}
