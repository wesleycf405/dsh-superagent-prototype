import { describe, expect, it } from 'vitest'
import {
  buildDependencyAnalysisInput,
  analyzeDependencyGraph,
  compareDependencyGraphs,
  type DependencyAnalysisInput,
  type DependencyPackageInput,
} from '../src/dependency-intelligence.ts'

function pkg(
  id: string,
  name: string,
  version: string,
  dependencies: DependencyPackageInput['dependencies'] = [],
): DependencyPackageInput {
  return { id, name, version, dependencies }
}

function inventory(overrides: Partial<DependencyAnalysisInput> = {}): DependencyAnalysisInput {
  return {
    root: { name: 'marketplace-ads-ai', version: '0.1.0' },
    declarations: [
      { name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' },
      { name: 'beta', specifier: '~2.0.0', section: 'devDependencies', resolvedPackageId: 'beta@2.1.0' },
    ],
    packages: [
      pkg('alpha@1.2.0', 'alpha', '1.2.0', [
        { name: 'gamma', specifier: '^3.0.0', resolvedPackageId: 'gamma@3.0.0' },
      ]),
      pkg('beta@2.1.0', 'beta', '2.1.0'),
      pkg('gamma@3.0.0', 'gamma', '3.0.0'),
    ],
    staticImports: { alpha: 2, gamma: 1 },
    generatedAt: '2026-12-04T12:00:00.000Z',
    ...overrides,
  }
}

describe('dependency intelligence', () => {
  it('builds direct and transitive edges and computes reachable packages and impact', () => {
    const report = analyzeDependencyGraph(inventory(), { revision: 'r1' })
    expect(report.complete).toBe(true)
    expect(report.counts).toEqual({
      declaredDirect: 2,
      resolvedDirect: 2,
      unresolvedDirect: 0,
      unresolvedTransitive: 0,
      unresolvedPeerReferences: 0,
      transitiveEdges: 1,
      resolvedPackages: 3,
      reachablePackages: 3,
      duplicatePackageNames: 0,
      duplicateVersions: 0,
    })
    expect(report.packages.find(item => item.name === 'alpha')).toMatchObject({
      direct: true,
      sections: ['dependencies'],
      version: '1.2.0',
      importedBySourceCount: 2,
      reachable: true,
    })
    expect(report.packages.find(item => item.name === 'gamma')).toMatchObject({
      direct: false,
      dependentCount: 1,
      dependentNames: ['alpha'],
      reachable: true,
    })
    expect(report.edges.find(edge => edge.packageName === 'gamma')).toMatchObject({
      kind: 'transitive',
      fromId: 'alpha@1.2.0',
      toId: 'gamma@3.0.0',
      resolved: true,
    })
    expect(report.packages.find(item => item.name === 'alpha')!.impactScore)
      .toBeGreaterThan(report.packages.find(item => item.name === 'beta')!.impactScore)
  })

  it('reports duplicate versions with evidence, without automatically deduplicating them', () => {
    const input = inventory({
      packages: [
        pkg('alpha@1.2.0', 'alpha', '1.2.0'),
        pkg('alpha@2.0.0', 'alpha', '2.0.0'),
        pkg('beta@2.1.0', 'beta', '2.1.0'),
      ],
    })
    const report = analyzeDependencyGraph(input)
    expect(report.counts.duplicatePackageNames).toBe(1)
    expect(report.counts.duplicateVersions).toBe(1)
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'multiple-installed-versions',
      packageName: 'alpha',
      evidence: '1.2.0, 2.0.0',
      confidence: 'high',
    }))
  })

  it('marks missing resolutions as incomplete and reports unresolved references', () => {
    const report = analyzeDependencyGraph(inventory({
      declarations: [
        { name: 'missing', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'missing@1.0.0' },
      ],
      packages: [],
    }))
    expect(report.complete).toBe(false)
    expect(report.counts.unresolvedDirect).toBe(1)
    expect(report.diagnostics).toContain('Root dependency missing points to missing package id missing@1.0.0')
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'unresolved-dependency',
      packageName: 'missing',
      severity: 'high',
    }))
  })

  it('flags mutable direct specifiers and static-import gaps as review signals', () => {
    const report = analyzeDependencyGraph(inventory({
      declarations: [
        { name: 'alpha', specifier: 'latest', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' },
        { name: 'beta', specifier: 'git+https://example.test/repo.git', section: 'devDependencies', resolvedPackageId: 'beta@2.1.0' },
      ],
      packages: [pkg('alpha@1.2.0', 'alpha', '1.2.0'), pkg('beta@2.1.0', 'beta', '2.1.0')],
      staticImports: { alpha: 1 },
    }))
    expect(report.findings.filter(item => item.ruleId === 'mutable-dependency-specifier')).toHaveLength(2)
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'not-statically-imported',
      packageName: 'beta',
      severity: 'low',
      confidence: 'low',
    }))
    expect(report.complete).toBe(true)
  })

  it('uses only fresh timestamped registry evidence for lifecycle and support claims', () => {
    const report = analyzeDependencyGraph(inventory({
      registryEvidence: [
        {
          name: 'alpha',
          source: 'registry metadata snapshot',
          checkedAt: '2026-12-03T12:00:00.000Z',
          latestVersion: '1.5.0',
          deprecated: true,
          deprecationMessage: 'Package has been superseded',
        },
        {
          name: 'beta',
          source: 'old registry snapshot',
          checkedAt: '2026-10-01T12:00:00.000Z',
          latestVersion: '9.0.0',
          supported: false,
        },
      ],
    }), { now: '2026-12-04T12:00:00.000Z', evidenceFreshnessDays: 30 })
    expect(report.registryEvidence).toEqual({ supplied: 2, fresh: 1, stale: 1 })
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'registry-deprecated',
      packageName: 'alpha',
      evidence: 'Package has been superseded',
    }))
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'registry-update-available',
      packageName: 'alpha',
      evidence: 'Installed 1.2.0; latest reported 1.5.0',
    }))
    expect(report.findings.some(item => item.ruleId === 'registry-unsupported' && item.packageName === 'beta')).toBe(false)
  })

  it('detects resolved dependency cycles and retains full path evidence', () => {
    const report = analyzeDependencyGraph(inventory({
      declarations: [{ name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' }],
      packages: [
        pkg('alpha@1.2.0', 'alpha', '1.2.0', [{ name: 'beta', specifier: '^1.0.0', resolvedPackageId: 'beta@1.0.0' }]),
        pkg('beta@1.0.0', 'beta', '1.0.0', [{ name: 'alpha', specifier: '^1.0.0', resolvedPackageId: 'alpha@1.2.0' }]),
      ],
    }))
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'dependency-cycle',
      severity: 'high',
      evidence: expect.stringContaining('alpha@1.2.0'),
    }))
  })

  it('rejects malformed inventories and incompatible evidence timestamps', () => {
    expect(analyzeDependencyGraph(inventory({
      declarations: [
        { name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' },
        { name: 'alpha', specifier: '^2.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' },
      ],
    })).diagnostics).toContain('Duplicate root declaration: dependencies:alpha')

    const invalidEvidence = analyzeDependencyGraph(inventory({
      registryEvidence: [{
        name: 'alpha',
        source: 'registry',
        checkedAt: 'not-a-date',
        latestVersion: '2.0.0',
      }],
    }))
    expect(invalidEvidence.diagnostics).toContain('Invalid registry evidence for alpha')
    expect(invalidEvidence.registryEvidence.fresh).toBe(0)
  })

  it('compares two complete inventories and classifies additions, removals, upgrades, and downgrades', () => {
    const before = analyzeDependencyGraph(inventory({
      declarations: [
        { name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' },
        { name: 'beta', specifier: '^2.0.0', section: 'dependencies', resolvedPackageId: 'beta@2.1.0' },
        { name: 'delta', specifier: '^4.0.0', section: 'dependencies', resolvedPackageId: 'delta@4.0.0' },
      ],
      packages: [
        pkg('alpha@1.2.0', 'alpha', '1.2.0'),
        pkg('beta@2.1.0', 'beta', '2.1.0'),
        pkg('delta@4.0.0', 'delta', '4.0.0'),
      ],
    }))
    const after = analyzeDependencyGraph(inventory({
      declarations: [
        { name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.5.0' },
        { name: 'beta', specifier: '^2.0.0', section: 'dependencies', resolvedPackageId: 'beta@2.0.0' },
        { name: 'epsilon', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'epsilon@1.0.0' },
      ],
      packages: [
        pkg('alpha@1.5.0', 'alpha', '1.5.0'),
        pkg('beta@2.0.0', 'beta', '2.0.0'),
        pkg('epsilon@1.0.0', 'epsilon', '1.0.0'),
      ],
    }))
    const comparison = compareDependencyGraphs(before, after)
    expect(comparison.added).toEqual([{ name: 'epsilon', version: '1.0.0' }])
    expect(comparison.removed).toEqual([{ name: 'delta', version: '4.0.0' }])
    expect(comparison.upgraded).toEqual([{ name: 'alpha', from: '1.2.0', to: '1.5.0' }])
    expect(comparison.downgraded).toEqual([{ name: 'beta', from: '2.1.0', to: '2.0.0' }])
    expect(comparison.unchanged).toBe(0)
  })


  it('normalizes a pnpm JSON tree with production, development, optional, peer, and transitive packages', () => {
    const path = (packageName: string, version: string) =>
      `/repo/node_modules/.pnpm/${packageName.replace('/', '+')}@${version}/node_modules/${packageName}`
    const manifest = {
      name: 'marketplace-ads-ai',
      version: '0.1.0',
      dependencies: { alpha: '^1.0.0' },
      devDependencies: { beta: '~2.0.0' },
      optionalDependencies: { gamma: '^3.0.0' },
      peerDependencies: { delta: '^4.0.0' },
    }
    const listing = [{
      name: 'marketplace-ads-ai',
      version: '0.1.0',
      dependencies: {
        alpha: {
          name: 'alpha',
          version: '1.2.0',
          path: path('alpha', '1.2.0'),
          dependencies: {
            epsilon: {
              name: 'epsilon',
              version: '5.0.0',
              path: path('epsilon', '5.0.0'),
            },
          },
        },
      },
      devDependencies: {
        beta: { name: 'beta', version: '2.1.0', path: path('beta', '2.1.0') },
      },
      optionalDependencies: {
        gamma: { name: 'gamma', version: '3.0.0', path: path('gamma', '3.0.0') },
      },
      peerDependencies: {
        delta: { name: 'delta', version: '4.2.0', path: path('delta', '4.2.0') },
      },
    }]
    const input = buildDependencyAnalysisInput(manifest, listing, { alpha: 2, epsilon: 1 }, '2026-12-04T12:00:00.000Z')
    const report = analyzeDependencyGraph(input, { revision: 'pnpm-lock-revision' })

    expect(input.declarations.map(item => [item.name, item.section])).toEqual([
      ['alpha', 'dependencies'],
      ['beta', 'devDependencies'],
      ['gamma', 'optionalDependencies'],
      ['delta', 'peerDependencies'],
    ])
    expect(report.complete).toBe(true)
    expect(report.counts).toMatchObject({
      declaredDirect: 4,
      resolvedDirect: 4,
      unresolvedDirect: 0,
      unresolvedTransitive: 0,
      resolvedPackages: 5,
      reachablePackages: 5,
      transitiveEdges: 1,
    })
    expect(report.packages.find(item => item.name === 'alpha')).toMatchObject({
      direct: true,
      importedBySourceCount: 2,
    })
    expect(report.packages.find(item => item.name === 'epsilon')).toMatchObject({
      direct: false,
      dependentNames: ['alpha'],
      importedBySourceCount: 1,
    })
    expect(report.revision).toBe('pnpm-lock-revision')
  })

  it('compares stable releases after prereleases instead of treating them as the same version', () => {
    const before = analyzeDependencyGraph(inventory({
      declarations: [{ name: 'alpha', specifier: '^2.0.0-beta.1', section: 'dependencies', resolvedPackageId: 'alpha@2.0.0-beta.2' }],
      packages: [pkg('alpha@2.0.0-beta.2', 'alpha', '2.0.0-beta.2')],
    }), { revision: 'before' })
    const after = analyzeDependencyGraph(inventory({
      declarations: [{ name: 'alpha', specifier: '^2.0.0', section: 'dependencies', resolvedPackageId: 'alpha@2.0.0' }],
      packages: [pkg('alpha@2.0.0', 'alpha', '2.0.0')],
    }), { revision: 'after' })
    expect(compareDependencyGraphs(before, after)).toMatchObject({
      beforeRevision: 'before',
      afterRevision: 'after',
      upgraded: [{ name: 'alpha', from: '2.0.0-beta.2', to: '2.0.0' }],
    })
  })

  it('counts an optional unresolved transitive edge without marking the whole graph incomplete', () => {
    const report = analyzeDependencyGraph(inventory({
      declarations: [{ name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' }],
      packages: [pkg('alpha@1.2.0', 'alpha', '1.2.0', [
        { name: 'platform-addon', specifier: '^1.0.0', optional: true },
      ])],
    }))
    expect(report.complete).toBe(true)
    expect(report.counts.unresolvedTransitive).toBe(0)
    expect(report.findings.some(item => item.ruleId === 'unresolved-dependency' && item.packageName === 'platform-addon')).toBe(false)
  })

  it('accepts JSON output as an object or one-element array and rejects malformed roots', () => {
    const manifest = { name: 'sample', version: '1.0.0', dependencies: { alpha: '^1.0.0' } }
    const listing = { name: 'sample', dependencies: { alpha: { name: 'alpha', version: '1.0.0', path: '/repo/node_modules/.pnpm/alpha@1.0.0/node_modules/alpha' } } }
    expect(buildDependencyAnalysisInput(manifest, [listing]).packages).toHaveLength(1)
    expect(buildDependencyAnalysisInput(manifest, listing).packages).toHaveLength(1)
    expect(() => buildDependencyAnalysisInput({}, listing)).toThrow('package.json must provide a package name and version')
    expect(() => buildDependencyAnalysisInput(manifest, null)).toThrow('pnpm list JSON did not contain a root project object')
  })


  it('does not report peer-contract cycles as installed dependency cycles', () => {
    const report = analyzeDependencyGraph(inventory({
      declarations: [{ name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' }],
      packages: [
        pkg('alpha@1.2.0', 'alpha', '1.2.0', [
          { name: 'host-api', specifier: '^2.0.0', section: 'peerDependencies', resolvedPackageId: 'host-api@2.1.0' },
        ]),
        pkg('host-api@2.1.0', 'host-api', '2.1.0', [
          { name: 'alpha', specifier: '^1.0.0', section: 'peerDependencies', resolvedPackageId: 'alpha@1.2.0' },
        ]),
      ],
    }))
    expect(report.complete).toBe(true)
    expect(report.findings.some(item => item.ruleId === 'dependency-cycle')).toBe(false)
    expect(report.counts.transitiveEdges).toBe(2)
  })

  it('keeps unresolved non-optional peer contracts visible without treating them as install failures', () => {
    const report = analyzeDependencyGraph(inventory({
      declarations: [{ name: 'alpha', specifier: '^1.0.0', section: 'dependencies', resolvedPackageId: 'alpha@1.2.0' }],
      packages: [pkg('alpha@1.2.0', 'alpha', '1.2.0', [
        { name: 'host-api', specifier: '^2.0.0', section: 'peerDependencies' },
      ])],
    }))
    expect(report.complete).toBe(true)
    expect(report.counts.unresolvedTransitive).toBe(0)
    expect(report.counts.unresolvedPeerReferences).toBe(1)
    expect(report.findings).toContainEqual(expect.objectContaining({
      ruleId: 'unresolved-peer-dependency',
      category: 'compatibility',
      packageName: 'host-api',
      severity: 'medium',
    }))
  })

  it('refuses to compare incomplete reports', () => {
    const valid = analyzeDependencyGraph(inventory())
    const invalid = analyzeDependencyGraph(inventory({ declarations: [], packages: [] }))
    expect(() => compareDependencyGraphs(valid, { ...invalid, complete: false }))
      .toThrow('Cannot compare incomplete dependency graph reports')
  })
})
