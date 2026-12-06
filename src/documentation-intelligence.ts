/**
 * Documentation Intelligence Engine: checks repository-local Markdown links
 * and heading fragments without judging documentation completeness or truth.
 */

export interface MarkdownDocumentInput { path: string; content: string }
export interface DocumentationAnalysisInput {
  revision?: string
  generatedAt: string
  documents: readonly MarkdownDocumentInput[]
  repositoryFiles: readonly string[]
}
export interface DocumentationLink {
  sourcePath: string
  text: string
  target: string
  status: 'external' | 'resolved' | 'broken' | 'missing-anchor' | 'placeholder'
  resolvedPath?: string
}
export interface DocumentationFinding {
  ruleId: 'broken-internal-link' | 'missing-heading-anchor'
  severity: 'low'
  sourcePath: string
  target: string
  evidence: string
  recommendation: string
}
export interface DocumentationAnalysisReport {
  revision?: string
  generatedAt: string
  complete: boolean
  counts: {
    documents: number
    links: number
    externalLinks: number
    internalLinks: number
    resolvedLinks: number
    placeholderLinks: number
    brokenLinks: number
    missingAnchors: number
  }
  documents: Array<{ path: string; links: number; internalLinks: number; issues: number }>
  links: DocumentationLink[]
  findings: DocumentationFinding[]
  diagnostics: string[]
}

const placeholders = new Set(['actual link', 'your link', 'insert link', 'insert url', 'link here', 'example link', 'placeholder'])

function validString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function normalizePath(value: string): string | null {
  const parts: string[] = []
  for (const segment of value.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(segment)
  }
  return parts.join('/')
}

function stripCode(text: string): string {
  let fence = ''
  const lines = text.split(/\r?\n/).map(line => {
    const marker = line.match(/^\s{0,3}(\x60{3,}|~{3,})/)
    if (marker) {
      const markerValue = marker[1] ?? ''
      const markerType = markerValue.charAt(0)
      if (markerType && !fence) fence = markerType
      else if (markerType && fence === markerType) fence = ''
      return ''
    }
    return fence ? '' : line
  })
  const tick = String.fromCharCode(96)
  const inlineCode = new RegExp(tick + '+[^\\n]*?' + tick + '+', 'g')
  return lines.join('\n').replace(inlineCode, '')
}

function markdownLinks(text: string): Array<{ text: string; target: string }> {
  const links: Array<{ text: string; target: string }> = []
  const pattern = /!?\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(?:\s+["'][^"'\n]*["'])?\)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(stripCode(text))) !== null) {
    const raw = match[2] ?? ''
    links.push({
      text: match[1] ?? '',
      target: raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw,
    })
  }
  return links
}

function slug(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/\x60/g, '')
    .replace(/[*_~]/g, '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

function anchorsFor(content: string): Set<string> {
  const result = new Set<string>()
  const occurrences = new Map<string, number>()
  const lines = stripCode(content).split(/\r?\n/)
  const addHeading = (value: string) => {
    const base = slug(value)
    const index = occurrences.get(base) ?? 0
    occurrences.set(base, index + 1)
    result.add(index ? base + '-' + index : base)
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const heading = line.match(/^\s{0,3}(?:>\s*){0,3}#{1,6}\s+(.+?)\s*#*\s*$/)
    if (heading?.[1]) addHeading(heading[1])
    const setext = line.match(/^\s{0,3}(?:>\s*){0,3}(=+|-+)\s*$/)
    const previous = i > 0 ? lines[i - 1] ?? '' : ''
    if (setext && previous.trim()) addHeading(previous.replace(/^\s{0,3}>\s*/, ''))
  }
  const ids = /<(?:a|[a-z][a-z0-9-]*)\b[^>]*\b(?:id|name)=["']([^"']+)["'][^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = ids.exec(stripCode(content))) !== null) {
    const id = match[1]
    if (id) result.add(id.toLowerCase())
  }
  return result
}

function resolveFile(source: string, target: string, files: Set<string>): string | null {
  const dir = source.split('/').slice(0, -1).join('/')
  const joined = target.startsWith('/') ? target.slice(1) : (dir ? dir + '/' : '') + target
  const path = normalizePath(joined)
  if (path === null) return null
  const candidates = [path]
  if (!/\.[^/]+$/.test(path)) candidates.push(path + '.md', path + '/README.md', path + '/index.md')
  return candidates.find(candidate => files.has(candidate)) ?? null
}

function splitTarget(value: string): { path: string; fragment: string | null } {
  const hash = value.indexOf('#')
  const rawPath = hash < 0 ? value : value.slice(0, hash)
  const query = rawPath.indexOf('?')
  return { path: query < 0 ? rawPath : rawPath.slice(0, query), fragment: hash < 0 ? null : value.slice(hash + 1) }
}

function isExternal(value: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)
}

function isPlaceholder(value: string): boolean {
  const target = value.trim().toLowerCase()
  return placeholders.has(target) || /^\{\{[^}]+\}\}$/.test(target)
}

function emptyReport(diagnostics: string[]): DocumentationAnalysisReport {
  return {
    generatedAt: new Date().toISOString(),
    complete: false,
    counts: { documents: 0, links: 0, externalLinks: 0, internalLinks: 0, resolvedLinks: 0, placeholderLinks: 0, brokenLinks: 0, missingAnchors: 0 },
    documents: [],
    links: [],
    findings: [],
    diagnostics,
  }
}

/** Analyzes Markdown links and reports reviewable integrity findings. */
export function analyzeDocumentation(input: DocumentationAnalysisInput): DocumentationAnalysisReport {
  if (!input || typeof input !== 'object') return emptyReport(['Documentation analysis input must be an object'])
  const diagnostics: string[] = []
  if (!validString(input.generatedAt) || !Number.isFinite(Date.parse(input.generatedAt))) diagnostics.push('Documentation generatedAt must be a valid date')
  if (input.revision !== undefined && !validString(input.revision)) diagnostics.push('Documentation revision must be non-empty when supplied')
  if (!Array.isArray(input.documents)) diagnostics.push('Documentation documents must be an array')
  if (!Array.isArray(input.repositoryFiles)) diagnostics.push('Documentation repositoryFiles must be an array')

  const documents = new Map<string, string>()
  const files = new Set<string>()
  for (const item of Array.isArray(input.repositoryFiles) ? input.repositoryFiles : []) {
    if (!validString(item)) {
      diagnostics.push('Repository file inventory contains an invalid path')
      continue
    }
    const path = normalizePath(item)
    if (path === null) diagnostics.push('Repository file path escapes the repository: ' + item)
    else files.add(path)
  }
  for (const item of Array.isArray(input.documents) ? input.documents : []) {
    if (!item || typeof item !== 'object' || !validString(item.path) || typeof item.content !== 'string') {
      diagnostics.push('A Markdown document has an invalid path or content')
      continue
    }
    const path = normalizePath(item.path)
    if (!path) {
      diagnostics.push('Markdown document path escapes the repository: ' + item.path)
      continue
    }
    if (!/\.(?:md|markdown)$/i.test(path)) {
      diagnostics.push('Documentation input is not Markdown: ' + path)
      continue
    }
    if (documents.has(path)) diagnostics.push('Duplicate Markdown document path: ' + path)
    documents.set(path, item.content)
    files.add(path)
  }

  const anchorIndex = new Map<string, Set<string>>()
  for (const [path, content] of documents) anchorIndex.set(path, anchorsFor(content))
  const links: DocumentationLink[] = []
  const findings: DocumentationFinding[] = []
  const perDocument = new Map<string, { links: number; internalLinks: number; issues: number }>()
  let externalLinks = 0
  let internalLinks = 0
  let resolvedLinks = 0
  let placeholderLinks = 0
  let brokenLinks = 0
  let missingAnchors = 0

  for (const [sourcePath, content] of [...documents.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const counts = { links: 0, internalLinks: 0, issues: 0 }
    for (const link of markdownLinks(content)) {
      counts.links += 1
      if (isExternal(link.target)) {
        externalLinks += 1
        links.push({ sourcePath, text: link.text, target: link.target, status: 'external' })
        continue
      }
      if (isPlaceholder(link.target)) {
        placeholderLinks += 1
        links.push({ sourcePath, text: link.text, target: link.target, status: 'placeholder' })
        continue
      }
      internalLinks += 1
      counts.internalLinks += 1
      const parts = splitTarget(link.target)
      let targetPath: string
      let fragment: string | null
      try {
        targetPath = decodeURIComponent(parts.path)
        fragment = parts.fragment === null ? null : decodeURIComponent(parts.fragment)
      } catch {
        targetPath = parts.path
        fragment = parts.fragment
        diagnostics.push('A Markdown link has invalid percent encoding: ' + sourcePath + ' -> ' + link.target)
      }
      const resolvedPath = targetPath ? resolveFile(sourcePath, targetPath, files) : sourcePath
      if (!resolvedPath) {
        brokenLinks += 1
        counts.issues += 1
        links.push({ sourcePath, text: link.text, target: link.target, status: 'broken' })
        findings.push({
          ruleId: 'broken-internal-link',
          severity: 'low',
          sourcePath,
          target: link.target,
          evidence: 'The target path does not exist in tracked repository files',
          recommendation: 'Correct the relative path or remove the stale link.',
        })
        continue
      }
      const targetAnchors = anchorIndex.get(resolvedPath)
      if (fragment && targetAnchors && !targetAnchors.has(fragment.toLowerCase())) {
        missingAnchors += 1
        counts.issues += 1
        links.push({ sourcePath, text: link.text, target: link.target, status: 'missing-anchor', resolvedPath })
        findings.push({
          ruleId: 'missing-heading-anchor',
          severity: 'low',
          sourcePath,
          target: link.target,
          evidence: 'The Markdown file exists, but the heading fragment was not found',
          recommendation: 'Update the fragment to match a heading or add a stable anchor.',
        })
        continue
      }
      resolvedLinks += 1
      links.push({ sourcePath, text: link.text, target: link.target, status: 'resolved', resolvedPath })
    }
    perDocument.set(sourcePath, counts)
  }

  findings.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath) || a.target.localeCompare(b.target) || a.ruleId.localeCompare(b.ruleId))
  return {
    ...(validString(input.revision) ? { revision: input.revision } : {}),
    generatedAt: validString(input.generatedAt) ? input.generatedAt : new Date().toISOString(),
    complete: diagnostics.length === 0,
    counts: {
      documents: documents.size,
      links: links.length,
      externalLinks,
      internalLinks,
      resolvedLinks,
      placeholderLinks,
      brokenLinks,
      missingAnchors,
    },
    documents: [...perDocument.entries()].map(([path, counts]) => ({ path, ...counts })),
    links,
    findings,
    diagnostics,
  }
}
