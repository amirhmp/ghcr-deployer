import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { parseDotenv } from '../../shared/dotenv'
import { api, unwrap } from '../api'
import { Button } from './ui/button'
import { Field, Input, Select } from './ui/input'

export interface EnvRow {
  key: string
  /** undefined: keep what the server has. */
  value?: string
  literal: boolean
  secret: boolean
  /** Saved as a secret before: never shown again, only replaced. */
  locked: boolean
  /** Being typed in to replace a secret. */
  editing?: boolean
}

export interface StackDraft {
  compose?: string
  service: string
  env?: EnvRow[]
}

type SavedStack = { compose: string; service: string; env: { key: string; value?: string; literal: boolean; secret: boolean }[] }

export const draftFrom = (saved?: SavedStack | null): StackDraft => ({
  compose: saved?.compose,
  service: saved?.service ?? '',
  env: saved?.env.map((v) => ({ ...v, locked: v.secret })),
})

export const stackInput = ({ compose, service, env }: StackDraft) => ({
  compose,
  service: service || undefined,
  env: env?.map(({ key, value, literal, secret }) => ({ key, value, literal, secret })),
})

function useDebounced<T>(value: T, delay = 500) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}

const fileInput =
  'w-full text-sm text-muted-foreground file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-border file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground'

function EnvTable({ rows, onChange }: { rows: EnvRow[]; onChange: (rows: EnvRow[]) => void }) {
  const set = (index: number, patch: Partial<EnvRow>) => onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Variable</th>
            <th className="px-3 py-2 font-medium">Value</th>
            <th className="px-3 py-2 text-center font-medium">Secret</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row, i) => (
            <tr key={row.key}>
              <td className="min-w-28 px-3 py-1.5 font-mono text-xs break-all sm:whitespace-nowrap">{row.key}</td>
              <td className="w-full px-3 py-1.5">
                {row.locked && !row.editing ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">
                      ••••••••{row.value !== undefined && <span className="ml-2 text-xs">new value from file</span>}
                    </span>
                    {row.value === undefined && (
                      <Button size="sm" variant="ghost" onClick={() => set(i, { editing: true })}>
                        Change
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Input
                      className="h-8 min-w-32 font-mono text-xs"
                      aria-label={`Value of ${row.key}`}
                      type={row.locked ? 'password' : 'text'}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={row.locked ? 'New value (empty keeps the old one)' : ''}
                      value={row.value ?? ''}
                      // Multi-line values cannot be edited in a one-line field without losing the line breaks.
                      readOnly={row.value?.includes('\n')}
                      // A value that uses ${...} keeps doing so after an edit; a replaced secret is taken as typed.
                      onChange={(e) =>
                        set(i, { value: row.locked && !e.target.value ? undefined : e.target.value, literal: row.locked || row.literal })
                      }
                    />
                    {row.locked && (
                      <Button size="sm" variant="ghost" onClick={() => set(i, { editing: false, value: undefined, secret: true })}>
                        Cancel
                      </Button>
                    )}
                  </div>
                )}
              </td>
              <td className="px-3 py-1.5 text-center">
                <input
                  type="checkbox"
                  className="size-4 cursor-pointer accent-primary disabled:cursor-default"
                  aria-label={`${row.key} is a secret`}
                  checked={row.secret}
                  // A stored secret can stop being one only when its value is replaced.
                  disabled={row.locked && !(row.editing && row.value !== undefined)}
                  onChange={(e) => set(i, { secret: e.target.checked })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Upload fields for the compose file and .env, with the secrets table and the service choice. */
export function StackFields({
  draft,
  onChange,
  project,
  owner,
  packageName,
  deploymentId,
}: {
  draft: StackDraft
  onChange: (draft: StackDraft) => void
  project: string
  owner: string
  packageName: string
  deploymentId?: number
}) {
  const [envError, setEnvError] = useState('')
  const request = useDebounced(JSON.stringify({ deploymentId, project, owner, packageName, stack: stackInput(draft) }))
  const inspect = useQuery({
    queryKey: ['inspect', request],
    queryFn: () => unwrap(api.compose.inspect.$post({ json: JSON.parse(request) })),
    enabled: !!draft.compose,
    retry: false,
    gcTime: 0,
  })
  const found = draft.compose ? inspect.data : undefined

  // Fill in the service when the server can tell which one it is.
  useEffect(() => {
    if (found && !found.services.includes(draft.service) && (found.service || draft.service)) {
      onChange({ ...draft, service: found.service ?? '' })
    }
  }, [found, draft, onChange])

  async function readEnv(file: File) {
    try {
      const before = new Map(draft.env?.map((r) => [r.key, r]))
      const env = parseDotenv(await file.text()).map((v) => {
        const old = before.get(v.key)
        return { ...v, secret: old?.secret ?? false, locked: old?.locked ?? false }
      })
      setEnvError('')
      onChange({ ...draft, env })
    } catch (error) {
      setEnvError((error as Error).message)
    }
  }

  return (
    <>
      <Field label={draft.compose ? 'Replace compose file' : 'Compose file'}>
        <input
          type="file"
          accept=".yml,.yaml"
          className={fileInput}
          required={!draft.compose}
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (file) onChange({ ...draft, compose: await file.text() })
          }}
        />
      </Field>
      {draft.compose && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Show compose file</summary>
          <pre className="mt-2 max-h-60 overflow-auto rounded-md bg-muted p-3 text-xs">{draft.compose}</pre>
        </details>
      )}
      <Field label={draft.env ? 'Replace .env file' : '.env file (optional)'}>
        <input
          type="file"
          className={fileInput}
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void readEnv(file)
          }}
        />
      </Field>
      {envError && <p className="text-sm text-destructive">{envError}</p>}
      {!!draft.env?.length && (
        <>
          <p className="text-xs text-muted-foreground">
            Tick the secrets. After saving they are never shown again, only replaced. As with Docker Compose itself, a
            variable reaches a container only through {'${NAME}'} or env_file in the compose file.
          </p>
          <EnvTable rows={draft.env} onChange={(env) => onChange({ ...draft, env })} />
        </>
      )}
      {draft.compose && inspect.error && (
        <pre className="max-h-32 overflow-auto rounded-md bg-destructive/10 p-2 text-xs whitespace-pre-wrap text-destructive">
          {inspect.error.message}
        </pre>
      )}
      {found && (
        <>
          {found.services.length > 1 && (
            <Field label="Service that runs this package">
              <Select required value={draft.service} onChange={(e) => onChange({ ...draft, service: e.target.value })}>
                <option value="">Choose a service</option>
                {found.services.map((s) => <option key={s}>{s}</option>)}
              </Select>
            </Field>
          )}
          <div className="grid gap-1 rounded-md bg-muted p-3 text-sm break-words">
            <p>
              Image: <code className="text-xs">{found.image}</code> (any image named in the compose file for this service is ignored)
            </p>
            {found.networks.map((n) => (
              <p key={n.name} className={n.exists ? '' : 'text-destructive'}>
                External network <b>{n.name}</b>
                {n.exists ? ' found' : ` does not exist. Run: docker network create ${n.name}`}
              </p>
            ))}
            {!!found.replaces.length && (
              <p className="text-warning">
                The running container {found.replaces.join(', ')} will be replaced on the next deploy, using only the
                settings in this compose file.
              </p>
            )}
          </div>
        </>
      )}
    </>
  )
}
