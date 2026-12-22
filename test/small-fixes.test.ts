import { flow, type F } from './flow.js'
import { PASSWORD, startApp, type T } from './helpers.js'
import { hashPassword } from '../src/auth/auth.service.js'

let t: T, f: F
beforeEach(async () => { t = await startApp(); f = await flow(t) })
afterEach(() => t.stop())

test('wrong logins sent at the same instant cannot pass the limit', async () => {
  await hashPassword('warm up')
  await t.customer()
  const go = (password: string) => t.agent().post('/api/auth/login').send({ email: 'cust@test.in', password })
  const r = await Promise.all(Array.from({ length: 40 }, () => go('wrong-password')))
  expect(r.filter((x) => x.status === 401).length).toBeLessThanOrEqual(5)
  expect(new Set(r.map((x) => x.status)).size).toBeLessThanOrEqual(2)
})
test('correct logins never count towards the limit', async () => {
  await t.customer()
  for (let i = 0; i < 8; i++) await t.agent().post('/api/auth/login').send({ email: 'cust@test.in', password: PASSWORD }).expect(200)
})
test('new vendors start with the suggested radius', async () => {
  const a = await t.admin(), v = t.agent(), form = { email: 'new@v.in', password: PASSWORD, companyName: 'Blue Peak', contactName: 'Ravi', phone: '9876543210' }
  await a.patch('/api/admin/settings').send({ defaultRadiusKm: 50 }).expect(200)
  await v.post('/api/auth/register/vendor').send(form).expect(201)
  await v.post('/api/auth/verify-otp').send({ email: form.email, password: PASSWORD, code: await t.otpFor(form.email) }).expect(200)
  await v.get('/api/vendor/profile').expect(200).expect((r) => expect(r.body.radiusKm).toBe(50))
})
test('a suspended vendor cannot switch technicians or add photos', async () => {
  const c = await t.customer(), a = await t.admin(), v = await t.vendor('v@v.in', { technicians: 2 }), n = await f.started(c, v)
  await a.post(`/api/admin/vendors/${v.vendorId}/suspend`).expect(200)
  await v.post(`/api/vendor/employees/${v.team[1].id}/active`).send({ active: false }).expect(403)
  await v.post(`/api/vendor/orders/${n}/photos`).attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), 'a.jpg').expect(403)
})
test('a visit cannot start more than 24 hours early', async () => {
  const c = await t.customer(), v = await t.vendor('v@v.in'), n = await f.assigned(c, v), b = await f.row(n)
  const left = (h: number, extra = 0) => t.clock.advance(f.slotStart(b.date, b.slot).getTime() - h * 3600_000 + extra - t.clock.now().getTime())
  left(24, -5000)
  for (const step of ['on-the-way', 'start']) await f.act(v, n, step).expect(409).expect((r) => expect(r.body.message).toMatch(/24 hours/))
  // The customer keeps the right to move or cancel until then.
  await c.get(`/api/bookings/${n}/reschedule-preview`).expect((r) => expect(r.body.allowed).toBe(true))
  left(24)
  await f.act(v, n, 'on-the-way').expect(200)
  await f.act(v, n, 'start').expect(200)
})
