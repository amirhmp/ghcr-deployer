import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { api, unwrap } from '../api'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Field, Input } from '../components/ui/input'
import { Status } from './shared'

export function Settings() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => unwrap(api.settings.$get()) })
  const [draft, setDraft] = useState<string>()
  const min = Math.ceil((settings.data?.minIntervalSeconds ?? 60) / 60)
  const current = settings.data ? String(settings.data.checkIntervalSeconds / 60) : ''
  const minutes = draft ?? current
  const value = Number(minutes)
  const valid = Number.isInteger(value) && value >= min && value <= 1440

  const save = useMutation({
    mutationFn: () => unwrap(api.settings.$put({ json: { checkIntervalSeconds: value * 60 } })),
    onSuccess: () => {
      setDraft(undefined)
      toast.success('Saved')
    },
  })

  return (
    <div className="grid gap-3">
      <Status query={settings} />
      {settings.data && (
        <Card>
          <form
            className="grid max-w-sm gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate()
            }}
          >
            <Field label="Check for new releases every (minutes)">
              <Input type="number" min={min} max={1440} step={1} required value={minutes} onChange={(e) => setDraft(e.target.value)} />
            </Field>
            <p className={`text-xs ${minutes && !valid ? 'text-destructive' : 'text-muted-foreground'}`}>
              Whole minutes, from {min} to 1440. Each check asks GitHub once or twice per deployment, so very short
              intervals can run into GitHub's rate limits. The Check now button always works.
            </p>
            <Button type="submit" disabled={!valid || draft === undefined || save.isPending}>Save</Button>
          </form>
        </Card>
      )}
    </div>
  )
}
