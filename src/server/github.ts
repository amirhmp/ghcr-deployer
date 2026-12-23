import { config } from './config'

export type OwnerType = 'User' | 'Organization'

export interface RepoInfo {
  fullName: string
  owner: string
  ownerType: OwnerType
  private: boolean
}

export interface PackageInfo {
  name: string
  repo: string | null
}

export interface Version {
  digest: string
  tags: string[]
  createdAt: string
}

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function request(token: string, url: string): Promise<Response> {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ghcr-deployer',
    },
    signal: AbortSignal.timeout(20_000),
  })
  if (res.ok) return res
  const body = (await res.json().catch(() => ({}))) as { message?: string }
  const limited = res.headers.get('x-ratelimit-remaining') === '0'
  throw new GitHubError(
    limited ? 'GitHub rate limit reached, try again later' : `GitHub ${res.status}: ${body.message ?? res.statusText}`,
    res.status,
  )
}

/** Follows the Link header, up to maxPages pages of 100 items. */
async function paginate<T>(token: string, path: string, maxPages = 10, onPage?: (headers: Headers) => void): Promise<T[]> {
  const items: T[] = []
  let url: string | undefined = `${config.githubApi}${path}${path.includes('?') ? '&' : '?'}per_page=100`
  for (let page = 0; url && page < maxPages; page++) {
    const res = await request(token, url)
    onPage?.(res.headers)
    items.push(...((await res.json()) as T[]))
    const next: string | undefined = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1]
    // Never send the token to another origin.
    url = next && new URL(next).origin === new URL(config.githubApi).origin ? next : undefined
  }
  return items
}

export async function identify(token: string) {
  const res = await request(token, `${config.githubApi}/user`)
  const user = (await res.json()) as { login: string }
  const scopes = (res.headers.get('x-oauth-scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return { login: user.login, scopes }
}

/** Why GitHub may be leaving repositories out without returning an error. */
function hiddenRepoWarnings(headers: Headers) {
  const warnings: string[] = []
  const scopes = headers.get('x-oauth-scopes')
  if (scopes !== null && !scopes.split(',').some((s) => s.trim() === 'repo')) {
    warnings.push('This token lacks the repo scope, so private repositories are hidden. Add the scope on GitHub.')
  }
  if (headers.get('x-github-sso')?.startsWith('partial-results')) {
    warnings.push('Some organizations require SSO. On GitHub, open the token, choose Configure SSO and authorize them.')
  }
  return warnings
}

export async function listRepos(token: string): Promise<{ repos: RepoInfo[]; warnings: string[] }> {
  const warnings = new Set<string>()
  const repos = await paginate<{ full_name: string; private: boolean; owner: { login: string; type: OwnerType } }>(
    token,
    '/user/repos?sort=pushed',
    10,
    (headers) => hiddenRepoWarnings(headers).forEach((w) => warnings.add(w)),
  )
  return {
    repos: repos.map((r) => ({
      fullName: r.full_name,
      owner: r.owner.login,
      ownerType: r.owner.type,
      private: r.private,
    })),
    warnings: [...warnings],
  }
}

interface Owner {
  login: string
  owner: string
  ownerType: OwnerType
}

/** GitHub uses different package routes for yourself, organizations and other users. */
function packagesBase({ login, owner, ownerType }: Owner) {
  if (ownerType === 'Organization') return `/orgs/${encodeURIComponent(owner)}/packages`
  if (owner.toLowerCase() === login.toLowerCase()) return '/user/packages'
  return `/users/${encodeURIComponent(owner)}/packages`
}

export async function listPackages(token: string, owner: Owner): Promise<PackageInfo[]> {
  const packages = await paginate<{ name: string; repository?: { full_name: string } }>(
    token,
    `${packagesBase(owner)}?package_type=container`,
  )
  return packages.map((p) => ({ name: p.name, repo: p.repository?.full_name ?? null }))
}

export async function listVersions(token: string, owner: Owner, packageName: string): Promise<Version[]> {
  const versions = await paginate<{
    name: string
    created_at: string
    metadata?: { container?: { tags?: string[] } }
  }>(token, `${packagesBase(owner)}/container/${encodeURIComponent(packageName)}/versions`, 3)
  return versions
    .map((v) => ({
      digest: v.name,
      // cosign signatures and attestations are not runnable images
      tags: (v.metadata?.container?.tags ?? []).filter((t) => !/^sha256-[0-9a-f]{64}/.test(t)),
      createdAt: v.created_at,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
