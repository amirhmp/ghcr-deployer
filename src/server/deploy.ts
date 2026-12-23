import { hostname } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { config } from './config'
import { decrypt } from './crypto'
import { db } from './db'
import { docker } from './docker'
import { runConfigSchema, specFromConfig, specFromContainer } from './spec'

export const imageName = (owner: string, packageName: string) =>
  `${config.registry}/${owner}/${packageName}`.toLowerCase()

/** Ids of deployments in progress. */
export const busy = new Set<number>()

/** Waits until the container is healthy, or has stayed up without restarting. */
async function verify(name: string) {
  const started = Date.now()
  for (;;) {
    const info = await docker.inspectContainer(name)
    if (!info) throw new Error('Container disappeared after start')
    if (!info.State.Running || info.State.Restarting || info.RestartCount > 0) {
      const logs = await docker.logs(name).catch(() => '')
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

async function replaceContainer(name: string, image: string, encryptedRunConfig: string) {
  const old = await docker.inspectContainer(name)
  if (old && old.Id.startsWith(hostname())) throw new Error('Refusing to redeploy the deployer itself')
  if (old?.HostConfig.AutoRemove) throw new Error('Containers started with --rm cannot be redeployed safely')

  const spec = old
    ? specFromContainer(image, old, await docker.inspectImage(old.Image))
    : specFromConfig(image, runConfigSchema.parse(JSON.parse(decrypt(encryptedRunConfig))))

  const backup = `${name}-previous-${Date.now()}`
  if (old) {
    await docker.stop(name)
    try {
      await docker.rename(name, backup)
    } catch (error) {
      if (old.State.Running) await docker.start(name)
      throw error
    }
  }

  try {
    await docker.create(name, spec)
    await docker.start(name)
    await verify(name)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await docker.remove(name).catch(() => {})
    if (!old) throw error
    try {
      await docker.rename(backup, name)
      if (old.State.Running) await docker.start(name)
    } catch (restoreError) {
      throw new Error(`${reason}\nRollback also failed (${String(restoreError)}). Old container: ${backup}`)
    }
    throw new RolledBack(reason)
  }

  if (old) await docker.remove(backup).catch((e) => console.warn(`Could not remove ${backup}:`, e))
}

export interface Target {
  digest: string
  tags: string[]
}

/** Pulls and swaps the container. Never throws: the outcome is recorded on the deployment. */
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
    try {
      const image = imageName(deployment.owner, deployment.packageName)
      // Pull first: a registry problem must not touch the running container.
      await docker.pull(image, target.digest, {
        username: deployment.token.login,
        password: decrypt(deployment.token.secret),
      })
      await replaceContainer(deployment.containerName, `${image}@${target.digest}`, deployment.config)
    } catch (error) {
      status = error instanceof RolledBack ? 'rolled_back' : 'failed'
      message = error instanceof Error ? error.message : String(error)
    }
    const ok = status === 'success'
    await db.deployment.update({
      where: { id: deploymentId },
      data: {
        ...(ok && { currentDigest: target.digest, currentTags: tags }),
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
