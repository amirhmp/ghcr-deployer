/**
 * End to end test against a real Docker daemon, with a fake GitHub API and a fake private registry.
 * Needs: docker (containerd image store, default since Docker 29), gcc, and `npm run build` first.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import Database from 'better-sqlite3'

const [APP, GH, REG] = [3999, 5056, 5055]
const TOKEN = 'ghp_faketoken1234567890'
const NAME = 'ghcrd-e2e'
const work = mkdtempSync(path.join(tmpdir(), 'ghcrd-'))
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const inspect = (name: string) => JSON.parse(docker('inspect', name))[0]

// --- images ---
const blobs = new Map<string, Buffer>()
function buildImage(version: string, crash = false) {
  const dir = path.join(work, version)
  mkdirSync(path.join(dir, 'oci'), { recursive: true })
  copyFileSync(path.join(work, 'app'), path.join(dir, 'app'))
  writeFileSync(
    path.join(dir, 'Dockerfile'),
    `FROM scratch\nCOPY app /app\nENV IMAGE_VERSION=${version}\nVOLUME /cache\nCMD ["/app"${crash ? ', "crash"' : ''}]\n`,
  )
  const tag = `ghcrd-e2e-build:${version}`
  docker('build', '--provenance=false', '-t', tag, dir)
  docker('save', '-o', path.join(dir, 'image.tar'), tag)
  execFileSync('tar', ['-xf', path.join(dir, 'image.tar'), '-C', path.join(dir, 'oci')])
  const digest: string = JSON.parse(readFileSync(path.join(dir, 'oci/index.json'), 'utf8')).manifests[0].digest
  const load = (d: string): any => {
    const data = readFileSync(path.join(dir, 'oci/blobs/sha256', d.slice(7)))
    blobs.set(d, data)
    return data
  }
  const manifest = JSON.parse(load(digest).toString())
  for (const part of [manifest.config, ...manifest.layers]) load(part.digest)
  docker('rmi', tag)
  return digest
}

// --- fake services ---
const published: { name: string; created_at: string; metadata: { container: { tags: string[] } } }[] = []
function publish(digest: string, ...tags: string[]) {
  for (const v of published) v.metadata.container.tags = v.metadata.container.tags.filter((t) => !tags.includes(t))
  published.push({ name: digest, created_at: new Date(Date.now() + published.length).toISOString(), metadata: { container: { tags } } })
}

const send = (res: ServerResponse, body: unknown, status = 200, headers = {}) =>
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body))

const github = createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, { message: 'Bad credentials' }, 401)
  const url = req.url!.split('?')[0]
  if (url === '/user') return send(res, { login: 'Octo' }, 200, { 'x-oauth-scopes': 'read:packages, repo' })
  if (url === '/user/repos') return send(res, [{ full_name: 'Octo/demo', private: true, owner: { login: 'Octo', type: 'User' } }])
  if (url === '/user/packages') return send(res, [{ name: 'demo', repository: { full_name: 'Octo/demo' } }])
  if (url === '/user/packages/container/demo/versions') return send(res, published)
  send(res, { message: 'Not Found' }, 404)
})

let pulls = 0
const registry = createServer((req, res) => {
  if (req.headers.authorization !== `Basic ${Buffer.from(`Octo:${TOKEN}`).toString('base64')}`) {
    return res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end()
  }
  const match = req.url!.match(/^\/v2\/octo\/demo\/(manifests|blobs)\/(sha256:\w+)/)
  if (req.url === '/v2/') return res.end()
  const data = match && blobs.get(match[2]!)
  if (!data) return res.writeHead(404).end()
  if (match[1] === 'manifests') pulls++
  res.writeHead(200, {
    'Content-Type': match[1] === 'manifests' ? JSON.parse(data.toString()).mediaType : 'application/octet-stream',
    'Content-Length': data.length,
    'Docker-Content-Digest': match[2],
  })
  res.end(req.method === 'HEAD' ? undefined : data)
})

// --- app ---
let cookie = ''
async function call(method: string, url: string, body?: unknown, expected?: number) {
  const res = await fetch(`http://127.0.0.1:${APP}/api${url}`, {
    method,
    headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = (await res.json()) as any
  if (expected) assert.equal(res.status, expected, `${method} ${url}: ${JSON.stringify(data)}`)
  else assert.ok(res.ok, `${method} ${url}: ${res.status} ${JSON.stringify(data)}`)
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie
  return data
}
const deployment = async () => (await call('GET', '/deployments'))[0]
async function settled(events: number) {
  for (let i = 0; i < 120; i++) {
    const d = await deployment()
    const list = await call('GET', `/deployments/${d.id}/events`)
    if (!d.busy && list.length >= events) return { d, event: list[0] }
    await sleep(500)
  }
  throw new Error('deployment did not finish')
}
const ok = (message: string) => console.log(`  ✓ ${message}`)

const cleanup = () => {
  try {
    const ids = docker('ps', '-aq', '--filter', `name=${NAME}`)
    if (ids) docker('rm', '-fv', ...ids.split('\n'))
    docker('volume', 'rm', '-f', `${NAME}-data`)
  } catch {}
}

assert.ok(existsSync('dist/server/index.js'), 'run `npm run build` first')
cleanup()
execFileSync('gcc', ['-static', '-Os', '-o', path.join(work, 'app'), 'test/app.c'])
const v1 = buildImage('1.0.0')
const v2 = buildImage('1.1.0')
const broken = buildImage('2.0.0', true)
publish(v1, '1.0.0', 'latest')
github.listen(GH)
registry.listen(REG)

const dbFile = path.join(work, 'app.db')
const migrations = new Database(dbFile)
for (const dir of readdirSync('prisma/migrations').filter((d) => /^\d/.test(d)).sort()) {
  migrations.exec(readFileSync(`prisma/migrations/${dir}/migration.sql`, 'utf8'))
}
migrations.close()
const server = spawn('node', ['dist/server/index.js'], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    APP_PASSWORD: 'correct-horse',
    PORT: String(APP),
    DATA_DIR: work,
    DATABASE_URL: `file:${dbFile}`,
    GITHUB_API_URL: `http://127.0.0.1:${GH}`,
    REGISTRY: `localhost:${REG}`,
    DISABLE_SCHEDULER: 'true',
    STABLE_SECONDS: '3',
  },
})

try {
  await sleep(1500)
  await call('GET', '/tokens', undefined, 401)
  await call('POST', '/auth/login', { password: 'nope' }, 401)
  await call('POST', '/auth/login', { password: 'correct-horse' })
  ok('password protects the API')

  assert.equal((await call('GET', '/settings')).checkIntervalSeconds, 300)
  const tooShort = await call('PUT', '/settings', { checkIntervalSeconds: 59 }, 400)
  assert.match(tooShort.error, /at least 1 minute/)
  await call('PUT', '/settings', { checkIntervalSeconds: 0 }, 400)
  await call('PUT', '/settings', { checkIntervalSeconds: 90.5 }, 400)
  await call('PUT', '/settings', { checkIntervalSeconds: 60 })
  assert.equal((await call('GET', '/settings')).checkIntervalSeconds, 60)
  await call('PUT', '/settings', { checkIntervalSeconds: 600 })
  assert.equal((await call('GET', '/settings')).checkIntervalSeconds, 600)
  ok('polling interval is saved and cannot go below 1 minute')

  await call('POST', '/tokens', { label: 'x', token: 'github_pat_abcdefghij' }, 400)
  await call('POST', '/tokens', { label: 'x', token: 'ghp_wrongwrongwrong' }, 502)
  const { id: tokenId } = await call('POST', '/tokens', { label: 'main', token: TOKEN }, 201)
  assert.ok(!JSON.stringify(await call('GET', '/tokens')).includes(TOKEN))
  assert.ok(!readFileSync(dbFile).includes(TOKEN))
  ok('token is validated, encrypted at rest and never returned')

  const { repos } = await call('GET', `/tokens/${tokenId}/repos`)
  await call('PUT', `/tokens/${tokenId}/repos`, { repos: repos.map(({ selected: _, ...r }: any) => r) })
  assert.equal((await call('GET', '/packages')).packages[0].name, 'demo')
  ok('repositories and packages load')

  await call('POST', '/deployments', {
    tokenId, owner: 'Octo', ownerType: 'User', name: 'demo', containerName: NAME,
    trackMode: 'tag', trackTag: 'latest', autoDeploy: false,
    run: { ports: ['127.0.0.1:18080:80'], env: ['MINE=keep'], volumes: [`${NAME}-data:/data`] },
  }, 201)
  let d = await deployment()
  assert.equal(d.latestDigest, v1)
  assert.equal(d.updateAvailable, true)

  await call('POST', `/deployments/${d.id}/deploy`, {}, 202)
  let result = await settled(1)
  assert.equal(result.event.status, 'success', result.event.message)
  const first = inspect(NAME)
  const cache = (c: any) => c.Mounts.find((m: any) => m.Destination === '/cache').Name
  assert.ok(first.State.Running)
  assert.ok(pulls > 0)
  ok('first deploy pulls with the token and starts the container')

  publish(v2, '1.1.0', 'latest')
  await call('PATCH', `/deployments/${d.id}`, { autoDeploy: true })
  await call('POST', `/deployments/${d.id}/check`)
  result = await settled(2)
  assert.equal(result.event.status, 'success', result.event.message)
  let now = inspect(NAME)
  assert.notEqual(now.Id, first.Id)
  assert.ok(now.Config.Env.includes('MINE=keep'))
  assert.ok(now.Config.Env.includes('IMAGE_VERSION=1.1.0'))
  assert.equal(now.HostConfig.PortBindings['80/tcp'][0].HostPort, '18080')
  assert.equal(cache(now), cache(first))
  assert.ok(now.Mounts.some((m: any) => m.Name === `${NAME}-data`))
  ok('new release auto deploys, keeping env, ports and volumes')

  const good = now.Id
  publish(broken, '2.0.0', 'latest')
  await call('POST', `/deployments/${d.id}/check`)
  result = await settled(3)
  assert.equal(result.event.status, 'rolled_back', result.event.message)
  assert.match(result.event.message, /boom/)
  now = inspect(NAME)
  assert.equal(now.Id, good)
  assert.ok(now.State.Running)
  assert.equal(docker('ps', '-a', '--filter', `name=${NAME}-previous`, '-q'), '')
  ok('broken release is rolled back to the previous container')

  await call('POST', `/deployments/${d.id}/check`)
  await sleep(1000)
  assert.equal((await call('GET', `/deployments/${d.id}/events`)).length, 3)
  ok('broken release is not retried automatically')

  const response = await call('POST', `/deployments/${d.id}/deploy`, { digest: v1 }, 202)
  assert.equal(response.pinned, true)
  result = await settled(4)
  assert.equal(result.event.status, 'success', result.event.message)
  assert.equal(result.d.autoDeploy, false)
  assert.ok(inspect(NAME).Config.Env.includes('IMAGE_VERSION=1.0.0'))
  ok('an older release can be deployed manually, which turns auto deploy off')

  const before = inspect(NAME).Id
  blobs.delete(v2)
  docker('rmi', '-f', `localhost:${REG}/octo/demo@${v2}`)
  await call('POST', `/deployments/${d.id}/deploy`, { digest: v2 }, 202)
  result = await settled(5)
  assert.equal(result.event.status, 'failed', result.event.message)
  assert.equal(inspect(NAME).Id, before)
  ok('a failed pull leaves the running container untouched')

  await call('DELETE', `/deployments/${d.id}`)
  await call('POST', '/deployments', {
    tokenId, owner: 'Octo', ownerType: 'User', name: 'demo', containerName: NAME,
    trackMode: 'semver', autoDeploy: false, run: {},
  }, 201)
  d = await deployment()
  assert.equal(d.currentDigest, v1)
  assert.equal(d.latestTags, '2.0.0, latest')
  ok('an existing container is adopted, and version tracking picks the highest')
  console.log('All tests passed')
} finally {
  server.kill()
  github.close()
  registry.close()
  cleanup()
  rmSync(work, { recursive: true, force: true })
}
