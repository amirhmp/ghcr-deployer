import { useMutation, useQuery } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, unwrap } from '../api'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Field, Input } from '../components/ui/input'
import { Status } from './shared'

export const useTokens = () => useQuery({ queryKey: ['tokens'], queryFn: () => unwrap(api.tokens.$get()) })

export function Tokens() {
  const tokens = useTokens()
  const [label, setLabel] = useState('')
  const [token, setToken] = useState('')
  const add = useMutation({
    mutationFn: () => unwrap(api.tokens.$post({ json: { label, token } })),
    onSuccess: () => {
      setLabel('')
      setToken('')
    },
  })
  const remove = useMutation({
    mutationFn: (id: number) => unwrap(api.tokens[':id'].$delete({ param: { id: String(id) } })),
  })

  return (
    <div className="grid gap-3">
      <Card>
        <form
          className="grid items-end gap-3 sm:grid-cols-[1fr_2fr_auto]"
          onSubmit={(e) => {
            e.preventDefault()
            add.mutate()
          }}
        >
          <Field label="Label">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Work" />
          </Field>
          <Field label="Classic token">
            <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_…" />
          </Field>
          <Button type="submit" disabled={!label || !token || add.isPending}>Add token</Button>
        </form>
        <p className="mt-2 text-xs text-muted-foreground">
          Needs <code>read:packages</code>. Add <code>repo</code> to list private repositories.
        </p>
      </Card>
      <Status query={tokens} />
      {tokens.data?.map((t) => (
        <Card key={t.id} className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">
              {t.label} <span className="text-muted-foreground">@{t.login}</span>
            </p>
            <p className="text-xs text-muted-foreground">{t.scopes}</p>
          </div>
          <Button
            variant="destructive"
            size="icon"
            aria-label={`Delete token ${t.label}`}
            onClick={() => confirm(`Delete "${t.label}" and its deployments? Running containers are not touched.`) && remove.mutate(t.id)}
          >
            <Trash2 />
          </Button>
        </Card>
      ))}
    </div>
  )
}
