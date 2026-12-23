import semver from 'semver'
import type { Version } from './github'

export type TrackMode = 'tag' | 'semver' | 'newest'

/** Picks the version a deployment should be running according to its tracking rule. */
export function pickLatest(versions: Version[], mode: TrackMode, tag: string): Version | undefined {
  if (mode === 'tag') return versions.find((v) => v.tags.includes(tag))
  if (mode === 'newest') return versions.find((v) => v.tags.length > 0) // already newest first

  let best: { version: Version; semver: string } | undefined
  for (const version of versions) {
    for (const t of version.tags) {
      const parsed = semver.valid(t)
      if (!parsed || semver.prerelease(parsed)) continue
      if (!best || semver.gt(parsed, best.semver)) best = { version, semver: parsed }
    }
  }
  return best?.version
}
