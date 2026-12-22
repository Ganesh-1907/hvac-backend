import { Controller, Get, Inject, Injectable, Query, Res } from '@nestjs/common'
import { sql, type SQL } from 'drizzle-orm'
import type { Response } from 'express'
import { z } from 'zod'
import { type CurrentUser, Me, Roles } from '../auth/access.js'
import { toCsv } from '../common/csv.js'
import { bad, parse } from '../common/errors.js'
import { addDays, Clock, istDate } from '../common/time.js'
import { zDate } from '../common/validators.js'
import { DB, type Db } from '../db/db.js'

type Period = 'day' | 'week' | 'month'
type Range = { from: string; to: string; cityId?: string }
/** Days are Indian calendar days. */
const day = (col: SQL) => sql`(${col} at time zone 'Asia/Kolkata')::date`
// A booking counts once it is confirmed. Unpaid, expired and cancelled ones do not.
const REAL = sql`b.status not in ('unpaid','expired','cancelled')`

@Injectable()
export class AnalyticsService {
  constructor(@Inject(DB) private db: Db) {}
  private async rows<X extends Record<string, unknown>>(q: SQL) { return (await this.db.execute<X>(q)).rows }

  /** Bookings by the day they were made; money by the day it was invoiced. Empty periods show zeros. */
  series(r: Range, period: Period, vendorId?: string) {
    const step = sql.raw(`'1 ${period}'::interval`), unit = sql.raw(`'${period}'`)
    const only = sql`${r.cityId ? sql`and b.city_id = ${r.cityId}` : sql``} ${vendorId ? sql`and b.vendor_id = ${vendorId}` : sql``}`
    return this.rows<{ period: string; bookings: number; bookedValue: number; completed: number; actual: number; revenue: number; commission: number }>(sql`
      with p as (select generate_series(date_trunc(${unit}, ${r.from}::date), date_trunc(${unit}, ${r.to}::date), ${step})::date as d),
      bk as (select date_trunc(${unit}, ${day(sql`b.created_at`)})::date d, count(*)::int n, sum(b.total)::float8 v from bookings b where ${REAL} and ${day(sql`b.created_at`)} between ${r.from}::date and ${r.to}::date ${only} group by 1),
      iv as (select date_trunc(${unit}, ${day(sql`i.issued_at`)})::date d, count(*)::int n, sum(i.total)::float8 t, sum(i.base)::float8 bs, sum(i.commission)::float8 c from invoices i join bookings b on b.id = i.booking_id where ${day(sql`i.issued_at`)} between ${r.from}::date and ${r.to}::date ${only} group by 1)
      select to_char(p.d, 'YYYY-MM-DD') as period, coalesce(bk.n, 0) as bookings, coalesce(bk.v, 0) as "bookedValue", coalesce(iv.n, 0) as completed, coalesce(iv.t, 0) as actual, coalesce(iv.bs, 0) as revenue, coalesce(iv.c, 0) as commission
      from p left join bk on bk.d = p.d left join iv on iv.d = p.d order by p.d`)
  }
  async overview(r: Range, period: Period, now: Date) {
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
    const series = await this.series(r, period)
    const [counts] = await this.rows<Record<string, number>>(sql`select
      (select count(*)::int from vendors where status = 'pending') as "vendorRequests", (select count(*)::int from vendors where status = 'approved' and active) as "activeVendors",
      (select count(*)::int from bookings where status = 'awaiting_vendor' or needs_attention is not null) as "needAttention", (select count(*)::int from bookings where status in ('new','offered','accepted','assigned','on_the_way','in_progress','price_pending','awaiting_vendor')) as live,
      (select count(*)::int from refunds where status = 'failed') as "failedRefunds",
      (select count(*)::int from emails where status = 'failed' and created_at > ${ago(7 * 1440)}::timestamptz) as "failedEmails",
      (select count(*)::int from bookings where (status = 'offered' and accept_by < ${ago(5)}::timestamptz) or (status = 'accepted' and assign_by < ${ago(5)}::timestamptz) or (status = 'unpaid' and unpaid_until < ${ago(5)}::timestamptz)) as "lateJobs"`)
    const sum = (k: 'bookings' | 'bookedValue' | 'completed' | 'actual' | 'revenue' | 'commission') => series.reduce((n, x) => n + x[k], 0)
    return { series, totals: { bookings: sum('bookings'), bookedValue: sum('bookedValue'), completed: sum('completed'), actual: sum('actual'), revenue: sum('revenue'), commission: sum('commission') }, now: counts }
  }
  network() { return this.rows(sql`select c.id, c.name as city, count(v.id) filter (where v.status in ('approved','suspended'))::int as listed, count(v.id) filter (where v.status = 'approved' and v.active)::int as active, count(v.id) filter (where v.status = 'pending')::int as pending from cities c left join vendors v on v.city_id = c.id group by c.id order by c.sort, c.name`) }
  ranking(cityId?: string) {
    return this.rows(sql`select rank() over (partition by v.city_id order by v.jobs_completed desc, v.rating desc, v.acceptance_rate desc)::int as rank, v.id, v.name as vendor, c.name as city, v.jobs_completed as jobs, v.rating, v.rating_count as ratings, v.acceptance_rate as "acceptanceRate", (select count(*)::int from vendor_services x where x.vendor_id = v.id) as services
      from vendors v join cities c on c.id = v.city_id where v.status = 'approved' ${cityId ? sql`and v.city_id = ${cityId}` : sql``} order by c.sort, c.name, 1, v.name limit 1000`)
  }
  customers(r: Range) {
    return this.rows(sql`select cu.id, cu.company_name as company, count(b.id)::int as bookings, coalesce(sum(b.total), 0)::float8 as value, to_char(max(${day(sql`b.created_at`)}), 'YYYY-MM-DD') as "lastBooking", coalesce(array_agg(distinct se.short), '{}') as sectors
      from customers cu join bookings b on b.customer_id = cu.id join sectors se on se.id = b.sector_id where ${REAL} and ${day(sql`b.created_at`)} between ${r.from}::date and ${r.to}::date ${r.cityId ? sql`and b.city_id = ${r.cityId}` : sql``} group by cu.id order by bookings desc, value desc limit 1000`)
  }
  async vendor(vendorId: string, r: Range, period: Period) {
    const [me] = await this.rows(sql`select v.rating, v.rating_count as ratings, v.acceptance_rate as "acceptanceRate", v.jobs_completed as jobs, (select count(*)::int from booking_offers o where o.vendor_id = v.id) as offers, (select count(*)::int from booking_offers o where o.vendor_id = v.id and o.status = 'accepted') as accepted, (select count(*)::int from booking_offers o where o.vendor_id = v.id and o.status = 'rejected') as rejected, (select count(*)::int from booking_offers o where o.vendor_id = v.id and o.status = 'expired') as expired from vendors v where v.id = ${vendorId}`)
    return { summary: me, series: await this.series(r, period, vendorId) }
  }
  activity(page: number) {
    return this.rows(sql`select a.id, a.at, a.actor, a.action, a.from, a.to, a.note, b.number as booking, v.name as vendor from activity_log a left join bookings b on b.id = a.booking_id left join vendors v on v.id = a.vendor_id order by a.at desc, a.id limit 100 offset ${(page - 1) * 100}`)
  }
}

@Controller()
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private a: AnalyticsService, @Inject(Clock) private clock: Clock) {}
  private range(q: unknown) {
    const today = istDate(this.clock.now())
    const d = parse(z.object({ from: zDate.default(addDays(today, -29)), to: zDate.default(today), cityId: z.string().optional(), period: z.enum(['day', 'week', 'month']).default('day'), format: z.string().optional() }), q)
    if (d.from > d.to) throw bad('The start date must be before the end date.')
    if (addDays(d.from, 1100) < d.to) throw bad('Choose a range of up to 3 years.')
    return d
  }
  private csv(res: Response, name: string, rows: Record<string, unknown>[], columns: Record<string, string>, money: string[] = []) {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` })
    return toCsv(rows.map((r) => ({ ...r, ...Object.fromEntries(money.map((k) => [k, Number(r[k]) / 100])) })), columns)
  }
  @Roles('vendor') @Get('vendor/analytics') vendor(@Me() me: CurrentUser, @Query() q: unknown) { const r = this.range(q); return this.a.vendor(me.vendorId!, r, r.period) }
  @Roles('admin') @Get('admin/analytics/vendor') oneVendor(@Query() q: unknown) { const r = this.range(q); return this.a.vendor(parse(z.object({ vendorId: z.uuid() }), q).vendorId, r, r.period) }
  @Roles('admin') @Get('admin/analytics/overview') overview(@Query() q: unknown) { const r = this.range(q); return this.a.overview(r, r.period, this.clock.now()) }
  @Roles('admin') @Get('admin/analytics/turnover') async turnover(@Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const r = this.range(q), rows = await this.a.series(r, r.period)
    return r.format === 'csv' ? this.csv(res, 'turnover', rows, { period: 'Date', bookings: 'Bookings', bookedValue: 'Booked value (Rs)', completed: 'Jobs completed', actual: 'Actual amount incl. GST (Rs)', revenue: 'Actual amount before GST (Rs)', commission: 'Commission (Rs)' }, ['bookedValue', 'actual', 'revenue', 'commission']) : rows
  }
  @Roles('admin') @Get('admin/analytics/vendor-network') async network(@Query('format') format: string, @Res({ passthrough: true }) res: Response) { const rows = await this.a.network(); return format === 'csv' ? this.csv(res, 'vendor-network', rows, { city: 'City', listed: 'Listed', active: 'Active', pending: 'Waiting for approval' }) : rows }
  @Roles('admin') @Get('admin/analytics/ranking') async ranking(@Query() q: any, @Res({ passthrough: true }) res: Response) { const rows = await this.a.ranking(q.cityId ? String(q.cityId) : undefined); return q.format === 'csv' ? this.csv(res, 'vendor-ranking', rows, { city: 'City', rank: 'Rank', vendor: 'Vendor', jobs: 'Jobs completed', services: 'Services offered', rating: 'Rating', ratings: 'Ratings', acceptanceRate: 'Acceptance %' }) : rows }
  @Roles('admin') @Get('admin/analytics/customers') async customers(@Query() q: unknown, @Res({ passthrough: true }) res: Response) { const r = this.range(q), rows = await this.a.customers(r); return r.format === 'csv' ? this.csv(res, 'customers', rows, { company: 'Company', bookings: 'Bookings', value: 'Value (Rs)', sectors: 'Sectors', lastBooking: 'Last booking' }, ['value']) : rows }
  @Roles('admin') @Get('admin/activity-log') activity(@Query() q: unknown) { return this.a.activity(parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), q).page) }
}
