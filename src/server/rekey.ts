import { reencrypt } from './crypto'
import { db } from './db'

export async function rekey() {
  for (const { id, secret } of await db.token.findMany()) {
    const next = reencrypt(secret)
    if (next) await db.token.update({ where: { id }, data: { secret: next } })
  }
  for (const { id, stack, appliedStack } of await db.deployment.findMany()) {
    const next = stack && reencrypt(stack)
    // Equal values must stay equal: that is how unapplied changes are detected.
    const applied = appliedStack === stack ? next : appliedStack && reencrypt(appliedStack)
    if (next || applied) {
      await db.deployment.update({ where: { id }, data: { ...(next && { stack: next }), ...(applied && { appliedStack: applied }) } })
    }
  }
}
