import { z } from 'zod'
import type { ContainerConfig, ContainerInspect, ImageInspect } from './docker'

const lines = z.array(z.string().trim().min(1)).default([])

/** Settings used only when the target container does not exist yet. */
export const runConfigSchema = z.object({
  ports: lines.refine((v) => v.every((p) => /^((\d{1,3}\.){3}\d{1,3}:)?\d+:\d+(\/(tcp|udp))?$/.test(p)), {
    message: 'Ports must look like 8080:80 or 127.0.0.1:8080:80/tcp',
  }),
  env: lines.refine((v) => v.every((e) => /^[^=\s]+=/.test(e)), { message: 'Env must be KEY=value' }),
  volumes: lines.refine((v) => v.every((m) => /^[^:]+:\/[^:]*(:(ro|rw))?$/.test(m)), {
    message: 'Volumes must look like name:/path or /host:/path:ro',
  }),
  network: z.string().trim().default(''),
  restart: z.enum(['no', 'always', 'unless-stopped', 'on-failure']).default('unless-stopped'),
})

export type RunConfig = z.infer<typeof runConfigSchema>

export function specFromConfig(image: string, run: RunConfig) {
  const exposed: Record<string, object> = {}
  const bindings: Record<string, { HostIp?: string; HostPort: string }[]> = {}
  for (const port of run.ports) {
    const [mapping, protocol = 'tcp'] = port.split('/')
    const parts = mapping!.split(':')
    const container = `${parts.pop()}/${protocol}`
    const [HostPort, HostIp] = [parts.pop()!, parts.pop()]
    exposed[container] = {}
    ;(bindings[container] ??= []).push({ HostPort, ...(HostIp && { HostIp }) })
  }
  return {
    Image: image,
    Env: run.env,
    ExposedPorts: exposed,
    HostConfig: {
      PortBindings: bindings,
      Binds: run.volumes,
      RestartPolicy: { Name: run.restart },
      ...(run.network && { NetworkMode: run.network }),
    },
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * Recreates a container on a new image, keeping what the operator set and dropping what was merely
 * inherited from the old image, so the new image's own defaults apply.
 */
export function specFromContainer(image: string, old: ContainerInspect, oldImage: ImageInspect | null) {
  const current = old.Config
  const base: ContainerConfig = oldImage?.Config ?? {}
  const baseEnv = new Set(base.Env ?? [])
  const entrypointChanged = !same(current.Entrypoint, base.Entrypoint)
  const sharesNetwork = old.HostConfig.NetworkMode?.startsWith('container:')

  // Keep anonymous volumes (from the image's VOLUME lines) attached to the new container.
  const declared = new Set([
    ...(old.HostConfig.Binds ?? []).map((b) => b.split(':')[1]),
    ...(old.HostConfig.Mounts ?? []).map((m) => m.Target),
  ])
  const anonymous = old.Mounts.filter((m) => m.Type === 'volume' && m.Name && !declared.has(m.Destination)).map(
    (m) => `${m.Name}:${m.Destination}${m.RW ? '' : ':ro'}`,
  )

  const networks = Object.fromEntries(
    Object.entries(old.NetworkSettings.Networks ?? {}).map(([name, net]) => [
      name,
      {
        // Docker adds the short container id as an alias; it belongs to the old container.
        Aliases: net.Aliases?.filter((a) => !old.Id.startsWith(a)),
        IPAMConfig: net.IPAMConfig ?? undefined,
      },
    ]),
  )
  const customNetwork = !sharesNetwork && !['default', 'bridge', 'host', 'none'].includes(old.HostConfig.NetworkMode ?? '')

  return {
    Image: image,
    Env: (current.Env ?? []).filter((e) => !baseEnv.has(e)),
    Labels: Object.fromEntries(Object.entries(current.Labels ?? {}).filter(([k, v]) => base.Labels?.[k] !== v)),
    ...(!sharesNetwork && { ExposedPorts: current.ExposedPorts ?? undefined }),
    Tty: current.Tty,
    OpenStdin: current.OpenStdin,
    ...(!sharesNetwork && current.Hostname && !old.Id.startsWith(current.Hostname) && { Hostname: current.Hostname }),
    ...(entrypointChanged && { Entrypoint: current.Entrypoint }),
    ...((entrypointChanged || !same(current.Cmd, base.Cmd)) && { Cmd: current.Cmd }),
    ...(current.User !== base.User && { User: current.User }),
    ...(current.WorkingDir !== base.WorkingDir && { WorkingDir: current.WorkingDir }),
    ...(current.StopSignal !== base.StopSignal && { StopSignal: current.StopSignal }),
    ...(!same(current.Healthcheck, base.Healthcheck) && { Healthcheck: current.Healthcheck }),
    HostConfig: { ...old.HostConfig, Binds: [...(old.HostConfig.Binds ?? []), ...anonymous] },
    ...(customNetwork && { NetworkingConfig: { EndpointsConfig: networks } }),
  }
}
