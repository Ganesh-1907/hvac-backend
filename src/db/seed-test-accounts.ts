import { hash } from '@node-rs/argon2'
import { eq } from 'drizzle-orm'
import { env } from '../common/env.js'
import { makeDb, makePool } from './db.js'
import * as s from './schema.js'

/** Logins for trying the product on a test server. Refused in production. */
if (env().APP_ENV === 'production') { console.error('Test accounts are not allowed in production.'); process.exit(1) }
const password = process.env.TEST_ACCOUNTS_PASSWORD ?? ''
if (password.length < 10) { console.error('Set TEST_ACCOUNTS_PASSWORD (at least 10 characters).'); process.exit(1) }
const pool = makePool(), db = makeDb(pool)
await db.transaction(async (tx) => {
  const passwordHash = await hash(password)
  const user = async (email: string, role: 'customer' | 'vendor' | 'admin') => {
    const [old] = await tx.select().from(s.users).where(eq(s.users.email, email))
    if (old) { await tx.update(s.users).set({ passwordHash }).where(eq(s.users.id, old.id)); return null }
    return (await tx.insert(s.users).values({ email, role, passwordHash, emailVerifiedAt: new Date() }).returning())[0].id
  }
  await user('admin@test.example', 'admin')
  const c = await user('customer@test.example', 'customer')
  if (c) await tx.insert(s.customers).values({ userId: c, companyName: 'Test Company', contactName: 'Test Customer', phone: '9000000001' })
  for (const [i, place] of ['Madhapur', 'Gachibowli'].entries()) {
    const u = await user(`vendor${i + 1}@test.example`, 'vendor')
    const [l] = await tx.select().from(s.localities).where(eq(s.localities.name, place))
    if (!u || !l) continue
    const [v] = await tx.insert(s.vendors).values({ userId: u, name: `Test Vendor ${i + 1}`, contactName: `Vendor ${i + 1}`, email: `vendor${i + 1}@test.example`, mobile: `900000001${i}`, gstin: '36AAAAA0000A1Z5', aadhaarLast4: '0000', address: `${place}, Hyderabad`, cityId: l.cityId, localityId: l.id, lat: l.lat, lng: l.lng, radiusKm: 50, status: 'approved', active: true }).returning()
    await tx.insert(s.vendorSectors).values((await tx.select().from(s.sectors)).filter((x) => x.enabled).map((x) => ({ vendorId: v.id, sectorId: x.id })))
    await tx.insert(s.vendorServices).values((await tx.select().from(s.services)).map((x) => ({ vendorId: v.id, serviceId: x.id })))
    await tx.insert(s.employees).values([1, 2].map((n) => ({ vendorId: v.id, name: `Technician ${n}`, phone: `900000002${n}`, skill: 'HVAC' })))
  }
})
console.log('Ready: admin@test.example, customer@test.example, vendor1@test.example, vendor2@test.example')
await pool.end()
