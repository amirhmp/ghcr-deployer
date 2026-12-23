import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { api, type Deployment, unwrap } from '../api'
import { Status } from '../pages/shared'
import { draftFrom, StackFields, stackInput, type StackDraft } from './StackFields'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'

function Form({ d, initial, onClose }: { d: Deployment; initial: StackDraft; onClose: () => void }) {
  const [draft, setDraft] = useState(initial)
  const save = useMutation({
    mutationFn: () => unwrap(api.deployments[':id'].stack.$put({ param: { id: String(d.id) }, json: stackInput(draft) })),
    onSuccess: () => {
      toast.success('Saved. It takes effect on the next deploy.')
      onClose()
    },
  })
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <StackFields draft={draft} onChange={setDraft} deploymentId={d.id} project={d.containerName} owner={d.owner} packageName={d.packageName} />
      <Button type="submit" disabled={!draft.compose || save.isPending}>Save</Button>
    </form>
  )
}

export function StackDialog({ d, onClose }: { d: Deployment; onClose: () => void }) {
  const saved = useQuery({
    queryKey: ['stack', d.id],
    queryFn: () => unwrap(api.deployments[':id'].stack.$get({ param: { id: String(d.id) } })),
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  return (
    <Dialog title={d.containerName} description="Compose file and environment" onClose={onClose}>
      <Status query={saved} />
      {saved.data && <Form d={d} initial={draftFrom(saved.data.stack)} onClose={onClose} />}
    </Dialog>
  )
}
