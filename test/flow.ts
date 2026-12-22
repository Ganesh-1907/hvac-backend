import { eq } from 'drizzle-orm'
import { WorkflowService } from '../src/bookings/workflow.service.js'
import { CHECKLIST } from '../src/bookings/workflow.service.js'
import { addDays, istDate, slotStart } from '../src/common/time.js'
import * as s from '../src/db/schema.js'
import { FakeGateway, GATEWAY } from '../src/payments/gateway.js'
import { PaymentsService } from '../src/payments/payments.service.js'
import type { T } from './helpers.js'

type Agent = Awaited<ReturnType<T['customer']>>
export const MIN = 60_000
/** Test helpers that drive the real API. */
export async function flow(t: T) {
  const day = (n: number) => addDays(istDate(t.clock.now()), n)
  const [loc] = await t.db.select().from(s.localities).where(eq(s.localities.name, 'Madhapur'))
  const body = (o: object = {}) => ({ sectorId: 'offices', items: [{ serviceId: 'ahu', qty: 2, equipment: 'Single-skin AHU', size: 'Small' }], cityId: 'hyderabad', localityId: loc.id, address: 'Tower 1, Cyber Park', date: day(5), slot: 1, companyName: 'Acme', contactName: 'Asha', contactPhone: '9876543210', ...o })
  const setNow = (iso: Date) => t.clock.advance(iso.getTime() - t.clock.now().getTime())
  const book = async (c: Agent, o: object = {}) => { const r = await c.post('/api/bookings').send(body(o)); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.number as string }
  const pay = async (c: Agent, n: string) => {
    const o = (await c.post(`/api/bookings/${n}/payments`).expect(201)).body
    const paymentId = `pay_${Math.random().toString(36).slice(2)}`
    await c.post('/api/payments/verify').send({ orderId: o.orderId, paymentId, signature: FakeGateway.sign(o.orderId, paymentId) }).expect(200)
    return { ...o, paymentId }
  }
  const paid = async (c: Agent, o: object = {}) => { const n = await book(c, o); await pay(c, n); return n }
  const row = async (n: string) => (await t.db.select().from(s.bookings).where(eq(s.bookings.number, n)))[0]
  const vRow = async (id: string) => (await t.db.select().from(s.vendors).where(eq(s.vendors.id, id)))[0]
  type V = Awaited<ReturnType<T['vendor']>>
  const act = (v: V, n: string, a: string, b: object = {}) => v.post(`/api/vendor/orders/${n}/${a}`).send(b)
  const assigned = async (c: Agent, v: V, o: object = {}) => { const n = await paid(c, o); await act(v, n, 'accept').expect(200); await act(v, n, 'assign', { employeeId: v.team[0].id }).expect(200); return n }
  /** Moves the clock to 23 hours before the visit, unless it is already closer. */
  const near = async (n: string) => { const b = await row(n), at = slotStart(b.date, b.slot).getTime() - 23 * 3600_000; if (at > t.clock.now().getTime()) setNow(new Date(at)) }
  const started = async (c: Agent, v: V, o: object = {}) => { const n = await assigned(c, v, o); await near(n); await act(v, n, 'start').expect(200); return n }
  const done = (v: V, n: string) => act(v, n, 'complete', { checklist: CHECKLIST })
  const completed = async (c: Agent, v: V, o: object = {}) => { const n = await started(c, v, o); await done(v, n).expect(200); return n }
  const timers = () => t.app.get(WorkflowService).runDeadlines()
  const refunds = async () => { while (await t.app.get(PaymentsService).sendNextRefund()); }
  const gateway = t.app.get<FakeGateway>(GATEWAY)
  return { day, loc, body, setNow, book, pay, paid, row, near, vRow, act, assigned, started, done, completed, timers, refunds, gateway, slotStart }
}
export type F = Awaited<ReturnType<typeof flow>>
