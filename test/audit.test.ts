import { afterEach, beforeEach, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import * as s from '../src/db/schema.js'
import { FakeGateway } from '../src/payments/gateway.js'
import { flow, type F, MIN } from './flow.js'
import { startApp, type T } from './helpers.js'

/** Gaps found when every screen was checked against the plan. Each test failed before its fix. */
let t: T, f: F
beforeEach(async () => { t = await startApp(); f = await flow(t) })
afterEach(() => t.stop())
const titles = async (userId: string) => (await t.db.select().from(s.notifications).where(eq(s.notifications.userId, userId))).map((n) => n.title)
const changed = async (userId: string) => (await titles(userId)).filter((x) => x === 'Vendor changed').length

test('the customer is told when a vendor who had accepted is replaced', async () => {
  const c = await t.customer(), a = await t.admin(), v1 = await t.vendor('v1@v.in'), v2 = await t.vendor('v2@v.in', { rating: 3 }), v3 = await t.vendor('v3@v.in', { rating: 2 })
  const n = await f.paid(c)
  const byId = Object.fromEntries([v1, v2, v3].map((v) => [v.vendorId, v]))
  const current = async () => byId[(await f.row(n)).vendorId!]
  // Nobody had accepted yet, so the customer has heard of no vendor.
  await f.act(await current(), n, 'reject', { reason: 'Busy' }).expect(200)
  expect(await changed(c.userId)).toBe(0)
  // Accepted, then missed the time to assign.
  await f.act(await current(), n, 'accept').expect(200)
  t.clock.advance(11 * MIN)
  await f.timers()
  expect(await changed(c.userId)).toBe(1)
  // Accepted, then moved by an admin.
  const last = await current()
  await f.act(last, n, 'accept').expect(200)
  const other = Object.values(byId).find((v) => v.vendorId !== last.vendorId)!
  await a.post(`/api/admin/bookings/${n}/reassign`).send({ vendorId: other.vendorId }).expect(200)
  expect(await changed(c.userId)).toBe(2)
})
test('the customer gets one message, not two, when an accepting vendor drops out and nobody is left', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.paid(c)
  await f.act(v, n, 'accept').expect(200)
  await f.act(v, n, 'reject', { reason: 'Busy' }).expect(200)
  expect((await titles(c.userId)).filter((x) => ['Vendor changed', 'Still looking for a vendor'].includes(x))).toEqual(['Still looking for a vendor'])
})

test.each(['expired', 'cancelled'])('a payment that arrives after a booking is %s shows as refunded', async (how) => {
  const c = await t.customer(), n = await f.book(c)
  const o = (await c.post(`/api/bookings/${n}/payments`).expect(201)).body
  if (how === 'expired') { t.clock.advance(16 * MIN); await f.timers() } else await c.post(`/api/bookings/${n}/cancel`).send({ reason: 'x' }).expect(200)
  expect((await f.row(n)).status).toBe(how)
  await c.post('/api/payments/verify').send({ orderId: o.orderId, paymentId: 'pay_late', signature: FakeGateway.sign(o.orderId, 'pay_late') }).expect(200)
  expect((await f.row(n)).paymentStatus).toBe('refund_pending')
  await f.refunds()
  expect((await f.row(n)).paymentStatus).toBe('refunded')
})
test('a cancellation that keeps part of the money shows as partly refunded', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v)
  await c.post(`/api/bookings/${n}/cancel`).send({ reason: 'x' }).expect(200)
  await f.refunds()
  expect((await f.row(n)).paymentStatus).toBe('partial_refund')
})

test('an admin can look back at recorded payouts', async () => {
  const c = await t.customer(), a = await t.admin(), v = await t.vendor('v@v.in')
  await f.completed(c, v)
  const due = (await a.get('/api/admin/commission').expect(200)).body[0].owedToVendor
  const body = { vendorId: v.vendorId, direction: 'to_vendor', amount: due, reference: 'UTR123', paidOn: f.day(0) }
  await a.post('/api/admin/settlements').send({ ...body, paidOn: f.day(1) }).expect(400)
  await a.post('/api/admin/settlements').send(body).expect(201)
  expect((await a.get('/api/admin/settlements').expect(200)).body).toEqual([expect.objectContaining({ vendor: 'v', direction: 'to_vendor', amount: due, reference: 'UTR123', paidOn: f.day(0), invoiceCount: 1 })])
  await v.get('/api/admin/settlements').expect(403)
})

test('the overview warns when emails fail or background work is late', async () => {
  const a = await t.admin(), c = await t.customer(), now = async () => (await a.get('/api/admin/analytics/overview').expect(200)).body.now
  expect(await now()).toMatchObject({ failedEmails: 0, lateJobs: 0 })
  await f.book(c)
  t.clock.advance(15 * MIN + 6 * MIN)
  expect((await now()).lateJobs).toBeGreaterThan(0)
  await f.timers()
  await t.flushMail()
  expect((await now()).lateJobs).toBe(0)
  await t.db.insert(s.emails).values({ to: 'x@x.in', subject: 'x', body: '', status: 'failed', nextTryAt: t.clock.now(), createdAt: t.clock.now() })
  expect((await now()).failedEmails).toBe(1)
})
test('a failed payment is written in the booking history, and the customer can try again', async () => {
  const c = await t.customer(), a = await t.admin(), n = await f.book(c)
  const o = (await c.post(`/api/bookings/${n}/payments`).expect(201)).body
  const raw = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_x', order_id: o.orderId, currency: 'INR', amount: o.amount, error_description: 'Card declined' } } } })
  const { createHmac } = await import('node:crypto')
  const sig = createHmac('sha256', process.env.APP_SECRET!).update(raw).digest('hex')
  for (let i = 0; i < 2; i++) await t.agent().post('/api/payments/webhook').set('Content-Type', 'application/json').set('x-razorpay-signature', sig).set('x-razorpay-event-id', 'evt_fail').send(raw).expect(200)
  const log = (await a.get(`/api/admin/bookings/${n}`).expect(200)).body.activity.filter((x: any) => x.action === 'payment failed')
  expect(log).toEqual([expect.objectContaining({ note: 'Card declined' })])
  expect((await f.row(n)).status).toBe('unpaid')
  await f.pay(c, n)
  expect((await f.row(n)).paymentStatus).toBe('paid')
})
test('a booking is not offered to anyone once its visit time has passed', async () => {
  const c = await t.customer()
  await t.vendor('v1@v.in'); await t.vendor('v2@v.in')
  const n = await f.paid(c), b = await f.row(n)
  // The first vendor stays silent until after the visit should have begun.
  f.setNow(new Date(f.slotStart(b.date, b.slot).getTime() + MIN))
  await f.timers()
  expect((await f.row(n)).status).toBe('awaiting_vendor')
  expect((await c.get(`/api/bookings/${n}/cancel-preview`).expect(200)).body.pct).toBe(100)
  expect((await t.db.select().from(s.notifications).where(eq(s.notifications.userId, c.userId))).map((x) => x.body).join()).toContain('visit time has passed')
})
