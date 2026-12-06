/**
 * Operations Intelligence Engine.
 * Combines the health of one CI run without inferring release readiness.
 */
export type OperationsReportStatus = 'ready' | 'incomplete' | 'missing' | 'failed'
export interface OperationsEvidence {
  id: string
  name: string
  path: string
  available: boolean
  complete: boolean | null
  successful: boolean | null
  generatedAt: string | null
  revision: string | null
  baseRevision: string | null
  metrics: Record<string, number | string | boolean | null>
  diagnostics: readonly string[]
}
export interface OperationsInput {
  generatedAt: string
  executionRevision?: string
  analysisHeadRevision?: string
  reports: readonly OperationsEvidence[]
}
export interface OperationsEntry extends OperationsEvidence { status: OperationsReportStatus }
export interface OperationsReport {
  generatedAt: string
  executionRevision?: string
  analysisHeadRevision?: string
  complete: boolean
  overallStatus: 'ready' | 'attention'
  counts: { expectedReports: number; readyReports: number; incompleteReports: number; missingReports: number; failedReports: number }
  reports: OperationsEntry[]
  trend: { available: false; reason: string }
  diagnostics: string[]
}

function validString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function statusFor(report: OperationsEvidence): OperationsReportStatus {
  if (!report.available) return 'missing'
  if (report.successful === false) return 'failed'
  if (report.complete !== true) return 'incomplete'
  return 'ready'
}

function validate(input: OperationsInput): string[] {
  const errors: string[] = []
  if (!input || typeof input !== 'object') return ['Operations input must be an object']
  if (!validString(input.generatedAt) || !Number.isFinite(Date.parse(input.generatedAt))) errors.push('generatedAt must be a valid date')
  if (input.executionRevision !== undefined && !validString(input.executionRevision)) errors.push('executionRevision must be non-empty when supplied')
  if (input.analysisHeadRevision !== undefined && !validString(input.analysisHeadRevision)) errors.push('analysisHeadRevision must be non-empty when supplied')
  if (!Array.isArray(input.reports)) return errors.concat('reports must be an array')
  if (input.reports.length === 0) errors.push('At least one operations report is required')

  const ids = new Set<string>()
  for (const report of input.reports) {
    if (!report || typeof report !== 'object') {
      errors.push('A report entry must be an object')
      continue
    }
    if (!validString(report.id) || !validString(report.name) || !validString(report.path)) {
      errors.push('A report entry has an empty id, name, or path')
      continue
    }
    if (ids.has(report.id)) errors.push('Duplicate report id: ' + report.id)
    ids.add(report.id)
    if (typeof report.available !== 'boolean') errors.push(report.id + ' has an invalid available flag')
    if (report.complete !== null && typeof report.complete !== 'boolean') errors.push(report.id + ' has an invalid complete flag')
    if (report.successful !== null && typeof report.successful !== 'boolean') errors.push(report.id + ' has an invalid successful flag')
    if (!report.metrics || typeof report.metrics !== 'object' || Array.isArray(report.metrics)) errors.push(report.id + ' metrics must be an object')
    if (!Array.isArray(report.diagnostics)) errors.push(report.id + ' diagnostics must be an array')
  }
  return errors
}

/** Summarizes collector availability, completeness, selected metrics, and revisions. */
export function analyzeOperations(input: OperationsInput): OperationsReport {
  const diagnostics = validate(input)
  const reports: OperationsEntry[] = (Array.isArray(input?.reports) ? input.reports : [])
    .filter(report => report && typeof report === 'object')
    .map(report => ({ ...report, status: statusFor(report) }))
    .sort((a, b) => a.id.localeCompare(b.id))
  const counts = {
    expectedReports: reports.length,
    readyReports: reports.filter(report => report.status === 'ready').length,
    incompleteReports: reports.filter(report => report.status === 'incomplete').length,
    missingReports: reports.filter(report => report.status === 'missing').length,
    failedReports: reports.filter(report => report.status === 'failed').length,
  }
  const complete = diagnostics.length === 0 && counts.expectedReports > 0 && counts.readyReports === counts.expectedReports
  return {
    generatedAt: validString(input?.generatedAt) ? input.generatedAt : new Date().toISOString(),
    ...(validString(input?.executionRevision) ? { executionRevision: input.executionRevision } : {}),
    ...(validString(input?.analysisHeadRevision) ? { analysisHeadRevision: input.analysisHeadRevision } : {}),
    complete,
    overallStatus: complete ? 'ready' : 'attention',
    counts,
    reports,
    trend: { available: false, reason: 'A prior operations report snapshot is not included in this CI run.' },
    diagnostics,
  }
}
