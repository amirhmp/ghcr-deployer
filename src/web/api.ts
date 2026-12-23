import { type ClientResponse, hc, type InferResponseType } from 'hono/client'
import type { AppType } from '../server/app'

export const client = hc<AppType>('/')
export const api = client.api

export type Deployment = InferResponseType<typeof api.deployments.$get, 200>[number]
export type Repo = InferResponseType<(typeof api.tokens)[':id']['repos']['$get'], 200>['repos'][number]
export type Package = InferResponseType<typeof api.packages.$get, 200>['packages'][number]
export type Version = InferResponseType<typeof api.versions.$get, 200>[number]

type Data<R> = R extends ClientResponse<infer T, number, string> ? Exclude<T, { error: string }> : never

/** Turns an RPC response into data or a thrown Error carrying the server's message. */
export async function unwrap<R extends ClientResponse<unknown, number, string>>(request: Promise<R>) {
  const res = await request
  const body = (await res.json().catch(() => null)) as unknown
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('signed-out'))
    throw new Error((body as { error?: string } | null)?.error ?? `Request failed (${res.status})`)
  }
  return body as Data<R>
}
