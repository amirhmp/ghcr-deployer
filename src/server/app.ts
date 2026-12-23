import { zValidator } from '@hono/zod-validator'
import { Hono, type ValidationTargets } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { check, getInterval, rescheduleScheduler, saveInterval } from './checker'
import { config, MIN_INTERVAL_SECONDS } from './config'
import { createSession, decrypt, encrypt, passwordMatches, validSession } from './crypto'
import { db } from './db'
import { busy, deploy, imageName } from './deploy'
import { docker } from './docker'
import * as github from './github'
import { runConfigSchema } from './spec'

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
  containerName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/, 'Invalid container name'),
  ...trackFields,
  run: runConfigSchema,
})

async function findDeployment(id: number) {
  return (await db.deployment.findUnique({ where: { id } })) ?? fail(404, 'Deployment not found')
}

/** Digest of what the container already runs, if it came from this package. */
async function adoptDigest(containerName: string, image: string) {
  const container = await docker.inspectContainer(containerName).catch(() => null)
  if (!container) return null
  const info = await docker.inspectImage(container.Image)
  return info?.RepoDigests?.find((d) => d.startsWith(`${image}@`))?.split('@')[1] ?? null
}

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
      all.map(({ config: _secret, ...d }) => ({
        ...d,
        image: imageName(d.owner, d.packageName),
        busy: busy.has(d.id),
        updateAvailable: !!d.latestDigest && d.latestDigest !== d.currentDigest,
      })),
    )
  })
  .post('/', validate('json', newDeployment), async (c) => {
    const { run, name, ...data } = c.req.valid('json')
    await tokenFor(data.tokenId)
    if (await db.deployment.findUnique({ where: { containerName: data.containerName } })) {
      fail(409, 'A deployment already manages this container')
    }
    const currentDigest = await adoptDigest(data.containerName, imageName(data.owner, name))
    const created = await db.deployment.create({
      data: { ...data, packageName: name, config: encrypt(JSON.stringify(run)), currentDigest },
    })
    // Check before answering so the UI shows the latest version at once; auto deploy runs in the background.
    if (data.autoDeploy) void check(created.id).catch(console.error)
    else await check(created.id)
    return c.json({ id: created.id }, 201)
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
    const pinned = d.autoDeploy && !!d.latestDigest && target.digest !== d.latestDigest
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
  .get('/packages', async (c) => c.json(await selectedPackages()))
  .get('/versions', validate('query', packageRef), async (c) => {
    const { tokenId, owner, ownerType, name } = c.req.valid('query')
    const token = await tokenFor(tokenId)
    return c.json(await github.listVersions(token.value, { login: token.login, owner, ownerType }, name))
  })
  .get('/containers', async (c) => {
    const containers = await docker.listContainers()
    return c.json(containers.map((x) => ({ name: x.Names[0]!.slice(1), image: x.Image, state: x.State })))
  })

export const app = new Hono().route('/api', api)

app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
  // A bad GitHub token must not look like an expired app session.
  if (error instanceof github.GitHubError) return c.json({ error: error.message }, 502)
  console.error(error)
  return c.json({ error: error.message }, 500)
})

export type AppType = typeof app
