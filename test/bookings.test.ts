import { eq } from 'drizzle-orm'
import { ALLOWED, transition } from '../src/bookings/state-machine.js'
import { rankCompare } from '../src/bookings/matching.service.js'
import { WorkflowService } from '../src/bookings/workflow.service.js'
import * as s from '../src/db/schema.js'
import { flow, type F, MIN } from './flow.js'
import { startApp, type T } from './helpers.js'

let t: T, f: F
beforeEach(async () => { t = await startApp(); f = await flow(t) })
afterEach(() => t.stop())

test('each matching rule on its own excludes a vendor', async () => {
  const c = await t.customer()
  const v = await t.vendor('v@v.in')
  const available = async () => (await t.agent().post('/api/availability').send({ sectorId: 'offices', localityId: f.loc.id, items: f.body().items }).expect(200)).body[5].slots[1].vendors
  expect(await available()).toBe(1)
  const set = (o: object) => t.db.update(s.vendors).set(o).where(eq(s.vendors.id, v.vendorId))
  for (const [bad, good] of [[{ status: 'suspended' }, { status: 'approved' }], [{ active: false }, { active: true }], [{ lat: 17.9 }, { lat: f.loc.lat }]]) { await set(bad); expect(await available()).toBe(0); await set(good); expect(await available()).toBe(1) }
  await t.db.delete(s.vendorServices).where(eq(s.vendorServices.serviceId, 'ahu')); expect(await available()).toBe(0)
  await t.db.insert(s.vendorServices).values({ vendorId: v.vendorId, serviceId: 'ahu' }); expect(await available()).toBe(1)
  await t.db.delete(s.vendorSectors).where(eq(s.vendorSectors.sectorId, 'offices')); expect(await available()).toBe(0)
  await t.db.insert(s.vendorSectors).values({ vendorId: v.vendorId, sectorId: 'offices' })
  await f.assigned(c, v)
  expect(await available()).toBe(0)
})
test('ranking order: distance, rating, acceptance, jobs', () => {
  const b = { distance: 5, rating: 4, acceptanceRate: 90, jobsCompleted: 10 }
  expect(rankCompare({ ...b, distance: 3, rating: 1 }, b)).toBeLessThan(0)
  expect(rankCompare({ ...b, distance: 5.2, rating: 4.5, acceptanceRate: 1 }, b)).toBeLessThan(0)
  expect(rankCompare({ ...b, acceptanceRate: 95, jobsCompleted: 0 }, b)).toBeLessThan(0)
  expect(rankCompare({ ...b, jobsCompleted: 11 }, b)).toBeLessThan(0)
})
test('invalid bookings are refused and tampered prices ignored', async () => {
  const c = await t.customer(), post = (o: object) => c.post('/api/bookings').send(f.body(o))
  await post({ sectorId: 'hospitals' }).expect(400)
  await post({ date: f.day(-1) }).expect(400)
  await post({ date: '2027-02-30' }).expect(400)
  await post({ date: f.day(200) }).expect(400)
  await post({ total: 100, base: 100, lines: [], status: 'invoiced', paymentStatus: 'paid' }).expect(201).expect((r) => expect(r.body).toMatchObject({ number: 'HV-00001', base: 840000, total: 991200, status: 'unpaid', paymentStatus: 'pending' }))
  await post({}).expect(409)
  await post({ slot: 2 }).expect(201)
})
test('a double tap makes one booking', async () => {
  const c = await t.customer()
  const r = await Promise.all([1, 2, 3].map(() => c.post('/api/bookings').send(f.body())))
  expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409])
})
test('customers and vendors only see their own bookings', async () => {
  const c = await t.customer(), other = await t.customer('o@test.in'), v = await t.vendor('v@v.in'), v2 = await t.vendor('v2@v.in', { rating: -1 })
  const n = await f.paid(c)
  for (const p of ['', '/cancel-preview', '/reschedule-preview']) await other.get(`/api/bookings/${n}${p}`).expect(404)
  await other.post(`/api/bookings/${n}/cancel`).send({ reason: 'x' }).expect(404)
  await other.post(`/api/bookings/${n}/payments`).expect(404)
  await v2.get(`/api/vendor/orders/${n}`).expect(404)
  await f.act(v2, n, 'accept').expect(404)
  const before = (await v.get(`/api/vendor/orders/${n}`).expect(200)).body
  expect(JSON.stringify(before)).not.toMatch(/9876543210|Cyber Park/)
  await f.act(v, n, 'accept').expect(200).expect((r) => expect(r.body.contact.phone).toBe('9876543210'))
})
test('only allowed status changes work, and each writes one log row', async () => {
  const c = await t.customer(), n = await f.book(c), b = await f.row(n), all = Object.keys(ALLOWED) as (keyof typeof ALLOWED)[]
  for (const from of all) for (const to of all) if (!ALLOWED[from].includes(to))
    await expect(t.db.transaction((tx) => transition(tx, new Date(), { label: 'x' }, { ...b, status: from }, to, 'x'))).rejects.toThrow(/moved on/)
  await t.vendor('v@v.in'); await f.pay(c, n)
  const log = await t.db.select().from(s.activityLog).where(eq(s.activityLog.bookingId, b.id))
  expect(log.map((l) => l.to).filter(Boolean)).toEqual(['unpaid', 'new', 'offered'])
})
test('reject and both timeouts move to the next vendor, with the right penalty', async () => {
  const c = await t.customer(), v1 = await t.vendor('v1@v.in', { rating: 5 }), v2 = await t.vendor('v2@v.in', { rating: 4 }), v3 = await t.vendor('v3@v.in', { rating: 3 })
  const n = await f.paid(c)
  expect((await f.row(n)).vendorId).toBe(v1.vendorId)
  await f.act(v1, n, 'reject', { reason: 'Busy' }).expect(200)
  expect(await f.row(n)).toMatchObject({ vendorId: v2.vendorId, status: 'offered' })
  t.clock.advance(4 * MIN); expect(await f.timers()).toBe(0)
  t.clock.advance(MIN + 1000); expect(await f.timers()).toBe(1)
  expect((await f.row(n)).vendorId).toBe(v3.vendorId)
  await f.act(v3, n, 'accept').expect(200)
  t.clock.advance(10 * MIN + 1000)
  await f.act(v3, n, 'assign', { employeeId: v3.team[0].id }).expect(409)
  expect(await f.timers()).toBe(1)
  expect((await f.row(n)).status).toBe('awaiting_vendor')
  expect([(await f.vRow(v1.vendorId)).acceptanceRate, (await f.vRow(v2.vendorId)).acceptanceRate, (await f.vRow(v3.vendorId)).acceptanceRate]).toEqual([99, 98, 98])
  const late = await t.vendor('late@v.in')
  await t.app.get(WorkflowService).retryUnmatched()
  expect((await f.row(n)).vendorId).toBe(late.vendorId)
})
test('assigned at 9:59 stays, and a setting change does not move a running deadline', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.paid(c)
  await f.act(v, n, 'accept').expect(200)
  await (await t.admin()).patch('/api/admin/settings').send({ assignmentWindowMin: 1 }).expect(200)
  t.clock.advance(9 * MIN + 59_000)
  await f.act(v, n, 'assign', { employeeId: v.team[0].id }).expect(200)
  t.clock.advance(20 * MIN); expect(await f.timers()).toBe(0)
  expect((await f.row(n)).status).toBe('assigned')
})
test('accept and expiry at the same moment: exactly one wins', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in', { rating: 5 }), w = t.app.get(WorkflowService), who = { label: 'v' }
  await t.vendor('next@v.in', { rating: 1, technicians: 60 })
  const won = new Set<string>()
  for (let i = 0; i < 50; i++) {
    const n = await f.paid(c, { date: f.day(1 + (i % 60)), slot: i % 3 }), b = await f.row(n)
    expect(b.vendorId).toBe(v.vendorId)
    // The exact instant at which both accepting and expiring are allowed.
    t.clock.advance(5 * MIN)
    const now = t.clock.now()
    await t.db.update(s.bookings).set({ acceptBy: now }).where(eq(s.bookings.id, b.id))
    const spy = vi.spyOn(t.clock, 'now').mockReturnValue(now)
    const [a] = await Promise.allSettled(i % 2 ? [w.accept(who, v.vendorId, n), w.runDeadlines()] : [new Promise((r) => setTimeout(r, i / 5)).then(() => w.accept(who, v.vendorId, n)), w.runDeadlines()])
    won.add(a.status)
    spy.mockRestore()
    const after = await f.row(n), offers = await t.db.select().from(s.bookingOffers).where(eq(s.bookingOffers.bookingId, b.id))
    expect(after.status).toBe(a.status === 'fulfilled' ? 'accepted' : 'offered')
    expect(offers.map((o) => o.status).sort()).toEqual(a.status === 'fulfilled' ? ['accepted'] : ['expired', 'offered'])
    await w.cancel(who, n, 'test', 'admin')
    await t.db.update(s.vendors).set({ acceptanceRate: 100 })
  }
  // Both outcomes must have been seen, or this proves nothing.
  expect(won.size).toBe(2)
}, 60000)
test('one technician cannot hold two jobs in a slot, even at once', async () => {
  const v = await t.vendor('v@v.in'), c = await t.customer(), c2 = await t.customer('c2@test.in')
  const n = [await f.paid(c), await f.paid(c2)]
  for (const x of n) await f.act(v, x, 'accept').expect(200)
  const r = await Promise.all(n.map((x) => f.act(v, x, 'assign', { employeeId: v.team[0].id })))
  expect(r.map((x) => x.status).sort()).toEqual([200, 409])
})
test('unpaid bookings expire; deactivating a technician reopens the job', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in', { technicians: 2 })
  const u = await f.book(c, { slot: 2 }), n = await f.assigned(c, v)
  t.clock.advance(15 * MIN + 1000); await f.timers()
  expect((await f.row(u)).status).toBe('expired')
  await v.post(`/api/vendor/employees/${v.team[0].id}/active`).send({ active: false }).expect(200).expect((r) => expect(r.body.reopenedJobs).toBe(1))
  expect(await f.row(n)).toMatchObject({ status: 'accepted', employeeId: null })
  await f.act(v, n, 'assign', { employeeId: v.team[0].id }).expect(400)
  await f.act(v, n, 'assign', { employeeId: v.team[1].id }).expect(200)
})
test('suspension moves upcoming jobs and flags the one in progress', async () => {
  const c = await t.customer(), a = await t.admin(), v = await t.vendor('v@v.in', { rating: 5 }), v2 = await t.vendor('v2@v.in', { technicians: 3 })
  const up = await f.assigned(c, v), busy = await f.started(c, v, { slot: 2 })
  await a.post(`/api/admin/vendors/${v.vendorId}/suspend`).expect(200, { moved: 1, flagged: 1 })
  expect(await f.row(up)).toMatchObject({ status: 'offered', vendorId: v2.vendorId })
  expect(await f.row(busy)).toMatchObject({ status: 'in_progress', vendorId: v.vendorId })
  await f.done(v, busy).expect(403)
  const list = (await a.get('/api/admin/bookings?attention=1').expect(200)).body.items
  expect(list.map((x: any) => x.number)).toEqual([busy])
  await a.post(`/api/admin/bookings/${busy}/reassign`).send({ vendorId: v2.vendorId }).expect(200).expect((r) => expect(r.body).toMatchObject({ status: 'offered', needsAttention: null }))
})
test('first visit price change and repairs', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v)
  const propose = (newBase: number) => f.act(v, n, 'adjustment', { newBase, reason: 'More units found' })
  await f.near(n); await f.act(v, n, 'on-the-way').expect(200)
  await propose(1000000).expect(200)
  await f.act(v, n, 'start').expect(409)
  await propose(1100000).expect(409)
  await c.post(`/api/bookings/${n}/adjustment/respond`).send({ approve: false }).expect(200).expect((r) => expect(r.body).toMatchObject({ status: 'in_progress', base: 840000 }))
  await c.get(`/api/bookings/${n}/cancel-preview`).expect((r) => expect(r.body).toMatchObject({ allowed: true, pct: 80 }))
  await propose(1000000).expect(200)
  await c.post(`/api/bookings/${n}/adjustment/respond`).send({ approve: true }).expect(200).expect((r) => expect(r.body).toMatchObject({ status: 'price_pending', base: 1000000, total: 1180000, amountDue: 188800 }))
  await f.done(v, n).expect(409)
  await f.pay(c, n)
  expect((await f.row(n)).status).toBe('in_progress')
  await propose(1200000).expect(409)
  await f.act(v, n, 'repair', { amount: 50000, description: 'New belt' }).expect(200)
  await f.done(v, n).expect(409)
  await c.post(`/api/bookings/${n}/repair/respond`).send({ approve: true }).expect(200).expect((r) => expect(r.body.amountDue).toBe(59000))
  await f.done(v, n).expect(409)
  await f.pay(c, n)
  await f.act(v, n, 'complete', { checklist: ['Area cleaned after work'] }).expect(400)
  const r = await Promise.all([f.done(v, n), f.done(v, n)])
  expect(r.map((x) => x.status)).toEqual([200, 200])
  expect(await t.db.select().from(s.invoices)).toHaveLength(1)
  expect((await f.vRow(v.vendorId)).jobsCompleted).toBe(1)
})
test('photos: images only, during the job only', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v), jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  const send = (b: Buffer) => v.post(`/api/vendor/orders/${n}/photos`).attach('file', b, 'a.jpg')
  await send(jpg).expect(409)
  await f.near(n); await f.act(v, n, 'start').expect(200)
  await send(Buffer.from('%PDF-1.4')).expect(400)
  await send(jpg).expect(201).expect((r) => expect(r.body.photos).toHaveLength(1))
})
test('booking drafts follow the account', async () => {
  const c = await t.customer()
  await c.put('/api/booking-drafts/current').send({ data: { step: 2 } }).expect(200)
  await (await t.signIn('cust@test.in')).get('/api/booking-drafts/current').expect(200, { data: { step: 2 } })
  await f.book(c)
  await c.get('/api/booking-drafts/current').expect(200, { data: null })
})
