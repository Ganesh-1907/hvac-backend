import { eq } from 'drizzle-orm'
import * as s from '../src/db/schema.js'
import { VERIFY_CHECKLIST } from '../src/vendors/vendors.service.js'
import { flow } from './flow.js'
import { startApp, type T } from './helpers.js'

let t: T
beforeEach(async () => { t = await startApp() })
afterEach(() => t.stop())
const PDF = Buffer.from('%PDF-1.4 test')
const checks = Object.fromEntries(Object.keys(VERIFY_CHECKLIST).map((k) => [k, true]))
const form = async () => ({ name: 'Blue Peak', contactName: 'Ravi', gstin: '36AABCW1234F1Z5', aadhaarLast4: '1234', email: 'ops@bluepeak.in', mobile: '9876500000', address: 'Plot 1, Madhapur', cityId: 'hyderabad', localityId: (await flow(t)).loc.id, radiusKm: 25, sectorIds: ['offices'], serviceIds: ['ahu'] })
const docs = async (v: any) => { for (const kind of ['gst', 'aadhaar']) await v.post('/api/vendor/documents').field('kind', kind).attach('file', PDF, 'doc.pdf').expect(201) }
const applicant = () => t.vendor('new@v.in', { status: 'draft', sectors: [], services: [], technicians: 0, localityId: null, lat: null, lng: null, cityId: null })

test('apply, reject with reason, resubmit, approve', async () => {
  const v = await applicant(), a = await t.admin(), f = await form(), url = `/api/admin/vendors/${v.vendorId}`
  await v.put('/api/vendor/application').send(f).expect(400)
  await docs(v)
  await v.put('/api/vendor/application').send(f).expect(200).expect((r) => expect(r.body.status).toBe('pending'))
  await v.put('/api/vendor/application').send(f).expect(409)
  await a.post(`${url}/reject`).send({}).expect(400)
  await a.post(`${url}/reject`).send({ reason: 'GST photo is blurred' }).expect(200)
  await v.get('/api/vendor/profile').expect((r) => expect(r.body).toMatchObject({ status: 'rejected', rejectionReason: 'GST photo is blurred' }))
  await v.put('/api/vendor/application').send(f).expect(200)
  await a.post(`${url}/approve`).expect(400)
  await a.patch(`${url}/checklist`).send({ ...checks, capability: false }).expect(200)
  await a.post(`${url}/approve`).expect(400)
  await a.patch(`${url}/checklist`).send(checks).expect(200)
  await a.post(`${url}/approve`).expect(200).expect((r) => expect(r.body.employees).toMatchObject([{ name: 'Ravi', phone: '9876500000' }]))
})
test('request for information reopens the form', async () => {
  const v = await applicant(), a = await t.admin(), f = await form()
  await docs(v); await v.put('/api/vendor/application').send(f).expect(200)
  await a.post(`/api/admin/vendors/${v.vendorId}/request-info`).send({ message: 'Send address proof' }).expect(200)
  await v.put('/api/vendor/application').send(f).expect(200).expect((r) => expect(r.body.infoRequest).toBeNull())
})
test('unapproved and suspended vendors get no orders and cannot act', async () => {
  const f = await flow(t), c = await t.customer()
  for (const status of ['draft', 'pending', 'rejected', 'suspended'] as const) await t.vendor(`${status}@v.in`, { status })
  const n = await f.paid(c)
  expect((await f.row(n)).status).toBe('awaiting_vendor')
  const sus = await t.signIn('suspended@v.in')
  await sus.patch('/api/vendor/profile').send({ radiusKm: 99 }).expect(403)
  await sus.post('/api/vendor/employees').send({ name: 'Someone', phone: '9876500001' }).expect(403)
})
test('vendors cannot touch each other, and only admins see documents', async () => {
  const v1 = await t.vendor('a@v.in'), v2 = await t.vendor('b@v.in'), a = await t.admin()
  await v2.patch(`/api/vendor/employees/${v1.team[0].id}`).send({ name: 'Hacked', phone: '9876500001' }).expect(404)
  await v2.post(`/api/vendor/employees/${v1.team[0].id}/active`).send({ active: false }).expect(404)
  const d = await applicant(); await docs(d)
  const [doc] = await t.db.select().from(s.vendorDocuments)
  await v2.get(`/api/admin/vendor-documents/${doc.id}/url`).expect(403)
  const { url } = (await a.get(`/api/admin/vendor-documents/${doc.id}/url`).expect(200)).body
  await t.agent().get(url).expect(200).expect('Content-Type', 'application/pdf')
  await t.agent().get(url.slice(0, -3) + 'abc').expect(404)
  t.clock.advance(5 * 60_000 + 1000)
  await t.agent().get(url).expect(404)
  expect(await t.db.select().from(s.activityLog).where(eq(s.activityLog.action, 'document viewed'))).toHaveLength(1)
})
test('disguised files and full Aadhaar numbers are refused', async () => {
  const v = await applicant()
  await v.post('/api/vendor/documents').field('kind', 'gst').attach('file', Buffer.from('MZ evil program'), { filename: 'gst.pdf', contentType: 'application/pdf' }).expect(400)
  await v.post('/api/vendor/documents').field('kind', 'gst').attach('file', Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), 'big.pdf').expect(413)
  await docs(v)
  const r = await v.put('/api/vendor/application').send({ ...(await form()), aadhaarLast4: '234512346789' }).expect(400)
  expect(JSON.stringify(r.body)).not.toContain('2345')
  await v.put('/api/vendor/application').send({ ...(await form()), aadhaar: '234512346789' }).expect(200)
  expect(JSON.stringify([await t.db.select().from(s.vendors), await t.db.select().from(s.activityLog)])).not.toContain('234512346789')
})
