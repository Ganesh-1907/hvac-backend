import { createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { InvoicesService } from '../src/payments/invoices.service.js'
import * as s from '../src/db/schema.js'
import { flow, type F, MIN } from './flow.js'
import { startApp, type T } from './helpers.js'

let t: T, f: F
beforeEach(async () => { t = await startApp(); f = await flow(t) })
afterEach(() => t.stop())
const hook = (order: string, id: string, amount: number, event = 'evt_1', sig?: string) => {
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id, order_id: order, amount, currency: 'INR', method: 'upi' } } } })
  return request(t.app.getHttpServer()).post('/api/payments/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Event-Id', event).set('X-Razorpay-Signature', sig ?? createHmac('sha256', process.env.APP_SECRET!).update(raw).digest('hex')).send(raw)
}

test('webhook: right one confirms once; wrong signature or amount does not', async () => {
  const c = await t.customer(); await t.vendor('v@v.in')
  const n = await f.book(c), o = (await c.post(`/api/bookings/${n}/payments`)).body
  expect((await c.post(`/api/bookings/${n}/payments`)).body.orderId).toBe(o.orderId)
  await hook(o.orderId, 'pay_1', o.amount, 'e0', 'bad').expect(400)
  await hook(o.orderId, 'pay_1', 100, 'e1').expect(200)
  expect((await f.row(n)).status).toBe('unpaid')
  await Promise.all([1, 2, 3, 4, 5].map((i) => hook(o.orderId, 'pay_1', o.amount, i % 2 ? 'e2' : `e2-${i}`).expect(200)))
  expect((await f.row(n)).status).toBe('offered')
  expect(await t.db.select().from(s.bookingOffers)).toHaveLength(1)
  expect(await t.db.select().from(s.payments)).toMatchObject([{ status: 'paid', amount: o.amount }])
})
test('a forged browser signature does not confirm', async () => {
  const c = await t.customer(), n = await f.book(c), o = (await c.post(`/api/bookings/${n}/payments`)).body
  await c.post('/api/payments/verify').send({ orderId: o.orderId, paymentId: 'pay_x', signature: 'nope' }).expect(400)
  expect((await f.row(n)).status).toBe('unpaid')
})
test('late payment is refunded in full with an admin alert', async () => {
  await t.admin()
  const c = await t.customer(), n = await f.book(c), o = (await c.post(`/api/bookings/${n}/payments`)).body
  t.clock.advance(15 * MIN + 1000); await f.timers()
  await hook(o.orderId, 'pay_1', o.amount).expect(200)
  expect((await f.row(n)).status).toBe('expired')
  await f.refunds()
  expect(await t.db.select().from(s.refunds)).toMatchObject([{ amount: o.amount, status: 'processed' }])
  expect((await t.db.select().from(s.notifications)).some((x) => x.title === 'Late payment refunded')).toBe(true)
})
test('two paid orders: the extra one goes back', async () => {
  const c = await t.customer(); await t.vendor('v@v.in')
  const n = await f.book(c), o = (await c.post(`/api/bookings/${n}/payments`)).body
  await t.db.insert(s.payments).values({ bookingId: (await f.row(n)).id, amount: o.amount, status: 'created', provider: 'fake', orderId: 'order_2', createdAt: new Date() })
  await hook(o.orderId, 'pay_1', o.amount, 'a').expect(200); await hook('order_2', 'pay_2', o.amount, 'b').expect(200)
  expect(await t.db.select().from(s.refunds)).toMatchObject([{ amount: o.amount }])
})
test('a lower price refunds the difference', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v)
  await f.near(n); await f.act(v, n, 'on-the-way').expect(200)
  await f.act(v, n, 'adjustment', { newBase: 500000, reason: 'Fewer units' }).expect(200)
  await c.post(`/api/bookings/${n}/adjustment/respond`).send({ approve: true }).expect(200).expect((r) => expect(r.body).toMatchObject({ status: 'in_progress', total: 590000, amountDue: 0 }))
  expect(await t.db.select().from(s.refunds)).toMatchObject([{ amount: 991200 - 590000 }])
})
test('option B confirms at once, collects at completion and owes us commission', async () => {
  const a = await t.admin(), c = await t.customer(), v = await t.vendor('v@v.in')
  await a.patch('/api/admin/settings').send({ paymentFlow: 'B' }).expect(200)
  const n = await f.book(c)
  expect(await f.row(n)).toMatchObject({ status: 'offered', paymentStatus: 'pay_later' })
  await f.act(v, n, 'accept').expect(200); await f.act(v, n, 'assign', { employeeId: v.team[0].id }).expect(200); await f.near(n); await f.act(v, n, 'start').expect(200); await f.done(v, n).expect(200)
  const [x] = (await a.get('/api/admin/commission')).body
  expect(x).toMatchObject({ owedToUs: 100800, owedToVendor: 0 })
})

const early = 25, late = 23
test.each([
  ['nobody available', 'awaiting', early, 100], ['nobody available, late', 'awaiting', late, 100], ['offered, early', 'offered', early, 100], ['offered, exactly 24h', 'offered', 24, 100],
  ['offered, late', 'offered', late, 50], ['accepted, early', 'accepted', early, 80], ['accepted, late', 'accepted', late, 50],
] as const)('cancel refund: %s', async (_name, state, hours, pct) => {
  const c = await t.customer(), v = state === 'awaiting' ? null : await t.vendor('v@v.in'), n = await f.paid(c)
  if (state === 'accepted') await f.act(v!, n, 'accept').expect(200)
  const b = await f.row(n), at = new Date(f.slotStart(b.date, b.slot).getTime() - hours * 3600_000)
  const spy = vi.spyOn(t.clock, 'now').mockReturnValue(at)
  const c2 = (await t.db.update(s.sessions).set({ expiresAt: new Date(at.getTime() + 1e9) }), c)
  const p = (await c2.get(`/api/bookings/${n}/cancel-preview`).expect(200)).body
  expect(p).toMatchObject({ allowed: true, pct, amount: Math.round((991200 * pct) / 10000) * 100 })
  await c2.post(`/api/bookings/${n}/cancel`).send({ reason: 'Plans changed' }).expect(200)
  await c2.post(`/api/bookings/${n}/cancel`).send({ reason: 'Plans changed' }).expect(409)
  await f.refunds(); spy.mockRestore()
  expect((await t.db.select().from(s.refunds)).map((r) => r.amount)).toEqual([p.amount])
  expect((await f.row(n)).paymentStatus).toBe(pct === 100 ? 'refunded' : 'partial_refund')
})
test('a failed refund is retried, then shown to the admin, who can retry it', async () => {
  const a = await t.admin(), c = await t.customer(), n = await f.paid(c)
  await c.post(`/api/bookings/${n}/cancel`).send({ reason: 'x' }).expect(200)
  f.gateway.refundsFail = true
  for (let i = 0; i < 8; i++) { await f.refunds(); t.clock.advance(5 * 3600_000) }
  const [r] = (await a.get(`/api/admin/bookings/${n}`)).body.refunds
  expect(r).toMatchObject({ status: 'failed', lastError: 'gateway down' })
  expect((await f.row(n)).paymentStatus).toBe('refund_pending')
  f.gateway.refundsFail = false
  await a.post(`/api/admin/refunds/${r.id}/retry`).expect(200); await f.refunds()
  expect((await f.row(n)).paymentStatus).toBe('refunded')
})
test('reschedule: free early, fee late, keeps a free technician, rematches a busy one', async () => {
  const c = await t.customer(), c2 = await t.customer('c2@test.in'), v = await t.vendor('v@v.in', { technicians: 1 }), n = await f.assigned(c, v)
  const move = (date: string, slot: number) => c.post(`/api/bookings/${n}/reschedule`).send({ date, slot })
  await move(f.day(6), 1).expect(200).expect((r) => expect(r.body).toMatchObject({ status: 'assigned', amountDue: 0, date: f.day(6) }))
  await f.assigned(c2, v, { date: f.day(7), slot: 0 })
  await move(f.day(7), 0).expect(200).expect((r) => expect(r.body.status).toBe('awaiting_vendor'))
  await move(f.day(8), 0).expect(200).expect((r) => expect(r.body.status).toBe('offered'))
  const m = await f.assigned(c2, v, { date: f.day(9), slot: 0 }), b = await f.row(m)
  const far = f.day(12)
  t.clock.advance(f.slotStart(b.date, 0).getTime() - 5 * 3600_000 - t.clock.now().getTime())
  await c2.get(`/api/bookings/${m}/reschedule-preview`).expect((r) => expect(r.body).toMatchObject({ fee: 50000, feeWithGst: 59000 }))
  await c2.post(`/api/bookings/${m}/reschedule`).send({ date: far, slot: 0 }).expect(200).expect((r) => expect(r.body.amountDue).toBe(59000))
  await f.act(v, m, 'start').expect(409)
  await f.pay(c2, m); await f.near(m); await f.act(v, m, 'start').expect(200)
})
test('invoices: numbering, tax split, commission, access, settlement', async () => {
  const a = await t.admin(), c = await t.customer(), v = await t.vendor('v@v.in', { technicians: 3 }), other = await t.customer('o@test.in'), v2 = await t.vendor('v2@v.in', { rating: -1 })
  const one = { items: [{ serviceId: 'split', qty: 1, equipment: 'Split AC' }] }
  const n = await f.started(c, v, one)
  await other.get(`/api/bookings/${n}/invoice.pdf`).expect(404)
  await a.patch('/api/admin/settings').send({ commissionRate: 15 }).expect(200)
  await f.done(v, n).expect(200)
  const [inv] = await t.db.select().from(s.invoices)
  expect(inv).toMatchObject({ base: 95000, commissionPct: 12, commission: 11400, payout: 83600, cgst: 8550, sgst: 8550, igst: 0, total: 112100 })
  expect(inv.number).toMatch(/^HVAC\/\d\d-\d\d\/0001$/)
  for (const who of [c, v, a]) { const r = await who.get(`/api/bookings/${n}/invoice.pdf`).expect(200); expect(r.headers['content-type']).toBe('application/pdf'); expect(r.body.subarray(0, 5).toString()).toBe('%PDF-') }
  for (const who of [other, v2]) await who.get(`/api/bookings/${n}/invoice.pdf`).expect(404)
  await t.db.update(s.vendors).set({ gstin: '29AABCW1234F1Z5' }).where(eq(s.vendors.id, v.vendorId))
  await f.completed(c, v, { ...one, slot: 2 })
  const second = (await t.db.select().from(s.invoices)).find((i) => i.number.endsWith('0002'))!
  expect(second).toMatchObject({ cgst: 0, sgst: 0, igst: 17100, commissionPct: 15, commission: 14300 })
  const settle = (amount: number) => a.post('/api/admin/settlements').send({ vendorId: v.vendorId, direction: 'to_vendor', amount, reference: 'UTR123', paidOn: f.day(0) })
  await settle(1).expect(409)
  const due = 83600 + 80700
  await v.get('/api/vendor/commission').expect((r) => expect(r.body.summary.owedToVendor).toBe(due))
  expect((await Promise.all([settle(due), settle(due)])).map((r) => r.status).sort()).toEqual([201, 409])
  await v.get('/api/vendor/commission').expect((r) => { expect(r.body.summary.owedToVendor).toBe(0); expect(r.body.invoices.every((i: any) => i.settled && i.reference === 'UTR123')).toBe(true) })
})
test('invoice numbers have no gaps or repeats under load', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), svc = t.app.get(InvoicesService), rows = []
  for (let i = 0; i < 21; i++) rows.push(await f.row(await f.book(c, { date: f.day(1 + i), slot: 0 })))
  const issue = (b: any, fail = false) => t.db.transaction(async (tx) => { const x = await svc.issue(tx, { ...b, vendorId: v.vendorId }); if (fail) throw new Error('rolled back'); return x })
  await Promise.allSettled(rows.map((b, i) => issue(b, i === 7)))
  const nums = (await t.db.select().from(s.invoices)).map((i) => Number(i.number.split('/')[2])).sort((x, y) => x - y)
  expect(nums).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
})
