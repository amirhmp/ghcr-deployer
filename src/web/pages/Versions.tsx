import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, unwrap, type Version } from '../api'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { shortDigest, when } from '../lib/utils'
import { Status } from './shared'

export interface PackageRef {
  tokenId: number
  owner: string
  ownerType: 'User' | 'Organization'
  name: string
}

export function Versions({
  pkg,
  currentDigest,
  latestDigest,
  onDeploy,
}: {
  pkg: PackageRef
  currentDigest?: string | null
  latestDigest?: string | null
  onDeploy?: (version: Version) => void
}) {
  const query = { ...pkg, tokenId: String(pkg.tokenId) }
  const versions = useQuery({ queryKey: ['versions', query], queryFn: () => unwrap(api.versions.$get({ query })) })
  const [search, setSearch] = useState('')
  const [untagged, setUntagged] = useState(false)
  const visible = versions.data?.filter(
    (v) =>
      (untagged || v.tags.length > 0 || v.digest === currentDigest) &&
      [...v.tags, v.digest].some((s) => s.toLowerCase().includes(search.toLowerCase())),
  )

  return (
    <div className="grid gap-2">
      <Input aria-label="Filter versions" placeholder="Filter by tag or digest" value={search} onChange={(e) => setSearch(e.target.value)} />
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={untagged} onChange={(e) => setUntagged(e.target.checked)} />
        Show untagged images (includes per-architecture parts of multi-arch builds)
      </label>
      <Status query={versions} empty={visible?.length === 0 && 'No versions match'} />
      <ul className="divide-y divide-border">
        {visible?.map((v) => (
          <li key={v.digest} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap gap-1">
                {v.tags.map((t) => <Badge key={t}>{t}</Badge>)}
                {v.digest === currentDigest && <Badge variant="success">running</Badge>}
                {v.digest === latestDigest && <Badge variant="warning">tracked latest</Badge>}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <code>{shortDigest(v.digest)}</code> · {when(v.createdAt)}
              </p>
            </div>
            {onDeploy && v.digest !== currentDigest && (
              <Button size="sm" variant="outline" onClick={() => onDeploy(v)}>Deploy</Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
