/**
 * End to end test against a real Docker daemon, with a fake GitHub API and a fake private registry.
 * Needs: docker with compose (containerd image store, default since Docker 29), gcc, and `npm run build` first.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { formatDotenv, parseDotenv } from '../src/shared/dotenv'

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
    docker('volume', 'rm', '-f', `${NAME}_data`)
    docker('network', 'rm', `${NAME}-net`)
  } catch {}
  try {
    docker('rmi', '-f', 'ghcrd-e2e-side:1')
  } catch {}
}

assert.ok(existsSync('dist/server/index.js'), 'run `npm run build` first')
cleanup()
execFileSync('gcc', ['-static', '-Os', '-o', path.join(work, 'app'), 'test/app.c'])
const v1 = buildImage('1.0.0')
const v2 = buildImage('1.1.0')
const broken = buildImage('2.0.0', true)
publish(v1, '1.0.0', 'latest')
// A second service with its own image, which must be left as the compose file names it.
writeFileSync(path.join(work, '1.0.0', 'Dockerfile'), 'FROM scratch\nCOPY app /app\nCMD ["/app"]\n')
docker('build', '--provenance=false', '-t', 'ghcrd-e2e-side:1', path.join(work, '1.0.0'))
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

  const COMPOSE = `
services:
  web:
    image: example.com/ignored:nope
    build: ./ignored
    env_file: .env
    environment:
      FROM_REF: \${PLAIN}
    ports: ['127.0.0.1:18080:80']
    volumes: ['data:/data']
    networks: [edge]
  side:
    image: ghcrd-e2e-side:1
volumes:
  data:
networks:
  edge:
    external: true
    name: ${NAME}-net
`
  const SECRET = `p@ss "word" $HOME \\ # 'x'`
  const DOTENV = [
    '# comment',
    'export PLAIN=hello # trailing',
    `SECRET='${SECRET.replaceAll("'", "\\'")}'`,
    'MULTI="line1\nline2"',
    'REF=${PLAIN}-ref',
    'QUOTED="a \\"b\\" \\$c"',
    'EMPTY=',
  ].join('\n')
  const vars = parseDotenv(DOTENV).map((v) => ({ ...v, secret: v.key === 'SECRET' }))
  const stack = { compose: COMPOSE, env: vars }
  const base = { tokenId, owner: 'Octo', ownerType: 'User', name: 'demo', containerName: NAME, trackMode: 'tag', trackTag: 'latest', autoDeploy: false }
  const inspectBody = { project: NAME, owner: 'Octo', packageName: 'demo', stack }

  let found = await call('POST', '/compose/inspect', inspectBody)
  assert.deepEqual(found.services.sort(), ['side', 'web'])
  assert.equal(found.service, null)
  assert.deepEqual(found.networks, [{ name: `${NAME}-net`, exists: false }])
  docker('network', 'create', `${NAME}-net`)
  found = await call('POST', '/compose/inspect', inspectBody)
  assert.equal(found.networks[0].exists, true)
  assert.match((await call('POST', '/deployments', { ...base, stack }, 400)).error, /Choose which service/)
  const relative = { compose: 'services:\n  web:\n    volumes: ["./data:/data"]\n', service: 'web' }
  assert.match((await call('POST', '/deployments', { ...base, stack: relative }, 400)).error, /relative/)
  const leak = { compose: 'services:\n  web:\n    environment:\n      K: ${APP_PASSWORD:?not inherited}\n', service: 'web' }
  assert.match((await call('POST', '/deployments', { ...base, stack: leak }, 400)).error, /not inherited/)
  ok('compose files are checked: service choice, external network, local paths, no inherited variables')

  await call('POST', '/deployments', { ...base, stack: { ...stack, service: 'web' } }, 201)
  let d = await deployment()
  assert.equal(d.latestDigest, v1)
  assert.equal(d.configured, true)
  const saved = (await call('GET', `/deployments/${d.id}/stack`)).stack
  assert.equal(saved.env.find((v: any) => v.key === 'SECRET').value, undefined)
  assert.ok(!JSON.stringify(saved).includes('p@ss'))
  assert.ok(!readFileSync(dbFile).includes('p@ss'))
  assert.ok(!readFileSync(dbFile).includes('example.com/ignored'))
  const keep = saved.env.map(({ key, value, literal, secret }: any) => ({ key, value, literal, secret }))
  const unmask = keep.map((v: any) => ({ ...v, secret: false }))
  assert.match((await call('PUT', `/deployments/${d.id}/stack`, { env: unmask }, 400)).error, /is a secret/)
  const echo = 'services:\n  web:\n    networks: [n]\nnetworks:\n  n:\n    external: true\n    name: ${SECRET}\n'
  const echoed = await call('POST', '/compose/inspect', { ...inspectBody, deploymentId: d.id, stack: { compose: echo } })
  assert.ok(!JSON.stringify(echoed).includes('p@ss'))
  // A table edit of a value with a reference keeps it working, quotes included.
  const edited = parseDotenv('B=1\nA=${B}').map((v) => (v.key === 'A' ? { ...v, value: 'say "${B}"' } : v))
  assert.equal(formatDotenv(edited), 'B="1"\nA="say \\"${B}\\""\n')
  ok('secrets are stored encrypted, never returned and cannot be unmasked')

  const deployAndWait = async (events: number, body: object = {}) => {
    await call('POST', `/deployments/${d.id}/deploy`, body, 202)
    return settled(events)
  }
  const WEB = `${NAME}-web-1`
  const envOf = (c: any) => Object.fromEntries(c.Config.Env.map((e: string) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]))
  let result = await deployAndWait(1)
  assert.equal(result.event.status, 'success', result.event.message)
  const first = inspect(WEB)
  const env = envOf(first)
  assert.equal(env.PLAIN, 'hello')
  assert.equal(env.FROM_REF, 'hello')
  assert.equal(env.SECRET, SECRET)
  assert.equal(env.MULTI, 'line1\nline2')
  assert.equal(env.REF, 'hello-ref')
  assert.equal(env.QUOTED, 'a "b" $c')
  assert.equal(env.EMPTY, '')
  assert.ok(first.Config.Image.endsWith(`/octo/demo@${v1}`))
  assert.ok(first.NetworkSettings.Networks[`${NAME}-net`])
  assert.ok(pulls > 0)
  const side = inspect(`${NAME}-side-1`).Id
  ok('first deploy runs the package image with the exact .env values on the external network')

  publish(v2, '1.1.0', 'latest')
  await call('PATCH', `/deployments/${d.id}`, { autoDeploy: true })
  await call('POST', `/deployments/${d.id}/check`)
  result = await settled(2)
  assert.equal(result.event.status, 'success', result.event.message)
  let now = inspect(WEB)
  assert.notEqual(now.Id, first.Id)
  assert.equal(envOf(now).IMAGE_VERSION, '1.1.0')
  assert.equal(inspect(`${NAME}-side-1`).Id, side)
  ok('new release auto deploys and leaves the other service alone')

  publish(broken, '2.0.0', 'latest')
  await call('POST', `/deployments/${d.id}/check`)
  result = await settled(3)
  assert.equal(result.event.status, 'rolled_back', result.event.message)
  assert.match(result.event.message, /boom/)
  now = inspect(WEB)
  assert.ok(now.State.Running)
  assert.equal(envOf(now).IMAGE_VERSION, '1.1.0')
  ok('broken release is rolled back to the previous image')

  await call('POST', `/deployments/${d.id}/check`)
  await sleep(1000)
  assert.equal((await call('GET', `/deployments/${d.id}/events`)).length, 3)
  ok('broken release is not retried automatically')

  // New files that do not work: the last working files come back.
  const crashing = COMPOSE.replace('    env_file: .env\n', '    env_file: .env\n    command: ["/app", "crash"]\n')
  await call('PUT', `/deployments/${d.id}/stack`, { compose: crashing, env: keep.map((v: any) => (v.key === 'PLAIN' ? { ...v, value: 'changed' } : v)) })
  d = await deployment()
  assert.equal(d.configPending, true)
  result = await deployAndWait(4, { digest: d.currentDigest })
  assert.equal(result.event.status, 'rolled_back', result.event.message)
  assert.equal(envOf(inspect(WEB)).PLAIN, 'hello')
  assert.equal(result.d.configPending, true)
  assert.equal(result.d.autoDeploy, true)
  ok('broken new files are rolled back to the last working ones')

  await call('PUT', `/deployments/${d.id}/stack`, { compose: COMPOSE, env: keep.map((v: any) => (v.key === 'SECRET' ? { ...v, value: 'rotated-secret' } : v)) })
  result = await deployAndWait(5, { digest: d.currentDigest })
  assert.equal(result.event.status, 'success', result.event.message)
  assert.equal(envOf(inspect(WEB)).SECRET, 'rotated-secret')
  assert.equal(result.d.configPending, false)
  ok('a secret can be replaced and applied')

  const response = await call('POST', `/deployments/${d.id}/deploy`, { digest: v1 }, 202)
  assert.equal(response.pinned, true)
  result = await settled(6)
  assert.equal(result.event.status, 'success', result.event.message)
  assert.equal(result.d.autoDeploy, false)
  assert.equal(envOf(inspect(WEB)).IMAGE_VERSION, '1.0.0')
  ok('an older release can be deployed manually, which turns auto deploy off')

  const before = inspect(WEB).Id
  blobs.delete(v2)
  docker('rmi', '-f', `localhost:${REG}/octo/demo@${v2}`)
  await call('POST', `/deployments/${d.id}/deploy`, { digest: v2 }, 202)
  result = await settled(7)
  assert.equal(result.event.status, 'failed', result.event.message)
  assert.equal(inspect(WEB).Id, before)
  ok('a failed pull leaves the running container untouched')

  // A container made by hand, holding the name and port the compose file wants.
  await call('DELETE', `/deployments/${d.id}`)
  docker('rm', '-f', WEB, `${NAME}-side-1`)
  docker('run', '-d', '--name', NAME, '-p', '127.0.0.1:18080:80', `localhost:${REG}/octo/demo@${v1}`)
  const manual = inspect(NAME).Id
  const named = COMPOSE.replace('  web:\n', `  web:\n    container_name: ${NAME}\n`)
  const bad = named.replace('    env_file: .env\n', '    env_file: .env\n    command: ["/app", "crash"]\n')
  await call('POST', '/deployments', { ...base, trackMode: 'semver', stack: { compose: bad, service: 'web', env: vars } }, 201)
  d = await deployment()
  assert.equal(d.currentDigest, v1)
  assert.equal(d.latestTags, '2.0.0, latest')
  result = await deployAndWait(1, { digest: v1 })
  assert.equal(result.event.status, 'rolled_back', result.event.message)
  assert.equal(inspect(NAME).Id, manual)
  assert.ok(inspect(NAME).State.Running)
  ok('if taking over an existing container fails, it is restored')

  await call('PUT', `/deployments/${d.id}/stack`, { compose: named })
  result = await deployAndWait(2, { digest: v1 })
  assert.equal(result.event.status, 'success', result.event.message)
  assert.notEqual(inspect(NAME).Id, manual)
  assert.equal(inspect(NAME).Config.Labels['com.docker.compose.project'], NAME)
  assert.equal(docker('ps', '-a', '--filter', `name=${NAME}-previous`, '-q'), '')
  ok('an existing container is adopted and replaced by the compose one')
  console.log('All tests passed')
} finally {
  server.kill()
  github.close()
  registry.close()
  cleanup()
  rmSync(work, { recursive: true, force: true })
}
