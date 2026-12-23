import { useMutation, useQuery } from '@tanstack/react-query'
import { Package as PackageIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { api, type Package, unwrap } from '../api'
import { draftFrom, StackFields, stackInput } from '../components/StackFields'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Dialog } from '../components/ui/dialog'
import { Field, Input, Select } from '../components/ui/input'
import { Switch } from '../components/ui/switch'
import { Status } from './shared'
import { Versions } from './Versions'

/** Compose project names allow only these characters. */
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[_-]+/, '')

function NewDeployment({ pkg, onClose }: { pkg: Package; onClose: () => void }) {
  const [form, setForm] = useState({
    containerName: slug(pkg.name.split('/').pop()!),
    trackMode: 'tag' as 'tag' | 'semver' | 'newest',
    trackTag: 'latest',
    autoDeploy: false,
  })
  const [stack, setStack] = useState(() => draftFrom())
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))

  const create = useMutation({
    mutationFn: () => {
      const { tokenId, owner, ownerType, name } = pkg
      return unwrap(api.deployments.$post({ json: { ...form, tokenId, owner, ownerType, name, stack: stackInput(stack) } }))
    },
    onSuccess: () => {
      toast.success('Deployment added. Open the Deployments tab to deploy it.')
      onClose()
    },
  })

  return (
    <Dialog title={`Deploy ${pkg.owner}/${pkg.name}`} description="Upload your files and choose which releases to follow." onClose={onClose}>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          create.mutate()
        }}
      >
        <Field label="Stack name (Compose project)">
          <Input required value={form.containerName} onChange={(e) => set({ containerName: e.target.value })} />
        </Field>
        <p className="text-xs text-muted-foreground">
          If this stack already runs on the host, use the same project name so its volumes are reused.
        </p>
        <StackFields draft={stack} onChange={setStack} project={form.containerName} owner={pkg.owner} packageName={pkg.name} />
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
        <Button type="submit" disabled={!stack.compose || create.isPending}>Add deployment</Button>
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
