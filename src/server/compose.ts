/** Runs the Docker Compose CLI on an uploaded compose file and .env. */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { formatDotenv } from '../shared/dotenv'
import { config } from './config'
import type { Stack } from './stack'

const exec = promisify(execFile)
const PREFIX = path.join(tmpdir(), 'ghcrd-')

export class ComposeError extends Error {}

export interface ComposeConfig {
  services: Record<
    string,
    { image?: string; container_name?: string; volumes?: { type: string; source?: string }[] }
  >
  networks?: Record<string, { name: string; external?: boolean }>
  configs?: Record<string, { file?: string }>
  secrets?: Record<string, { file?: string }>
}

interface Options {
  project: string
  stack: Stack
  /** Image for the stack's service, replacing whatever the compose file names. */
  image?: string
}

/**
 * Writes the files to a private temporary directory, runs `fn`, and removes them again, so the
 * decrypted values do not stay on disk.
 */
async function withFiles<T>(
  { project, stack, image }: Options,
  dir: string,
  fn: (compose: (...args: string[]) => Promise<string>, dir: string) => Promise<T>,
) {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = (name: string) => path.join(dir, name)
    const save = (name: string, data: string) => writeFile(file(name), data, { mode: 0o600 })
    await save('compose.yml', stack.compose)
    await save('.env', formatDotenv(stack.env))
    const args = ['compose', '--project-name', project, '--project-directory', dir, '--env-file', file('.env'), '-f', file('compose.yml')]
    if (image) {
      // pull_policy: the image was already pulled with the token; never build it from source.
      await save('image.json', JSON.stringify({ services: { [stack.service]: { image, pull_policy: 'missing' } } }))
      args.push('-f', file('image.json'))
    }
    return await fn(async (...command) => {
      try {
        const { stdout } = await exec('docker', [...args, ...command], {
          cwd: dir,
          timeout: 15 * 60_000,
          maxBuffer: 10 * 1024 * 1024,
          // Nothing else is inherited: the compose file must not be able to read this app's variables.
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? path.join(process.env.HOME ?? '/root', '.docker'),
            DOCKER_HOST: `unix://${config.dockerSocket}`,
          },
        })
        return stdout
      } catch (error) {
        const { stderr, code, message } = error as { stderr?: string; code?: string | number; message: string }
        if (code === 'ENOENT') throw new ComposeError('The docker command is not installed')
        const lines = (stderr || message).trim().split('\n').slice(-15).join('\n')
        throw new ComposeError(lines.replaceAll(`${dir}/`, ''))
      }
    }, dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Relative paths would point inside this app's container, not at anything on the Docker host. */
function rejectLocalFiles(resolved: ComposeConfig) {
  const paths = [
    ...Object.values(resolved.services).flatMap((s) => (s.volumes ?? []).filter((v) => v.type === 'bind').map((v) => v.source)),
    ...Object.values({ ...resolved.configs, ...resolved.secrets }).map((c) => c.file),
  ]
  if (paths.some((p) => p?.startsWith(PREFIX))) {
    throw new ComposeError(
      'The compose file uses a relative or ~ path (such as ./data). Only the compose and .env files are uploaded, so use a named volume or an absolute path on the Docker host.',
    )
  }
}

/** The compose file as Docker Compose understands it. Without `image`, incomplete services are allowed. */
export async function resolve(options: Options) {
  return withFiles(options, await mkdtemp(PREFIX), async (compose) => {
    const extra = options.image ? [] : ['--no-consistency']
    // Compose writes a literal $ as $$ in its output.
    const unescape = (_: string, v: unknown) => (typeof v === 'string' ? v.replaceAll('$$', '$') : v)
    const resolved = JSON.parse(await compose('config', '--format', 'json', ...extra), unescape) as ComposeConfig
    rejectLocalFiles(resolved)
    return resolved
  })
}

// A stable path per project, so Compose does not see a changed configuration on every run.
const projectDir = (project: string) => `${PREFIX}stacks/${project}/project`

export const up = (options: Options & { image: string }) =>
  withFiles(options, projectDir(options.project), (compose) => compose('up', '--detach', '--no-build'))

/** Stops and removes only the deployed service; other services and all volumes stay. */
export const removeService = (options: Options & { image: string }) =>
  withFiles(options, projectDir(options.project), (compose) => compose('rm', '--stop', '--force', options.stack.service))
