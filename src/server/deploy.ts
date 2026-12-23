import { hostname } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { removeService, up } from './compose'
import { config } from './config'
import { decrypt } from './crypto'
import { db } from './db'
import { docker, type ContainerSummary } from './docker'
import { missingNetworks, openStack, redact, validateStack, type Stack } from './stack'

export const imageName = (owner: string, packageName: string) =>
  `${config.registry}/${owner}/${packageName}`.toLowerCase()

/** Compose project names are restricted; names saved by older versions may not be. */
export const projectName = (name: string) => name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[_-]+/, '')

const PROJECT = 'com.docker.compose.project'
const SERVICE = 'com.docker.compose.service'

export const serviceContainers = (all: ContainerSummary[], project: string, service: string) =>
  all.filter((c) => c.Labels[PROJECT] === project && c.Labels[SERVICE] === service)

/** Containers holding a name this deployment needs, but not created by its compose project. */
export const foreignContainers = (all: ContainerSummary[], project: string, names: (string | undefined)[]) =>
  all.filter((c) => c.Labels[PROJECT] !== project && names.includes(c.Names[0]!.slice(1)))

/** Ids of deployments in progress. */
export const busy = new Set<number>()

/** Waits until the container is healthy, or has stayed up without restarting. */
async function verify(id: string, earlierRestarts = 0) {
  const started = Date.now()
  for (;;) {
    const info = await docker.inspectContainer(id)
    if (!info) throw new Error('Container disappeared after start')
    if (!info.State.Running || info.State.Restarting || info.RestartCount > earlierRestarts) {
      const logs = await docker.logs(id).catch(() => '')
      throw new Error(`Container stopped (exit code ${info.State.ExitCode})${logs ? `\n${logs}` : ''}`)
    }
    const health = info.State.Health?.Status
    const elapsed = (Date.now() - started) / 1000
    if (health === 'healthy') return
    if (health === 'unhealthy') throw new Error('Healthcheck reported unhealthy')
    if (!health && elapsed >= config.stableSeconds) return
    if (elapsed >= config.healthTimeoutSeconds) throw new Error('Timed out waiting for the healthcheck')
    await sleep(1000)
  }
}

class RolledBack extends Error {}

interface Release {
  containerName: string
  image: string
  digest: string
  currentDigest: string | null
  stack: Stack
  previous?: Stack
}

/** `docker compose up` with the new image, going back to what ran before if it does not come up. */
async function release({ containerName, image, digest, currentDigest, stack, previous }: Release) {
  const project = projectName(containerName)
  const target = `${image}@${digest}`

  // Everything that can be checked is checked before a running container is touched.
  const resolved = await validateStack(project, stack, image)
  const missing = await missingNetworks(resolved)
  if (missing.length) {
    throw new Error(`External network not found: ${missing.join(', ')}. Create it with: docker network create ${missing[0]}`)
  }
  const all = await docker.listContainers()
  const service = previous?.service ?? stack.service
  const old = serviceContainers(all, project, service)
  const foreign = foreignContainers(all, project, [containerName, resolved.services[stack.service]!.container_name])
  const self = [...foreign, ...all.filter((c) => c.Labels[PROJECT] === project)].some((c) => c.Id.startsWith(hostname()))
  if (self) throw new Error('Refusing to redeploy the deployer itself')

  const restarts = new Map<string, number>()
  for (const c of old) restarts.set(c.Id, (await docker.inspectContainer(c.Id))?.RestartCount ?? 0)

  // Containers made outside this compose project are set aside, to be restored if the deploy fails.
  const aside: { name: string; backup: string; running: boolean }[] = []
  const restore = async () => {
    for (const { name, backup, running } of aside) {
      await docker.rename(backup, name)
      if (running) await docker.start(name)
    }
  }
  try {
    for (const c of foreign) {
      const info = await docker.inspectContainer(c.Id)
      if (info?.HostConfig.AutoRemove) throw new Error('Containers started with --rm cannot be replaced safely')
      const name = c.Names[0]!.slice(1)
      const backup = `${name}-previous-${Date.now()}`
      const running = c.State === 'running'
      await docker.stop(name)
      try {
        await docker.rename(name, backup)
      } catch (error) {
        if (running) await docker.start(name)
        throw error
      }
      aside.push({ name, backup, running })
    }
  } catch (error) {
    await restore()
    throw error
  }

  try {
    await up({ project, stack, image: target })
    const created = serviceContainers(await docker.listContainers(), project, stack.service)
    if (!created.length) throw new Error(`Compose started no container for the service ${stack.service}`)
    await Promise.all(created.map((c) => verify(c.Id, restarts.get(c.Id))))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    try {
      if (old.length) {
        // Same image as before: by digest when that is what ran, otherwise by the local image id.
        const known = currentDigest && (await docker.inspectImage(`${image}@${currentDigest}`))
        const before = known && known.Id === old[0]!.ImageID ? `${image}@${currentDigest}` : old[0]!.ImageID
        await up({ project, stack: previous ?? stack, image: before })
      } else {
        await removeService({ project, stack, image: target })
      }
      await restore()
    } catch (restoreError) {
      const kept = aside.map((a) => a.backup).join(', ')
      throw new Error(`${reason}\nRollback also failed (${String(restoreError)}).${kept && ` Old container: ${kept}`}`)
    }
    if (old.length || aside.length) throw new RolledBack(reason)
    throw error
  }

  for (const { backup } of aside) await docker.remove(backup).catch((e) => console.warn(`Could not remove ${backup}:`, e))
}

export interface Target {
  digest: string
  tags: string[]
}

/** Pulls and redeploys. Never throws: the outcome is recorded on the deployment. */
export async function deploy(deploymentId: number, target: Target, trigger: 'manual' | 'auto') {
  if (busy.has(deploymentId)) return
  busy.add(deploymentId)
  const tags = target.tags.join(', ')
  try {
    const deployment = await db.deployment.findUniqueOrThrow({
      where: { id: deploymentId },
      include: { token: true },
    })
    let status = 'success'
    let message = 'Deployed'
    let stack: Stack | undefined
    let previous: Stack | undefined
    try {
      if (!deployment.stack) throw new Error('Upload a compose file first')
      stack = openStack(deployment.stack)
      if (deployment.appliedStack) previous = openStack(deployment.appliedStack)
      const image = imageName(deployment.owner, deployment.packageName)
      // Pull first: a registry problem must not touch the running container.
      await docker.pull(image, target.digest, {
        username: deployment.token.login,
        password: decrypt(deployment.token.secret),
      })
      await release({ ...deployment, image, digest: target.digest, stack, previous })
    } catch (error) {
      status = error instanceof RolledBack ? 'rolled_back' : 'failed'
      message = redact(error instanceof Error ? error.message : String(error), stack, previous)
    }
    const ok = status === 'success'
    await db.deployment.update({
      where: { id: deploymentId },
      data: {
        ...(ok && { currentDigest: target.digest, currentTags: tags, appliedStack: deployment.stack }),
        // Remembered so auto deploy does not retry a broken image forever.
        failedDigest: ok ? null : target.digest,
        lastError: ok ? null : message,
        events: { create: { digest: target.digest, tags, trigger, status, message } },
      },
    })
  } catch (error) {
    console.error(`Deployment ${deploymentId}:`, error)
  } finally {
    busy.delete(deploymentId)
  }
}
