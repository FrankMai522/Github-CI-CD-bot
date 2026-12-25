import { describe, expect, it } from '@jest/globals'
import {
  Octokit,
  ListFiles,
  createFakeOctokit
} from '../__fixtures__/octokit.ts'
import { fetchPR } from '../src/github/pull_requests.ts'
import { fitFiles, DEFAULT_IGNORE_PATHS } from '../src/github/select_files.ts'
import type { PRFile } from '../src/github/pull_requests.ts'

type FilesResponse = Awaited<ReturnType<ListFiles>>
type FileItem = FilesResponse['data'][number]

function makeFileItem(overrides: Partial<FileItem> = {}): FileItem {
  return {
    sha: 'file-sha-1',
    filename: 'src/greet.ts',
    status: 'added',
    additions: 3,
    deletions: 0,
    changes: 3,
    patch: "@@ -0,0 +1,3 @@\n+export function greet() {\n+  return 'hi';\n+}\n",
    ...overrides
  } as FileItem
}

function toPRFile(item: FileItem): PRFile {
  const hasPatch = item.patch !== undefined
  return {
    filename: item.filename,
    status: item.status,
    additions: item.additions,
    deletions: item.deletions,
    changes: item.changes,
    hasPatch,
    patch: item.patch
  }
}

describe('select_files.ts', () => {
  it('filters default ignored paths without mutating input', () => {
    const files: PRFile[] = [
      toPRFile(makeFileItem({ filename: 'src/index.ts', changes: 10 })),
      toPRFile(
        makeFileItem({
          filename: 'package-lock.json',
          changes: 5000,
          patch: 'x'.repeat(2000)
        })
      ),
      toPRFile(
        makeFileItem({
          filename: 'dist/bundle.js',
          changes: 2000,
          patch: 'y'.repeat(1200)
        })
      ),
      toPRFile(makeFileItem({ filename: 'README.md', changes: 4 }))
    ]
    const snapshot = files.map((f) => ({ ...f }))

    const result = fitFiles({ files })

    expect(files).toEqual(snapshot)
    expect(result.kept.map((f) => f.filename)).toEqual([
      'src/index.ts',
      'README.md'
    ])
    expect(result.skipped.map((f) => f.filename)).toEqual([
      'package-lock.json',
      'dist/bundle.js'
    ])
    expect(DEFAULT_IGNORE_PATHS).toContain('package-lock.json')
    expect(DEFAULT_IGNORE_PATHS).toContain('dist/')
  })

  it('sorts by changes descending with additions and filename tie-breakers', () => {
    const files: PRFile[] = [
      toPRFile(
        makeFileItem({ filename: 'src/b.ts', changes: 10, additions: 5 })
      ),
      toPRFile(
        makeFileItem({ filename: 'src/a.ts', changes: 10, additions: 5 })
      ),
      toPRFile(
        makeFileItem({
          filename: 'src/high-add.ts',
          changes: 10,
          additions: 9
        })
      ),
      toPRFile(
        makeFileItem({ filename: 'src/top.ts', changes: 25, additions: 20 })
      )
    ]

    const result = fitFiles({ files, ignorePaths: [] })

    expect(result.kept.map((f) => f.filename)).toEqual([
      'src/top.ts',
      'src/high-add.ts',
      'src/a.ts',
      'src/b.ts'
    ])
  })

  it('handles 50+ PR files with maxTokens budget and binary files', () => {
    const generated = Array.from({ length: 55 }, (_, i) => {
      const num = i + 1
      return toPRFile(
        makeFileItem({
          sha: `sha-${num}`,
          filename: `tmp-test-files/file-${num}.ts`,
          status: 'modified',
          additions: num,
          deletions: 1,
          changes: num * 2,
          patch: 'a'.repeat(200) // ceil(200 / 4) = 50 tokens
        })
      )
    })

    const binary = toPRFile(
      makeFileItem({
        sha: 'img-sha-1',
        filename: 'assets/logo.png',
        status: 'added',
        additions: 0,
        deletions: 0,
        changes: 0,
        patch: undefined
      })
    )

    const ignored = toPRFile(
      makeFileItem({
        sha: 'dist-sha-1',
        filename: 'dist/bundle.js',
        status: 'modified',
        additions: 500,
        deletions: 100,
        changes: 600,
        patch: 'z'.repeat(2000)
      })
    )

    const maxTokens = 500
    const result = fitFiles({
      files: [...generated, binary, ignored],
      ignorePaths: DEFAULT_IGNORE_PATHS,
      maxTokens
    })

    expect(result.skipped.map((f) => f.filename)).toContain('dist/bundle.js')
    expect(result.kept[0].filename).toBe('tmp-test-files/file-55.ts')
    expect(result.kept.map((f) => f.filename)).toContain('assets/logo.png')

    const usedTokens = result.kept.reduce(
      (sum, f) => sum + Math.ceil((f.patch?.length ?? 0) / 4),
      0
    )
    expect(usedTokens).toBeLessThanOrEqual(maxTokens)
  })

  it('works end-to-end with fetchPR using createFakeOctokit', async () => {
    const octokit = createFakeOctokit()

    octokit.rest.pulls.get.mockResolvedValue({
      data: {
        title: 'Sandbox PR',
        body: 'Tests ignored and overflow files',
        user: { login: 'octocat' },
        base: { sha: 'base-sha' },
        head: { sha: 'head-sha' }
      }
    } as never)

    octokit.rest.pulls.listFiles.mockResolvedValue({
      data: [
        makeFileItem({
          filename: 'src/big.ts',
          changes: 40,
          patch: 'a'.repeat(80) // 20 tokens
        }),
        makeFileItem({
          filename: 'src/small.ts',
          changes: 5,
          patch: 'b'.repeat(40) // 10 tokens
        }),
        makeFileItem({
          filename: 'package-lock.json',
          changes: 900,
          patch: 'c'.repeat(800)
        })
      ]
    } as FilesResponse)

    const pr = await fetchPR({
      octokit: octokit as unknown as Octokit,
      owner: 'acme',
      repo: 'widget',
      pullNumber: 42
    })

    console.log(
      pr.files.map((f) => ({
        filename: f.filename,
        changes: f.changes,
        patchLen: f.patch?.length ?? 0,
        estTokens: Math.ceil((f.patch?.length ?? 0) / 4)
      }))
    )
    const result = fitFiles({
      files: pr.files,
      maxTokens: 25
    })

    expect(result.kept.map((f) => f.filename)).toEqual(['src/big.ts'])
    expect(result.skipped.map((f) => f.filename)).toEqual([
      'package-lock.json',
      'src/small.ts'
    ])
  })
})
