import { describe, expect, it } from 'vitest'
import { detectCiEnv } from './ci-env'

const ghEnv = {
  GITHUB_ACTIONS: 'true',
  GITHUB_SHA: 'abc123',
  GITHUB_REF_NAME: 'main',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_REPOSITORY: 'acme/app',
  GITHUB_RUN_ID: '42',
  GITHUB_RUN_NUMBER: '7',
}

const glEnv = {
  GITLAB_CI: 'true',
  CI_COMMIT_SHA: 'def456',
  CI_COMMIT_REF_NAME: 'main',
  CI_PROJECT_URL: 'https://gitlab.com/acme/app',
  CI_PIPELINE_URL: 'https://gitlab.com/acme/app/-/pipelines/901',
  CI_PIPELINE_IID: '12',
}

const bbEnv: Record<string, string | undefined> = {
  BITBUCKET_BUILD_NUMBER: '77',
  BITBUCKET_COMMIT: 'fed987',
  BITBUCKET_BRANCH: 'main',
  BITBUCKET_REPO_FULL_NAME: 'acme/app',
  BITBUCKET_WORKSPACE: 'acme',
  BITBUCKET_REPO_SLUG: 'app',
}

describe('detectCiEnv', () => {
  it('returns nothing outside CI', () => {
    expect(detectCiEnv({})).toEqual({ git: undefined })
  })

  it('reads git + ci from GitHub Actions', () => {
    expect(detectCiEnv(ghEnv)).toEqual({
      git: { sha: 'abc123', branch: 'main', baseBranch: undefined, repoUrl: 'https://github.com/acme/app' },
      ci: { provider: 'github', runUrl: 'https://github.com/acme/app/actions/runs/42', runNumber: '7' },
    })
  })

  it('reads the base branch on a GitHub pull_request and drops the empty value on a push', () => {
    expect(detectCiEnv({ ...ghEnv, GITHUB_BASE_REF: 'main' }).git?.baseBranch).toBe('main')
    expect(detectCiEnv({ ...ghEnv, GITHUB_BASE_REF: '' }).git?.baseBranch).toBeUndefined()
  })

  it('uses the head branch instead of the merge ref on a GitHub pull_request', () => {
    const { git } = detectCiEnv({ ...ghEnv, GITHUB_REF_NAME: '42/merge', GITHUB_HEAD_REF: 'feat/login', GITHUB_BASE_REF: 'main' })
    expect(git).toMatchObject({ branch: 'feat/login', baseBranch: 'main' })
    expect(detectCiEnv({ ...ghEnv, GITHUB_HEAD_REF: '' }).git?.branch).toBe('main')
  })

  it('reads git + ci from a GitLab branch pipeline', () => {
    expect(detectCiEnv(glEnv)).toEqual({
      git: { sha: 'def456', branch: 'main', baseBranch: undefined, repoUrl: 'https://gitlab.com/acme/app' },
      ci: { provider: 'gitlab', runUrl: 'https://gitlab.com/acme/app/-/pipelines/901', runNumber: '12' },
    })
  })

  it('reads the source and target branches on a GitLab merge request pipeline', () => {
    const { git } = detectCiEnv({
      ...glEnv,
      CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'feat/login',
      CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main',
    })
    expect(git).toMatchObject({ sha: 'def456', branch: 'feat/login', baseBranch: 'main' })
  })

  it('prefers the source head over the merged-result commit on GitLab', () => {
    const { git } = detectCiEnv({
      ...glEnv,
      CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'feat/login',
      CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: 'head789',
    })
    expect(git?.sha).toBe('head789')
  })

  it('picks GitLab over stray GITHUB_* vars', () => {
    expect(detectCiEnv({ ...ghEnv, ...glEnv }).ci?.provider).toBe('gitlab')
  })

  it('reads git + ci from a Bitbucket branch pipeline', () => {
    expect(detectCiEnv(bbEnv)).toEqual({
      git: { sha: 'fed987', branch: 'main', baseBranch: undefined, repoUrl: 'https://bitbucket.org/acme/app' },
      ci: { provider: 'bitbucket', runUrl: 'https://bitbucket.org/acme/app/pipelines/results/77', runNumber: '77' },
    })
  })

  it('reads the source and destination branches on a Bitbucket pull request pipeline', () => {
    const { git } = detectCiEnv({ ...bbEnv, BITBUCKET_BRANCH: 'feat/login', BITBUCKET_PR_ID: '5', BITBUCKET_PR_DESTINATION_BRANCH: 'main' })
    expect(git).toMatchObject({ sha: 'fed987', branch: 'feat/login', baseBranch: 'main' })
  })

  it('reads a Bitbucket tag pipeline, which has no branch', () => {
    const { git } = detectCiEnv({ ...bbEnv, BITBUCKET_BRANCH: undefined, BITBUCKET_TAG: 'v1.2.0' })
    expect(git).toMatchObject({ sha: 'fed987', branch: undefined, repoUrl: 'https://bitbucket.org/acme/app' })
  })

  it('picks Bitbucket over stray GITHUB_* vars', () => {
    expect(detectCiEnv({ ...ghEnv, ...bbEnv }).ci?.provider).toBe('bitbucket')
  })
})
