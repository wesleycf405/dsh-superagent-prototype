/**
 * Dependency Intelligence Engine.
 *
 * This module builds an explainable dependency graph from normalized package
 * manager output. Registry claims are emitted only when timestamped registry
 * evidence is explicitly supplied; lockfile presence alone is not evidence
 * that a version is current, supported, or safe.
 */

export type DependencySection = 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies'
export type DependencyEdgeKind = 'direct' | 'transitive'
export type DependencyFindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'
export type DependencyFindingCategory =
  | 'resolution'
  | 'version-conflict'
  | 'reproducibility'
  | 'lifecycle'
  | 'compatibility'
  | 'usage'
  | 'graph'

export interface DependencyDeclarationInput {
  name: string
  specifier: string
  section: DependencySection
  resolvedPackageId?: string | null
}

export interface DependencyReferenceInput {
  name: string
  specifier: string
  section?: DependencySection
  resolvedPackageId?: string | null
  optional?: boolean
}

export interface DependencyPackageInput {
  id: string
  name: string
  version: string
  dependencies?: DependencyReferenceInput[]
  license?: string | null
  enginesNode?: string | null
  integrity?: string | null
}

export interface DependencyRegistryEvidence {
  name: string
  source: string
  checkedAt: string
  latestVersion?: string | null
  deprecated?: boolean | null
  deprecationMessage?: string | null
  supported?: boolean | null
  supportMessage?: string | null
}

export interface DependencyAnalysisInput {
  root: { name: string; version: string }
  declarations: DependencyDeclarationInput[]
  packages: DependencyPackageInput[]
  /** Static imports are evidence of use, not proof that a package is otherwise unused. */
  staticImports?: Record<string, number>
  registryEvidence?: DependencyRegistryEvidence[]
  generatedAt?: string
}

export interface DependencyEdge {
  id: string
  fromId: string
  toId: string | null
  packageName: string
  specifier: string
  kind: DependencyEdgeKind
  section?: DependencySection
  optional: boolean
  resolved: boolean
}

export interface DependencyPackageNode {
  id: string
  name: string
  version: string
  direct: boolean
  sections: DependencySection[]
  directSpecifiers: string[]
  importedBySourceCount: number
  dependentCount: number
  dependentNames: string[]
  impactScore: number
  license: string | null
  enginesNode: string | null
  integrity: string | null
  reachable: boolean
}

export interface DependencyFinding {
  id: string
  packageName?: string
  packageIds?: string[]
  severity: DependencyFindingSeverity
  category: DependencyFindingCategory
  ruleId: string
  message: string
  evidence: string
  recommendation: string
  confidence: 'high' | 'medium' | 'low'
  source?: string
  checkedAt?: string
}

export interface DependencyGraphCounts {
  declaredDirect: number
  resolvedDirect: number
  unresolvedDirect: number
  unresolvedTransitive: number
  unresolvedPeerReferences: number
  transitiveEdges: number
  resolvedPackages: number
  reachablePackages: number
  duplicatePackageNames: number
  duplicateVersions: number
}

export interface DependencyModuleSummary {
  name: string
  packages: number
  directPackages: number
  transitivePackages: number
  unresolvedReferences: number
}

export interface DependencyAnalysisReport {
  root: { name: string; version: string }
  revision?: string
  generatedAt: string
  complete: boolean
  counts: DependencyGraphCounts
  packages: DependencyPackageNode[]
  edges: DependencyEdge[]
  findings: DependencyFinding[]
  modules: DependencyModuleSummary[]
  diagnostics: string[]
  registryEvidence: { supplied: number; fresh: number; stale: number }
}

export interface DependencyComparison {
  beforeRevision?: string
  afterRevision?: string
  added: Array<{ name: string; version: string }>
  removed: Array<{ name: string; version: string }>
  upgraded: Array<{ name: string; from: string; to: string }>
  downgraded: Array<{ name: string; from: string; to: string }>
  unchanged: number
}

export interface DependencyManifestInput {
  name: string
  version: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stablePackageId(path: string | undefined, name: string, version: string): string {
  if (path) {
    const normalized = path.replace(/\\/g, '/')
    const marker = '/.pnpm/'
    const index = normalized.lastIndexOf(marker)
    if (index >= 0) return normalized.slice(index + marker.length)
    const modulesIndex = normalized.lastIndexOf('/node_modules/')
    if (modulesIndex >= 0) return normalized.slice(modulesIndex + 1)
  }
  return `${name}@${version}`
}

/**
 * Converts package.json and pnpm's JSON dependency tree into normalized graph
 * input. It accepts the root project as one object or a one-element JSON array.
 */
export function buildDependencyAnalysisInput(
  manifestInput: unknown,
  listingInput: unknown,
  staticImports: Record<string, number> = {},
  generatedAt?: string,
): DependencyAnalysisInput {
  const manifest = asRecord(manifestInput)
  if (!manifest || !validString(manifest.name) || !validString(manifest.version)) {
    throw new TypeError('package.json must provide a package name and version')
  }
  const listedRoots = Array.isArray(listingInput) ? listingInput : [listingInput]
  const root = listedRoots.map(asRecord).find(item => item?.name === manifest.name) ?? asRecord(listedRoots[0])
  if (!root) throw new TypeError('pnpm list JSON did not contain a root project object')

  const declarations: DependencyDeclarationInput[] = []
  for (const section of SECTIONS) {
    const block = asRecord(manifest[section])
    if (!block) continue
    for (const [name, specifier] of Object.entries(block)) {
      if (!validString(specifier)) throw new TypeError(`Invalid dependency specifier for ${name}`)
      declarations.push({ name, specifier, section })
    }
  }

  const rootMaps = new Map<DependencySection, Record<string, unknown> | null>(
    SECTIONS.map(section => [section, asRecord(root[section])]),
  )
  const rootReference = (name: string, section: DependencySection): Record<string, unknown> | null => {
    const preferred = asRecord(rootMaps.get(section)?.[name])
    if (preferred) return preferred
    // pnpm may expose a peer provider under dependencies/devDependencies rather than a peer map.
    for (const fallback of SECTIONS) {
      if (fallback === section) continue
      const candidate = asRecord(rootMaps.get(fallback)?.[name])
      if (candidate) return candidate
    }
    return null
  }

  const packages = new Map<string, DependencyPackageInput>()
  const active = new Set<string>()
  const addReference = (nameHint: string, value: unknown): string | null => {
    const reference = asRecord(value)
    if (!reference) return null
    const name = validString(reference.name) ? reference.name : nameHint
    const version = validString(reference.version) ? reference.version : null
    if (!version) return null
    const id = stablePackageId(validString(reference.path) ? reference.path : undefined, name, version)
    if (active.has(id)) return id
    if (packages.has(id)) return id

    const engineMap = asRecord(reference.engines)
    const nodeEngine = engineMap?.node
    const node: DependencyPackageInput = {
      id,
      name,
      version,
      license: validString(reference.license) ? reference.license : null,
      enginesNode: validString(nodeEngine) ? nodeEngine : null,
      integrity: validString(reference.integrity) ? reference.integrity : null,
      dependencies: [],
    }
    packages.set(id, node)
    active.add(id)

    for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
      const children = asRecord(reference[section])
      if (!children) continue
      for (const childName of Object.keys(children).sort()) {
        const child = asRecord(children[childName])
        const childId = addReference(childName, child)
        node.dependencies!.push({
          name: childName,
          specifier: validString(child?.specifier)
            ? child.specifier
            : validString(child?.version) ? child.version : '*',
          section,
          ...(childId ? { resolvedPackageId: childId } : {}),
          optional: section === 'optionalDependencies' || child?.optional === true || asRecord(asRecord(reference.peerDependenciesMeta)?.[childName])?.optional === true,
        })
      }
    }
    active.delete(id)
    return id
  }

  for (const declaration of declarations) {
    const reference = rootReference(declaration.name, declaration.section)
    const packageId = reference ? addReference(declaration.name, reference) : null
    if (packageId) declaration.resolvedPackageId = packageId
  }

  return {
    root: { name: manifest.name, version: manifest.version },
    declarations,
    packages: [...packages.values()],
    staticImports,
    ...(generatedAt ? { generatedAt } : {}),
  }
}

export interface AnalyzeDependencyOptions {
  revision?: string
  generatedAt?: string
  evidenceFreshnessDays?: number
  now?: string
}

const SECTIONS: DependencySection[] = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
const SEVERITIES: DependencyFindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info']

function validString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function severityOrder(severity: DependencyFindingSeverity): number {
  return SEVERITIES.indexOf(severity)
}

function moduleName(packageName: string): string {
  if (packageName.startsWith('@')) return packageName.split('/').slice(0, 2).join('/')
  return packageName.split('/')[0] ?? packageName
}

function normalizeDate(value: string): number | null {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

interface ParsedVersion {
  core: [number, number, number]
  prerelease: string[] | null
}

function parseStableVersion(value: string): ParsedVersion | null {
  const match = value.trim().replace(/^v/, '').match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : null,
  }
}

function compareVersions(left: string, right: string): number | null {
  const a = parseStableVersion(left)
  const b = parseStableVersion(right)
  if (!a || !b) return null
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index]! < b.core[index]! ? -1 : 1
  }
  if (a.prerelease === null && b.prerelease === null) return 0
  if (a.prerelease === null) return 1
  if (b.prerelease === null) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumeric = /^\d+$/.test(leftPart)
    const rightNumeric = /^\d+$/.test(rightPart)
    if (leftNumeric && rightNumeric) return Number(leftPart) < Number(rightPart) ? -1 : 1
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return leftPart < rightPart ? -1 : 1
  }
  return 0
}

function isMutableSpecifier(specifier: string): boolean {
  const value = specifier.trim()
  return value === '*' ||
    value.toLowerCase() === 'latest' ||
    /^(?:https?:|git\+|git:|github:|file:|link:|workspace:\*|workspace:\^|workspace:~)/i.test(value)
}

function addFinding(
  findings: DependencyFinding[],
  finding: Omit<DependencyFinding, 'id'>,
): void {
  findings.push({
    ...finding,
    id: `${finding.ruleId}:${finding.packageName ?? finding.packageIds?.join('|') ?? 'workspace'}:${finding.evidence}`,
  })
}

function validateInput(input: DependencyAnalysisInput): string[] {
  const diagnostics: string[] = []
  if (!validString(input.root.name) || !validString(input.root.version)) {
    diagnostics.push('Root package name and version are required')
  }
  const declarationKeys = new Set<string>()
  for (const declaration of input.declarations) {
    if (!validString(declaration.name) || !validString(declaration.specifier) || !SECTIONS.includes(declaration.section)) {
      diagnostics.push('A root dependency declaration has an invalid name, specifier, or section')
      continue
    }
    const key = `${declaration.section}:${declaration.name}`
    if (declarationKeys.has(key)) diagnostics.push(`Duplicate root declaration: ${key}`)
    declarationKeys.add(key)
  }
  const packageIds = new Set<string>()
  for (const pkg of input.packages) {
    if (!validString(pkg.id) || !validString(pkg.name) || !validString(pkg.version)) {
      diagnostics.push('A resolved package has an empty id, name, or version')
      continue
    }
    if (packageIds.has(pkg.id)) diagnostics.push(`Duplicate resolved package id: ${pkg.id}`)
    packageIds.add(pkg.id)
  }
  return diagnostics
}

function getReachablePackages(
  rootEdges: readonly DependencyEdge[],
  edges: readonly DependencyEdge[],
): Set<string> {
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!edge.toId) continue
    const targets = adjacency.get(edge.fromId) ?? []
    targets.push(edge.toId)
    adjacency.set(edge.fromId, targets)
  }
  const reachable = new Set<string>()
  const queue = rootEdges.map(edge => edge.toId).filter((id): id is string => id !== null)
  while (queue.length > 0) {
    const id = queue.shift()!
    if (reachable.has(id)) continue
    reachable.add(id)
    queue.push(...(adjacency.get(id) ?? []))
  }
  return reachable
}

function findCycles(edges: readonly DependencyEdge[]): string[][] {
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!edge.toId || edge.fromId === 'root' || edge.section === 'peerDependencies') continue
    const targets = adjacency.get(edge.fromId) ?? []
    targets.push(edge.toId)
    adjacency.set(edge.fromId, targets)
  }
  const visited = new Set<string>()
  const active = new Set<string>()
  const stack: string[] = []
  const cycles: string[][] = []
  const known = new Set<string>()
  const visit = (id: string): void => {
    if (active.has(id)) {
      const start = stack.indexOf(id)
      const cycle = start >= 0 ? stack.slice(start).concat(id) : [id, id]
      const key = [...new Set(cycle)].sort().join('|')
      if (!known.has(key)) {
        known.add(key)
        cycles.push(cycle)
      }
      return
    }
    if (visited.has(id)) return
    visited.add(id)
    active.add(id)
    stack.push(id)
    for (const target of adjacency.get(id) ?? []) visit(target)
    stack.pop()
    active.delete(id)
  }
  for (const id of adjacency.keys()) visit(id)
  return cycles
}

function dependencyImpactScore(
  pkg: DependencyPackageInput,
  directSections: readonly DependencySection[],
  dependentCount: number,
  reachable: boolean,
): number {
  let score = 0
  if (directSections.includes('dependencies')) score += 45
  if (directSections.includes('peerDependencies')) score += 35
  if (directSections.includes('optionalDependencies')) score += 25
  if (directSections.includes('devDependencies')) score += 12
  score += Math.min(30, dependentCount * 5)
  if (reachable) score += 10
  if (pkg.enginesNode) score += 3
  return Math.min(100, score)
}

/**
 * Analyzes normalized package-manager inventory and its direct/transitive edges.
 * It does not query a registry; lifecycle and support claims require timestamped evidence.
 */
export function analyzeDependencyGraph(
  input: DependencyAnalysisInput,
  options: AnalyzeDependencyOptions = {},
): DependencyAnalysisReport {
  const diagnostics = validateInput(input)
  const packageById = new Map(input.packages.map(pkg => [pkg.id, pkg]))
  const directByPackageId = new Map<string, DependencyDeclarationInput[]>()
  const unresolvedDirectByName = new Map<string, DependencyDeclarationInput[]>()
  for (const declaration of input.declarations) {
    if (declaration.resolvedPackageId) {
      const declarations = directByPackageId.get(declaration.resolvedPackageId) ?? []
      declarations.push(declaration)
      directByPackageId.set(declaration.resolvedPackageId, declarations)
    } else {
      const declarations = unresolvedDirectByName.get(declaration.name) ?? []
      declarations.push(declaration)
      unresolvedDirectByName.set(declaration.name, declarations)
    }
  }

  const edges: DependencyEdge[] = []
  for (const [index, declaration] of input.declarations.entries()) {
    const targetId = declaration.resolvedPackageId && packageById.has(declaration.resolvedPackageId)
      ? declaration.resolvedPackageId
      : null
    if (declaration.resolvedPackageId && !targetId) {
      diagnostics.push(`Root dependency ${declaration.name} points to missing package id ${declaration.resolvedPackageId}`)
    }
    edges.push({
      id: `root:${declaration.section}:${declaration.name}:${index}`,
      fromId: 'root',
      toId: targetId,
      packageName: declaration.name,
      specifier: declaration.specifier,
      kind: 'direct',
      section: declaration.section,
      optional: declaration.section === 'optionalDependencies',
      resolved: targetId !== null,
    })
  }

  for (const pkg of input.packages) {
    for (const [index, dependency] of (pkg.dependencies ?? []).entries()) {
      const targetId = dependency.resolvedPackageId && packageById.has(dependency.resolvedPackageId)
        ? dependency.resolvedPackageId
        : null
      if (dependency.resolvedPackageId && !targetId) {
        diagnostics.push(`Package ${pkg.id} dependency ${dependency.name} points to missing package id ${dependency.resolvedPackageId}`)
      }
      edges.push({
        id: `${pkg.id}:${dependency.name}:${index}`,
        fromId: pkg.id,
        toId: targetId,
        packageName: dependency.name,
        specifier: dependency.specifier,
        kind: 'transitive',
        section: dependency.section ?? 'dependencies',
        optional: dependency.optional ?? false,
        resolved: targetId !== null,
      })
    }
  }

  const roots = edges.filter(edge => edge.fromId === 'root')
  const transitive = edges.filter(edge => edge.kind === 'transitive')
  const reachable = getReachablePackages(roots, edges)
  const dependents = new Map<string, Set<string>>()
  for (const edge of edges) {
    if (!edge.toId || edge.fromId === 'root') continue
    const values = dependents.get(edge.toId) ?? new Set<string>()
    values.add(edge.fromId)
    dependents.set(edge.toId, values)
  }
  const staticImports = input.staticImports ?? {}
  const nodes: DependencyPackageNode[] = input.packages.map(pkg => {
    const declarations = directByPackageId.get(pkg.id) ?? unresolvedDirectByName.get(pkg.name) ?? []
    const directSections = [...new Set(declarations.map(declaration => declaration.section))]
    const pkgDependents = [...(dependents.get(pkg.id) ?? new Set<string>())].sort()
    return {
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      direct: directSections.length > 0,
      sections: directSections,
      directSpecifiers: declarations.map(declaration => declaration.specifier).sort(),
      importedBySourceCount: staticImports[pkg.name] ?? 0,
      dependentCount: pkgDependents.length,
      dependentNames: pkgDependents.map(id => packageById.get(id)?.name ?? id),
      impactScore: dependencyImpactScore(pkg, directSections, pkgDependents.length, reachable.has(pkg.id)),
      license: pkg.license ?? null,
      enginesNode: pkg.enginesNode ?? null,
      integrity: pkg.integrity ?? null,
      reachable: reachable.has(pkg.id),
    }
  }).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version) || a.id.localeCompare(b.id))

  const findings: DependencyFinding[] = []
  const packagesByName = new Map<string, DependencyPackageNode[]>()
  for (const node of nodes) {
    const group = packagesByName.get(node.name) ?? []
    group.push(node)
    packagesByName.set(node.name, group)
  }

  for (const [name, group] of packagesByName) {
    const versions = [...new Set(group.map(pkg => pkg.version))].sort()
    if (versions.length > 1) {
      addFinding(findings, {
        packageName: name,
        packageIds: group.map(pkg => pkg.id).sort(),
        severity: 'medium',
        category: 'version-conflict',
        ruleId: 'multiple-installed-versions',
        message: `Multiple versions of ${name} are present in the dependency graph`,
        evidence: versions.join(', '),
        recommendation: 'Review whether the version split is expected; compare dependent paths before attempting deduplication.',
        confidence: 'high',
      })
    }
  }

  for (const edge of edges) {
    if (edge.resolved || edge.optional) continue
    if (edge.section === 'peerDependencies') {
      // Root peer dependencies are contracts supplied by the host application,
      // not packages that this project must install into its own graph.
      if (edge.fromId === 'root') continue
      addFinding(findings, {
        packageName: edge.packageName,
        severity: 'medium',
        category: 'compatibility',
        ruleId: 'unresolved-peer-dependency',
        message: `Peer dependency contract ${edge.packageName} is not resolved in the package tree`,
        evidence: `${edge.fromId} -> peer ${edge.packageName} (${edge.specifier})`,
        recommendation: 'Verify that the host application provides a compatible peer version; do not treat this peer contract as a normal installed dependency.',
        confidence: 'high',
      })
      continue
    }
    addFinding(findings, {
      packageName: edge.packageName,
      severity: 'high',
      category: 'resolution',
      ruleId: 'unresolved-dependency',
      message: `Dependency reference ${edge.packageName} could not be mapped to a resolved package`,
      evidence: `${edge.fromId} -> ${edge.packageName} (${edge.specifier})`,
      recommendation: 'Inspect the package-manager tree and lockfile before relying on this dependency path.',
      confidence: 'high',
    })
  }

  for (const edge of roots) {
    if (isMutableSpecifier(edge.specifier)) {
      addFinding(findings, {
        packageName: edge.packageName,
        severity: 'medium',
        category: 'reproducibility',
        ruleId: 'mutable-dependency-specifier',
        message: `Direct dependency ${edge.packageName} uses a mutable or non-registry specifier`,
        evidence: edge.specifier,
        recommendation: 'Prefer a reviewed registry version range and a committed lockfile; verify local, Git, or URL sources intentionally.',
        confidence: 'high',
      })
    }
  }

  const sourceImportNames = new Set(Object.keys(staticImports))
  for (const declaration of input.declarations) {
    if (declaration.section === 'peerDependencies' || declaration.section === 'optionalDependencies') continue
    if (declaration.name.startsWith('@types/')) continue
    if (sourceImportNames.has(declaration.name)) continue
    addFinding(findings, {
      packageName: declaration.name,
      severity: 'low',
      category: 'usage',
      ruleId: 'not-statically-imported',
      message: `No static source import was detected for direct dependency ${declaration.name}`,
      evidence: `Declared in ${declaration.section}; static import count is zero`,
      recommendation: 'Review scripts, configuration, dynamic imports, runtime plugins, type declarations and package-manager tooling before considering removal.',
      confidence: 'low',
    })
  }

  const now = normalizeDate(options.now ?? options.generatedAt ?? input.generatedAt ?? new Date().toISOString())
  const freshnessDays = options.evidenceFreshnessDays ?? 30
  if (!Number.isFinite(freshnessDays) || freshnessDays < 0) {
    diagnostics.push('Registry evidence freshness must be a non-negative number of days')
  }
  const freshnessMs = Math.max(0, freshnessDays) * 24 * 60 * 60 * 1000
  let freshEvidence = 0
  let staleEvidence = 0
  for (const evidence of input.registryEvidence ?? []) {
    const checkedAt = normalizeDate(evidence.checkedAt)
    if (!validString(evidence.name) || !validString(evidence.source) || checkedAt === null) {
      diagnostics.push(`Invalid registry evidence for ${evidence.name || 'unknown package'}`)
      continue
    }
    const isFresh = now !== null && checkedAt <= now && now - checkedAt <= freshnessMs
    if (isFresh) freshEvidence += 1
    else {
      staleEvidence += 1
      continue
    }
    const versions = packagesByName.get(evidence.name) ?? []
    if (evidence.deprecated === true) {
      addFinding(findings, {
        packageName: evidence.name,
        severity: 'high',
        category: 'lifecycle',
        ruleId: 'registry-deprecated',
        message: `Registry evidence marks ${evidence.name} as deprecated`,
        evidence: evidence.deprecationMessage ?? `Registry source: ${evidence.source}`,
        recommendation: 'Review the maintainer notice, downstream impact, and safe alternatives before planning a replacement.',
        confidence: 'high',
        source: evidence.source,
        checkedAt: evidence.checkedAt,
      })
    }
    if (evidence.supported === false) {
      addFinding(findings, {
        packageName: evidence.name,
        severity: 'high',
        category: 'compatibility',
        ruleId: 'registry-unsupported',
        message: `Registry evidence marks ${evidence.name} as unsupported`,
        evidence: evidence.supportMessage ?? `Registry source: ${evidence.source}`,
        recommendation: 'Confirm the support policy and evaluate a maintained alternative in an isolated test environment.',
        confidence: 'high',
        source: evidence.source,
        checkedAt: evidence.checkedAt,
      })
    }
    if (validString(evidence.latestVersion)) {
      for (const installed of versions) {
        const comparison = compareVersions(installed.version, evidence.latestVersion)
        if (comparison === null) {
          diagnostics.push(`Cannot compare non-standard version for ${evidence.name}: ${installed.version} vs ${evidence.latestVersion}`)
        } else if (comparison < 0) {
          addFinding(findings, {
            packageName: evidence.name,
            packageIds: [installed.id],
            severity: 'medium',
            category: 'lifecycle',
            ruleId: 'registry-update-available',
            message: `A newer version of ${evidence.name} is reported by the registry evidence`,
            evidence: `Installed ${installed.version}; latest reported ${evidence.latestVersion}`,
            recommendation: 'Review release notes, compatibility, license, security advisories, and test impact before proposing an upgrade.',
            confidence: 'medium',
            source: evidence.source,
            checkedAt: evidence.checkedAt,
          })
        }
      }
    }
  }

  for (const cycle of findCycles(edges)) {
    addFinding(findings, {
      packageIds: cycle,
      severity: 'high',
      category: 'graph',
      ruleId: 'dependency-cycle',
      message: 'A dependency cycle was detected in the resolved package graph',
      evidence: cycle.join(' -> '),
      recommendation: 'Inspect the package graph and the package-manager resolution before changing versions or installation structure.',
      confidence: 'high',
    })
  }

  findings.sort((a, b) =>
    severityOrder(a.severity) - severityOrder(b.severity) ||
    (a.packageName ?? '').localeCompare(b.packageName ?? '') ||
    a.ruleId.localeCompare(b.ruleId),
  )

  const modulesMap = new Map<string, DependencyPackageNode[]>()
  for (const node of nodes) {
    const module = moduleName(node.name)
    const group = modulesMap.get(module) ?? []
    group.push(node)
    modulesMap.set(module, group)
  }
  const modules = [...modulesMap.entries()].map(([name, group]) => ({
    name,
    packages: group.length,
    directPackages: group.filter(pkg => pkg.direct).length,
    transitivePackages: group.filter(pkg => !pkg.direct).length,
    unresolvedReferences: edges.filter(edge => moduleName(edge.packageName) === name && !edge.resolved).length,
  })).sort((a, b) => a.name.localeCompare(b.name))

  const duplicatePackageNames = [...packagesByName.values()].filter(group => new Set(group.map(pkg => pkg.version)).size > 1).length
  const duplicateVersions = [...packagesByName.values()].reduce((sum, group) => {
    const versions = new Set(group.map(pkg => pkg.version))
    return sum + Math.max(0, versions.size - 1)
  }, 0)
  const unresolvedDirect = roots.filter(edge => !edge.resolved && edge.section !== 'peerDependencies' && !edge.optional).length
  const unresolvedTransitive = transitive.filter(edge => !edge.resolved && !edge.optional && edge.section !== 'peerDependencies').length
  const unresolvedPeerReferences = edges.filter(edge => !edge.resolved && !edge.optional && edge.section === 'peerDependencies').length
  const counts: DependencyGraphCounts = {
    declaredDirect: input.declarations.length,
    resolvedDirect: roots.filter(edge => edge.resolved).length,
    unresolvedDirect,
    unresolvedTransitive,
    unresolvedPeerReferences,
    transitiveEdges: transitive.length,
    resolvedPackages: nodes.length,
    reachablePackages: reachable.size,
    duplicatePackageNames,
    duplicateVersions,
  }

  return {
    root: input.root,
    ...(options.revision ? { revision: options.revision } : {}),
    generatedAt: options.generatedAt ?? input.generatedAt ?? new Date().toISOString(),
    complete: diagnostics.length === 0 && unresolvedDirect === 0 && unresolvedTransitive === 0,
    counts,
    packages: nodes,
    edges,
    findings,
    modules,
    diagnostics,
    registryEvidence: {
      supplied: input.registryEvidence?.length ?? 0,
      fresh: freshEvidence,
      stale: staleEvidence,
    },
  }
}

/** Compares two complete inventories and classifies version movement by package name. */
export function compareDependencyGraphs(
  before: DependencyAnalysisReport,
  after: DependencyAnalysisReport,
): DependencyComparison {
  if (!before.complete || !after.complete) {
    throw new Error('Cannot compare incomplete dependency graph reports')
  }
  const versions = (report: DependencyAnalysisReport): Map<string, string> => {
    const map = new Map<string, string>()
    for (const pkg of report.packages) {
      const previous = map.get(pkg.name)
      if (!previous || compareVersions(pkg.version, previous) === 1) map.set(pkg.name, pkg.version)
    }
    return map
  }
  const oldVersions = versions(before)
  const newVersions = versions(after)
  const names = [...new Set([...oldVersions.keys(), ...newVersions.keys()])].sort()
  const added: DependencyComparison['added'] = []
  const removed: DependencyComparison['removed'] = []
  const upgraded: DependencyComparison['upgraded'] = []
  const downgraded: DependencyComparison['downgraded'] = []
  let unchanged = 0
  for (const name of names) {
    const oldVersion = oldVersions.get(name)
    const newVersion = newVersions.get(name)
    if (!oldVersion && newVersion) added.push({ name, version: newVersion })
    else if (oldVersion && !newVersion) removed.push({ name, version: oldVersion })
    else if (oldVersion && newVersion && oldVersion !== newVersion) {
      const comparison = compareVersions(oldVersion, newVersion)
      if (comparison === null) {
        unchanged += 1
      } else if (comparison < 0) upgraded.push({ name, from: oldVersion, to: newVersion })
      else downgraded.push({ name, from: oldVersion, to: newVersion })
    } else unchanged += 1
  }
  return {
    ...(before.revision ? { beforeRevision: before.revision } : {}),
    ...(after.revision ? { afterRevision: after.revision } : {}),
    added, removed, upgraded, downgraded, unchanged,
  }
}
