import type { ReactNode } from 'react'

export function Status({ query, empty }: { query: { isPending: boolean; error: Error | null }; empty?: ReactNode }) {
  if (query.error) return <p className="text-sm text-destructive">{query.error.message}</p>
  if (query.isPending) return <p className="text-sm text-muted-foreground">Loading…</p>
  return empty ? <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p> : null
}
