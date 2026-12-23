import http from 'node:http'
import { config } from './config'

export class DockerError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

interface Options {
  headers?: Record<string, string>
  timeoutMs?: number
}

function call(method: string, path: string, { headers, timeoutMs = 60_000 }: Options = {}) {
  return new Promise<Buffer>((resolve, reject) => {
    const req = http.request(
      {
        socketPath: config.dockerSocket,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => {
          const data = Buffer.concat(chunks)
          const status = res.statusCode ?? 0
          // 304: already started/stopped
          if (status < 300 || status === 304) return resolve(data)
          let message = data.toString()
          try {
            message = JSON.parse(message).message
          } catch {}
          reject(new DockerError(`Docker ${status}: ${message}`, status))
        })
      },
    )
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Docker request timed out: ${method} ${path}`)))
    req.on('error', reject)
    req.end()
  })
}

const json = async <T>(method: string, path: string, options?: Options) =>
  JSON.parse((await call(method, path, options)).toString()) as T

const orNull = <T>(promise: Promise<T>) =>
  promise.catch((error) => {
    if (error instanceof DockerError && error.status === 404) return null
    throw error
  })

export interface ContainerSummary {
  Id: string
  Names: string[]
  ImageID: string
  State: string
  Labels: Record<string, string>
}

export interface ContainerInspect {
  Id: string
  Image: string
  RestartCount: number
  State: { Running: boolean; Restarting: boolean; ExitCode: number; Health?: { Status: string } }
  HostConfig: { AutoRemove?: boolean }
}

export interface ImageInspect {
  Id: string
  RepoDigests?: string[]
}

const id = encodeURIComponent

export const docker = {
  listContainers: () =>
    json<ContainerSummary[]>('GET', '/containers/json?all=1'),
  inspectNetwork: (name: string) => orNull(json<object>('GET', `/networks/${id(name)}`)),
  inspectContainer: (name: string) => orNull(json<ContainerInspect>('GET', `/containers/${id(name)}/json`)),
  inspectImage: (ref: string) => orNull(json<ImageInspect>('GET', `/images/${ref}/json`)),

  async pull(image: string, digest: string, auth: { username: string; password: string }) {
    // Docker wants URL-safe base64 *with* padding; unpadded input is silently treated as no credentials.
    const header = Buffer.from(JSON.stringify({ ...auth, serveraddress: config.registry }))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
    const output = await call('POST', `/images/create?fromImage=${id(image)}&tag=${id(digest)}`, {
      headers: { 'X-Registry-Auth': header },
      timeoutMs: 15 * 60_000, // idle timeout; layers can be large
    })
    // Pull failures arrive inside a 200 stream.
    for (const line of output.toString().split('\n')) {
      if (!line.trim()) continue
      const message = JSON.parse(line) as { error?: string }
      if (message.error) throw new Error(`Pull failed: ${message.error}`)
    }
  },

  start: (name: string) => call('POST', `/containers/${id(name)}/start`),
  stop: (name: string) => call('POST', `/containers/${id(name)}/stop?t=20`),
  rename: (name: string, to: string) => call('POST', `/containers/${id(name)}/rename?name=${id(to)}`),
  remove: (name: string) => call('DELETE', `/containers/${id(name)}?force=1`),

  async logs(name: string) {
    const raw = await call('GET', `/containers/${id(name)}/logs?stdout=1&stderr=1&tail=20`)
    // Non-TTY output is multiplexed: 8 byte header (stream, 0,0,0, length) per frame.
    let text = ''
    for (let i = 0; i + 8 <= raw.length && raw[i]! <= 2 && raw[i + 1] === 0; ) {
      const length = raw.readUInt32BE(i + 4)
      text += raw.subarray(i + 8, i + 8 + length).toString()
      i += 8 + length
    }
    return (text || raw.toString()).trim()
  },
}
