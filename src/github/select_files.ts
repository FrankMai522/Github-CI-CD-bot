import type { PRFile } from './pull_requests.ts'

const DEFAULT_MAX_TOKENS = 8000
export const DEFAULT_IGNORE_PATHS: string[] = [
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'Cargo.lock',
  'Gemfile.lock',
  'poetry.lock',
  'composer.lock',
  'go.sum',
  'dist/',
  'build/',
  'out/',
  'node_modules/',
  '.next/',
  'coverage/',
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.generated.*',
  '*.gen.*'
]

export interface FitFilesParams {
  files: PRFile[]
  ignorePaths?: string[]
  maxTokens?: number
}

export interface SelectFiles {
  kept: PRFile[]
  skipped: PRFile[]
}

function matchIgnorePath(filename: string, pattern: string): boolean {
  const normalizedFile = filename.replaceAll('\\', '/')
  const normalizedPattern = pattern.trim().replaceAll('\\', '/')

  if (!normalizedPattern) return false

  if (normalizedPattern.endsWith('/')) {
    return (
      normalizedFile.startsWith(normalizedPattern) ||
      normalizedFile.includes(`/${normalizedPattern}`)
    )
  }

  if (!normalizedPattern.includes('/') && !normalizedPattern.includes('*')) {
    const basename = normalizedFile.split('/').pop() ?? normalizedFile
    return (
      normalizedFile === normalizedPattern || basename === normalizedPattern
    )
  }

  const escaped = normalizedPattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')

  const regex = new RegExp(`^${escaped}$`)
  return regex.test(normalizedFile)
}

function isIgnored(filename: string, ignorePaths: string[]): boolean {
  return ignorePaths.some((pattern) => matchIgnorePath(filename, pattern))
}

export function fitFiles({
  files,
  ignorePaths,
  maxTokens
}: FitFilesParams): SelectFiles {
  const kept: PRFile[] = []
  const skipped: PRFile[] = []
  const remaining: PRFile[] = []
  const resolvedIgnorePaths = ignorePaths ?? DEFAULT_IGNORE_PATHS
  const budget = maxTokens ?? DEFAULT_MAX_TOKENS

  const sorted = [...files].sort(
    (a, b) =>
      b.changes - a.changes ||
      b.additions - a.additions ||
      a.filename.localeCompare(b.filename)
  )

  for (const file of sorted) {
    if (isIgnored(file.filename, resolvedIgnorePaths)) {
      skipped.push(file)
    } else {
      remaining.push(file)
    }
  }

  let usedTokens = 0
  for (const file of remaining) {
    const tokens = Math.ceil((file.patch?.length ?? 0) / 4)

    if (usedTokens + tokens <= budget) {
      kept.push(file)
      usedTokens += tokens
    } else {
      skipped.push(file)
    }
  }

  return {
    kept,
    skipped
  }
}
