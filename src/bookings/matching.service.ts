import { Inject, Injectable } from '@nestjs/common'
import { and, count, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm'
import { DB, type Db, type Q } from '../db/db.js'
import * as s from '../db/schema.js'
import type { BookingItem } from '../db/schema.js'
import { ACTIVE_JOB } from './state-machine.js'

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(x))
}
type Site = { sectorId: string; items: BookingItem[]; lat: number; lng: number }
type Rankable = { distance: number; rating: number; acceptanceRate: number; jobsCompleted: number }
export type Candidate = Rankable & { vendorId: string; name: string; radiusKm: number; free: number; reasons: string[]; eligible: boolean }
export const rankCompare = (a: Rankable, b: Rankable) =>
  Math.round(a.distance) - Math.round(b.distance) || b.rating - a.rating || b.acceptanceRate - a.acceptanceRate || b.jobsCompleted - a.jobsCompleted
export const servicesNeeded = (items: BookingItem[]) => [...new Set(items.flatMap((i) => [i.serviceId, ...(i.bundle ?? []).filter((b) => b.count > 0).map((b) => b.serviceId)]))]

@Injectable()
export class MatchingService {
  constructor(@Inject(DB) private db: Db) {}

  private async vendorsFor(q: Q, site: Site) {
    // Written out in full: inside a one-table select Drizzle prints ${column} without its table name.
    const rows = await q.select({
      v: s.vendors,
      sectorIds: sql<string[]>`coalesce((select array_agg(x.sector_id) from vendor_sectors x where x.vendor_id = vendors.id), '{}')`,
      serviceIds: sql<string[]>`coalesce((select array_agg(x.service_id) from vendor_services x where x.vendor_id = vendors.id), '{}')`,
      team: sql<number>`(select count(*)::int from employees e where e.vendor_id = vendors.id and e.active)`,
    }).from(s.vendors).where(and(inArray(s.vendors.status, ['approved', 'suspended']), isNotNull(s.vendors.lat)))
    const needed = servicesNeeded(site.items)
    return rows.map(({ v, sectorIds, serviceIds, team }) => {
      const distance = distanceKm({ lat: v.lat!, lng: v.lng! }, site), reasons: string[] = []
      if (v.status !== 'approved') reasons.push('Suspended')
      if (!v.active) reasons.push('Not taking orders')
      if (!sectorIds.includes(site.sectorId) || !needed.every((x) => serviceIds.includes(x))) reasons.push('Sector or service not covered')
      if (distance > v.radiusKm) reasons.push(`Outside ${v.radiusKm} km radius`)
      return { v, distance, reasons, team }
    })
  }
  private async busy(q: Q, from: string, to: string, exceptBookingId?: string) {
    const rows = await q.select({ vendorId: s.employees.vendorId, date: s.bookings.date, slot: s.bookings.slot, n: count() }).from(s.bookings)
      .innerJoin(s.employees, and(eq(s.employees.id, s.bookings.employeeId), eq(s.employees.active, true)))
      .where(and(gte(s.bookings.date, from), lte(s.bookings.date, to), inArray(s.bookings.status, ACTIVE_JOB), exceptBookingId ? ne(s.bookings.id, exceptBookingId) : undefined))
      .groupBy(s.employees.vendorId, s.bookings.date, s.bookings.slot)
    return new Map(rows.map((r) => [`${r.vendorId}|${r.date}|${r.slot}`, r.n]))
  }

  /** Every vendor with the reasons it does or does not qualify, best first. */
  async candidates(q: Q, b: Site & { id: string; date: string; slot: number; reschedules: number }): Promise<Candidate[]> {
    const [list, busy, offers] = [await this.vendorsFor(q, b), await this.busy(q, b.date, b.date, b.id),
      await q.select({ vendorId: s.bookingOffers.vendorId }).from(s.bookingOffers).where(and(eq(s.bookingOffers.bookingId, b.id), eq(s.bookingOffers.round, b.reschedules)))]
    const offered = new Set(offers.map((o) => o.vendorId))
    return list.map(({ v, distance, reasons, team }) => {
      const free = team - (busy.get(`${v.id}|${b.date}|${b.slot}`) ?? 0), why = [...reasons]
      if (offered.has(v.id)) why.push('Already offered')
      if (free <= 0) why.push('No free technician in this slot')
      return { vendorId: v.id, name: v.name, radiusKm: v.radiusKm, distance, free, rating: v.rating, acceptanceRate: v.acceptanceRate, jobsCompleted: v.jobsCompleted, reasons: why, eligible: !why.length }
    }).sort((x, y) => Number(y.eligible) - Number(x.eligible) || rankCompare(x, y))
  }
  async availability(site: Site, dates: string[]) {
    const ok = (await this.vendorsFor(this.db, site)).filter((x) => !x.reasons.length)
    const busy = await this.busy(this.db, dates[0], dates.at(-1)!)
    return dates.map((date) => ({ date, slots: [0, 1, 2].map((slot) => ok.filter((x) => x.team - (busy.get(`${x.v.id}|${date}|${slot}`) ?? 0) > 0).length) }))
  }
}
