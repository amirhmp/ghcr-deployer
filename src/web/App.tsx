import * as Tabs from '@radix-ui/react-tabs'
import { useMutation, useQuery } from '@tanstack/react-query'
import { LogOut } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, client, unwrap } from './api'
import { ThemeToggle } from './components/ThemeToggle'
import { Button } from './components/ui/button'
import { Card } from './components/ui/card'
import { Input } from './components/ui/input'
import { Deployments } from './pages/Deployments'
import { Packages } from './pages/Packages'
import { Repositories } from './pages/Repositories'
import { Settings } from './pages/Settings'
import { Tokens } from './pages/Tokens'

function Login() {
  const [password, setPassword] = useState('')
  const login = useMutation({ mutationFn: () => unwrap(client.api.auth.login.$post({ json: { password } })) })
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="fixed top-4 right-4">
        <ThemeToggle />
      </div>
      <Card className="w-full max-w-sm p-6">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            login.mutate()
          }}
        >
          <h1 className="flex items-center gap-2 text-lg font-semibold">
            <img src="/icons/icon-64x64.png" alt="" className="size-7" /> GHCR Deployer
          </h1>
          <Input type="password" aria-label="Password" placeholder="Password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          <Button type="submit" disabled={!password || login.isPending}>Sign in</Button>
        </form>
      </Card>
    </main>
  )
}

const pages = [
  ['deployments', 'Deployments', Deployments],
  ['packages', 'Packages', Packages],
  ['repositories', 'Repositories', Repositories],
  ['tokens', 'Tokens', Tokens],
  ['settings', 'Settings', Settings],
] as const

export function App() {
  const [tab, setTab] = useState(() => location.hash.slice(1) || 'deployments')
  const me = useQuery({ queryKey: ['me'], queryFn: () => unwrap(api.auth.me.$get()) })
  const logout = useMutation({ mutationFn: () => unwrap(api.auth.logout.$post()) })
  const { refetch } = me

  useEffect(() => {
    const onSignedOut = () => void refetch()
    window.addEventListener('signed-out', onSignedOut)
    return () => window.removeEventListener('signed-out', onSignedOut)
  }, [refetch])

  if (me.isPending) return null
  if (me.error) return <p className="p-6 text-destructive">Cannot reach the server: {me.error.message}</p>
  if (!me.data.authenticated) return <Login />

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => {
        setTab(value)
        history.replaceState(null, '', `#${value}`)
      }}
      className="mx-auto max-w-4xl p-4"
    >
      <header className="mb-4 flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <img src="/icons/icon-64x64.png" alt="" className="size-7" /> GHCR Deployer
        </h1>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <Button variant="ghost" size="sm" onClick={() => logout.mutate()}>
            <LogOut /> Sign out
          </Button>
        </div>
      </header>
      <Tabs.List className="mb-4 flex gap-1 overflow-x-auto rounded-lg bg-muted p-1">
        {pages.map(([value, label]) => (
          <Tabs.Trigger key={value} value={value} className="flex-1 cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs">
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {pages.map(([value, , Page]) => (
        <Tabs.Content key={value} value={value}>
          <Page />
        </Tabs.Content>
      ))}
    </Tabs.Root>
  )
}
