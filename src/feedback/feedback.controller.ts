import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common'
import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { actorOf, type CurrentUser, Me, Roles } from '../auth/access.js'
import { type Actor, logActivity } from '../common/activity.js'
import { conflict, isUuid, notFound, parse } from '../common/errors.js'
import { Clock } from '../common/time.js'
import { zPhone, zOptionalGstin, zText } from '../common/validators.js'
import { DB, type Db, type Tx } from '../db/db.js'
import * as s from '../db/schema.js'
import { NotificationsService } from '../notifications/notifications.service.js'

export const TAGS = ['Punctual', 'Professional', 'Clean work', 'Explained the work', 'Good value', 'Needs improvement'] as const
const input = z.object({ rating: z.number({ error: 'Choose a star rating.' }).int().min(1, 'Choose a star rating.').max(5), tags: z.array(z.enum(TAGS)).max(6).default([]), comment: z.string().trim().max(1000).default('') })

@Injectable()
export class FeedbackService {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(NotificationsService) private notes: NotificationsService) {}
  private recalc(tx: Tx, vendorId: string) {
    return tx.update(s.vendors).set({
      rating: sql`coalesce((select round(avg(f.rating), 2)::float8 from feedback f where f.vendor_id = ${vendorId} and not f.hidden), 0)`,
      ratingCount: sql`(select count(*)::int from feedback f where f.vendor_id = ${vendorId} and not f.hidden)`,
    }).where(eq(s.vendors.id, vendorId))
  }
  add(actor: Actor, customerId: string, number: string, d: z.infer<typeof input>) {
    return this.db.transaction(async (tx) => {
      const [b] = await tx.select().from(s.bookings).where(and(eq(s.bookings.number, number), eq(s.bookings.customerId, customerId))).for('update')
      if (!b) throw notFound('Booking')
      if (b.status !== 'invoiced') throw conflict('You can rate the service after it is completed.')
      const now = this.clock.now()
      const added = await tx.insert(s.feedback).values({ ...d, bookingId: b.id, vendorId: b.vendorId!, customerId, createdAt: now }).onConflictDoNothing().returning()
      if (!added.length) throw conflict('You have already rated this booking.')
      await this.recalc(tx, b.vendorId!)
      await logActivity(tx, now, actor, { action: 'feedback', bookingId: b.id, vendorId: b.vendorId, note: `${d.rating} stars` })
      await this.notes.notify(tx, { vendorId: b.vendorId! }, `New ${d.rating}-star rating`, d.comment || d.tags.join(', ') || b.number, '/vendor/analytics')
      return { ok: true }
    })
  }
  list(vendorId?: string, all = false) {
    return this.db.select({ id: s.feedback.id, booking: s.bookings.number, title: s.bookings.title, vendorId: s.vendors.id, vendor: s.vendors.name, customer: s.customers.companyName, rating: s.feedback.rating, tags: s.feedback.tags, comment: s.feedback.comment, createdAt: s.feedback.createdAt, ...(all ? { hidden: s.feedback.hidden, flagged: s.feedback.flagged } : {}) })
      .from(s.feedback).innerJoin(s.bookings, eq(s.bookings.id, s.feedback.bookingId)).innerJoin(s.vendors, eq(s.vendors.id, s.feedback.vendorId)).innerJoin(s.customers, eq(s.customers.id, s.feedback.customerId))
      .where(and(vendorId ? eq(s.feedback.vendorId, vendorId) : undefined, all ? undefined : eq(s.feedback.hidden, false))).orderBy(desc(s.feedback.createdAt)).limit(500)
  }
  moderate(actor: Actor, id: string, d: { hidden?: boolean; flagged?: boolean }) {
    return this.db.transaction(async (tx) => {
      const [f] = isUuid(id) ? await tx.update(s.feedback).set({ hidden: d.hidden, flagged: d.flagged }).where(eq(s.feedback.id, id)).returning() : []
      if (!f) throw notFound('Feedback')
      await this.recalc(tx, f.vendorId)
      await logActivity(tx, this.clock.now(), actor, { action: 'feedback moderated', bookingId: f.bookingId, vendorId: f.vendorId, note: JSON.stringify(d) })
      return { ok: true }
    })
  }
}

@Controller()
export class FeedbackController {
  constructor(@Inject(FeedbackService) private fb: FeedbackService, @Inject(NotificationsService) private notes: NotificationsService, @Inject(DB) private db: Db) {}
  @Roles('customer') @Post('bookings/:n/feedback') add(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { return this.fb.add(actorOf(me), me.customerId!, n, parse(input, b)) }
  @Roles('vendor') @Get('vendor/feedback') mine(@Me() me: CurrentUser) { return this.fb.list(me.vendorId) }
  @Roles('admin') @Get('admin/feedback') all(@Query() q: unknown) { return this.fb.list(parse(z.object({ vendorId: z.uuid().optional() }), q).vendorId, true) }
  @Roles('admin') @Patch('admin/feedback/:id') moderate(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) {
    return this.fb.moderate(actorOf(me), id, parse(z.object({ hidden: z.boolean().optional(), flagged: z.boolean().optional() }).refine((d) => d.hidden !== undefined || d.flagged !== undefined, 'Nothing to change.'), b))
  }
  @Roles('customer', 'vendor', 'admin') @Get('notifications') notifications(@Me() me: CurrentUser) { return this.notes.list(me.userId) }
  @Roles('customer', 'vendor', 'admin') @Post('notifications/read') @HttpCode(200) async read(@Me() me: CurrentUser, @Body() b: unknown) { await this.notes.markRead(me.userId, parse(z.object({ ids: z.array(z.uuid()).max(200).optional() }), b).ids); return { ok: true } }

  @Roles('customer') @Get('customer/profile') async profile(@Me() me: CurrentUser) { const [{ userId: _, id: _i, ...c }] = await this.db.select().from(s.customers).where(eq(s.customers.id, me.customerId!)); return c }
  @Roles('customer') @Patch('customer/profile') async saveProfile(@Me() me: CurrentUser, @Body() b: unknown) {
    const d = parse(z.object({ companyName: zText('Company name', 200, 2), contactName: zText('Contact name', 120, 2), phone: zPhone, gstin: zOptionalGstin, address: z.string().trim().max(400).default('') }), b)
    await this.db.update(s.customers).set(d).where(eq(s.customers.id, me.customerId!))
    return this.profile(me)
  }
}
