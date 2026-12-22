import { Inject, Injectable, Logger } from '@nestjs/common'
import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm'
import { WorkflowService } from '../bookings/workflow.service.js'
import { type Actor, logActivity, SYSTEM } from '../common/activity.js'
import { bad, conflict, isUuid, notFound } from '../common/errors.js'
import { rupees } from '../common/money.js'
import { Clock, istDate } from '../common/time.js'
import { DB, type Db } from '../db/db.js'
import * as s from '../db/schema.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { GATEWAY, type PaymentGateway } from './gateway.js'
import { amountDue, netPaid } from './ledger.js'

const MAX_TRIES = 8
@Injectable()
export class PaymentsService {
  private log = new Logger('Payments')
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(GATEWAY) private gateway: PaymentGateway, @Inject(WorkflowService) private flow: WorkflowService, @Inject(NotificationsService) private notes: NotificationsService) {}

  private async owned(customerId: string, number: string) {
    const [b] = await this.db.select().from(s.bookings).where(and(eq(s.bookings.number, number), eq(s.bookings.customerId, customerId)))
    if (!b) throw notFound('Booking')
    return b
  }
  async start(customerId: string, number: string) {
    const b = await this.owned(customerId, number), due = await amountDue(this.db, b)
    if (due <= 0) throw conflict('Nothing is due on this booking.')
    // Reuse an open order for the same amount, so repeated taps do not pile up orders.
    const [open] = await this.db.select().from(s.payments).where(and(eq(s.payments.bookingId, b.id), eq(s.payments.status, 'created'), eq(s.payments.amount, due), eq(s.payments.provider, this.gateway.name))).orderBy(desc(s.payments.createdAt)).limit(1)
    const orderId = open?.orderId ?? (await this.gateway.createOrder(due, b.number))
    if (!open) await this.db.insert(s.payments).values({ bookingId: b.id, amount: due, status: 'created', provider: this.gateway.name, orderId, createdAt: this.clock.now() })
    return { provider: this.gateway.name, key: this.gateway.publicKey, orderId, amount: due, currency: 'INR', number: b.number, title: b.title, contactName: b.contactName, contactPhone: b.contactPhone }
  }
  async verify(customerId: string, d: { orderId: string; paymentId: string; signature: string }) {
    const [p] = await this.db.select({ number: s.bookings.number }).from(s.payments).innerJoin(s.bookings, eq(s.bookings.id, s.payments.bookingId)).where(and(eq(s.payments.orderId, d.orderId), eq(s.bookings.customerId, customerId)))
    if (!p) throw notFound('Payment')
    const paid = await this.gateway.verify(d)
    if (!paid || (await this.flow.capture(paid)) !== 'ok') throw bad('We could not confirm this payment yet. If money left your account, it will be confirmed or refunded automatically.')
    return { ok: true, number: p.number }
  }
  async webhook(raw: Buffer | undefined, signature: string, eventId: string) {
    if (!raw || !this.gateway.checkWebhook(raw, signature)) throw bad('Bad signature.')
    if (eventId && (await this.db.select().from(s.webhookEvents).where(eq(s.webhookEvents.id, eventId))).length) return
    const e = JSON.parse(raw.toString()), p = e.payload?.payment?.entity
    if (e.event === 'payment.captured' && p?.order_id && p.currency === 'INR') {
      const r = await this.flow.capture({ orderId: p.order_id, paymentId: p.id, amount: p.amount, method: p.method ?? '' })
      if (r !== 'ok') this.log.warn(`Webhook payment ${p.id}: ${r}`)
    }
    if (e.event === 'payment.failed' && p?.order_id) await this.flow.paymentFailed(p.order_id, String(p.error_description ?? 'No reason given').slice(0, 300))
    // Saved last: if anything above fails, the gateway's retry is processed again.
    if (eventId) await this.db.insert(s.webhookEvents).values({ id: eventId }).onConflictDoNothing()
  }

  /** Sends one due refund to the gateway. Returns false when none is due. */
  async sendNextRefund() {
    return this.db.transaction(async (tx) => {
      const now = this.clock.now()
      const [r] = await tx.select().from(s.refunds).where(and(eq(s.refunds.status, 'pending'), lte(s.refunds.nextTryAt, now))).orderBy(s.refunds.createdAt).limit(1).for('update', { skipLocked: true })
      if (!r) return false
      const [p] = await tx.select().from(s.payments).where(eq(s.payments.id, r.paymentId))
      const [b] = await tx.select().from(s.bookings).where(eq(s.bookings.id, r.bookingId))
      try {
        const gatewayRefundId = await this.gateway.refund(p.gatewayPaymentId!, r.amount, r.id)
        await tx.update(s.refunds).set({ status: 'processed', gatewayRefundId, processedAt: now, lastError: null, attempts: r.attempts + 1 }).where(eq(s.refunds.id, r.id))
        await logActivity(tx, now, SYSTEM, { action: 'refund processed', bookingId: b.id, note: rupees(r.amount) })
        // Read and write in one statement, so it cannot overwrite a booking change made at the same time.
        await tx.update(s.bookings).set({ paymentStatus: (await netPaid(tx, b.id)) <= 0 ? 'refunded' : 'partial_refund' }).where(and(eq(s.bookings.id, b.id), eq(s.bookings.paymentStatus, 'refund_pending'), sql`not exists (select 1 from refunds r where r.booking_id = ${b.id} and r.status <> 'processed')`))
      } catch (e: any) {
        const attempts = r.attempts + 1, failed = attempts >= MAX_TRIES
        this.log.warn(`Refund ${r.id} failed (try ${attempts}): ${e?.message}`)
        await tx.update(s.refunds).set({ attempts, status: failed ? 'failed' : 'pending', lastError: String(e?.message ?? 'Unknown error').slice(0, 300), nextTryAt: new Date(now.getTime() + 60_000 * 2 ** attempts) }).where(eq(s.refunds.id, r.id))
        if (failed) await this.notes.notify(tx, 'admins', 'Refund failed', `${rupees(r.amount)} for ${b.number} could not be refunded. Open the booking to retry.`, `/admin/bookings?id=${b.number}`)
      }
      return true
    })
  }
  async retryRefund(actor: Actor, id: string) {
    const [r] = isUuid(id) ? await this.db.update(s.refunds).set({ status: 'pending', attempts: 0, nextTryAt: this.clock.now() }).where(and(eq(s.refunds.id, id), eq(s.refunds.status, 'failed'))).returning() : []
    if (!r) throw notFound('Failed refund')
    await logActivity(this.db, this.clock.now(), actor, { action: 'refund retried', bookingId: r.bookingId, note: rupees(r.amount) })
    return { ok: true }
  }

  // ---------- commission and settlements ----------
  invoiceRows(vendorId?: string) {
    return this.db.select({ number: s.invoices.number, booking: s.bookings.number, title: s.bookings.title, issuedAt: s.invoices.issuedAt, base: s.invoices.base, total: s.invoices.total, commissionPct: s.invoices.commissionPct, commission: s.invoices.commission, payout: s.invoices.payout, paymentFlow: s.invoices.paymentFlow, settled: sql<boolean>`${s.invoices.settlementId} is not null`, reference: s.settlements.reference })
      .from(s.invoices).innerJoin(s.bookings, eq(s.bookings.id, s.invoices.bookingId)).leftJoin(s.settlements, eq(s.settlements.id, s.invoices.settlementId)).where(vendorId ? eq(s.invoices.vendorId, vendorId) : undefined).orderBy(desc(s.invoices.issuedAt)).limit(1000)
  }
  private sum = (col: any, cond: any = sql`true`) => sql<number>`coalesce(sum(${col}) filter (where ${cond}), 0)::float8`
  async commissionByVendor(vendorId?: string) {
    const open = sql`${s.invoices.settlementId} is null`
    return this.db.select({ vendorId: s.vendors.id, vendor: s.vendors.name, city: s.cities.name, jobs: sql<number>`count(${s.invoices.id})::int`, billed: this.sum(s.invoices.total), commission: this.sum(s.invoices.commission),
      owedToVendor: this.sum(s.invoices.payout, sql`${open} and ${s.invoices.paymentFlow} = 'A'`), owedToUs: this.sum(s.invoices.commission, sql`${open} and ${s.invoices.paymentFlow} = 'B'`) })
      .from(s.vendors).leftJoin(s.cities, eq(s.cities.id, s.vendors.cityId)).leftJoin(s.invoices, eq(s.invoices.vendorId, s.vendors.id)).where(vendorId ? eq(s.vendors.id, vendorId) : sql`${s.vendors.status} in ('approved','suspended')`).groupBy(s.vendors.id, s.cities.name).orderBy(sql`6 desc`, s.vendors.name)
  }
  settlements() {
    return this.db.select({ id: s.settlements.id, vendorId: s.vendors.id, vendor: s.vendors.name, direction: s.settlements.direction, amount: s.settlements.amount, reference: s.settlements.reference, paidOn: s.settlements.paidOn, invoiceCount: s.settlements.invoiceCount, createdAt: s.settlements.createdAt })
      .from(s.settlements).innerJoin(s.vendors, eq(s.vendors.id, s.settlements.vendorId)).orderBy(desc(s.settlements.createdAt)).limit(1000)
  }
  async settle(actor: Actor, d: { vendorId: string; direction: 'to_vendor' | 'from_vendor'; amount: number; reference: string; paidOn: string }) {
    if (d.paidOn > istDate(this.clock.now())) throw bad('The payment date cannot be in the future.', { paidOn: 'Choose today or an earlier date.' })
    return this.db.transaction(async (tx) => {
      const mine = and(eq(s.invoices.vendorId, d.vendorId), eq(s.invoices.paymentFlow, d.direction === 'to_vendor' ? 'A' : 'B'), isNull(s.invoices.settlementId))
      const list = await tx.select().from(s.invoices).where(mine).orderBy(s.invoices.issuedAt).for('update')
      const amount = list.reduce((n, i) => n + (d.direction === 'to_vendor' ? i.payout : i.commission), 0)
      if (!list.length) throw conflict('Nothing is waiting to be settled.')
      if (amount !== d.amount) throw conflict(`The amount due is now ${rupees(amount)}. Refresh and check again.`)
      const [st] = await tx.insert(s.settlements).values({ ...d, invoiceCount: list.length, createdAt: this.clock.now() }).returning()
      for (const i of list) await tx.update(s.invoices).set({ settlementId: st.id }).where(eq(s.invoices.id, i.id))
      await logActivity(tx, this.clock.now(), actor, { action: 'settlement recorded', vendorId: d.vendorId, note: `${rupees(amount)}, ${list.length} invoice(s), ref ${d.reference}` })
      await this.notes.notify(tx, { vendorId: d.vendorId }, d.direction === 'to_vendor' ? 'Payout sent' : 'Commission received', `${rupees(amount)} for ${list.length} invoice(s). Reference: ${d.reference}`, '/vendor/commission')
      return st
    })
  }
}
