import { DEFAULT_SETTINGS } from '../src/catalog/reference-data.js'
import { commissionFor, commissionPct } from '../src/catalog/pricing.js'
import { seedReference } from '../src/db/seed-reference.js'
import { startApp, type T } from './helpers.js'

let t: T
beforeEach(async () => { t = await startApp() })
afterEach(() => t.stop())

test('every cell of the brief 5b grid', async () => {
  const cols = ['industrial', 'offices', 'retail', 'hotels', 'cold', 'hospitals', 'pharma', 'datacentres']
  const grid: Record<string, string> = {
    split: '11010010', fcu: '01110100', ahu: '11110110', chiller: '11110111', tower: '11100111', filter: '11111111', coil: '01001001',
    duct: '11100100', exhaust: '10100110', kitchen: '00010000', crac: '00000001', coldroom: '00111000', amc: '11111111',
  }
  for (const [i, sector] of cols.entries()) {
    const ids = (await t.agent().get(`/api/sectors/${sector}/services`).expect(200)).body.map((x: any) => x.id).sort()
    expect(ids).toEqual(Object.keys(grid).filter((k) => grid[k][i] === '1').sort())
  }
  const open = (await t.agent().get('/api/sectors')).body.filter((x: any) => x.enabled).map((x: any) => x.id)
  expect(open).toEqual(['industrial', 'offices', 'retail', 'hotels', 'cold'])
  expect((await t.agent().get('/api/cities')).body.map((c: any) => c.name)).toEqual(['Hyderabad', 'Bangalore', 'Chennai', 'Coimbatore', 'Mumbai'])
})
test('admin edits survive a second seed, and inactive services are hidden', async () => {
  const a = await t.admin()
  await a.patch('/api/admin/services/split').send({ price: 123400, active: false }).expect(200)
  await seedReference(t.db)
  expect((await a.get('/api/admin/services')).body.find((x: any) => x.id === 'split')).toMatchObject({ price: 123400, active: false })
  expect((await t.agent().get('/api/sectors/offices/services')).body.some((x: any) => x.id === 'split')).toBe(false)
})
test('settings are validated and logged, and commission stays private', async () => {
  const a = await t.admin()
  for (const bad of [{ commissionRate: 101 }, { rescheduleFee: -1 }, { paymentFlow: 'C' }, { unknown: 1 }]) await a.patch('/api/admin/settings').send(bad).expect(400)
  await a.patch('/api/admin/settings').send({ commissionRate: 15 }).expect(200)
  const log = await t.db.query.activityLog.findFirst()
  expect(log).toMatchObject({ action: 'setting changed', note: 'commissionRate', from: '12', to: '15', actor: 'Super Admin' })
  expect(JSON.stringify((await t.agent().get('/api/settings/public')).body)).not.toMatch(/commission|Rates"/i)
})
const quote = (sectorId: string, items: unknown) => t.agent().post('/api/pricing/quote').send({ sectorId, items })
test('prices', async () => {
  const r = await quote('retail', [{ serviceId: 'ahu', qty: 2, equipment: 'Single-skin AHU', size: 'Medium' }]).expect(200)
  expect(r.body).toMatchObject({ base: 1234800, gst: 222300, total: 1457100, lines: [{ rate: 617400 }] })
  const amc = (bundle: unknown) => quote('industrial', [{ serviceId: 'amc', bundle }])
  await amc([{ serviceId: 'fcu', count: 5 }, { serviceId: 'ahu', count: 3 }]).expect(400)
  await amc([{ serviceId: 'split', count: 5 }, { serviceId: 'ahu', count: 3 }]).expect(200).expect((x) => expect(x.body.base).toBe(576000))
  await amc([{ serviceId: 'amc', count: 1 }]).expect(400)
  await amc([]).expect(400)
})
test('bad quantities and sizes are refused', async () => {
  for (const qty of [0, -1, 1.5, 100001]) await quote('offices', [{ serviceId: 'split', qty, equipment: 'Split AC' }]).expect(400)
  await quote('offices', [{ serviceId: 'ahu', qty: 1, equipment: 'Single-skin AHU' }]).expect(400)
  await quote('offices', [{ serviceId: 'ahu', qty: 1, equipment: 'Single-skin AHU', size: 'constructor' }]).expect(400)
  await quote('offices', []).expect(400)
})
test('commission modes', () => {
  const b = { lines: [{ kind: 'item' as const, serviceId: 'ahu', label: '', qty: 1, unit: '', rate: 100, amount: 100 }], vendorId: 'v1' }, S = DEFAULT_SETTINGS
  expect(commissionFor({ lines: [], base: 1000000 }, commissionPct(S, b), true)).toBe(120000)
  expect(commissionPct({ ...S, commissionMode: 'service', serviceRates: { ahu: 9 } }, b)).toBe(9)
  expect(commissionPct({ ...S, commissionMode: 'service' }, b)).toBe(12)
  expect(commissionPct({ ...S, commissionMode: 'vendor', vendorRates: { v1: 7 } }, b)).toBe(7)
  expect(commissionPct({ ...S, commissionMode: 'vendor' }, b)).toBe(12)
})
test('an admin adds a sector, and customers can use it', async () => {
  const a = await t.admin(), c = await t.customer()
  const input = { name: 'Schools & colleges', short: 'Schools', description: 'Classrooms and labs.' }
  await c.post('/api/admin/sectors').send(input).expect(403)
  const { body: made } = await a.post('/api/admin/sectors').send({ ...input, factor: 1.1 }).expect(201)
  expect(made).toMatchObject({ id: 'schools-colleges', icon: 'Building2', enabled: true, factor: 1.1, exclusion: null })
  expect((await a.post('/api/admin/sectors').send({ ...input, name: 'SCHOOLS & COLLEGES' }).expect(400)).body.fields.name).toMatch(/already exists/)
  // Different names that shorten to the same id both work.
  expect((await a.post('/api/admin/sectors').send({ ...input, name: 'Schools / colleges' }).expect(201)).body.id).toBe('schools-colleges-2')
  await a.post('/api/admin/sectors').send({ ...input, name: 'Bad', icon: 'Nope' }).expect(400)
  await a.post('/api/admin/sectors').send({ name: 'No description', short: 'None' }).expect(400)
  await a.patch(`/api/admin/sectors/${made.id}`).send({ name: 'Schools / Colleges' }).expect(400)
  await a.patch(`/api/admin/sectors/${made.id}`).send({ name: 'Schools', icon: 'Factory' }).expect(200)
  const service = (await a.post('/api/admin/services').send({ name: 'Room AC service', unit: 'per unit', price: 100000, active: true, equipment: ['Split AC'], sizes: null, qtyLabel: 'Number of units', sectorIds: [made.id] }).expect(201)).body
  expect((await c.get(`/api/sectors/${made.id}/services`).expect(200)).body.map((x: { id: string }) => x.id)).toEqual([service.id])
  const quote = await c.post('/api/pricing/quote').send({ sectorId: made.id, items: [{ serviceId: service.id, qty: 1, equipment: 'Split AC' }] }).expect(200)
  expect(JSON.stringify(quote.body)).toContain('110000')
})
