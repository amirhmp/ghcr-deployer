import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type Repo, unwrap } from '../api'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input, Select } from '../components/ui/input'
import { Status } from './shared'
import { useTokens } from './Tokens'

function RepoPicker({ tokenId }: { tokenId: number }) {
  const param = { id: String(tokenId) }
  const repos = useQuery({
    queryKey: ['repos', tokenId],
    queryFn: () => unwrap(api.tokens[':id'].repos.$get({ param })),
  })
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<Set<string> | null>(null)
  const selected = draft ?? new Set(repos.data?.repos.filter((r) => r.selected).map((r) => r.fullName))

  const save = useMutation({
    mutationFn: () => {
      const chosen = repos.data!.repos.filter((r) => selected.has(r.fullName))
      return unwrap(api.tokens[':id'].repos.$put({ param, json: { repos: chosen.map(({ selected: _, ...r }) => r) } }))
    },
    onSuccess: () => setDraft(null),
  })

  const toggle = (repo: Repo) => {
    const next = new Set(selected)
    if (!next.delete(repo.fullName)) next.add(repo.fullName)
    setDraft(next)
  }
  const visible = repos.data?.repos.filter((r) => r.fullName.toLowerCase().includes(search.toLowerCase()))

  return (
    <>
      <div className="flex gap-2">
        <Input aria-label="Search repositories" placeholder="Search repositories" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Button disabled={!draft || save.isPending} onClick={() => save.mutate()}>
          Save ({selected.size})
        </Button>
      </div>
      {repos.data?.warnings.map((warning) => (
        <Card key={warning} role="alert" className="text-sm">{warning}</Card>
      ))}
      <Status query={repos} empty={visible?.length === 0 && 'No repositories found'} />
      {!!visible?.length && (
        <Card className="divide-y divide-border p-0">
          {visible.map((repo) => (
            <label key={repo.fullName} className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={selected.has(repo.fullName)} onChange={() => toggle(repo)} />
              <span className="min-w-0 flex-1 truncate">{repo.fullName}</span>
              {repo.private && <Badge>private</Badge>}
            </label>
          ))}
        </Card>
      )}
    </>
  )
}

export function Repositories() {
  const tokens = useTokens()
  const [chosen, setChosen] = useState<number>()
  const tokenId = tokens.data?.find((t) => t.id === chosen)?.id ?? tokens.data?.[0]?.id

  return (
    <div className="grid gap-3">
      <Status query={tokens} empty={tokens.data?.length === 0 && 'Add a token first, in the Tokens tab.'} />
      {tokenId !== undefined && (
        <>
          <Select aria-label="Token" value={tokenId} onChange={(e) => setChosen(Number(e.target.value))}>
            {tokens.data!.map((t) => (
              <option key={t.id} value={t.id}>{t.label} (@{t.login})</option>
            ))}
          </Select>
          <RepoPicker key={tokenId} tokenId={tokenId} />
        </>
      )}
    </div>
  )
}
