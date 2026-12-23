import { zValidator } from '@hono/zod-validator'
import { Hono, type ValidationTargets } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { check, getInterval, rescheduleScheduler, saveInterval } from './checker'
import { config, MIN_INTERVAL_SECONDS } from './config'
import { createSession, decrypt, encrypt, passwordMatches, validSession } from './crypto'
import { db } from './db'
import { resolve } from './compose'
import { busy, deploy, foreignContainers, imageName, projectName, serviceContainers } from './deploy'
import { docker } from './docker'
import * as github from './github'
import {
  externalNetworks, mergeStack, missingNetworks, openStack, publicStack, redact, sealStack, stackInput, StackError,
  suggestService, validateStack, type Stack,
} from './stack'

const COOKIE = 'session'

const validate = <T extends z.ZodType, K extends keyof ValidationTargets>(target: K, schema: T) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) return c.json({ error: result.error.issues.map((i) => i.message).join('; ') }, 400)
  })

const idParam = validate('param', z.object({ id: z.coerce.number().int().positive() }))

const fail = (status: 400 | 401 | 404 | 409 | 429, message: string): never => {
  throw new HTTPException(status, { message })
}

async function tokenFor(id: number) {
  const token = (await db.token.findUnique({ where: { id } })) ?? fail(404, 'Token not found')
  return { ...token, value: decrypt(token.secret) }
}

const packageRef = z.object({
  tokenId: z.coerce.number().int(),
  owner: z.string().min(1),
  ownerType: z.enum(['User', 'Organization']),
  name: z.string().min(1),
})

const trackFields = {
  trackMode: z.enum(['tag', 'semver', 'newest']),
  trackTag: z.string().trim().min(1).default('latest'),
  autoDeploy: z.boolean(),
}

const newDeployment = packageRef.extend({
  containerName: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, 'The stack name may use lowercase letters, digits, - and _'),
  ...trackFields,
  stack: stackInput,
})

async function findDeployment(id: number) {
  return (await db.deployment.findUnique({ where: { id } })) ?? fail(404, 'Deployment not found')
}

/** Digest of what already runs under this deployment, if it came from this package. */
async function adoptDigest(project: string, service: string, containerName: string | undefined, image: string) {
  const all = await docker.listContainers()
  const container = serviceContainers(all, project, service)[0] ?? foreignContainers(all, project, [containerName, project])[0]
  if (!container) return null
  const info = await docker.inspectImage(container.ImageID)
  return info?.RepoDigests?.find((d) => d.startsWith(`${image}@`))?.split('@')[1] ?? null
}

/** What a compose file declares, so the UI can ask which service and warn before deploying. */
const compose = new Hono().post(
  '/inspect',
  validate(
    'json',
    z.object({
      deploymentId: z.number().int().optional(),
      project: z.string(),
      owner: z.string(),
      packageName: z.string(),
      stack: stackInput,
    }),
  ),
  async (c) => {
    const { deploymentId, owner, packageName, stack: input } = c.req.valid('json')
    const project = projectName(c.req.valid('json').project) || 'stack'
    const d = deploymentId ? await findDeployment(deploymentId) : undefined
    const stack = mergeStack(input, d?.stack ? openStack(d.stack) : undefined)
    const resolved = await resolve({ project, stack }).catch((e) => fail(400, redact((e as Error).message, stack)))
    const image = imageName(owner, packageName)
    const service = resolved.services[stack.service] ? stack.service : suggestService(resolved.services, image)
    const containerName = service ? resolved.services[service]!.container_name : undefined
    const [missing, all] = await Promise.all([missingNetworks(resolved), docker.listContainers()])
    // The compose file may have used a secret as a name: never echo it.
    const hide = (name: string) => redact(name, stack)
    return c.json({
      image,
      service: service ?? null,
      services: Object.keys(resolved.services).map(hide),
      networks: externalNetworks(resolved).map((name) => ({ name: hide(name), exists: !missing.includes(name) })),
      replaces: foreignContainers(all, project, [project, containerName]).map((x) => hide(x.Names[0]!.slice(1))),
    })
  },
)

let failures: number[] = []

const auth = new Hono()
  .post('/login', validate('json', z.object({ password: z.string() })), (c) => {
    failures = failures.filter((t) => t > Date.now() - 60_000)
    if (failures.length >= 10) fail(429, 'Too many attempts, wait a minute')
    if (!passwordMatches(c.req.valid('json').password)) {
      failures.push(Date.now())
      fail(401, 'Wrong password')
    }
    setCookie(c, COOKIE, createSession(), {
      httpOnly: true,
      sameSite: 'Strict',
      secure: config.cookieSecure,
      path: '/',
      maxAge: 7 * 24 * 3600,
    })
    return c.json({ ok: true })
  })
  .post('/logout', (c) => {
    deleteCookie(c, COOKIE, { path: '/' })
    return c.json({ ok: true })
  })
  .get('/me', (c) => c.json({ authenticated: validSession(getCookie(c, COOKIE)) }))

const tokens = new Hono()
  .get('/', async (c) =>
    c.json(
      await db.token.findMany({
        select: { id: true, label: true, login: true, scopes: true, createdAt: true },
        orderBy: { id: 'asc' },
      }),
    ),
  )
  .post('/', validate('json', z.object({ label: z.string().trim().min(1), token: z.string().trim().min(10) })), async (c) => {
    const { label, token } = c.req.valid('json')
    if (token.startsWith('github_pat_')) fail(400, 'Fine-grained tokens do not work with GitHub Packages. Use a classic token.')
    const { login, scopes } = await github.identify(token)
    if (!scopes.some((s) => s === 'read:packages' || s === 'write:packages')) {
      fail(400, 'This token is missing the read:packages scope')
    }
    const created = await db.token.create({ data: { label, login, scopes: scopes.join(', '), secret: encrypt(token) } })
    return c.json({ id: created.id, login }, 201)
  })
  .delete('/:id', idParam, async (c) => {
    await db.token.deleteMany({ where: { id: c.req.valid('param').id } })
    return c.json({ ok: true })
  })
  .get('/:id/repos', idParam, async (c) => {
    const token = await tokenFor(c.req.valid('param').id)
    const [{ repos, warnings }, selected] = await Promise.all([
      github.listRepos(token.value),
      db.repo.findMany({ where: { tokenId: token.id } }),
    ])
    const chosen = new Set(selected.map((r) => r.fullName))
    const listed = new Set(repos.map((r) => r.fullName))
    // Selected repos stay visible even if GitHub no longer lists them, so they can be unticked.
    const missing = selected.filter((r) => !listed.has(r.fullName)).map((r) => ({ ...r, ownerType: r.ownerType as github.OwnerType }))
    return c.json({
      repos: [...repos, ...missing].map(({ fullName, owner, ownerType, private: isPrivate }) => ({
        fullName, owner, ownerType, private: isPrivate, selected: chosen.has(fullName),
      })),
      warnings,
    })
  })
  .put(
    '/:id/repos',
    idParam,
    validate(
      'json',
      z.object({
        repos: z.array(
          z.object({ fullName: z.string(), owner: z.string(), ownerType: z.enum(['User', 'Organization']), private: z.boolean() }),
        ),
      }),
    ),
    async (c) => {
      const { id: tokenId } = c.req.valid('param')
      await tokenFor(tokenId)
      await db.$transaction([
        db.repo.deleteMany({ where: { tokenId } }),
        db.repo.createMany({ data: c.req.valid('json').repos.map((r) => ({ ...r, tokenId })) }),
      ])
      return c.json({ ok: true })
    },
  )

/** Container packages of every owner that has a selected repository. */
async function selectedPackages() {
  const repos = await db.repo.findMany({ include: { token: true } })
  const owners = new Map<string, (typeof repos)[number]>()
  for (const repo of repos) owners.set(`${repo.tokenId}/${repo.owner}`, repo)

  const packages: { tokenId: number; owner: string; ownerType: github.OwnerType; name: string; repo: string | null }[] = []
  const errors: string[] = []
  await Promise.all(
    [...owners.values()].map(async ({ token, owner, ownerType }) => {
      try {
        const found = await github.listPackages(decrypt(token.secret), {
          login: token.login,
          owner,
          ownerType: ownerType as github.OwnerType,
        })
        const selected = new Set(
          repos.filter((r) => r.tokenId === token.id && r.owner === owner).map((r) => r.fullName),
        )
        for (const p of found) {
          // Packages not linked to any repository are listed too, flagged by repo: null.
          if (p.repo && !selected.has(p.repo)) continue
          packages.push({ tokenId: token.id, owner, ownerType: ownerType as github.OwnerType, ...p })
        }
      } catch (error) {
        errors.push(`${owner} (${token.label}): ${error instanceof Error ? error.message : error}`)
      }
    }),
  )
  packages.sort((a, b) => Number(!a.repo) - Number(!b.repo) || `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`))
  return { packages, errors }
}

const deployments = new Hono()
  .get('/', async (c) => {
    const all = await db.deployment.findMany({ orderBy: { id: 'asc' } })
    return c.json(
      all.map(({ stack, appliedStack, ...d }) => ({
        ...d,
        configured: !!stack,
        // Saved files that are not what the running container was deployed with.
        configPending: !!stack && !!d.currentDigest && stack !== appliedStack,
        image: imageName(d.owner, d.packageName),
        busy: busy.has(d.id),
        updateAvailable: !!d.latestDigest && d.latestDigest !== d.currentDigest,
      })),
    )
  })
  .post('/', validate('json', newDeployment), async (c) => {
    const { stack: input, name, ...data } = c.req.valid('json')
    await tokenFor(data.tokenId)
    if (await db.deployment.findUnique({ where: { containerName: data.containerName } })) {
      fail(409, 'A deployment with this name already exists')
    }
    const stack = mergeStack(input)
    const image = imageName(data.owner, name)
    const resolved = await validateStack(data.containerName, stack, image)
    const currentDigest = await adoptDigest(data.containerName, stack.service, resolved.services[stack.service]!.container_name, image)
    const created = await db.deployment.create({
      data: { ...data, packageName: name, stack: sealStack(stack), currentDigest },
    })
    // Check before answering so the UI shows the latest version at once; auto deploy runs in the background.
    if (data.autoDeploy) void check(created.id).catch(console.error)
    else await check(created.id)
    return c.json({ id: created.id }, 201)
  })
  .get('/:id/stack', idParam, async (c) => {
    const d = await findDeployment(c.req.valid('param').id)
    return c.json({ stack: d.stack ? publicStack(openStack(d.stack)) : null })
  })
  .put('/:id/stack', idParam, validate('json', stackInput), async (c) => {
    const { id } = c.req.valid('param')
    const d = await findDeployment(id)
    const stored: Stack | undefined = d.stack ? openStack(d.stack) : undefined
    const stack = mergeStack(c.req.valid('json'), stored)
    await validateStack(projectName(d.containerName), stack, imageName(d.owner, d.packageName))
    // New files are a reason to try a failed release again.
    await db.deployment.update({ where: { id }, data: { stack: sealStack(stack), failedDigest: null, lastError: null } })
    return c.json({ ok: true })
  })
  .patch('/:id', idParam, validate('json', z.object(trackFields).partial()), async (c) => {
    const { id } = c.req.valid('param')
    await findDeployment(id)
    const body = c.req.valid('json')
    await db.deployment.update({
      where: { id },
      // Switching auto deploy on is an explicit request to try again.
      data: { ...body, ...(body.autoDeploy && { failedDigest: null }) },
    })
    return c.json({ ok: true })
  })
  .delete('/:id', idParam, async (c) => {
    const { id } = c.req.valid('param')
    if (busy.has(id)) fail(409, 'A deployment is in progress')
    await db.deployment.deleteMany({ where: { id } })
    return c.json({ ok: true })
  })
  .post('/:id/check', idParam, async (c) => {
    const { id } = c.req.valid('param')
    await findDeployment(id)
    await check(id)
    return c.json({ ok: true })
  })
  .post('/:id/deploy', idParam, validate('json', z.object({ digest: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional() })), async (c) => {
    const { id } = c.req.valid('param')
    const d = await findDeployment(id)
    if (busy.has(id)) fail(409, 'A deployment is already in progress')
    if (!d.stack) fail(409, 'Upload a compose file first')
    const token = await tokenFor(d.tokenId)
    const versions = await github.listVersions(
      token.value,
      { login: token.login, owner: d.owner, ownerType: d.ownerType as github.OwnerType },
      d.packageName,
    )
    const digest = c.req.valid('json').digest ?? d.latestDigest
    const target = versions.find((v) => v.digest === digest) ?? fail(404, 'That version no longer exists. Check again.')
    if (busy.has(id)) fail(409, 'A deployment is already in progress') // may have started meanwhile
    // Choosing another version than the tracked one pins it; otherwise auto deploy would undo the choice.
    // Redeploying the current one (to apply new files) is not choosing a version.
    const pinned = d.autoDeploy && !!d.latestDigest && target.digest !== d.latestDigest && target.digest !== d.currentDigest
    if (pinned) await db.deployment.update({ where: { id }, data: { autoDeploy: false } })
    void deploy(id, target, 'manual')
    return c.json({ pinned }, 202)
  })
  .get('/:id/events', idParam, async (c) =>
    c.json(
      await db.event.findMany({ where: { deploymentId: c.req.valid('param').id }, orderBy: { id: 'desc' }, take: 30 }),
    ),
  )

const settings = new Hono()
  .get('/', async (c) =>
    c.json({ checkIntervalSeconds: await getInterval(), minIntervalSeconds: MIN_INTERVAL_SECONDS }),
  )
  .put(
    '/',
    validate(
      'json',
      z.object({
        checkIntervalSeconds: z
          .number()
          .int()
          .min(MIN_INTERVAL_SECONDS, 'The interval must be at least 1 minute')
          .max(86_400, 'The interval must be at most 24 hours'),
      }),
    ),
    async (c) => {
      const { checkIntervalSeconds } = c.req.valid('json')
      await saveInterval(checkIntervalSeconds)
      rescheduleScheduler()
      return c.json({ ok: true })
    },
  )

const api = new Hono()
  .use(async (c, next) => {
    if (!c.req.path.startsWith('/api/auth/') && !validSession(getCookie(c, COOKIE))) {
      return c.json({ error: 'Not signed in' }, 401)
    }
    await next()
  })
  .route('/auth', auth)
  .route('/tokens', tokens)
  .route('/deployments', deployments)
  .route('/settings', settings)
  .route('/compose', compose)
  .get('/packages', async (c) => c.json(await selectedPackages()))
  .get('/versions', validate('query', packageRef), async (c) => {
    const { tokenId, owner, ownerType, name } = c.req.valid('query')
    const token = await tokenFor(tokenId)
    return c.json(await github.listVersions(token.value, { login: token.login, owner, ownerType }, name))
  })

export const app = new Hono().route('/api', api)

app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
  if (error instanceof StackError) return c.json({ error: error.message }, 400)
  // A bad GitHub token must not look like an expired app session.
  if (error instanceof github.GitHubError) return c.json({ error: error.message }, 502)
  console.error(error)
  return c.json({ error: error.message }, 500)
})

export type AppType = typeof app
