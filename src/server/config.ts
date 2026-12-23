const num = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`)
  return value
}

export const MIN_INTERVAL_SECONDS = 60

const password = process.env.APP_PASSWORD ?? ''
if (password.length < 8) {
  throw new Error('APP_PASSWORD is required (at least 8 characters). This app controls your Docker host.')
}

export const config = {
  password,
  port: num('PORT', 3000),
  host: process.env.HOST ?? '0.0.0.0',
  dataDir: process.env.DATA_DIR ?? './data',
  databaseUrl: process.env.DATABASE_URL ?? 'file:./data/app.db',
  dockerSocket: process.env.DOCKER_SOCKET ?? '/var/run/docker.sock',
  githubApi: (process.env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, ''),
  registry: process.env.REGISTRY ?? 'ghcr.io',
  // Starting value only; the Settings page overrides it.
  checkIntervalSeconds: Math.max(MIN_INTERVAL_SECONDS, num('CHECK_INTERVAL_SECONDS', 300)),
  disableScheduler: process.env.DISABLE_SCHEDULER === 'true',
  stableSeconds: num('STABLE_SECONDS', 10),
  healthTimeoutSeconds: num('HEALTH_TIMEOUT_SECONDS', 120),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
}
