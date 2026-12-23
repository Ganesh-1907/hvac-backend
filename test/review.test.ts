import * as s from '../src/db/schema.js'
import { flow, type F, MIN } from './flow.js'
import { PASSWORD, startApp, type T } from './helpers.js'

/** Problems found in the final review. Each test failed before its fix. */
let t: T, f: F
beforeEach(async () => { t = await startApp(); f = await flow(t) })
afterEach(() => t.stop())
const hoursBefore = async (n: string, h: number) => { const b = await f.row(n); t.clock.advance(f.slotStart(b.date, b.slot).getTime() - h * 3600_000 - t.clock.now().getTime()) }
const preview = async (c: any, n: string) => (await c.get(`/api/bookings/${n}/cancel-preview`).expect(200)).body
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

test.each([['unpaid', false], ['paid', true]])('moving a booking late does not raise the refund (fee %s)', async (_n, payFee) => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v)
  await hoursBefore(n, 5)
  const before = await preview(c, n)
  expect(before.pct).toBe(50)
  await c.post(`/api/bookings/${n}/reschedule`).send({ date: f.day(9), slot: 1 }).expect(200)
  if (payFee) await f.pay(c, n)
  // The fee itself is not given back.
  expect(await preview(c, n)).toMatchObject({ pct: 50, amount: before.amount, paid: before.paid, received: before.paid + (payFee ? 59000 : 0), feeKept: payFee ? 59000 : 0 })
})
test('a late move to a slot with no vendor does not raise the refund either', async () => {
  const c = await t.customer(), c2 = await t.customer('c2@test.in'), v = await t.vendor('v@v.in')
  await f.assigned(c2, v, { date: f.day(9), slot: 0 })
  const n = await f.assigned(c, v)
  await hoursBefore(n, 5)
  await c.post(`/api/bookings/${n}/reschedule`).send({ date: (await f.row('HV-00001')).date, slot: 0 }).expect(200).expect((r) => expect(r.body.status).toBe('awaiting_vendor'))
  expect((await preview(c, n)).pct).toBe(50)
})
test('a vendor who never accepted learns nothing after a cancellation', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.paid(c)
  await c.post(`/api/bookings/${n}/cancel`).send({ reason: 'x' }).expect(200)
  for (const url of [`/api/vendor/orders/${n}`, '/api/vendor/orders?tab=history']) expect(JSON.stringify((await v.get(url).expect(200)).body)).not.toMatch(/9876543210|Cyber Park|Asha|Acme/)
  expect((await c.get(`/api/bookings/${n}`)).body.vendor).toBeNull()
})
test('a vendor can withdraw an unanswered repair, or one the customer will not pay for', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.started(c, v)
  await f.act(v, n, 'withdraw-quote').expect(409)
  await f.act(v, n, 'repair', { amount: 500000, description: 'Compressor' }).expect(200)
  await f.act(v, n, 'withdraw-quote').expect(200).expect((r) => expect(r.body.repairs[0].status).toBe('withdrawn'))
  await f.act(v, n, 'repair', { amount: 500000, description: 'Compressor' }).expect(200)
  await c.post(`/api/bookings/${n}/repair/respond`).send({ approve: true }).expect(200)
  await f.done(v, n).expect(409)
  await f.act(v, n, 'withdraw-quote').expect(200).expect((r) => expect(r.body).toMatchObject({ base: 840000, amountDue: 0 }))
  await f.done(v, n).expect(200)
  expect((await t.db.select().from(s.invoices))[0].base).toBe(840000)
})
test('a paid repair cannot be withdrawn', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.started(c, v)
  await f.act(v, n, 'repair', { amount: 50000, description: 'Belt' }).expect(200)
  await c.post(`/api/bookings/${n}/repair/respond`).send({ approve: true }).expect(200)
  await f.pay(c, n)
  await f.act(v, n, 'withdraw-quote').expect(409)
  expect((await f.row(n)).base).toBe(890000)
})
test.each([['unanswered', false], ['approved but unpaid', true]])('a vendor can withdraw a price change that is %s', async (_n, approve) => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.started(c, v)
  await f.act(v, n, 'adjustment', { newBase: 1000000, reason: 'More units' }).expect(200)
  if (approve) await c.post(`/api/bookings/${n}/adjustment/respond`).send({ approve: true }).expect(200)
  await f.act(v, n, 'withdraw-quote').expect(200).expect((r) => expect(r.body).toMatchObject({ status: 'in_progress', base: 840000, amountDue: 0 }))
  // The customer did not reject anything, so this gives no new right to cancel.
  expect((await preview(c, n)).allowed).toBe(false)
  await f.done(v, n).expect(200)
})
test('a booking is refused when its price is not the one shown', async () => {
  const c = await t.customer(), a = await t.admin()
  await c.post('/api/bookings').send(f.body({ expectedTotal: 991200 })).expect(201)
  await a.patch('/api/admin/settings').send({ gstPct: 28 }).expect(200)
  await c.post('/api/bookings').send(f.body({ slot: 2, expectedTotal: 991200 })).expect(409).expect((r) => expect(r.body.message).toMatch(/price/i))
})
test('the refund and fee charged are the ones shown', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.paid(c), seen = (await preview(c, n)).amount
  await f.act(v, n, 'accept').expect(200)
  await c.post(`/api/bookings/${n}/cancel`).send({ reason: 'x', expectedRefund: seen }).expect(409)
  expect((await f.row(n)).status).toBe('accepted')
  await f.act(v, n, 'assign', { employeeId: v.team[0].id }).expect(200)
  await hoursBefore(n, 5)
  await c.post(`/api/bookings/${n}/reschedule`).send({ date: f.day(5), slot: 1, expectedFee: 0 }).expect(409)
  await c.post(`/api/bookings/${n}/cancel`).send({ reason: 'x', expectedRefund: (await preview(c, n)).amount }).expect(200)
})
test('commission by service uses every service, in any order', async () => {
  const c = await t.customer(), a = await t.admin(), v = await t.vendor('v@v.in', { technicians: 2 })
  await a.patch('/api/admin/settings').send({ commissionMode: 'service', serviceRates: { split: 5, ahu: 20 } }).expect(200)
  const split = { serviceId: 'split', qty: 10, equipment: 'Split AC' }, ahu = f.body().items[0], pct: (number | null)[] = []
  for (const [i, items] of [[split, ahu], [ahu, split]].entries()) {
    const n = await f.paid(c, { items, slot: i }), b = await f.row(n)
    await f.act(v, n, 'accept').expect(200)
    const lines = b.lines.map((l) => l.amount), [x, y] = i ? [lines[1], lines[0]] : lines
    pct.push((await f.row(n)).commissionPct)
    expect(pct[i]).toBeCloseTo((x * 5 + y * 20) / (x + y), 1)
  }
  expect(pct[0]).toBe(pct[1])
})
test('settings changes leave existing bookings alone', async () => {
  const c = await t.customer(), a = await t.admin(), v = await t.vendor('v@v.in', { technicians: 2 })
  await a.patch('/api/admin/settings').send({ commissionOnRepairs: false }).expect(200)
  const n = await f.started(c, v), m = await f.assigned(c, v, { slot: 2 })
  await a.patch('/api/admin/settings').send({ commissionOnRepairs: true, afterAcceptRefundPct: 10, rescheduleFee: 90000 }).expect(200)
  expect((await preview(c, m)).pct).toBe(80)
  await hoursBefore(m, 5)
  await c.get(`/api/bookings/${m}/reschedule-preview`).expect((r) => expect(r.body.fee).toBe(50000))
  await f.act(v, n, 'repair', { amount: 100000, description: 'Belt' }).expect(200)
  await c.post(`/api/bookings/${n}/repair/respond`).send({ approve: true }).expect(200)
  await f.pay(c, n); await f.done(v, n).expect(200)
  expect((await t.db.select().from(s.invoices))[0].commission).toBe(100800)
})
test.each([['pending', false], ['approved', true]])('a price change left %s by a removed vendor does not block the next one', async (_n, approve) => {
  const c = await t.customer(), a = await t.admin(), v = await t.vendor('v@v.in', { rating: 5 }), v2 = await t.vendor('v2@v.in'), n = await f.started(c, v)
  await f.act(v, n, 'repair', { amount: 5000, description: 'Belt' }).expect(200)
  await f.act(v, n, 'adjustment', { newBase: 900000, reason: 'More units' }).expect(200)
  if (approve) { await c.post(`/api/bookings/${n}/adjustment/respond`).send({ approve: true }).expect(200); await f.pay(c, n) }
  await a.post(`/api/admin/vendors/${v.vendorId}/suspend`).expect(200)
  await a.post(`/api/admin/bookings/${n}/reassign`).send({ vendorId: v2.vendorId }).expect(200)
  await c.get(`/api/bookings/${n}`).expect((r) => { expect(r.body.adjustment).toBeNull(); expect(r.body.repairs[0].status).toBe('withdrawn') })
  await f.act(v2, n, 'accept').expect(200); await f.act(v2, n, 'assign', { employeeId: v2.team[0].id }).expect(200); await f.near(n); await f.act(v2, n, 'start').expect(200)
  await f.act(v2, n, 'adjustment', { newBase: 950000, reason: 'More units' }).expect(200)
})
test('photo links stay the same between refreshes and still expire', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.started(c, v)
  await v.post(`/api/vendor/orders/${n}/photos`).attach('file', jpg, 'a.jpg').expect(201)
  const url = async () => (await c.get(`/api/bookings/${n}`).expect(200)).body.photos[0].url as string
  t.clock.advance(5 * MIN - (t.clock.now().getTime() % (5 * MIN)))
  const first = await url()
  t.clock.advance(MIN)
  expect(await url()).toBe(first)
  await t.agent().get(first).expect(200).expect('Cache-Control', /max-age/)
  t.clock.advance(10 * MIN)
  await t.agent().get(first).expect(404)
})
test('someone else cannot slip their password into a signup', async () => {
  const form = { email: 'new@acme.in', password: PASSWORD, companyName: 'Acme', contactName: 'Asha', phone: '9876543210' }, a = t.agent()
  await a.post('/api/auth/register/customer').send(form).expect(201)
  const code = await t.otpFor(form.email)
  await t.agent().post('/api/auth/register/customer').send({ ...form, password: 'attacker-password' }).expect(201)
  const verify = () => a.post('/api/auth/verify-otp').send({ email: form.email, code, password: PASSWORD })
  await verify().expect(400)
  await t.agent().post('/api/auth/login').send({ email: form.email, password: 'attacker-password' }).expect(403)
  // Signing up again puts the owner's details back, and the same code still works.
  await a.post('/api/auth/register/customer').send(form).expect(201)
  await verify().expect(200)
  await t.signIn(form.email)
})
test('the price cannot be changed before the visit', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v)
  await f.act(v, n, 'adjustment', { newBase: 900000, reason: 'More units' }).expect(409)
  expect((await preview(c, n)).allowed).toBe(true)
  await f.near(n); await f.act(v, n, 'on-the-way').expect(200)
  await f.act(v, n, 'adjustment', { newBase: 900000, reason: 'More units' }).expect(200)
})
