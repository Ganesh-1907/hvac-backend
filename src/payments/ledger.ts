import { and, eq, sql } from 'drizzle-orm'
import type { Q, Tx } from '../db/db.js'
import * as s from '../db/schema.js'

/** Money received minus every refund promised, whether or not the bank has processed it yet. */
export async function netPaid(q: Q, bookingId: string): Promise<number> {
  const [{ paid }] = await q.select({ paid: sql<number>`coalesce(sum(${s.payments.amount}), 0)::float8` }).from(s.payments).where(and(eq(s.payments.bookingId, bookingId), eq(s.payments.status, 'paid')))
  const [{ back }] = await q.select({ back: sql<number>`coalesce(sum(${s.refunds.amount}), 0)::float8` }).from(s.refunds).where(eq(s.refunds.bookingId, bookingId))
  return paid - back
}
/** Positive: the customer owes this much. Negative: we owe the customer. Option B has nothing due on the platform. */
export async function amountDue(q: Q, b: { id: string; total: number; paymentFlow: string; status: string }) {
  if (b.paymentFlow === 'B' || ['cancelled', 'expired'].includes(b.status)) return 0
  return b.total - (await netPaid(q, b.id))
}
/** Queues refunds against the booking's payments, newest first. The worker sends them to the gateway. */
export async function queueRefund(tx: Tx, now: Date, bookingId: string, amount: number, reason: string, onlyPaymentId?: string) {
  const pays = await tx.select({ id: s.payments.id, provider: s.payments.provider, left: sql<number>`(payments.amount - coalesce((select sum(r.amount) from refunds r where r.payment_id = payments.id), 0))::float8` })
    .from(s.payments).where(and(eq(s.payments.bookingId, bookingId), eq(s.payments.status, 'paid'), onlyPaymentId ? eq(s.payments.id, onlyPaymentId) : undefined)).orderBy(sql`${s.payments.paidAt} desc`)
  let todo = amount
  for (const p of pays) {
    const part = Math.min(todo, p.left)
    if (part <= 0 || p.provider === 'vendor_collected') continue
    await tx.insert(s.refunds).values({ bookingId, paymentId: p.id, amount: part, reason, nextTryAt: now, createdAt: now })
    todo -= part
  }
  if (todo > 0) throw new Error('Refund is larger than the amount paid.')
}
