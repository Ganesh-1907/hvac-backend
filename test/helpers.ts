import type { NestExpressApplication } from '@nestjs/platform-express'
import { Test } from '@nestjs/testing'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { AppModule } from '../src/app.module.js'
import { hashPassword } from '../src/auth/auth.service.js'
import { Clock } from '../src/common/time.js'
import { DB, type Db, POOL } from '../src/db/db.js'
import * as s from '../src/db/schema.js'
import { seedReference } from '../src/db/seed-reference.js'
import { MAILER, Outbox } from '../src/notifications/outbox.js'
import { setupApp } from '../src/setup.js'

export const ORIGIN = 'http://localhost:3000'
export const PASSWORD = 'correct-horse-battery'
let pwHash: string

export class TestMailer {
  sent: { to: string; subject: string; text: string }[] = []
  broken = false
  async send(m: { to: string; subject: string; text: string }) { if (this.broken) throw new Error('smtp down'); this.sent.push(m) }
}

export async function startApp(override?: (b: ReturnType<typeof Test.createTestingModule>) => void) {
  const mailer = new TestMailer()
  const b = Test.createTestingModule({ imports: [AppModule] }).overrideProvider(MAILER).useValue(mailer)
  override?.(b)
  const app = setupApp((await b.compile()).createNestApplication<NestExpressApplication>({ rawBody: true }))
  await app.init()
  const db = app.get<Db>(DB), clock = app.get(Clock)
  await app.get(POOL).query(`do $$ declare r record; begin for r in select tablename from pg_tables where schemaname='public' loop execute 'truncate table ' || quote_ident(r.tablename) || ' cascade'; end loop; end $$; alter sequence booking_number_seq restart`)
  await seedReference(db)
  pwHash ??= await hashPassword(PASSWORD)
  const agent = () => {
    const a = request.agent(app.getHttpServer())
    a.set('Origin', ORIGIN)
    return a
  }
  const flushMail = async () => { while (await app.get(Outbox).sendNext()); return mailer.sent }
  const otpFor = async (email: string) => (await flushMail()).filter((m) => m.to === email).at(-1)!.text.match(/\d{6}/)![0]
  const signIn = async (email: string) => { const a = agent(); await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200); return a }
  const admin = async (email = 'admin@test.in') => {
    await db.insert(s.users).values({ email, passwordHash: pwHash, role: 'admin', emailVerifiedAt: new Date() }).onConflictDoNothing()
    return signIn(email)
  }
  const customer = async (email = 'cust@test.in', companyName = 'Acme Foods') => {
    const [u] = await db.insert(s.users).values({ email, passwordHash: pwHash, role: 'customer', emailVerifiedAt: new Date() }).returning()
    const [c] = await db.insert(s.customers).values({ userId: u.id, companyName, contactName: 'Asha', phone: '9876543210' }).returning()
    return Object.assign(await signIn(email), { customerId: c.id, userId: u.id })
  }
  type VendorOpts = Partial<typeof s.vendors.$inferInsert> & { sectors?: string[]; services?: string[]; technicians?: number }
  const vendor = async (email: string, { sectors = ['industrial', 'offices', 'retail', 'hotels', 'cold'], services = ['split', 'fcu', 'ahu', 'chiller', 'filter', 'amc'], technicians = 1, ...o }: VendorOpts = {}) => {
    const [u] = await db.insert(s.users).values({ email, passwordHash: pwHash, role: 'vendor', emailVerifiedAt: new Date() }).returning()
    const [loc] = await db.select().from(s.localities).where(eq(s.localities.name, 'Madhapur'))
    const [v] = await db.insert(s.vendors).values({ userId: u.id, name: email.split('@')[0], contactName: 'Ravi', email, mobile: '9876500000', gstin: '36AABCW1234F1Z5', aadhaarLast4: '1234', address: 'Plot 1, Madhapur', cityId: 'hyderabad', localityId: loc.id, lat: loc.lat, lng: loc.lng, status: 'approved', ...o }).returning()
    if (sectors.length) await db.insert(s.vendorSectors).values(sectors.map((sectorId) => ({ vendorId: v.id, sectorId })))
    if (services.length) await db.insert(s.vendorServices).values(services.map((serviceId) => ({ vendorId: v.id, serviceId })))
    const team = technicians ? await db.insert(s.employees).values(Array.from({ length: technicians }, (_, i) => ({ vendorId: v.id, name: `Tech ${i + 1}`, phone: '9876511111' }))).returning() : []
    return Object.assign(await signIn(email), { vendorId: v.id, team })
  }
  return { app, db, clock, mailer, agent, flushMail, otpFor, signIn, admin, customer, vendor, stop: () => app.close() }
}
export type T = Awaited<ReturnType<typeof startApp>>
