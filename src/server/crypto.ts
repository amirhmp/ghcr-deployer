import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { config } from './config'

const keyFile = path.join(config.dataDir, 'secret.key')

function loadSecret(): string {
  const configured = process.env.ENCRYPTION_KEY || process.env.APP_SECRET
  if (configured) {
    if (process.env.ENCRYPTION_KEY && configured.length < 32) {
      throw new Error('ENCRYPTION_KEY must be at least 32 characters. Generate one with: openssl rand -hex 32')
    }
    return configured
  }
  if (!existsSync(keyFile)) {
    mkdirSync(config.dataDir, { recursive: true })
    writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  }
  return readFileSync(keyFile, 'utf8').trim()
}

const hash = (value: string) => createHash('sha256').update(value).digest()
const secret = loadSecret()
const key = hash(secret)

/** Keys used before ENCRYPTION_KEY was set, so that data saved with them stays readable. */
const oldKeys = [process.env.APP_SECRET, existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : undefined]
  .filter((s): s is string => !!s && s !== secret)
  .map(hash)

export function encrypt(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

function open(payload: string, withKey: Buffer): string {
  const raw = Buffer.from(payload, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', withKey, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

export function decrypt(payload: string): string {
  for (const candidate of [key, ...oldKeys]) {
    try {
      return open(payload, candidate)
    } catch {}
  }
  throw new Error('Cannot decrypt stored data. Was ENCRYPTION_KEY changed?')
}

/** The same value under the current key, or null if it already uses it. */
export function reencrypt(payload: string): string | null {
  try {
    open(payload, key)
    return null
  } catch {
    return encrypt(decrypt(payload))
  }
}

const SESSION_MS = 7 * 24 * 3600 * 1000
// Bound to the password, so changing it logs everyone out.
const sign = (value: string) => createHmac('sha256', `${secret}:${config.password}`).update(value).digest('hex')

const equal = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())

export const passwordMatches = (input: string) => equal(input, config.password)

export function createSession(): string {
  const expires = String(Date.now() + SESSION_MS)
  return `${expires}.${sign(expires)}`
}

export function validSession(value: string | undefined): boolean {
  const [expires, signature] = (value ?? '').split('.')
  return !!expires && !!signature && equal(signature, sign(expires)) && Number(expires) > Date.now()
}
