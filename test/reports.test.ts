import { eq } from 'drizzle-orm'
import * as s from '../src/db/schema.js'
import { flow, type F } from './flow.js'
import { startApp, type T } from './helpers.js'

let t: T, f: F
beforeEach(async () => { t = await startApp(); f = await flow(t) })
afterEach(() => t.stop())

test('feedback: once, after completion, 1 to 5, and hiding recalculates', async () => {
  const a = await t.admin(), c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.started(c, v)
  const rate = (x: string, rating: number) => c.post(`/api/bookings/${x}/feedback`).send({ rating, tags: ['Punctual'], comment: 'Good' })
  await rate(n, 5).expect(409)
  await f.done(v, n)
  await rate(n, 6).expect(400); await rate(n, 0).expect(400)
  await rate(n, 5).expect(201); await rate(n, 1).expect(409)
  const m = await f.completed(c, v, { slot: 2 }); await rate(m, 2).expect(201)
  expect(await f.vRow(v.vendorId)).toMatchObject({ rating: 3.5, ratingCount: 2 })
  const low = (await a.get('/api/admin/feedback')).body.find((x: any) => x.rating === 2)
  await a.patch(`/api/admin/feedback/${low.id}`).send({ hidden: true }).expect(200)
  expect(await f.vRow(v.vendorId)).toMatchObject({ rating: 5, ratingCount: 1 })
  expect((await v.get('/api/vendor/feedback')).body).toHaveLength(1)
})
test('notifications reach the right person, survive an email outage, and stay private', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), other = await t.customer('o@test.in')
  t.mailer.broken = true
  const n = await f.paid(c); await t.flushMail()
  expect((await f.row(n)).status).toBe('offered')
  const mine = (await c.get('/api/notifications')).body
  expect(mine.items.map((x: any) => x.title)).toEqual(['Booking confirmed'])
  expect((await v.get('/api/notifications')).body.items.map((x: any) => x.title)).toEqual(['New order'])
  expect((await other.get('/api/notifications')).body.items).toEqual([])
  await other.post('/api/notifications/read').send({ ids: [mine.items[0].id] }).expect(200)
  expect((await c.get('/api/notifications')).body.unread).toBe(1)
  await c.post('/api/notifications/read').send({}).expect(200)
  expect((await c.get('/api/notifications')).body.unread).toBe(0)
  t.mailer.broken = false; t.clock.advance(3600_000)
  expect((await t.flushMail()).map((m) => m.subject).sort()).toEqual(['Booking confirmed', 'New order'])
})
test('reports match hand-counted totals', async () => {
  // 4 PM in the middle of next month: every slot tomorrow is under 24 hours away, and the day and month cannot roll over.
  const [y, m] = f.day(0).split('-').map(Number), next = new Date(Date.UTC(y, m, 10)).toISOString().slice(0, 10)
  f.setNow(new Date(`${next}T16:00:00+05:30`))
  const a = await t.admin(), c1 = await t.customer(), c2 = await t.customer('c2@test.in', '=HYPERLINK("x")')
  const v1 = await t.vendor('v1@v.in', { rating: 5, technicians: 5 })
  const [w] = await t.db.select().from(s.localities).where(eq(s.localities.name, 'Whitefield'))
  const v2 = await t.vendor('v2@v.in', { technicians: 5, cityId: 'bangalore', localityId: w.id, lat: w.lat, lng: w.lng })
  await t.vendor('v3@v.in', { active: false })
  const one = { items: [{ serviceId: 'split', qty: 1, equipment: 'Split AC' }], date: f.day(1) }, blr = { ...one, cityId: 'bangalore', localityId: w.id }
  // Each job is 950 + 171 GST = 1,121; commission 114.
  for (const slot of [0, 1, 2]) await f.completed(c1, v1, { ...one, slot })
  for (const slot of [0, 1]) await f.completed(c2, v2, { ...blr, slot })
  await f.paid(c2, { ...one, slot: 0 })
  const x = await f.paid(c1, { ...one, date: f.day(9) }); await c1.post(`/api/bookings/${x}/cancel`).send({ reason: 'x' }).expect(200)
  await f.book(c1, { ...one, date: f.day(10) })

  const o = (await a.get('/api/admin/analytics/overview?period=month').expect(200)).body
  expect(o.totals).toEqual({ bookings: 6, bookedValue: 6 * 112100, completed: 5, actual: 5 * 112100, revenue: 5 * 95000, commission: 5 * 11400 })
  const turn = (await a.get(`/api/admin/analytics/turnover?from=${f.day(-1)}&to=${f.day(0)}`)).body
  expect(turn).toMatchObject([{ bookings: 0, actual: 0 }, { bookings: 6, actual: 560500, commission: 57000 }])
  expect((await a.get('/api/admin/analytics/turnover?cityId=bangalore&period=week&from=2020-01-01&to=2020-01-14')).body.every((r: any) => r.bookings === 0)).toBe(true)
  expect((await a.get('/api/admin/analytics/overview?cityId=x').expect(200)).body.totals.bookings).toBe(0)
  expect((await a.get('/api/admin/analytics/vendor-network')).body.slice(0, 2)).toMatchObject([{ city: 'Hyderabad', listed: 2, active: 1 }, { city: 'Bangalore', listed: 1, active: 1 }])
  expect((await a.get('/api/admin/analytics/customers')).body).toMatchObject([{ bookings: 3 }, { bookings: 3 }])
  expect((await a.get('/api/admin/analytics/ranking?cityId=hyderabad')).body[0]).toMatchObject({ rank: 1, vendor: 'v1', jobs: 3 })
  expect((await a.get('/api/admin/commission')).body[0]).toMatchObject({ vendor: 'v1', jobs: 3, commission: 34200 })
  expect((await v2.get('/api/vendor/analytics?period=month')).body.series.at(-1)).toMatchObject({ completed: 2, actual: 224200 })
  await v2.get('/api/admin/analytics/overview').expect(403)
  const csv = (await a.get('/api/admin/analytics/customers?format=csv').expect('Content-Type', /csv/)).text
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  expect((await a.get('/api/admin/activity-log')).body.length).toBeGreaterThan(10)
})
test('a booking at 11:45 PM belongs to that Indian day', async () => {
  const a = await t.admin(), c = await t.customer(); await t.vendor('v@v.in')
  const d = f.day(1)
  t.clock.advance(new Date(`${d}T23:45:00+05:30`).getTime() - t.clock.now().getTime())
  await f.paid(c, { date: f.day(3) })
  t.clock.advance(20 * 60_000)
  const rows = (await a.get(`/api/admin/analytics/turnover?from=${d}&to=${f.day(0)}`)).body
  expect(rows).toMatchObject([{ period: d, bookings: 1 }, { period: f.day(0), bookings: 0 }])
})
