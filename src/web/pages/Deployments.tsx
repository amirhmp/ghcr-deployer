import { useMutation, useQuery } from '@tanstack/react-query'
import { FileCog, History, LoaderCircle, RefreshCw, Rocket, Tags, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { api, type Deployment, unwrap } from '../api'
import { StackDialog } from '../components/StackDialog'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Dialog } from '../components/ui/dialog'
import { Switch } from '../components/ui/switch'
import { shortDigest, when } from '../lib/utils'
import { Status } from './shared'
import { Versions } from './Versions'

function Events({ id }: { id: number }) {
  const events = useQuery({
    queryKey: ['events', id],
    queryFn: () => unwrap(api.deployments[':id'].events.$get({ param: { id: String(id) } })),
  })
  return (
    <>
      <Status query={events} empty={events.data?.length === 0 && 'Nothing deployed yet'} />
      <ul className="divide-y divide-border">
        {events.data?.map((e) => (
          <li key={e.id} className="py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={e.status === 'success' ? 'success' : e.status === 'rolled_back' ? 'warning' : 'destructive'}>
                {e.status.replace('_', ' ')}
              </Badge>
              <span>{e.tags || shortDigest(e.digest)}</span>
              <span className="text-xs text-muted-foreground">{e.trigger} · {when(e.createdAt)}</span>
            </div>
            {e.status !== 'success' && <pre className="mt-1 text-xs break-all whitespace-pre-wrap text-muted-foreground">{e.message}</pre>}
          </li>
        ))}
      </ul>
    </>
  )
}

function DeploymentCard({ d }: { d: Deployment }) {
  const param = { id: String(d.id) }
  const [view, setView] = useState<'releases' | 'history' | 'files'>()
  const check = useMutation({ mutationFn: () => unwrap(api.deployments[':id'].check.$post({ param })) })
  const deploy = useMutation({
    mutationFn: (digest?: string) => unwrap(api.deployments[':id'].deploy.$post({ param, json: { digest } })),
    onSuccess: ({ pinned }) => {
      setView(undefined)
      if (pinned) toast.info('Auto deploy was turned off so this version stays in place.')
    },
  })
  const update = useMutation({
    mutationFn: (autoDeploy: boolean) => unwrap(api.deployments[':id'].$patch({ param, json: { autoDeploy } })),
  })
  const remove = useMutation({ mutationFn: () => unwrap(api.deployments[':id'].$delete({ param })) })
  const busy = d.busy || deploy.isPending

  return (
    <Card className="grid gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{d.containerName}</p>
          <p className="text-xs break-all text-muted-foreground">
            {d.image} · follows {d.trackMode === 'tag' ? `tag ${d.trackTag}` : d.trackMode === 'semver' ? 'highest version' : 'newest publish'}
          </p>
        </div>
        {busy ? (
          <Badge><LoaderCircle className="mr-1 size-3 animate-spin" />deploying</Badge>
        ) : !d.configured ? (
          <Badge variant="warning">needs compose file</Badge>
        ) : d.updateAvailable ? (
          <Badge variant="warning">{d.currentDigest ? 'update available' : 'not deployed'}</Badge>
        ) : d.configPending ? (
          <Badge variant="warning">files changed</Badge>
        ) : (
          d.latestDigest && <Badge variant="success">up to date</Badge>
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
        <dt className="text-muted-foreground">Running</dt>
        <dd>{d.currentTags} <code className="text-xs">{shortDigest(d.currentDigest)}</code></dd>
        <dt className="text-muted-foreground">Latest</dt>
        <dd>{d.latestTags} <code className="text-xs">{shortDigest(d.latestDigest)}</code></dd>
        <dt className="text-muted-foreground">Checked</dt>
        <dd>{when(d.lastCheckedAt)}</dd>
      </dl>
      {d.lastError && <pre className="max-h-32 overflow-auto rounded-md bg-destructive/10 p-2 text-xs whitespace-pre-wrap text-destructive">{d.lastError}</pre>}
      <div className="flex flex-wrap items-center gap-2">
        {d.configPending && !d.updateAvailable ? (
          <Button size="sm" disabled={busy} onClick={() => deploy.mutate(d.currentDigest!)}>
            <Rocket /> Apply changes
          </Button>
        ) : (
          <Button size="sm" disabled={busy || !d.configured || !d.updateAvailable} onClick={() => deploy.mutate(undefined)}>
            <Rocket /> Deploy latest
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setView('files')}><FileCog /> Files</Button>
        <Button size="sm" variant="outline" disabled={busy || check.isPending} onClick={() => check.mutate()}>
          <RefreshCw className={check.isPending ? 'animate-spin' : ''} /> Check now
        </Button>
        <Button size="sm" variant="outline" disabled={busy || !d.configured} onClick={() => setView('releases')}><Tags /> Other releases</Button>
        <Button size="sm" variant="ghost" onClick={() => setView('history')}><History /> History</Button>
        <label className="ml-auto flex items-center gap-2 text-sm">
          <Switch checked={d.autoDeploy} disabled={update.isPending} onCheckedChange={(v) => update.mutate(v)} />
          Auto deploy
        </label>
        <Button
          size="icon"
          variant="destructive"
          aria-label={`Remove ${d.containerName}`}
          disabled={busy}
          onClick={() => confirm(`Stop managing "${d.containerName}"? Its containers keep running.`) && remove.mutate()}
        >
          <Trash2 />
        </Button>
      </div>
      {view === 'files' && <StackDialog d={d} onClose={() => setView(undefined)} />}
      {view === 'releases' && (
        <Dialog title={d.containerName} description="Deploy any published release, older or newer." onClose={() => setView(undefined)}>
          <Versions
            pkg={{ tokenId: d.tokenId, owner: d.owner, ownerType: d.ownerType as 'User' | 'Organization', name: d.packageName }}
            currentDigest={d.currentDigest}
            latestDigest={d.latestDigest}
            onDeploy={(v) => confirm(`Deploy ${v.tags.join(', ') || shortDigest(v.digest)} to ${d.containerName}?`) && deploy.mutate(v.digest)}
          />
        </Dialog>
      )}
      {view === 'history' && (
        <Dialog title={d.containerName} description="Deployment history" onClose={() => setView(undefined)}>
          <Events id={d.id} />
        </Dialog>
      )}
    </Card>
  )
}

export function Deployments() {
  const query = useQuery({
    queryKey: ['deployments'],
    queryFn: () => unwrap(api.deployments.$get()),
    refetchInterval: (q) => (q.state.data?.some((d) => d.busy) ? 1500 : 15_000),
  })
  return (
    <div className="grid gap-3">
      <Status query={query} empty={query.data?.length === 0 && 'No deployments yet. Add a token, select repositories, then set one up from Packages.'} />
      {query.data?.map((d) => <DeploymentCard key={d.id} d={d} />)}
    </div>
  )
}
