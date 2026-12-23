/** The uploaded compose file and .env of a deployment: validation, storage and what the UI may see. */
import { z } from 'zod'
import { resolve, type ComposeConfig } from './compose'
import { decrypt, encrypt } from './crypto'
import { docker } from './docker'

export interface StoredVar {
  key: string
  value: string
  literal: boolean
  secret: boolean
}

export interface Stack {
  compose: string
  /** The service that runs the package's image. */
  service: string
  env: StoredVar[]
}

export class StackError extends Error {}

const text = z.string().max(200_000)

export const stackInput = z.object({
  compose: text.optional(),
  service: z.string().optional(),
  env: z
    .array(
      z.object({
        key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, 'Invalid variable name'),
        /** Left out to keep the stored value: the browser never gets secrets back. */
        value: text.optional(),
        literal: z.boolean().default(true),
        secret: z.boolean(),
      }),
    )
    .max(1000)
    .optional(),
})

export type StackInput = z.infer<typeof stackInput>

export const sealStack = (stack: Stack) => encrypt(JSON.stringify(stack))
export const openStack = (sealed: string) => JSON.parse(decrypt(sealed)) as Stack

export const publicStack = ({ compose, service, env }: Stack) => ({
  compose,
  service,
  env: env.map(({ value, ...v }) => ({ ...v, ...(!v.secret && { value }) })),
})

/** Applies an upload or edit on top of what is stored. Anything left out stays as it is. */
export function mergeStack(input: StackInput, stored?: Stack): Stack {
  const before = new Map(stored?.env.map((v) => [v.key, v]))
  const env =
    input.env?.map(({ key, value, literal, secret }) => {
      if (value !== undefined) return { key, value, literal, secret }
      const old = before.get(key)
      if (!old) throw new StackError(`No value for ${key}`)
      if (old.secret && !secret) throw new StackError(`${key} is a secret. Enter a new value to stop treating it as one.`)
      return { ...old, secret }
    }) ??
    stored?.env ??
    []
  const compose = input.compose ?? stored?.compose
  if (!compose?.trim()) throw new StackError('Upload a compose file')
  return { compose, service: input.service ?? stored?.service ?? '', env }
}

/** Hides secret values in Compose errors and container logs. */
export function redact(message: string, ...stacks: (Stack | undefined)[]) {
  const secrets = stacks
    .flatMap((s) => s?.env ?? [])
    .filter((v) => v.secret && v.value.length >= 4)
    // Also as Compose or a quoted error message may spell it.
    .flatMap((v) => [v.value, v.value.replaceAll('$', '$$$$'), JSON.stringify(v.value).slice(1, -1)])
    .sort((a, b) => b.length - a.length)
  return secrets.reduce((result, secret) => result.replaceAll(secret, '••••'), message)
}

export const externalNetworks = (resolved: ComposeConfig) =>
  Object.values(resolved.networks ?? {}).filter((n) => n.external).map((n) => n.name)

/** `ghcr.io/o/p:1@sha256:…` → `ghcr.io/o/p` */
const repository = (image: string) => image.split('@')[0]!.replace(/:[^/:]*$/, '').toLowerCase()

/** The only service, or the one whose image already names the package. */
export function suggestService(services: ComposeConfig['services'], image: string) {
  const names = Object.keys(services)
  if (names.length === 1) return names[0]
  const matching = names.filter((n) => repository(services[n]!.image ?? '') === image)
  return matching.length === 1 ? matching[0] : undefined
}

/** Fully checks a stack with the image it would run. Throws with a message for the user. */
export async function validateStack(project: string, stack: Stack, image: string) {
  try {
    const parsed = await resolve({ project, stack })
    if (!stack.service) stack.service = suggestService(parsed.services, image) ?? ''
    if (!parsed.services[stack.service]) {
      throw new StackError(`Choose which service runs the image: ${Object.keys(parsed.services).join(', ')}`)
    }
    return await resolve({ project, stack, image })
  } catch (error) {
    throw new StackError(redact((error as Error).message, stack))
  }
}

export async function missingNetworks(resolved: ComposeConfig) {
  const found = await Promise.all(externalNetworks(resolved).map(async (n) => ((await docker.inspectNetwork(n)) ? null : n)))
  return found.filter((n) => n !== null)
}
