import { parseEnv } from '../src/common/env.js'
import { fyLabel, istDate, slotStart } from '../src/common/time.js'
import { POOL } from '../src/db/db.js'
import { startApp } from './helpers.js'

const good = { DATABASE_URL: 'x', APP_SECRET: 'x'.repeat(32) }
test('slots are always Indian time', () => {
  process.env.TZ = 'America/New_York'
  expect(slotStart('2027-01-10', 0).toISOString()).toBe('2027-01-10T02:30:00.000Z')
  expect(slotStart('2027-01-10', 2).toISOString()).toBe('2027-01-10T08:30:00.000Z')
  expect(istDate(new Date('2027-01-10T18:15:00Z'))).toBe('2027-01-10')
  expect(istDate(new Date('2027-01-10T18:31:00Z'))).toBe('2027-01-11')
})
test('financial year changes on 1 April IST', () => {
  expect(fyLabel(new Date('2027-03-31T18:29:59Z'))).toBe('26-27')
  expect(fyLabel(new Date('2027-03-31T18:30:00Z'))).toBe('27-28')
})
test('bad configuration is refused by name', () => {
  expect(() => parseEnv({ APP_SECRET: good.APP_SECRET })).toThrow(/DATABASE_URL/)
  expect(() => parseEnv({ ...good, APP_ENV: 'production', SMTP_URL: 'smtp://x' })).toThrow(/PAYMENT_GATEWAY/)
  expect(() => parseEnv({ ...good, APP_ENV: 'staging' })).toThrow(/SMTP_URL/)
  expect(() => parseEnv({ ...good, PAYMENT_GATEWAY: 'razorpay' })).toThrow(/RAZORPAY_KEY_ID/)
})
test('health reports the database', async () => {
  const t = await startApp()
  await t.agent().get('/api/health').expect(200, { status: 'ok', db: 'up' })
  const pool = t.app.get(POOL), q = pool.query
  pool.query = async () => { throw new Error('down') }
  await t.agent().get('/api/health').expect(503)
  pool.query = q
  await t.stop()
})
