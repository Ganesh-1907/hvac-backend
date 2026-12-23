import { Inject, Injectable } from '@nestjs/common'
import { and, asc, desc, eq, inArray, lte, ne, or, sql } from 'drizzle-orm'
import { type Actor, logActivity, SYSTEM } from '../common/activity.js'
import { CatalogService } from '../catalog/catalog.service.js'
import { commissionPct, priceItems, totals } from '../catalog/pricing.js'
import { AppError, bad, conflict, notFound } from '../common/errors.js'
import { rupees } from '../common/money.js'
import { dayName, Clock, SLOTS, slotStart } from '../common/time.js'
import { DB, type Db, isUniqueError, type Q, type Tx } from '../db/db.js'
import * as s from '../db/schema.js'
import type { BookingItem, PriceLine, Settings } from '../db/schema.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { InvoicesService } from '../payments/invoices.service.js'
import { amountDue, netPaid, queueRefund } from '../payments/ledger.js'
import { MatchingService } from './matching.service.js'
import { ACTIVE_JOB, type Booking, CLOSED, isCurrent, transition } from './state-machine.js'

export const CHECKLIST = ['Equipment isolated safely before work', 'Service performed as per scope', 'Area cleaned after work', 'Readings recorded and shared', 'Customer walkthrough done']
const MIN = 60_000, VISIT_OPENS_HOURS = 24
const at = (now: Date, minutes: number) => new Date(now.getTime() + minutes * MIN)
const when = (b: { date: string; slot: number }) => `${dayName(b.date)}, ${SLOTS[b.slot].label}`
export type NewBooking = { sectorId: string; items: BookingItem[]; cityId: string; localityId: string; address: string; date: string; slot: number; companyName: string; contactName: string; contactPhone: string; gstin: string; notes: string; expectedTotal?: number }

@Injectable()
export class WorkflowService {
  constructor(
    @Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(CatalogService) private catalog: CatalogService,
    @Inject(MatchingService) private matching: MatchingService, @Inject(NotificationsService) private notes: NotificationsService, @Inject(InvoicesService) private invoices: InvoicesService,
  ) {}

  // ---------- helpers ----------
  private async lock(tx: Tx, number: string, owner: { customerId?: string; vendorId?: string } = {}): Promise<Booking> {
    const [b] = await tx.select().from(s.bookings).where(eq(s.bookings.number, number)).for('update')
    if (!b || (owner.customerId && b.customerId !== owner.customerId) || (owner.vendorId && b.vendorId !== owner.vendorId)) throw notFound('Booking')
    return b
  }
  private async lockForVendor(tx: Tx, number: string, vendorId: string) {
    const b = await this.lock(tx, number, { vendorId })
    return { b, v: await this.approvedVendor(tx, vendorId) }
  }
  async approvedVendor(q: Q, vendorId: string) {
    const [v] = await q.select().from(s.vendors).where(eq(s.vendors.id, vendorId))
    if (v.status !== 'approved') throw new AppError(403, 'vendor_blocked', 'Your account cannot act on orders right now.')
    return v
  }
  private closeOffer(tx: Tx, b: Booking, status: 'accepted' | 'rejected' | 'expired' | 'withdrawn', reason = '') {
    return b.offerId ? tx.update(s.bookingOffers).set({ status, reason, closedAt: status === 'accepted' ? undefined : this.clock.now() }).where(eq(s.bookingOffers.id, b.offerId)) : undefined
  }
  private lowerAcceptance(tx: Tx, vendorId: string, points: number) {
    return tx.update(s.vendors).set({ acceptanceRate: sql`greatest(30, ${s.vendors.acceptanceRate} - ${points}::float8)` }).where(eq(s.vendors.id, vendorId))
  }
  private toCustomer(tx: Tx, b: Booking, title: string, body: string) { return this.notes.notify(tx, { customerId: b.customerId }, title, body, `/my-bookings/detail?id=${b.number}`) }
  private toVendor(tx: Tx, vendorId: string, title: string, body: string, href = '/vendor/orders') { return this.notes.notify(tx, { vendorId }, title, body, href) }
  private toAdmins(tx: Tx, b: Booking, title: string, body: string) { return this.notes.notify(tx, 'admins', title, body, `/admin/bookings?id=${b.number}`) }
  private async latestAdjustment(q: Q, b: Booking) {
    const [a] = await q.select().from(s.priceAdjustments).where(eq(s.priceAdjustments.bookingId, b.id)).orderBy(desc(s.priceAdjustments.createdAt)).limit(1)
    return a && isCurrent(a, b) ? a : undefined
  }

  // ---------- create and confirm ----------
  async create(actor: Actor, customerId: string, d: NewBooking): Promise<Booking> {
    const now = this.clock.now()
    const start = slotStart(d.date, d.slot)
    if (start <= now) throw bad('That slot has already started. Choose a later slot.', { slot: 'That slot has already started.' })
    if (start.getTime() > now.getTime() + 90 * 1440 * MIN) throw bad('Choose a date within the next 90 days.', { date: 'Choose a date within the next 90 days.' })
    return this.db.transaction(async (tx) => {
      // One at a time per customer, so a double tap cannot create two bookings.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${customerId}))`)
      const sector = await this.catalog.sector(d.sectorId, tx)
      if (!sector.enabled) throw bad('This sector is not open for bookings yet.')
      const [place] = await tx.select({ l: s.localities, c: s.cities }).from(s.localities).innerJoin(s.cities, eq(s.cities.id, s.localities.cityId)).where(and(eq(s.localities.id, d.localityId), eq(s.cities.id, d.cityId), eq(s.cities.active, true)))
      if (!place) throw bad('Choose a city and locality from the list.', { localityId: 'Choose a locality.' })
      const services = await this.catalog.services(tx), settings = await this.catalog.settings(tx)
      const price = priceItems(sector, services, d.items, settings.gstPct)
      if (d.expectedTotal !== undefined && d.expectedTotal !== price.total) throw conflict(`The price changed to ${rupees(price.total)} while you were booking. Check it and confirm again.`)
      const wanted = new Set(d.items.map((i) => i.serviceId))
      const same = await tx.select().from(s.bookings).where(and(eq(s.bookings.customerId, customerId), eq(s.bookings.date, d.date), eq(s.bookings.slot, d.slot)))
      const clash = same.find((b) => !CLOSED.includes(b.status) && b.items.some((i) => wanted.has(i.serviceId)))
      if (clash) throw conflict(`You already have ${clash.number} for this service in the same slot.`)
      const { rows: [{ n }] } = await tx.execute<{ n: string }>(sql`select nextval('booking_number_seq') as n`)
      const title = services.find((x) => x.id === d.items[0].serviceId)!.name + (d.items.length > 1 ? ` + ${d.items.length - 1} more` : '')
      const { localityId: _, expectedTotal: _shown, ...rest } = d
      const { freeRescheduleHours, rescheduleFee, freeCancelHours, lateCancelRefundPct, afterAcceptRefundPct } = settings
      const [b] = await tx.insert(s.bookings).values({
        ...rest, number: `HV-${n.padStart(5, '0')}`, customerId, title, locality: place.l.name, lat: place.l.lat, lng: place.l.lng, status: 'unpaid', paymentStatus: 'pending', paymentFlow: settings.paymentFlow,
        ...price, gstPct: settings.gstPct, terms: { freeRescheduleHours, rescheduleFee, freeCancelHours, lateCancelRefundPct, afterAcceptRefundPct }, unpaidUntil: at(now, settings.unpaidHoldMin), createdAt: now,
      }).returning()
      await logActivity(tx, now, actor, { action: 'booked', bookingId: b.id, to: 'unpaid' })
      await tx.delete(s.bookingDrafts).where(actor.userId ? eq(s.bookingDrafts.userId, actor.userId) : sql`false`)
      return settings.paymentFlow === 'B' ? this.confirm(tx, actor, b, 'pay_later') : b
    })
  }
  private async confirm(tx: Tx, actor: Actor, b: Booking, paymentStatus: 'paid' | 'pay_later') {
    const next = await transition(tx, this.clock.now(), actor, b, 'new', paymentStatus === 'paid' ? 'paid' : 'confirmed', '', { paymentStatus, unpaidUntil: null })
    await this.toCustomer(tx, next, 'Booking confirmed', `${b.number}: ${b.title} on ${when(b)}. We are finding your vendor now.`)
    await this.toAdmins(tx, next, 'New booking', `${b.number}: ${b.title}, ${b.locality}`)
    return this.offerNext(tx, SYSTEM, next, 'offered')
  }

  // ---------- matching ----------
  private async offerTo(tx: Tx, actor: Actor, b: Booking, vendorId: string, distanceKm: number, settings: Settings, action: string, note = '') {
    const now = this.clock.now(), acceptBy = at(now, settings.acceptWindowMin)
    const [o] = await tx.insert(s.bookingOffers).values({ bookingId: b.id, vendorId, round: b.reschedules, status: 'offered', distanceKm, offeredAt: now }).returning()
    const next = await transition(tx, now, actor, b, 'offered', action, note, { vendorId, offerId: o.id, employeeId: null, acceptBy, assignBy: null, acceptedAt: null, assignedAt: null, commissionPct: null, needsAttention: null })
    // Only when the customer already knew the old vendor. A move they asked for needs no news.
    if (b.vendorId && b.vendorId !== vendorId && b.acceptedAt && action !== 'rematched') await this.toCustomer(tx, next, 'Vendor changed', `Your vendor for ${b.number} is no longer available. We have asked another vendor and will tell you when they accept.`)
    await this.toVendor(tx, vendorId, 'New order', `${b.number}: ${b.title}, ${b.locality}, ${when(b)}. Respond within ${settings.acceptWindowMin} minutes.`)
    return next
  }
  private async offerNext(tx: Tx, actor: Actor, b: Booking, action: string, note = ''): Promise<Booking> {
    const late = slotStart(b.date, b.slot) <= this.clock.now()
    const best = late ? undefined : (await this.matching.candidates(tx, b)).find((c) => c.eligible)
    if (best) return this.offerTo(tx, actor, b, best.vendorId, best.distance, await this.catalog.settings(tx), action, note)
    const next = await transition(tx, this.clock.now(), actor, b, 'awaiting_vendor', 'awaiting vendor', late ? 'The visit time has passed' : 'No vendor available in range', { vendorId: null, offerId: null, employeeId: null, acceptBy: null, assignBy: null, commissionPct: null })
    await this.toAdmins(tx, next, 'Booking needs a vendor', late ? `The visit time has passed and no vendor took ${b.number} (${b.locality}, ${when(b)}). Call the customer.` : `No vendor is available for ${b.number} (${b.locality}, ${when(b)}).`)
    await this.toCustomer(tx, next, 'Still looking for a vendor', `${late ? `The visit time has passed and no vendor was found for ${b.number}. We are sorry.` : `No vendor is free for ${b.number} yet.`} You can reschedule or cancel${b.movedLate ? '' : ' for a full refund'}.`)
    return next
  }

  // ---------- vendor: accept, reject, assign ----------
  accept(actor: Actor, vendorId: string, number: string) {
    return this.db.transaction(async (tx) => {
      const { b, v } = await this.lockForVendor(tx, number, vendorId), now = this.clock.now()
      if (b.status !== 'offered') throw conflict('This order can no longer be accepted.')
      if (now > b.acceptBy!) throw conflict('The time to accept this order has passed.')
      const settings = await this.catalog.settings(tx)
      await this.closeOffer(tx, b, 'accepted')
      const next = await transition(tx, now, actor, b, 'accepted', 'accepted', v.name, { acceptedAt: now, acceptBy: null, assignBy: at(now, settings.assignmentWindowMin), commissionPct: commissionPct(settings, b), commissionOnRepairs: settings.commissionOnRepairs })
      await this.toCustomer(tx, next, 'Vendor accepted', `${v.name} accepted ${b.number}. A technician will be assigned shortly.`)
      return next
    })
  }
  reject(actor: Actor, vendorId: string, number: string, reason: string) {
    return this.db.transaction(async (tx) => {
      const { b } = await this.lockForVendor(tx, number, vendorId)
      if (!['offered', 'accepted'].includes(b.status)) throw conflict('This order can no longer be rejected.')
      await this.closeOffer(tx, b, 'rejected', reason)
      await this.lowerAcceptance(tx, vendorId, 1)
      await logActivity(tx, this.clock.now(), actor, { action: 'rejected', bookingId: b.id, vendorId, note: reason })
      return this.offerNext(tx, SYSTEM, b, 'reassigned')
    })
  }
  async assign(actor: Actor, vendorId: string, number: string, employeeId: string) {
    try {
      return await this.db.transaction(async (tx) => {
        const { b, v } = await this.lockForVendor(tx, number, vendorId), now = this.clock.now()
        const swap = ['assigned', 'on_the_way'].includes(b.status)
        if (b.status !== 'accepted' && !swap) throw conflict('A technician cannot be assigned right now.')
        if (b.status === 'accepted' && now > b.assignBy!) throw conflict('The time to assign a technician has passed.')
        const [e] = await tx.select().from(s.employees).where(and(eq(s.employees.id, employeeId), eq(s.employees.vendorId, vendorId))).for('share')
        if (!e?.active) throw bad('Choose an active technician.')
        let next: Booking
        if (swap) {
          [next] = await tx.update(s.bookings).set({ employeeId }).where(eq(s.bookings.id, b.id)).returning()
          await logActivity(tx, now, actor, { action: 'technician changed', bookingId: b.id, vendorId, note: e.name })
        } else next = await transition(tx, now, actor, b, 'assigned', 'assigned', e.name, { employeeId, assignedAt: now, assignBy: null })
        await this.toCustomer(tx, next, 'Technician assigned', `${e.name} from ${v.name} will handle ${b.number} on ${when(b)}.`)
        return next
      })
    } catch (e) {
      if (isUniqueError(e, 'one_job_per_technician_slot')) throw conflict('That technician already has a job in this slot. Choose someone else.')
      throw e
    }
  }
  /** Deactivating a technician sends their upcoming jobs back to be reassigned. */
  setEmployeeActive(actor: Actor, vendorId: string, employeeId: string, active: boolean) {
    return this.db.transaction(async (tx) => {
      await this.approvedVendor(tx, vendorId)
      // Lock jobs before the technician row, in the same order as assign().
      const jobs = active ? [] : await tx.select().from(s.bookings).where(and(eq(s.bookings.employeeId, employeeId), eq(s.bookings.vendorId, vendorId), inArray(s.bookings.status, ACTIVE_JOB))).orderBy(asc(s.bookings.id)).for('update')
      if (jobs.some((b) => ['in_progress', 'price_pending'].includes(b.status))) throw conflict('This technician is in the middle of a job. Deactivate them after it is finished.')
      const [e] = await tx.update(s.employees).set({ active }).where(and(eq(s.employees.id, employeeId), eq(s.employees.vendorId, vendorId))).returning()
      if (!e) throw notFound('Technician')
      const now = this.clock.now(), settings = await this.catalog.settings(tx)
      for (const b of jobs) {
        await transition(tx, now, actor, b, 'accepted', 'technician unassigned', `${e.name} was deactivated`, { employeeId: null, assignedAt: null, assignBy: at(now, settings.assignmentWindowMin) })
        await this.toVendor(tx, vendorId, 'Assign another technician', `${e.name} was deactivated. Assign someone else to ${b.number} within ${settings.assignmentWindowMin} minutes.`)
      }
      await logActivity(tx, now, actor, { action: active ? 'technician activated' : 'technician deactivated', vendorId, note: e.name })
      return { ...e, reopenedJobs: jobs.length }
    })
  }

  // ---------- vendor: job progress ----------
  progress(actor: Actor, vendorId: string, number: string, to: 'on_the_way' | 'in_progress') {
    return this.db.transaction(async (tx) => {
      const { b } = await this.lockForVendor(tx, number, vendorId), now = this.clock.now()
      if (b.status === to) return b
      if (!(to === 'on_the_way' ? ['assigned'] : ['assigned', 'on_the_way']).includes(b.status)) throw conflict('This step is not available right now.')
      // Starting ends the customer's right to move or cancel, so it must not happen days ahead.
      if (this.hoursLeft(b, now) > VISIT_OPENS_HOURS) throw conflict(`You can do this from ${VISIT_OPENS_HOURS} hours before the visit.`)
      if (to === 'in_progress') await this.requirePaid(tx, b, 'start')
      const next = await transition(tx, now, actor, b, to, to === 'on_the_way' ? 'on the way' : 'started', '', to === 'in_progress' ? { startedAt: now } : {})
      await this.toCustomer(tx, next, to === 'on_the_way' ? 'Technician on the way' : 'Work started', `${b.number}: ${b.title}`)
      return next
    })
  }
  private async requirePaid(tx: Tx, b: Booking, verb: string) {
    const due = await amountDue(tx, b)
    if (due > 0) throw conflict(`The customer must pay the balance of ${rupees(due)} before you can ${verb} this job.`)
  }
  proposeAdjustment(actor: Actor, vendorId: string, number: string, d: { newBase: number; reason: string; details: string }) {
    return this.db.transaction(async (tx) => {
      const { b, v } = await this.lockForVendor(tx, number, vendorId), now = this.clock.now()
      if (!['on_the_way', 'in_progress'].includes(b.status)) throw conflict('The price can only be changed during the visit.')
      const last = await this.latestAdjustment(tx, b)
      if (last && ['pending', 'approved'].includes(last.status)) throw conflict('A price change was already sent for this booking.')
      if (d.newBase === b.base) throw bad('Enter an amount different from the current price.')
      await tx.insert(s.priceAdjustments).values({ ...d, bookingId: b.id, originalBase: b.base, createdAt: now })
      const next = await transition(tx, now, actor, b, 'price_pending', 'price change proposed', `${rupees(b.base)} to ${rupees(d.newBase)}: ${d.reason}`)
      await this.toCustomer(tx, next, 'Price approval needed', `${v.name} proposed ${rupees(d.newBase)} + GST for ${b.number}, instead of ${rupees(b.base)}. Reason: ${d.reason}`)
      return next
    })
  }
  addRepair(actor: Actor, vendorId: string, number: string, d: { amount: number; description: string }) {
    return this.db.transaction(async (tx) => {
      const { b, v } = await this.lockForVendor(tx, number, vendorId), now = this.clock.now()
      if (b.status !== 'in_progress') throw conflict('Repair quotes can be added only while work is in progress.')
      const open = await tx.select().from(s.repairQuotes).where(and(eq(s.repairQuotes.bookingId, b.id), eq(s.repairQuotes.status, 'pending')))
      if (open.length) throw conflict('Wait for the customer to answer the last repair quote.')
      await tx.insert(s.repairQuotes).values({ ...d, bookingId: b.id, createdAt: now })
      await logActivity(tx, now, actor, { action: 'repair quoted', bookingId: b.id, vendorId, note: `${rupees(d.amount)}: ${d.description}` })
      await this.toCustomer(tx, b, 'Repair quote received', `${v.name} quoted ${rupees(d.amount)} + GST for ${d.description} (${b.number}).`)
      return b
    })
  }
  /** Takes back a quote the customer has not answered, or approved but will not pay for, so the job can finish. */
  withdrawQuote(actor: Actor, vendorId: string, number: string) {
    return this.db.transaction(async (tx) => {
      let { b } = await this.lockForVendor(tx, number, vendorId)
      const now = this.clock.now(), a = await this.latestAdjustment(tx, b)
      const [r] = await tx.select().from(s.repairQuotes).where(and(eq(s.repairQuotes.bookingId, b.id), inArray(s.repairQuotes.status, ['pending', 'approved']))).orderBy(desc(s.repairQuotes.createdAt)).limit(1)
      const none = () => conflict('There is no open quote to withdraw.')
      let what: string
      if (b.status === 'price_pending') {
        if (!a || !['pending', 'approved'].includes(a.status)) throw none()
        if (a.status === 'approved') b = await this.setLines(tx, b, { kind: 'adjustment', label: 'Price adjustment withdrawn', qty: 1, unit: 'adjustment', rate: a.originalBase - a.newBase, amount: a.originalBase - a.newBase })
        await tx.update(s.priceAdjustments).set({ status: 'withdrawn', respondedAt: now }).where(eq(s.priceAdjustments.id, a.id))
        what = `the new price of ${rupees(a.newBase)}`
      } else if (b.status === 'in_progress' && r && (r.status === 'pending' || b.paymentFlow === 'B' || (await amountDue(tx, b)) >= r.amount)) {
        if (r.status === 'approved') b = await this.setLines(tx, b, { kind: 'repair', label: `Repair withdrawn: ${r.description}`, qty: 1, unit: 'quote', rate: -r.amount, amount: -r.amount })
        await tx.update(s.repairQuotes).set({ status: 'withdrawn', respondedAt: now }).where(eq(s.repairQuotes.id, r.id))
        what = `the repair quote for ${r.description}`
      } else throw none()
      await logActivity(tx, now, actor, { action: 'quote withdrawn', bookingId: b.id, vendorId, note: what })
      await this.toCustomer(tx, b, 'Quote withdrawn', `The vendor took back ${what} (${b.number}). You do not need to do anything.`)
      return b.status === 'price_pending' && (await amountDue(tx, b)) <= 0 ? this.resume(tx, actor, b) : b
    })
  }
  complete(actor: Actor, vendorId: string, number: string, d: { checklist: string[]; notes: string }) {
    return this.db.transaction(async (tx) => {
      const { b, v } = await this.lockForVendor(tx, number, vendorId), now = this.clock.now()
      if (b.status === 'invoiced') return b
      if (b.status !== 'in_progress') throw conflict('Only a job in progress can be completed.')
      if (!CHECKLIST.every((c) => d.checklist.includes(c))) throw bad('Tick every checklist item before completing the job.')
      const open = await tx.select().from(s.repairQuotes).where(and(eq(s.repairQuotes.bookingId, b.id), eq(s.repairQuotes.status, 'pending')))
      if (open.length) throw conflict('Wait for the customer to answer the repair quote.')
      await this.requirePaid(tx, b, 'complete')
      if (b.paymentFlow === 'B') await tx.insert(s.payments).values({ bookingId: b.id, amount: b.total, status: 'paid', provider: 'vendor_collected', method: 'Paid to vendor', createdAt: now, paidAt: now })
      const done = await transition(tx, now, actor, b, 'completed', 'completed', '', { completedAt: now, completion: { checklist: CHECKLIST, notes: d.notes }, paymentStatus: 'paid', needsAttention: null })
      const inv = await this.invoices.issue(tx, done)
      const next = await transition(tx, now, SYSTEM, done, 'invoiced', 'invoiced', inv.number)
      await tx.update(s.vendors).set({ jobsCompleted: sql`${s.vendors.jobsCompleted} + 1` }).where(eq(s.vendors.id, vendorId))
      await this.toCustomer(tx, next, 'Job completed', `${b.number} is complete. Your GST invoice ${inv.number} is ready, and you can rate the service.`)
      await this.toAdmins(tx, next, 'Job completed', `${b.number} by ${v.name}, invoice ${inv.number}.`)
      return next
    })
  }

  // ---------- customer answers ----------
  private async setLines(tx: Tx, b: Booking, extra: PriceLine) {
    const { lines, base, gst, total } = totals([...b.lines, extra], b.gstPct)
    const [next] = await tx.update(s.bookings).set({ lines, base, gst, total }).where(eq(s.bookings.id, b.id)).returning()
    return next
  }
  respondAdjustment(actor: Actor, customerId: string, number: string, approve: boolean) {
    return this.db.transaction(async (tx) => {
      let b = await this.lock(tx, number, { customerId })
      const now = this.clock.now(), a = await this.latestAdjustment(tx, b)
      if (b.status !== 'price_pending' || a?.status !== 'pending') throw conflict('There is no price change waiting for your answer.')
      await tx.update(s.priceAdjustments).set({ status: approve ? 'approved' : 'rejected', respondedAt: now }).where(eq(s.priceAdjustments.id, a.id))
      if (approve) {
        const diff = a.newBase - a.originalBase
        b = await this.setLines(tx, b, { kind: 'adjustment', label: 'First-visit price adjustment', qty: 1, unit: 'adjustment', rate: diff, amount: diff })
      }
      await logActivity(tx, now, actor, { action: approve ? 'price change approved' : 'price change rejected', bookingId: b.id, vendorId: b.vendorId })
      const due = await amountDue(tx, b)
      if (due < 0) await this.refundExtra(tx, b, -due, 'Price reduced after the first visit')
      if (b.vendorId) await this.toVendor(tx, b.vendorId, approve ? 'New price approved' : 'New price rejected', approve ? (due > 0 ? `${b.number}: approved. Wait for the customer to pay the balance before starting.` : `${b.number}: go ahead with the new scope.`) : `${b.number}: continue with the original scope unless the customer cancels.`)
      return due > 0 ? b : this.resume(tx, actor, b)
    })
  }
  private resume(tx: Tx, actor: Actor, b: Booking) { const now = this.clock.now(); return transition(tx, now, actor, b, 'in_progress', 'started', '', { startedAt: b.startedAt ?? now }) }
  respondRepair(actor: Actor, customerId: string, number: string, approve: boolean) {
    return this.db.transaction(async (tx) => {
      let b = await this.lock(tx, number, { customerId })
      const now = this.clock.now()
      const [r] = await tx.select().from(s.repairQuotes).where(and(eq(s.repairQuotes.bookingId, b.id), eq(s.repairQuotes.status, 'pending')))
      if (!r || !['in_progress', 'price_pending'].includes(b.status)) throw conflict('There is no repair quote waiting for your answer.')
      await tx.update(s.repairQuotes).set({ status: approve ? 'approved' : 'declined', respondedAt: now }).where(eq(s.repairQuotes.id, r.id))
      if (approve) b = await this.setLines(tx, b, { kind: 'repair', label: `Repair: ${r.description}`, qty: 1, unit: 'quote', rate: r.amount, amount: r.amount })
      await logActivity(tx, now, actor, { action: approve ? 'repair approved' : 'repair declined', bookingId: b.id, vendorId: b.vendorId })
      if (b.vendorId) await this.toVendor(tx, b.vendorId, approve ? 'Repair approved' : 'Repair declined', `${b.number}: ${r.description}`)
      return b
    })
  }

  // ---------- money ----------
  private async refundExtra(tx: Tx, b: Booking, amount: number, reason: string, paymentId?: string) {
    const now = this.clock.now()
    await queueRefund(tx, now, b.id, amount, reason, paymentId)
    await logActivity(tx, now, SYSTEM, { action: 'refund started', bookingId: b.id, note: `${rupees(amount)}: ${reason}` })
    await this.toCustomer(tx, b, 'Refund started', `${rupees(amount)} for ${b.number} is on its way back to you. ${reason}.`)
  }
  /** Records a verified gateway payment. Safe to call any number of times. */
  capture(p: { orderId: string; paymentId: string; amount: number; method: string }) {
    return this.db.transaction(async (tx) => {
      const [ref] = await tx.select({ number: s.bookings.number }).from(s.payments).innerJoin(s.bookings, eq(s.bookings.id, s.payments.bookingId)).where(eq(s.payments.orderId, p.orderId))
      if (!ref) return 'unknown' as const
      const b = await this.lock(tx, ref.number), now = this.clock.now()
      const [pay] = await tx.select().from(s.payments).where(eq(s.payments.orderId, p.orderId))
      if (pay.status === 'paid') return 'ok' as const
      if (pay.amount !== p.amount) {
        await this.toAdmins(tx, b, 'Payment amount mismatch', `${b.number}: expected ${rupees(pay.amount)}, gateway reported ${rupees(p.amount)}. Payment ${p.paymentId} needs checking.`)
        return 'mismatch' as const
      }
      await tx.update(s.payments).set({ status: 'paid', gatewayPaymentId: p.paymentId, method: p.method, paidAt: now }).where(eq(s.payments.id, pay.id))
      await logActivity(tx, now, SYSTEM, { action: 'payment received', bookingId: b.id, vendorId: b.vendorId, note: rupees(p.amount) })
      if (['expired', 'cancelled'].includes(b.status)) {
        await this.refundExtra(tx, b, p.amount, 'Payment arrived after the booking was closed', pay.id)
        await tx.update(s.bookings).set({ paymentStatus: 'refund_pending' }).where(eq(s.bookings.id, b.id))
        await this.toAdmins(tx, b, 'Late payment refunded', `${rupees(p.amount)} arrived after ${b.number} was ${b.status}. A full refund has started.`)
        return 'ok' as const
      }
      const due = await amountDue(tx, b)
      if (due < 0) await this.refundExtra(tx, b, -due, 'Paid more than the amount due', pay.id)
      if (due <= 0 && b.status === 'unpaid') await this.confirm(tx, SYSTEM, b, 'paid')
      else if (due <= 0 && b.status === 'price_pending' && (await this.latestAdjustment(tx, b))?.status !== 'pending') await this.resume(tx, SYSTEM, b)
      if (b.vendorId && b.status !== 'unpaid') await this.toVendor(tx, b.vendorId, 'Balance paid', `${b.number}: the customer paid ${rupees(p.amount)}.`)
      return 'ok' as const
    })
  }

  /** A try that failed at the bank. Nothing changes for the booking, and the customer can pay again. */
  async paymentFailed(orderId: string, reason: string) {
    const [b] = await this.db.select({ id: s.bookings.id, vendorId: s.bookings.vendorId }).from(s.payments).innerJoin(s.bookings, eq(s.bookings.id, s.payments.bookingId)).where(eq(s.payments.orderId, orderId))
    if (b) await logActivity(this.db, this.clock.now(), SYSTEM, { action: 'payment failed', bookingId: b.id, vendorId: b.vendorId, note: reason })
  }

  // ---------- cancel and reschedule ----------
  private hoursLeft(b: Booking, now: Date) { return (slotStart(b.date, b.slot).getTime() - now.getTime()) / 3600_000 }
  private async refundQuote(q: Q, b: Booking, by: 'customer' | 'admin') {
    const st = b.terms, received = b.paymentFlow === 'B' ? 0 : await netPaid(q, b.id)
    // Moving a late booking to a far date must not turn it into an early one, and its fee is not given back.
    const early = !b.movedLate && this.hoursLeft(b, this.clock.now()) >= st.freeCancelHours
    const fees = totals(b.lines.filter((l) => l.kind === 'fee'), b.gstPct).total, keep = by === 'admin' ? 0 : Math.max(0, fees - Math.max(0, b.total - received))
    const paid = Math.max(0, received - keep)
    let pct: number, rule: string
    if (by === 'admin') [pct, rule] = [100, 'Cancelled by our team: full refund.']
    else if (['awaiting_vendor', 'new', 'unpaid'].includes(b.status)) [pct, rule] = b.status === 'awaiting_vendor' && !b.movedLate ? [100, 'No vendor is available: full refund.'] : early ? [100, 'Full refund.'] : [st.lateCancelRefundPct, '']
    else if (b.status === 'offered') [pct, rule] = [early ? 100 : st.lateCancelRefundPct, '']
    else [pct, rule] = [early ? st.afterAcceptRefundPct : Math.min(st.afterAcceptRefundPct, st.lateCancelRefundPct), '']
    const adj = await this.latestAdjustment(q, b)
    if (by === 'customer' && adj && (adj.status === 'rejected' || b.status === 'price_pending')) [pct, rule] = [Math.max(pct, st.afterAcceptRefundPct), `The vendor changed the price: at least ${st.afterAcceptRefundPct}% refund.`]
    if (!rule && b.movedLate) rule = `Rescheduled less than ${st.freeCancelHours} hours before the first slot: ${pct}% refund.`
    if (!rule) rule = pct === 100 ? `${st.freeCancelHours} hours or more before the slot: full refund.` : `${early ? 'A vendor has already accepted' : `Less than ${st.freeCancelHours} hours before the slot`}: ${pct}% refund.`
    if (!paid) rule = 'Nothing has been charged, so there is nothing to refund.'
    // Whole rupees, never more than was paid.
    return { pct, amount: Math.min(paid, Math.round((paid * pct) / 10000) * 100), paid, received, feeKept: received - paid, rule }
  }
  private async canCustomerCancel(q: Q, b: Booking) {
    return ['unpaid', 'new', 'offered', 'accepted', 'assigned', 'on_the_way', 'awaiting_vendor', 'price_pending'].includes(b.status) || (b.status === 'in_progress' && (await this.latestAdjustment(q, b))?.status === 'rejected')
  }
  async cancelPreview(customerId: string, number: string) {
    const [b] = await this.db.select().from(s.bookings).where(and(eq(s.bookings.number, number), eq(s.bookings.customerId, customerId)))
    if (!b) throw notFound('Booking')
    return { allowed: await this.canCustomerCancel(this.db, b), ...(await this.refundQuote(this.db, b, 'customer')) }
  }
  cancel(actor: Actor, number: string, reason: string, by: 'customer' | 'admin', customerId?: string, expectedRefund?: number) {
    return this.db.transaction(async (tx) => {
      const b = await this.lock(tx, number, { customerId }), now = this.clock.now()
      if (by === 'customer' ? !(await this.canCustomerCancel(tx, b)) : CLOSED.includes(b.status)) throw conflict('This booking can no longer be cancelled.')
      const r = await this.refundQuote(tx, b, by)
      if (expectedRefund !== undefined && expectedRefund !== r.amount) throw conflict(`Your refund is now ${rupees(r.amount)}. Check it and confirm again.`)
      if (b.status === 'offered' || b.status === 'accepted') await this.closeOffer(tx, b, 'withdrawn', 'Booking cancelled')
      const next = await transition(tx, now, actor, b, 'cancelled', 'cancelled', reason, { cancelledAt: now, cancel: { reason, by, refund: r.amount, refundPct: r.pct }, paymentStatus: r.amount ? 'refund_pending' : r.paid ? 'paid' : 'none', unpaidUntil: null, acceptBy: null, assignBy: null, needsAttention: null })
      if (r.amount) await this.refundExtra(tx, next, r.amount, r.rule.replace(/\.$/, ''))
      if (b.vendorId) await this.toVendor(tx, b.vendorId, 'Order cancelled', `${b.number} on ${when(b)} was cancelled: ${reason}`)
      if (by === 'admin') await this.toCustomer(tx, next, 'Booking cancelled', `Our team cancelled ${b.number}: ${reason}${r.amount ? ` You will get back ${rupees(r.amount)}.` : ''}`)
      else await this.toAdmins(tx, next, 'Customer cancelled', `${b.number}: ${reason}${r.amount ? ` Refund ${rupees(r.amount)}.` : ''}`)
      return next
    })
  }
  private static MOVABLE = ['new', 'offered', 'accepted', 'assigned', 'awaiting_vendor']
  private rescheduleQuote(b: Booking) {
    const st = b.terms, free = b.status === 'awaiting_vendor' || this.hoursLeft(b, this.clock.now()) >= st.freeRescheduleHours
    const fee = free ? 0 : st.rescheduleFee
    return { fee, feeWithGst: fee ? totals([{ kind: 'fee', label: '', qty: 1, unit: '', rate: fee, amount: fee }], b.gstPct).total : 0, freeHours: st.freeRescheduleHours }
  }
  async reschedulePreview(customerId: string, number: string) {
    const [b] = await this.db.select().from(s.bookings).where(and(eq(s.bookings.number, number), eq(s.bookings.customerId, customerId)))
    if (!b) throw notFound('Booking')
    return { allowed: WorkflowService.MOVABLE.includes(b.status), ...this.rescheduleQuote(b) }
  }
  async reschedule(actor: Actor, customerId: string, number: string, date: string, slot: number, expectedFee?: number) {
    const now = this.clock.now(), start = slotStart(date, slot)
    if (start <= now || start.getTime() > now.getTime() + 90 * 1440 * MIN) throw bad('Choose a future slot within the next 90 days.')
    try {
      return await this.db.transaction(async (tx) => {
        let b = await this.lock(tx, number, { customerId })
        if (!WorkflowService.MOVABLE.includes(b.status)) throw conflict('This booking can no longer be rescheduled.')
        if (b.date === date && b.slot === slot) throw bad('Choose a different slot.')
        const { fee, feeWithGst } = this.rescheduleQuote(b), before = when(b)
        if (expectedFee !== undefined && expectedFee !== feeWithGst) throw conflict(`The fee for this change is now ${rupees(feeWithGst)}. Check it and confirm again.`)
        const movedLate = b.movedLate || (b.status !== 'awaiting_vendor' && this.hoursLeft(b, now) < b.terms.freeCancelHours)
        if (fee) b = await this.setLines(tx, b, { kind: 'fee', label: 'Late reschedule fee', qty: 1, unit: 'fee', rate: fee, amount: fee })
        const busy = b.employeeId ? await tx.select({ id: s.bookings.id }).from(s.bookings).where(and(eq(s.bookings.employeeId, b.employeeId), eq(s.bookings.date, date), eq(s.bookings.slot, slot), ne(s.bookings.id, b.id), inArray(s.bookings.status, ACTIVE_JOB))) : []
        const keep = b.status === 'assigned' && !busy.length
        // A new round lets vendors who could not do the old slot be offered the new one.
        ;[b] = await tx.update(s.bookings).set({ date, slot, movedLate, reschedules: b.reschedules + 1, ...(keep ? {} : { employeeId: null }) }).where(eq(s.bookings.id, b.id)).returning()
        await logActivity(tx, now, actor, { action: 'rescheduled', bookingId: b.id, vendorId: b.vendorId, note: `${before} to ${when(b)}${fee ? `, fee ${rupees(fee)}` : ''}` })
        if (keep) { await this.toVendor(tx, b.vendorId!, 'Order rescheduled', `${b.number} moved to ${when(b)}.`, '/vendor/calendar'); return b }
        if (b.vendorId) {
          await this.closeOffer(tx, b, 'withdrawn', 'Customer rescheduled')
          await this.toVendor(tx, b.vendorId, 'Order rescheduled', `The customer moved ${b.number}, so it is being matched again.`)
        }
        return this.offerNext(tx, SYSTEM, b, 'rematched')
      })
    } catch (e) {
      if (isUniqueError(e, 'one_job_per_technician_slot')) throw conflict('That slot was just taken. Try again.')
      throw e
    }
  }

  // ---------- admin ----------
  reassign(actor: Actor, number: string, vendorId: string) {
    return this.db.transaction(async (tx) => {
      const b = await this.lock(tx, number)
      const stuck = ['in_progress', 'price_pending'].includes(b.status) && !!b.needsAttention
      if (!['new', 'offered', 'accepted', 'assigned', 'on_the_way', 'awaiting_vendor'].includes(b.status) && !stuck) throw conflict('This booking cannot be reassigned now.')
      const c = (await this.matching.candidates(tx, b)).find((x) => x.vendorId === vendorId)
      if (!c || c.reasons.includes('Suspended')) throw bad('Choose an approved vendor.')
      if (b.vendorId === vendorId && ['offered', 'accepted'].includes(b.status)) throw bad('This vendor already has the order.')
      if (b.vendorId) {
        await this.closeOffer(tx, b, 'withdrawn', 'Reassigned by the platform team')
        // Unanswered quotes belong to the vendor who is leaving.
        const gone = { status: 'withdrawn' as const, respondedAt: this.clock.now() }
        await tx.update(s.priceAdjustments).set(gone).where(and(eq(s.priceAdjustments.bookingId, b.id), eq(s.priceAdjustments.status, 'pending')))
        await tx.update(s.repairQuotes).set(gone).where(and(eq(s.repairQuotes.bookingId, b.id), eq(s.repairQuotes.status, 'pending')))
        if (b.vendorId !== vendorId) await this.toVendor(tx, b.vendorId, 'Order reassigned', `${b.number} was moved to another vendor by our team.`)
      }
      return this.offerTo(tx, actor, b, vendorId, c.distance, await this.catalog.settings(tx), 'reassigned', `Chosen by admin: ${c.name}`)
    })
  }
  async suspendVendor(actor: Actor, vendorId: string) {
    const [v] = await this.db.update(s.vendors).set({ status: 'suspended' }).where(and(eq(s.vendors.id, vendorId), eq(s.vendors.status, 'approved'))).returning()
    if (!v) throw conflict('Only an approved vendor can be suspended.')
    await logActivity(this.db, this.clock.now(), actor, { action: 'vendor suspended', vendorId, from: 'approved', to: 'suspended' })
    await this.db.transaction((tx) => this.toVendor(tx, vendorId, 'Account suspended', 'Your account is read-only. Upcoming jobs were moved to other vendors.', '/vendor'))
    const jobs = await this.db.select({ number: s.bookings.number }).from(s.bookings).where(and(eq(s.bookings.vendorId, vendorId), inArray(s.bookings.status, ['offered', 'accepted', ...ACTIVE_JOB])))
    let moved = 0, flagged = 0
    for (const j of jobs) await this.db.transaction(async (tx) => {
      const b = await this.lock(tx, j.number)
      if (b.vendorId !== vendorId) return
      if (['in_progress', 'price_pending'].includes(b.status)) {
        await tx.update(s.bookings).set({ needsAttention: `${v.name} was suspended while this job was in progress.` }).where(eq(s.bookings.id, b.id))
        await this.toAdmins(tx, b, 'Job needs a decision', `${v.name} was suspended while ${b.number} was in progress. Reassign or cancel it.`)
        flagged++
      } else if (['offered', 'accepted', 'assigned', 'on_the_way'].includes(b.status)) {
        await this.closeOffer(tx, b, 'withdrawn', 'Vendor suspended')
        await this.offerNext(tx, SYSTEM, b, 'reassigned', 'Vendor suspended')
        moved++
      }
    })
    return { moved, flagged }
  }

  // ---------- timers (called by the worker) ----------
  /** Handles every deadline that has passed. Safe with several servers running. */
  async runDeadlines(): Promise<number> {
    const now = this.clock.now()
    const due = or(and(eq(s.bookings.status, 'offered'), lte(s.bookings.acceptBy, now)), and(eq(s.bookings.status, 'accepted'), lte(s.bookings.assignBy, now)), and(eq(s.bookings.status, 'unpaid'), lte(s.bookings.unpaidUntil, now)))
    const ids = await this.db.select({ id: s.bookings.id }).from(s.bookings).where(due).limit(100)
    let n = 0
    for (const { id } of ids) await this.db.transaction(async (tx) => {
      // Checked again under the lock: someone may have acted in the meantime.
      const [b] = await tx.select().from(s.bookings).where(and(eq(s.bookings.id, id), due)).for('update', { skipLocked: true })
      if (!b) return
      n++
      if (b.status === 'unpaid') {
        const next = await transition(tx, now, SYSTEM, b, 'expired', 'expired', 'Not paid in time', { unpaidUntil: null })
        await this.toCustomer(tx, next, 'Unpaid booking released', `${b.number} was not paid in time, so the slot was released. You can book again.`)
        return
      }
      const stage = b.status === 'offered' ? 'Did not respond in time' : 'Did not assign a technician in time'
      await this.closeOffer(tx, b, 'expired', stage)
      await this.lowerAcceptance(tx, b.vendorId!, 2)
      await logActivity(tx, now, SYSTEM, { action: 'offer expired', bookingId: b.id, vendorId: b.vendorId, note: stage })
      await this.toVendor(tx, b.vendorId!, 'Order missed', `${b.number} moved to another vendor. ${stage}.`)
      await this.offerNext(tx, SYSTEM, b, 'reassigned', stage)
    })
    return n
  }
  /** A newly approved or newly free vendor can pick up bookings that had nobody. */
  async retryUnmatched() {
    const rows = await this.db.select({ id: s.bookings.id }).from(s.bookings).where(eq(s.bookings.status, 'awaiting_vendor')).limit(100)
    for (const { id } of rows) await this.db.transaction(async (tx) => {
      const [b] = await tx.select().from(s.bookings).where(and(eq(s.bookings.id, id), eq(s.bookings.status, 'awaiting_vendor'))).for('update', { skipLocked: true })
      if (!b || slotStart(b.date, b.slot) <= this.clock.now()) return
      if ((await this.matching.candidates(tx, b)).some((c) => c.eligible)) await this.offerNext(tx, SYSTEM, b, 'offered')
    })
  }
}
