import { Inject, Injectable } from '@nestjs/common'
import { aliasedTable, and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lte, ne, or, type SQL } from 'drizzle-orm'
import { notFound } from '../common/errors.js'
import { Storage } from '../common/storage.js'
import { DB, type Db } from '../db/db.js'
import * as s from '../db/schema.js'
import { amountDue } from '../payments/ledger.js'
import { MatchingService } from './matching.service.js'
import { ACTIVE_JOB, type Booking } from './state-machine.js'

const employee = aliasedTable(s.employees, 'employee')
const PAGE = 50

/** What each role is allowed to see. Nothing leaves the API without passing through here. */
@Injectable()
export class ViewsService {
  constructor(@Inject(DB) private db: Db, @Inject(MatchingService) private matching: MatchingService, @Inject(Storage) private storage: Storage) {}

  private base(where: SQL | undefined, limit = PAGE, offset = 0) {
    return this.db.select({ b: s.bookings, city: s.cities.name, sector: s.sectors.short, vendor: { id: s.vendors.id, name: s.vendors.name, mobile: s.vendors.mobile, rating: s.vendors.rating }, tech: { id: employee.id, name: employee.name, phone: employee.phone }, invoice: { number: s.invoices.number, commission: s.invoices.commission, commissionPct: s.invoices.commissionPct, payout: s.invoices.payout, settlementId: s.invoices.settlementId }, rating: s.feedback.rating })
      .from(s.bookings).innerJoin(s.cities, eq(s.cities.id, s.bookings.cityId)).innerJoin(s.sectors, eq(s.sectors.id, s.bookings.sectorId)).leftJoin(s.vendors, eq(s.vendors.id, s.bookings.vendorId))
      .leftJoin(employee, eq(employee.id, s.bookings.employeeId)).leftJoin(s.invoices, eq(s.invoices.bookingId, s.bookings.id)).leftJoin(s.feedback, eq(s.feedback.bookingId, s.bookings.id))
      .where(where).orderBy(desc(s.bookings.createdAt)).limit(limit).offset(offset)
  }
  private common(r: Awaited<ReturnType<ViewsService['base']>>[number]) {
    const { b } = r
    return { number: b.number, title: b.title, status: b.status, sector: r.sector, sectorId: b.sectorId, city: r.city, locality: b.locality, date: b.date, slot: b.slot, companyName: b.companyName, base: b.base, gst: b.gst, gstPct: b.gstPct, total: b.total, paymentFlow: b.paymentFlow, createdAt: b.createdAt, completedAt: b.completedAt, technician: r.tech ? { id: r.tech.id, name: r.tech.name } : null, invoiceNumber: r.invoice?.number ?? null, rating: r.rating }
  }
  private async extras(b: Booking) {
    const [adj, repairs, photos, due] = await Promise.all([
      this.db.select().from(s.priceAdjustments).where(eq(s.priceAdjustments.bookingId, b.id)).orderBy(desc(s.priceAdjustments.createdAt)).limit(1),
      this.db.select().from(s.repairQuotes).where(eq(s.repairQuotes.bookingId, b.id)).orderBy(desc(s.repairQuotes.createdAt)),
      this.db.select().from(s.jobPhotos).where(eq(s.jobPhotos.bookingId, b.id)).orderBy(asc(s.jobPhotos.createdAt)), amountDue(this.db, b),
    ])
    const clean = <X extends { bookingId: string }>({ bookingId: _, ...x }: X) => x
    return { items: b.items, lines: b.lines, address: b.address, notes: b.notes, completion: b.completion, cancel: b.cancel, reschedules: b.reschedules, startedAt: b.startedAt, amountDue: due, adjustment: adj[0] ? clean(adj[0]) : null, repairs: repairs.map(clean), photos: photos.map((p) => ({ id: p.id, url: this.storage.link(p.storageKey, p.mime) })) }
  }

  // ---------- customer ----------
  async customerList(customerId: string) { return (await this.base(eq(s.bookings.customerId, customerId), 200)).map((r) => ({ ...this.common(r), vendorName: ['offered'].includes(r.b.status) ? null : r.vendor?.name ?? null, paymentStatus: r.b.paymentStatus })) }
  async customerDetail(customerId: string, number: string) {
    const [r] = await this.base(and(eq(s.bookings.number, number), eq(s.bookings.customerId, customerId)))
    if (!r) throw notFound('Booking')
    const { b } = r, known = !!r.vendor && !['offered', 'awaiting_vendor'].includes(b.status)
    const log = await this.db.select({ at: s.activityLog.at, action: s.activityLog.action, to: s.activityLog.to }).from(s.activityLog).where(and(eq(s.activityLog.bookingId, b.id), or(isNotNull(s.activityLog.to), inArray(s.activityLog.action, ['rescheduled', 'payment received', 'refund started', 'technician changed'])))).orderBy(asc(s.activityLog.at))
    const refunds = await this.db.select({ amount: s.refunds.amount, reason: s.refunds.reason, status: s.refunds.status, createdAt: s.refunds.createdAt }).from(s.refunds).where(eq(s.refunds.bookingId, b.id)).orderBy(asc(s.refunds.createdAt))
    return { ...this.common(r), ...(await this.extras(b)), paymentStatus: b.paymentStatus, unpaidUntil: b.unpaidUntil, contactName: b.contactName, contactPhone: b.contactPhone, gstin: b.gstin, vendor: known ? { name: r.vendor!.name, rating: r.vendor!.rating, mobile: r.vendor!.mobile } : null, technician: known && r.tech ? r.tech : null, timeline: log, refunds }
  }

  // ---------- vendor ----------
  private vendorCommon(r: Awaited<ReturnType<ViewsService['base']>>[number]) {
    const { b } = r, accepted = b.status !== 'offered'
    // Contact details are shared only once the vendor has taken the order.
    return { ...this.common(r), companyName: accepted ? b.companyName : null, acceptBy: b.acceptBy, assignBy: b.assignBy, commissionPct: r.invoice?.commissionPct ?? b.commissionPct, commission: r.invoice?.commission ?? null, contact: accepted ? { name: b.contactName, phone: b.contactPhone, address: b.address } : null }
  }
  async vendorOrders(vendorId: string, tab: 'new' | 'active' | 'history' | 'missed') {
    if (tab === 'missed') return this.db.select({ number: s.bookings.number, title: s.bookings.title, date: s.bookings.date, slot: s.bookings.slot, status: s.bookingOffers.status, reason: s.bookingOffers.reason, offeredAt: s.bookingOffers.offeredAt }).from(s.bookingOffers).innerJoin(s.bookings, eq(s.bookings.id, s.bookingOffers.bookingId))
      .where(and(eq(s.bookingOffers.vendorId, vendorId), inArray(s.bookingOffers.status, ['rejected', 'expired', 'withdrawn']))).orderBy(desc(s.bookingOffers.offeredAt)).limit(200)
    const st = { new: ['offered', 'accepted'], active: ACTIVE_JOB, history: ['completed', 'invoiced', 'cancelled'] }[tab] as Booking['status'][]
    return (await this.base(and(eq(s.bookings.vendorId, vendorId), inArray(s.bookings.status, st)), 200)).map((r) => this.vendorCommon(r))
  }
  async vendorDetail(vendorId: string, number: string) {
    const [r] = await this.base(and(eq(s.bookings.number, number), eq(s.bookings.vendorId, vendorId)))
    if (!r) throw notFound('Order')
    const x = await this.extras(r.b)
    const [o] = r.b.offerId ? await this.db.select({ km: s.bookingOffers.distanceKm }).from(s.bookingOffers).where(eq(s.bookingOffers.id, r.b.offerId)) : []
    return { ...this.vendorCommon(r), ...x, address: r.b.status === 'offered' ? null : x.address, distanceKm: o?.km ?? null }
  }
  async calendar(vendorId: string, from: string, to: string) {
    const rows = await this.base(and(eq(s.bookings.vendorId, vendorId), gte(s.bookings.date, from), lte(s.bookings.date, to), inArray(s.bookings.status, ['accepted', ...ACTIVE_JOB, 'completed', 'invoiced'])), 1000)
    return rows.map((r) => ({ number: r.b.number, title: r.b.title, date: r.b.date, slot: r.b.slot, status: r.b.status, locality: r.b.locality, technician: r.tech?.name ?? null }))
  }

  // ---------- admin ----------
  async adminList(f: { status?: Booking['status']; cityId?: string; q?: string; attention?: boolean; page: number }) {
    const like = f.q ? `%${f.q.replace(/[%_\\]/g, '\\$&')}%` : ''
    const where = and(f.status ? eq(s.bookings.status, f.status) : undefined, f.cityId ? eq(s.bookings.cityId, f.cityId) : undefined, f.attention ? or(isNotNull(s.bookings.needsAttention), eq(s.bookings.status, 'awaiting_vendor')) : undefined, like ? or(ilike(s.bookings.number, like), ilike(s.bookings.companyName, like)) : undefined)
    const [{ n }] = await this.db.select({ n: count() }).from(s.bookings).where(where)
    const rows = await this.base(where, PAGE, (f.page - 1) * PAGE)
    return { total: n, pageSize: PAGE, items: rows.map((r) => ({ ...this.common(r), vendorName: r.vendor?.name ?? null, paymentStatus: r.b.paymentStatus, needsAttention: r.b.needsAttention })) }
  }
  async adminDetail(number: string) {
    const [r] = await this.base(eq(s.bookings.number, number))
    if (!r) throw notFound('Booking')
    const id = r.b.id
    const [log, pays, refunds, offers] = await Promise.all([
      this.db.select({ at: s.activityLog.at, actor: s.activityLog.actor, action: s.activityLog.action, from: s.activityLog.from, to: s.activityLog.to, note: s.activityLog.note }).from(s.activityLog).where(eq(s.activityLog.bookingId, id)).orderBy(asc(s.activityLog.at)),
      this.db.select({ id: s.payments.id, amount: s.payments.amount, status: s.payments.status, provider: s.payments.provider, method: s.payments.method, gatewayPaymentId: s.payments.gatewayPaymentId, createdAt: s.payments.createdAt }).from(s.payments).where(and(eq(s.payments.bookingId, id), ne(s.payments.status, 'created'))),
      this.db.select().from(s.refunds).where(eq(s.refunds.bookingId, id)),
      this.db.select({ vendor: s.vendors.name, status: s.bookingOffers.status, reason: s.bookingOffers.reason, distanceKm: s.bookingOffers.distanceKm, offeredAt: s.bookingOffers.offeredAt }).from(s.bookingOffers).innerJoin(s.vendors, eq(s.vendors.id, s.bookingOffers.vendorId)).where(eq(s.bookingOffers.bookingId, id)).orderBy(asc(s.bookingOffers.offeredAt)),
    ])
    return { ...this.common(r), ...(await this.extras(r.b)), paymentStatus: r.b.paymentStatus, contactName: r.b.contactName, contactPhone: r.b.contactPhone, gstin: r.b.gstin, vendor: r.vendor, technician: r.tech, acceptBy: r.b.acceptBy, assignBy: r.b.assignBy, needsAttention: r.b.needsAttention, commissionPct: r.invoice?.commissionPct ?? r.b.commissionPct, commission: r.invoice?.commission ?? null, activity: log, payments: pays, refunds, offers }
  }
  async candidates(number: string) {
    const [b] = await this.db.select().from(s.bookings).where(eq(s.bookings.number, number))
    if (!b) throw notFound('Booking')
    return this.matching.candidates(this.db, b)
  }
}
