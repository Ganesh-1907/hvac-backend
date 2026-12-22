import request from 'supertest'
import { ORIGIN, PASSWORD, startApp, type T } from './helpers.js'

let t: T
beforeEach(async () => { t = await startApp() })
afterEach(() => t.stop())
const form = { email: 'New@Acme.in', password: PASSWORD, companyName: 'Acme', contactName: 'Asha', phone: '9876543210' }
const MIN = 60_000

test('register, verify OTP, me, logout, then the old cookie is dead', async () => {
  const a = t.agent()
  await a.post('/api/auth/register/customer').send(form).expect(201)
  await a.post('/api/auth/login').send(form).expect(403).expect((r) => expect(r.body.code).toBe('otp_required'))
  const code = await t.otpFor('new@acme.in')
  const res = await a.post('/api/auth/verify-otp').send({ email: form.email, code, password: PASSWORD }).expect(200)
  const cookie = res.headers['set-cookie'][0]
  expect(cookie).toMatch(/HttpOnly/); expect(cookie).toMatch(/SameSite=Lax/)
  await a.get('/api/auth/me').expect(200).expect((r) => { expect(r.body).toMatchObject({ role: 'customer', name: 'Acme', email: 'new@acme.in' }); expect(JSON.stringify(r.body)).not.toMatch(/hash|session/i) })
  await a.post('/api/auth/logout').expect(200)
  await request(t.app.getHttpServer()).get('/api/auth/me').set('Cookie', cookie.split(';')[0]).expect(401)
  await a.post('/api/auth/login').send(form).expect(200)
})
test('OTP: wrong, reused, expired, sixth try and replaced codes are refused', async () => {
  const a = t.agent(), v = (code: string) => a.post('/api/auth/verify-otp').send({ email: form.email, code, password: PASSWORD })
  await a.post('/api/auth/register/customer').send(form)
  const first = await t.otpFor('new@acme.in'), wrong = first === '000000' ? '111111' : '000000'
  await a.post('/api/auth/resend-otp').send({ email: form.email }).expect(429)
  for (let i = 0; i < 5; i++) await v(wrong).expect(400)
  await v(first).expect(400)
  t.clock.advance(MIN + 1000)
  await a.post('/api/auth/resend-otp').send({ email: form.email }).expect(200)
  const second = await t.otpFor('new@acme.in')
  if (second !== first) await v(first).expect(400)
  t.clock.advance(10 * MIN)
  await v(second).expect(400)
  await a.post('/api/auth/resend-otp').send({ email: form.email }).expect(200)
  const third = await t.otpFor('new@acme.in')
  await v(third).expect(200)
  await v(third).expect(400)
})
test('only 5 codes an hour, even by registering again', async () => {
  const a = t.agent()
  for (let i = 0; i < 7; i++) { await a.post('/api/auth/register/customer').send(form).expect(201); t.clock.advance(MIN + 1000) }
  expect((await t.flushMail()).length).toBe(5)
})
test('registering cannot create an admin or take over a verified account', async () => {
  const a = t.agent()
  await a.post('/api/auth/register/customer').send({ ...form, role: 'admin' })
  await a.post('/api/auth/verify-otp').send({ email: form.email, code: await t.otpFor('new@acme.in'), password: PASSWORD }).expect(200)
  await a.get('/api/auth/me').expect((r) => expect(r.body.role).toBe('customer'))
  await a.post('/api/auth/register/admin').send(form).expect(404)
  await a.post('/api/auth/register/vendor').send(form).expect(409)
})
test('roles', async () => {
  const c = await t.customer()
  await c.get('/api/admin/settings').expect(403)
  await t.agent().get('/api/admin/settings').expect(401)
  await (await t.admin()).get('/api/admin/settings').expect(200)
})
test('password reset ends other sessions and works once', async () => {
  const c = await t.customer(), a = t.agent()
  const known = await a.post('/api/auth/forgot-password').send({ email: 'cust@test.in' }), unknown = await a.post('/api/auth/forgot-password').send({ email: 'nobody@test.in' })
  expect([known.status, known.body]).toEqual([unknown.status, unknown.body])
  const code = await t.otpFor('cust@test.in'), body = { email: 'cust@test.in', code, password: 'a-brand-new-password' }
  await a.post('/api/auth/reset-password').send(body).expect(200)
  await a.post('/api/auth/reset-password').send(body).expect(400)
  await c.get('/api/auth/me').expect(401)
  await a.post('/api/auth/login').send(body).expect(200)
})
test('sixth failed login is blocked, then allowed after 15 minutes', async () => {
  await t.customer()
  const a = t.agent(), go = (password: string) => a.post('/api/auth/login').send({ email: 'cust@test.in', password })
  for (let i = 0; i < 5; i++) await go('wrong-password').expect(401)
  await go(PASSWORD).expect(429)
  t.clock.advance(15 * MIN + 1000)
  await go(PASSWORD).expect(200)
})
test('writes from another website are refused', async () => {
  const c = await t.customer()
  await c.post('/api/auth/logout').set('Origin', 'https://evil.example').expect(403)
  const cookie = (await t.agent().post('/api/auth/login').send({ email: 'cust@test.in', password: PASSWORD })).headers['set-cookie'][0].split(';')[0]
  await request(t.app.getHttpServer()).post('/api/auth/logout').set('Cookie', cookie).expect(403)
  await request(t.app.getHttpServer()).post('/api/auth/logout').set('Cookie', cookie).set('Origin', ORIGIN).expect(200)
})
test('app tokens refresh, and a reused refresh token ends the session', async () => {
  await t.customer()
  const srv = request(t.app.getHttpServer())
  const a = (await srv.post('/api/auth/login').set('X-Client', 'app').send({ email: 'cust@test.in', password: PASSWORD }).expect(200)).body
  const me = (tok: string) => srv.get('/api/auth/me').set('Authorization', `Bearer ${tok}`)
  await me(a.accessToken).expect(200)
  t.clock.advance(16 * MIN)
  await me(a.accessToken).expect(401)
  const b = (await srv.post('/api/auth/token/refresh').send({ refreshToken: a.refreshToken }).expect(200)).body
  await me(b.accessToken).expect(200)
  await srv.post('/api/auth/token/refresh').send({ refreshToken: a.refreshToken }).expect(401)
  await me(b.accessToken).expect(401)
})
test('tour state is kept on the account', async () => {
  const c = await t.customer()
  await c.patch('/api/auth/me/tours').send({ tour: 'customer', state: 'skipped' }).expect(200)
  await (await t.signIn('cust@test.in')).get('/api/auth/me').expect((r) => expect(r.body.tours).toEqual({ customer: 'skipped' }))
})
