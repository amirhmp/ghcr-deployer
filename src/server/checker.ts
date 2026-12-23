import { config, MIN_INTERVAL_SECONDS } from './config'
import { decrypt } from './crypto'
import { db } from './db'
import { busy, deploy } from './deploy'
import { listVersions, type OwnerType } from './github'
import { pickLatest, type TrackMode } from './track'

export async function check(deploymentId: number) {
  const d = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId }, include: { token: true } })
  try {
    const versions = await listVersions(
      decrypt(d.token.secret),
      { login: d.token.login, owner: d.owner, ownerType: d.ownerType as OwnerType },
      d.packageName,
    )
    const latest = pickLatest(versions, d.trackMode as TrackMode, d.trackTag)
    if (!latest) throw new Error('No image matches the tracking rule')
    await db.deployment.update({
      where: { id: d.id },
      data: {
        latestDigest: latest.digest,
        latestTags: latest.tags.join(', '),
        lastCheckedAt: new Date(),
        // keep a deploy error visible until a deploy succeeds
        ...(!d.failedDigest && { lastError: null }),
      },
    })
    // Re-read: the user may have pinned or deployed something while GitHub was answering.
    const now = await db.deployment.findUniqueOrThrow({ where: { id: d.id } })
    if (now.autoDeploy && now.stack && latest.digest !== now.currentDigest && latest.digest !== now.failedDigest) {
      await deploy(d.id, latest, 'auto')
    }
  } catch (error) {
    await db.deployment.update({
      where: { id: d.id },
      data: { lastError: error instanceof Error ? error.message : String(error), lastCheckedAt: new Date() },
    })
  }
}

const SETTING = 'checkIntervalSeconds'

export async function getInterval() {
  const row = await db.setting.findUnique({ where: { key: SETTING } })
  return Math.max(MIN_INTERVAL_SECONDS, row ? Number(row.value) || 0 : config.checkIntervalSeconds)
}

export const saveInterval = (seconds: number) =>
  db.setting.upsert({ where: { key: SETTING }, create: { key: SETTING, value: String(seconds) }, update: { value: String(seconds) } })

let timer: NodeJS.Timeout | undefined
let running = false
let lastRun = Date.now()

async function schedule() {
  clearTimeout(timer)
  const delay = Math.max(0, lastRun + (await getInterval()) * 1000 - Date.now())
  timer = setTimeout(tick, delay)
}

async function tick() {
  running = true
  try {
    // One at a time: gentle on GitHub and on the Docker host.
    for (const { id } of await db.deployment.findMany({ select: { id: true } })) {
      if (!busy.has(id)) await check(id).catch((e) => console.error(`Check ${id}:`, e))
    }
  } catch (error) {
    console.error('Scheduler:', error)
  } finally {
    running = false
    lastRun = Date.now()
    await schedule().catch(() => (timer = setTimeout(tick, 60_000)))
  }
}

export function startScheduler() {
  if (!config.disableScheduler) timer = setTimeout(tick, 5000)
}

/** Applies a changed interval right away, counted from the last check. */
export function rescheduleScheduler() {
  if (!config.disableScheduler && !running) void schedule()
}
