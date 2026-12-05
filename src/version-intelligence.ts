/**
 * Version Intelligence Engine.
 *
 * Records declared and observed tool/dependency versions without inferring
 * registry freshness, support, or security status.
 */

export type VersionCategory = 'runtime' | 'package-manager' | 'dependency' | 'constraint'

export interface VersionObservation {
  key: string
  category: VersionCategory
  name: string
  declaredVersion: string | null
  resolvedVersion: string | null
  source: string
}

export interface VersionInventoryInput {
  revision?: string
  generatedAt: string
  records: readonly VersionObservation[]
}

export interface VersionFinding {
  key: string
  category: VersionCategory
  severity: 'medium'
  ruleId: 'configured-version-drift' | 'exact-dependency-resolution-mismatch'
  message: string
  evidence: string
}

export interface VersionInventoryReport {
  revision?: string
  generatedAt: string
  complete: boolean
  counts: { records: number; findings: number }
  records: VersionObservation[]
  findings: VersionFinding[]
  diagnostics: string[]
}

export interface VersionChange {
  key: string
  name: string
  before: VersionObservation
  after: VersionObservation
}

export interface VersionComparisonReport {
  beforeRevision?: string
  afterRevision?: string
  complete: boolean
  counts: { added: number; removed: number; changed: number; unchanged: number; incomparable: number }
  added: VersionObservation[]
  removed: VersionObservation[]
  changed: VersionChange[]
  unchanged: string[]
  incomparable: Array<{ key: string; name: string; reason: string }>
  diagnostics: string[]
}

const categories = new Set<VersionCategory>(['runtime', 'package-manager', 'dependency', 'constraint'])

function validString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validNullableString(value: unknown): value is string | null {
  return value === null || validString(value)
}

function isExactVersion(value: string): boolean {
  return /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)
}

function versionPair(record: VersionObservation): string {
  return 'declared=' + (record.declaredVersion ?? 'unknown') +
    '; observed=' + (record.resolvedVersion ?? 'unknown')
}

function validateInventory(input: VersionInventoryInput): string[] {
  const diagnostics: string[] = []
  if (!input || typeof input !== 'object') return ['Version inventory must be an object']
  if (!validString(input.generatedAt) || !Number.isFinite(Date.parse(input.generatedAt))) {
    diagnostics.push('Version inventory generatedAt must be a valid date')
  }
  if (input.revision !== undefined && !validString(input.revision)) {
    diagnostics.push('Version inventory revision must be a non-empty string when supplied')
  }
  if (!Array.isArray(input.records)) {
    diagnostics.push('Version inventory records must be an array')
    return diagnostics
  }
  const keys = new Set<string>()
  for (const record of input.records) {
    if (!record || typeof record !== 'object') {
      diagnostics.push('A version observation must be an object')
      continue
    }
    if (!validString(record.key) || !validString(record.name) || !validString(record.source)) {
      diagnostics.push('A version observation has an empty key, name, or source')
      continue
    }
    if (!categories.has(record.category)) diagnostics.push('Version observation ' + record.key + ' has an invalid category')
    if (!validNullableString(record.declaredVersion) || !validNullableString(record.resolvedVersion)) {
      diagnostics.push('Version observation ' + record.key + ' has an invalid version value')
    }
    if (keys.has(record.key)) diagnostics.push('Duplicate version observation key: ' + record.key)
    keys.add(record.key)
  }
  return diagnostics
}

/** Builds a sorted version inventory and reports only exact, evidence-backed drift. */
export function analyzeVersionInventory(input: VersionInventoryInput): VersionInventoryReport {
  const diagnostics = validateInventory(input)
  const records = Array.isArray(input?.records)
    ? [...input.records].filter(record => record && typeof record === 'object')
      .map(record => ({ ...record }))
      .sort((a, b) => String(a.key).localeCompare(String(b.key)))
    : []
  const findings: VersionFinding[] = []

  for (const record of records) {
    if (!validString(record.key) || !validString(record.name) || !categories.has(record.category)) continue
    const declared = record.declaredVersion
    const observed = record.resolvedVersion
    if (!validString(declared) || !validString(observed) || declared === observed) continue

    if (record.category === 'runtime' || record.category === 'package-manager') {
      findings.push({
        key: record.key,
        category: record.category,
        severity: 'medium',
        ruleId: 'configured-version-drift',
        message: record.name + ' differs from its configured version',
        evidence: versionPair(record),
      })
    } else if (record.category === 'dependency' && isExactVersion(declared) && isExactVersion(observed)) {
      findings.push({
        key: record.key,
        category: record.category,
        severity: 'medium',
        ruleId: 'exact-dependency-resolution-mismatch',
        message: record.name + ' resolves to a different version than its exact declaration',
        evidence: versionPair(record),
      })
    }
  }

  findings.sort((a, b) => a.key.localeCompare(b.key) || a.ruleId.localeCompare(b.ruleId))
  return {
    ...(validString(input?.revision) ? { revision: input.revision } : {}),
    generatedAt: validString(input?.generatedAt) ? input.generatedAt : new Date().toISOString(),
    complete: diagnostics.length === 0,
    counts: { records: records.length, findings: findings.length },
    records,
    findings,
    diagnostics,
  }
}

/**
 * Compares configured declarations first, then observed versions where both
 * revisions have evidence. A missing historical observation is incomparable.
 */
export function compareVersionInventories(
  before: VersionInventoryReport,
  after: VersionInventoryReport,
): VersionComparisonReport {
  const diagnostics: string[] = []
  if (!before || !Array.isArray(before.records)) diagnostics.push('Before version inventory is missing or invalid')
  if (!after || !Array.isArray(after.records)) diagnostics.push('After version inventory is missing or invalid')
  const oldRecords = Array.isArray(before?.records) ? before.records : []
  const newRecords = Array.isArray(after?.records) ? after.records : []
  const oldByKey = new Map<string, VersionObservation>()
  const newByKey = new Map<string, VersionObservation>()
  for (const record of oldRecords) {
    if (record && validString(record.key)) {
      if (oldByKey.has(record.key)) diagnostics.push('Duplicate before version observation key: ' + record.key)
      oldByKey.set(record.key, record)
    }
  }
  for (const record of newRecords) {
    if (record && validString(record.key)) {
      if (newByKey.has(record.key)) diagnostics.push('Duplicate after version observation key: ' + record.key)
      newByKey.set(record.key, record)
    }
  }

  const keys = [...new Set([...oldByKey.keys(), ...newByKey.keys()])].sort()
  const added: VersionObservation[] = []
  const removed: VersionObservation[] = []
  const changed: VersionChange[] = []
  const unchanged: string[] = []
  const incomparable: VersionComparisonReport['incomparable'] = []

  for (const key of keys) {
    const oldRecord = oldByKey.get(key)
    const newRecord = newByKey.get(key)
    if (!oldRecord && newRecord) {
      added.push(newRecord)
      continue
    }
    if (oldRecord && !newRecord) {
      removed.push(oldRecord)
      continue
    }
    if (!oldRecord || !newRecord) continue

    if (oldRecord.declaredVersion !== newRecord.declaredVersion) {
      changed.push({ key, name: newRecord.name, before: oldRecord, after: newRecord })
    } else if (oldRecord.resolvedVersion !== null && newRecord.resolvedVersion !== null) {
      if (oldRecord.resolvedVersion !== newRecord.resolvedVersion) {
        changed.push({ key, name: newRecord.name, before: oldRecord, after: newRecord })
      } else {
        unchanged.push(key)
      }
    } else if (oldRecord.resolvedVersion === null && newRecord.resolvedVersion === null) {
      unchanged.push(key)
    } else {
      incomparable.push({
        key,
        name: newRecord.name,
        reason: 'A resolved version is missing from one revision',
      })
    }
  }

  return {
    ...(validString(before?.revision) ? { beforeRevision: before.revision } : {}),
    ...(validString(after?.revision) ? { afterRevision: after.revision } : {}),
    complete: diagnostics.length === 0 && before?.complete !== false && after?.complete !== false,
    counts: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      unchanged: unchanged.length,
      incomparable: incomparable.length,
    },
    added,
    removed,
    changed,
    unchanged,
    incomparable,
    diagnostics,
  }
}
