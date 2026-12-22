import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Res, UploadedFile } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import type { Response } from 'express'
import { z } from 'zod'
import { actorOf, type CurrentUser, Me, Public, Roles } from '../auth/access.js'
import { zItems } from '../catalog/catalog.controller.js'
import { bad, conflict, notFound, parse } from '../common/errors.js'
import { Storage } from '../common/storage.js'
import { addDays, Clock, istDate, slotStart } from '../common/time.js'
import { zDate, zOptionalGstin, zPaise, zPhone, zSlot, zText } from '../common/validators.js'
import { DB, type Db } from '../db/db.js'
import * as s from '../db/schema.js'
import { InvoicesService } from '../payments/invoices.service.js'
import { upload } from '../vendors/vendors.controller.js'
import { MatchingService } from './matching.service.js'
import { ALLOWED, type Booking } from './state-machine.js'
import { ViewsService } from './views.service.js'
import { CHECKLIST, WorkflowService } from './workflow.service.js'

/** The amount the person saw on screen. If ours differs, nothing happens and they are asked again. */
const shown = z.number().int().min(0).optional()
const newBooking = z.object({
  sectorId: z.string().min(1, 'Choose a sector.'), items: zItems, cityId: z.string().min(1, 'Choose a city.'), localityId: z.uuid('Choose a locality.'), address: zText('Site address', 400, 5), date: zDate, slot: zSlot,
  companyName: zText('Company name', 200, 2), contactName: zText('Contact name', 120, 2), contactPhone: zPhone, gstin: zOptionalGstin, notes: z.string().trim().max(1000).default(''),
  expectedTotal: shown,
})
const reason = z.object({ reason: zText('Reason', 300) })
const approve = z.object({ approve: z.boolean() })

@Controller()
export class CustomerBookingsController {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(WorkflowService) private flow: WorkflowService, @Inject(ViewsService) private views: ViewsService, @Inject(MatchingService) private matching: MatchingService) {}

  @Roles('customer') @Get('booking-drafts/current') async draft(@Me() me: CurrentUser) { return { data: (await this.db.select().from(s.bookingDrafts).where(eq(s.bookingDrafts.userId, me.userId)))[0]?.data ?? null } }
  @Roles('customer') @Put('booking-drafts/current') async saveDraft(@Me() me: CurrentUser, @Body() b: unknown) {
    const { data } = parse(z.object({ data: z.record(z.string(), z.unknown()) }), b)
    if (JSON.stringify(data).length > 20_000) throw bad('This draft is too large.')
    await this.db.insert(s.bookingDrafts).values({ userId: me.userId, data }).onConflictDoUpdate({ target: s.bookingDrafts.userId, set: { data, updatedAt: this.clock.now() } })
    return { ok: true }
  }
  @Roles('customer') @Delete('booking-drafts/current') async dropDraft(@Me() me: CurrentUser) { await this.db.delete(s.bookingDrafts).where(eq(s.bookingDrafts.userId, me.userId)); return { ok: true } }

  /** How many vendors could take each slot over the next 14 days. */
  @Public() @Post('availability') @HttpCode(200) async availability(@Body() b: unknown) {
    const d = parse(z.object({ sectorId: z.string(), items: zItems, localityId: z.uuid('Choose a locality.') }), b)
    const [l] = await this.db.select().from(s.localities).where(eq(s.localities.id, d.localityId))
    if (!l) throw bad('Choose a locality from the list.')
    const now = this.clock.now(), today = istDate(now)
    const days = await this.matching.availability({ ...d, lat: l.lat, lng: l.lng }, Array.from({ length: 14 }, (_, i) => addDays(today, i)))
    return days.map((x) => ({ date: x.date, slots: x.slots.map((n, i) => ({ vendors: n, past: slotStart(x.date, i) <= now })) }))
  }

  @Roles('customer') @Post('bookings') async create(@Me() me: CurrentUser, @Body() b: unknown) { const { number } = await this.flow.create(actorOf(me), me.customerId!, parse(newBooking, b)); return this.views.customerDetail(me.customerId!, number) }
  @Roles('customer') @Get('bookings') list(@Me() me: CurrentUser) { return this.views.customerList(me.customerId!) }
  @Roles('customer') @Get('bookings/:n') get(@Me() me: CurrentUser, @Param('n') n: string) { return this.views.customerDetail(me.customerId!, n) }
  @Roles('customer') @Post('bookings/:n/adjustment/respond') @HttpCode(200) async adjustment(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.respondAdjustment(actorOf(me), me.customerId!, n, parse(approve, b).approve); return this.get(me, n) }
  @Roles('customer') @Post('bookings/:n/repair/respond') @HttpCode(200) async repair(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.respondRepair(actorOf(me), me.customerId!, n, parse(approve, b).approve); return this.get(me, n) }
  @Roles('customer') @Get('bookings/:n/cancel-preview') cancelPreview(@Me() me: CurrentUser, @Param('n') n: string) { return this.flow.cancelPreview(me.customerId!, n) }
  @Roles('customer') @Post('bookings/:n/cancel') @HttpCode(200) async cancel(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { const d = parse(reason.extend({ expectedRefund: shown }), b); await this.flow.cancel(actorOf(me), n, d.reason, 'customer', me.customerId!, d.expectedRefund); return this.get(me, n) }
  @Roles('customer') @Get('bookings/:n/reschedule-preview') reschedulePreview(@Me() me: CurrentUser, @Param('n') n: string) { return this.flow.reschedulePreview(me.customerId!, n) }
  @Roles('customer') @Post('bookings/:n/reschedule') @HttpCode(200) async reschedule(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { const d = parse(z.object({ date: zDate, slot: zSlot, expectedFee: shown }), b); await this.flow.reschedule(actorOf(me), me.customerId!, n, d.date, d.slot, d.expectedFee); return this.get(me, n) }
}

@Roles('vendor') @Controller('vendor')
export class VendorOrdersController {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(Storage) private storage: Storage, @Inject(WorkflowService) private flow: WorkflowService, @Inject(ViewsService) private views: ViewsService) {}
  @Get('checklist') checklist() { return CHECKLIST }
  @Get('orders') orders(@Me() me: CurrentUser, @Query() q: unknown) { return this.views.vendorOrders(me.vendorId!, parse(z.object({ tab: z.enum(['new', 'active', 'history', 'missed']).default('new') }), q).tab) }
  @Get('orders/:n') get(@Me() me: CurrentUser, @Param('n') n: string) { return this.views.vendorDetail(me.vendorId!, n) }
  @Get('calendar') calendar(@Me() me: CurrentUser, @Query() q: unknown) {
    const today = istDate(this.clock.now()), d = parse(z.object({ from: zDate.default(today), to: zDate.default(addDays(today, 31)) }), q)
    return this.views.calendar(me.vendorId!, d.from, d.to)
  }
  @Post('orders/:n/accept') @HttpCode(200) async accept(@Me() me: CurrentUser, @Param('n') n: string) { await this.flow.accept(actorOf(me), me.vendorId!, n); return this.get(me, n) }
  @Post('orders/:n/reject') @HttpCode(200) async reject(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.reject(actorOf(me), me.vendorId!, n, parse(reason, b).reason); return { ok: true } }
  @Post('orders/:n/assign') @HttpCode(200) async assign(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.assign(actorOf(me), me.vendorId!, n, parse(z.object({ employeeId: z.uuid('Choose a technician.') }), b).employeeId); return this.get(me, n) }
  @Post('orders/:n/on-the-way') @HttpCode(200) async onTheWay(@Me() me: CurrentUser, @Param('n') n: string) { await this.flow.progress(actorOf(me), me.vendorId!, n, 'on_the_way'); return this.get(me, n) }
  @Post('orders/:n/start') @HttpCode(200) async start(@Me() me: CurrentUser, @Param('n') n: string) { await this.flow.progress(actorOf(me), me.vendorId!, n, 'in_progress'); return this.get(me, n) }
  @Post('orders/:n/adjustment') @HttpCode(200) async adjustment(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) {
    await this.flow.proposeAdjustment(actorOf(me), me.vendorId!, n, parse(z.object({ newBase: zPaise, reason: zText('Reason', 300, 3), details: z.string().trim().max(1000).default('') }), b)); return this.get(me, n)
  }
  @Post('orders/:n/repair') @HttpCode(200) async repair(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.addRepair(actorOf(me), me.vendorId!, n, parse(z.object({ amount: zPaise, description: zText('Description', 300, 3) }), b)); return this.get(me, n) }
  @Post('orders/:n/withdraw-quote') @HttpCode(200) async withdraw(@Me() me: CurrentUser, @Param('n') n: string) { await this.flow.withdrawQuote(actorOf(me), me.vendorId!, n); return this.get(me, n) }
  @Post('orders/:n/complete') @HttpCode(200) async complete(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.complete(actorOf(me), me.vendorId!, n, parse(z.object({ checklist: z.array(z.string()), notes: z.string().trim().max(2000).default('') }), b)); return this.get(me, n) }
  @Post('orders/:n/photos') @upload() async photo(@Me() me: CurrentUser, @Param('n') n: string, @UploadedFile() file?: Express.Multer.File) {
    const [b] = await this.db.select().from(s.bookings).where(and(eq(s.bookings.number, n), eq(s.bookings.vendorId, me.vendorId!)))
    if (!b) throw notFound('Order')
    await this.flow.approvedVendor(this.db, me.vendorId!)
    if (b.status !== 'in_progress') throw conflict('Photos can be added only while work is in progress.')
    if ((await this.db.$count(s.jobPhotos, eq(s.jobPhotos.bookingId, b.id))) >= 20) throw bad('You can add up to 20 photos.')
    const { size: _, ...saved } = await this.storage.save(`jobs/${b.id}`, file, true)
    await this.db.insert(s.jobPhotos).values({ ...saved, bookingId: b.id })
    return this.get(me, n)
  }
}

@Roles('admin') @Controller('admin/bookings')
export class AdminBookingsController {
  constructor(@Inject(WorkflowService) private flow: WorkflowService, @Inject(ViewsService) private views: ViewsService) {}
  @Get() list(@Query() q: unknown) {
    return this.views.adminList(parse(z.object({ status: z.enum(Object.keys(ALLOWED) as [Booking['status']]).optional(), cityId: z.string().optional(), q: z.string().max(100).optional(), attention: z.literal('1').transform(() => true).optional(), page: z.coerce.number().int().min(1).default(1) }), q))
  }
  @Get(':n') get(@Param('n') n: string) { return this.views.adminDetail(n) }
  @Get(':n/candidates') candidates(@Param('n') n: string) { return this.views.candidates(n) }
  @Post(':n/reassign') @HttpCode(200) async reassign(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.reassign(actorOf(me), n, parse(z.object({ vendorId: z.uuid('Choose a vendor.') }), b).vendorId); return this.get(n) }
  @Post(':n/cancel') @HttpCode(200) async cancel(@Me() me: CurrentUser, @Param('n') n: string, @Body() b: unknown) { await this.flow.cancel(actorOf(me), n, parse(reason, b).reason, 'admin'); return this.get(n) }
}

@Controller()
export class InvoiceController {
  constructor(@Inject(DB) private db: Db, @Inject(InvoicesService) private invoices: InvoicesService) {}
  @Roles('customer', 'vendor', 'admin') @Get('bookings/:n/invoice.pdf') async pdf(@Me() me: CurrentUser, @Param('n') n: string, @Res() res: Response) {
    const [r] = await this.db.select({ inv: s.invoices }).from(s.invoices).innerJoin(s.bookings, eq(s.bookings.id, s.invoices.bookingId)).where(eq(s.bookings.number, n))
    if (!r || (me.role === 'customer' && r.inv.customerId !== me.customerId) || (me.role === 'vendor' && r.inv.vendorId !== me.vendorId)) throw notFound('Invoice')
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="${r.inv.number.replaceAll('/', '-')}.pdf"` }).send(await this.invoices.pdf(r.inv, n))
  }
}
