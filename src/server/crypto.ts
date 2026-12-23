import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { config } from './config'

function loadSecret(): string {
  if (process.env.APP_SECRET) return process.env.APP_SECRET
  const file = path.join(config.dataDir, 'secret.key')
  if (!existsSync(file)) {
    mkdirSync(config.dataDir, { recursive: true })
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  }
  return readFileSync(file, 'utf8').trim()
}

const secret = loadSecret()
const key = createHash('sha256').update(secret).digest()

export function encrypt(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

export function decrypt(payload: string): string {
  const raw = Buffer.from(payload, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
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
