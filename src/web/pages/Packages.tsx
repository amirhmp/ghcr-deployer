import { useMutation, useQuery } from '@tanstack/react-query'
import { Package as PackageIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { api, type Package, unwrap } from '../api'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Dialog } from '../components/ui/dialog'
import { Field, Input, Select, Textarea } from '../components/ui/input'
import { Switch } from '../components/ui/switch'
import { Status } from './shared'
import { Versions } from './Versions'

const split = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)

function NewDeployment({ pkg, onClose }: { pkg: Package; onClose: () => void }) {
  const containers = useQuery({ queryKey: ['containers'], queryFn: () => unwrap(api.containers.$get()) })
  const [form, setForm] = useState({
    containerName: pkg.name.split('/').pop()!.toLowerCase(),
    trackMode: 'tag' as 'tag' | 'semver' | 'newest',
    trackTag: 'latest',
    autoDeploy: false,
    ports: '',
    env: '',
    volumes: '',
    network: '',
    restart: 'unless-stopped' as 'no' | 'always' | 'unless-stopped' | 'on-failure',
  })
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const exists = containers.data?.find((c) => c.name === form.containerName)

  const create = useMutation({
    mutationFn: () => {
      const { ports, env, volumes, network, restart, ...rest } = form
      const run = { ports: split(ports), env: split(env), volumes: split(volumes), network, restart }
      const { tokenId, owner, ownerType, name } = pkg
      return unwrap(api.deployments.$post({ json: { ...rest, tokenId, owner, ownerType, name, run } }))
    },
    onSuccess: () => {
      toast.success('Deployment added. Open the Deployments tab to deploy it.')
      onClose()
    },
  })

  return (
    <Dialog title={`Deploy ${pkg.owner}/${pkg.name}`} description="Choose the container and which releases to follow." onClose={onClose}>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          create.mutate()
        }}
      >
        <Field label="Container name">
          <Input list="containers" required value={form.containerName} onChange={(e) => set({ containerName: e.target.value })} />
          <datalist id="containers">
            {containers.data?.map((c) => <option key={c.name} value={c.name}>{c.image}</option>)}
          </datalist>
        </Field>
        {containers.error && <p className="text-sm text-destructive">{containers.error.message}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Follow">
            <Select value={form.trackMode} onChange={(e) => set({ trackMode: e.target.value as typeof form.trackMode })}>
              <option value="tag">A tag (when its image changes)</option>
              <option value="semver">Highest version number</option>
              <option value="newest">Most recently published</option>
            </Select>
          </Field>
          {form.trackMode === 'tag' && (
            <Field label="Tag">
              <Input required value={form.trackTag} onChange={(e) => set({ trackTag: e.target.value })} />
            </Field>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={form.autoDeploy} onCheckedChange={(autoDeploy) => set({ autoDeploy })} />
          Redeploy automatically when a new release appears
        </label>
        {exists ? (
          <p className="rounded-md bg-muted p-3 text-sm">
            <b>{exists.name}</b> already exists ({exists.state}). It will be recreated with its current ports,
            environment, volumes and networks; only the image changes.
          </p>
        ) : (
          <>
            <Field label="Ports (one per line)">
              <Textarea placeholder="8080:80" value={form.ports} onChange={(e) => set({ ports: e.target.value })} />
            </Field>
            <Field label="Environment (one per line)">
              <Textarea placeholder="NODE_ENV=production" value={form.env} onChange={(e) => set({ env: e.target.value })} />
            </Field>
            <Field label="Volumes (one per line)">
              <Textarea placeholder="app-data:/data" value={form.volumes} onChange={(e) => set({ volumes: e.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Network (optional)">
                <Input value={form.network} onChange={(e) => set({ network: e.target.value })} />
              </Field>
              <Field label="Restart policy">
                <Select value={form.restart} onChange={(e) => set({ restart: e.target.value as typeof form.restart })}>
                  {['unless-stopped', 'always', 'on-failure', 'no'].map((r) => <option key={r}>{r}</option>)}
                </Select>
              </Field>
            </div>
          </>
        )}
        <Button type="submit" disabled={create.isPending}>Add deployment</Button>
      </form>
    </Dialog>
  )
}

export function Packages() {
  const query = useQuery({ queryKey: ['packages'], queryFn: () => unwrap(api.packages.$get()) })
  const [open, setOpen] = useState<{ pkg: Package; view: 'versions' | 'new' }>()

  return (
    <div className="grid gap-3">
      <Status query={query} empty={query.data?.packages.length === 0 && 'No container packages yet. Select repositories that publish images to GHCR.'} />
      {query.data?.errors.map((e) => <p key={e} className="text-sm text-destructive">{e}</p>)}
      {query.data?.packages.map((pkg) => (
        <Card key={`${pkg.tokenId}/${pkg.owner}/${pkg.name}`} className="flex flex-wrap items-center gap-3">
          <PackageIcon className="size-4 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="font-medium break-all">{pkg.owner}/{pkg.name}</p>
            <p className="text-xs text-muted-foreground">{pkg.repo ?? 'Not linked to a repository'}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setOpen({ pkg, view: 'versions' })}>Releases</Button>
          <Button size="sm" onClick={() => setOpen({ pkg, view: 'new' })}>Set up deployment</Button>
        </Card>
      ))}
      {open?.view === 'new' && <NewDeployment pkg={open.pkg} onClose={() => setOpen(undefined)} />}
      {open?.view === 'versions' && (
        <Dialog title={`${open.pkg.owner}/${open.pkg.name}`} description="Published releases" onClose={() => setOpen(undefined)}>
          <Versions pkg={open.pkg} />
        </Dialog>
      )}
    </div>
  )
}
