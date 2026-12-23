import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { app } from './app'
import { startScheduler } from './checker'
import { config } from './config'
import { rekey } from './rekey'

app.use('/*', serveStatic({ root: './dist/web' }))
app.get('*', (c) => {
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found' }, 404)
  return c.html(readFileSync('./dist/web/index.html', 'utf8'))
})

// Move anything saved under an earlier key to the current one.
await rekey()

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, ({ port }) =>
  console.log(`ghcr-deployer listening on :${port}`),
)
startScheduler()

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    process.exit(0)
  })
}
