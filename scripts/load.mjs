// 50 people using a TEST server at once. Usage: node scripts/load.mjs http://localhost:4100 <test password>
const [base = 'http://localhost:4000', password = 'test-pass-12345'] = process.argv.slice(2)
const USERS = 50, SECONDS = 30, origin = process.env.ORIGIN ?? 'http://localhost:3100'
const call = (path, cookie, body, method = body ? 'POST' : 'GET') => fetch(`${base}/api${path}`, { method, headers: { origin, cookie: cookie ?? '', ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
const login = async (who) => (await call('/auth/login', '', { email: `${who}@test.example`, password })).headers.getSetCookie()[0].split(';')[0]
const [customer, vendor, admin] = await Promise.all(['customer', 'vendor1', 'admin'].map(login))
const city = (await (await call('/cities')).json()).find((c) => c.name === 'Hyderabad'), localityId = city.localities[0].id
const items = [{ serviceId: 'ahu', qty: 2, equipment: 'Single-skin AHU', size: 'Small' }], job = { sectorId: 'offices', items }
const services = (await (await call('/sectors/offices/services')).json()).filter((x) => !x.isBundle)
let made = 0
// A new service, day and slot each time: the server refuses the same booking twice (409).
const nextBooking = () => {
  const i = made++, s = services[i % services.length], n = Math.floor(i / services.length)
  return { items: [{ serviceId: s.id, qty: 1, equipment: s.equipment[0], ...(s.sizes && { size: Object.keys(s.sizes)[0] }) }], slot: n % 3, date: new Date(Date.now() + (2 + (Math.floor(n / 3) % 12)) * 864e5).toISOString().slice(0, 10) }
}
const mix = [
  ['quote', () => call('/pricing/quote', '', job)], ['availability', () => call('/availability', '', { ...job, localityId })], ['my bookings', () => call('/bookings', customer)], ['alerts', () => call('/notifications', customer)],
  ['book', () => call('/bookings', customer, { sectorId: 'offices', ...nextBooking(), cityId: city.id, localityId, address: 'Load test site', companyName: 'Load Co', contactName: 'Load', contactPhone: '9876543210', gstin: '', notes: '' })],
  ['vendor orders', () => call('/vendor/orders?tab=new', vendor)], ['calendar', () => call('/vendor/calendar', vendor)], ['admin bookings', () => call('/admin/bookings', admin)], ['admin overview', () => call('/admin/analytics/overview', admin)], ['turnover', () => call('/admin/analytics/turnover', admin)],
]
const times = {}, bad = {}, end = Date.now() + SECONDS * 1000
await Promise.all(Array.from({ length: USERS }, async (_, u) => {
  for (let i = u; Date.now() < end; i++) {
    const [name, run] = mix[i % mix.length], t = performance.now(), r = await run()
    await r.arrayBuffer()
    ;(times[name] ??= []).push(performance.now() - t)
    if (!r.ok && !(name === 'book' && r.status === 409)) bad[`${name} ${r.status}`] = (bad[`${name} ${r.status}`] ?? 0) + 1
    await new Promise((ok) => setTimeout(ok, 300))
  }
}))
const p95 = (a) => Math.round([...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)])
for (const [k, v] of Object.entries(times)) console.log(k.padEnd(16), `${v.length} calls`.padEnd(12), `95% under ${p95(v)} ms`)
const all = p95(Object.values(times).flat())
console.log(`All: 95% under ${all} ms. Errors:`, bad)
process.exit(all < 500 && !Object.keys(bad).length ? 0 : 1)
