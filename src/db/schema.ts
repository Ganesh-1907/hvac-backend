import { sql } from 'drizzle-orm'
import { bigint, boolean, date, doublePrecision, index, integer, jsonb, pgSequence, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

const id = () => uuid('id').primaryKey().defaultRandom()
const at = (name: string) => timestamp(name, { withTimezone: true })
const createdAt = () => at('created_at').notNull().defaultNow()
const paise = (name: string) => bigint(name, { mode: 'number' })

export type Role = 'customer' | 'vendor' | 'admin'
export type VendorStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'suspended'
export type BookingStatus =
  | 'unpaid' | 'new' | 'offered' | 'accepted' | 'assigned' | 'on_the_way' | 'in_progress'
  | 'price_pending' | 'completed' | 'invoiced' | 'cancelled' | 'expired' | 'awaiting_vendor'
export type PaymentStatus = 'pending' | 'paid' | 'pay_later' | 'refund_pending' | 'refunded' | 'partial_refund' | 'none'
export type BookingItem = { serviceId: string; qty: number; equipment: string; size?: string; bundle?: { serviceId: string; count: number }[] }
export type PriceLine = { serviceId?: string; label: string; qty: number; unit: string; rate: number; amount: number; kind: 'item' | 'adjustment' | 'repair' | 'fee' }
export type Settings = {
  commissionMode: 'global' | 'service' | 'vendor'; commissionRate: number
  serviceRates: Record<string, number>; vendorRates: Record<string, number>; commissionOnRepairs: boolean
  paymentFlow: 'A' | 'B'; acceptWindowMin: number; assignmentWindowMin: number; defaultRadiusKm: number; gstPct: number
  unpaidHoldMin: number; freeRescheduleHours: number; rescheduleFee: number
  freeCancelHours: number; lateCancelRefundPct: number; afterAcceptRefundPct: number; ratesConfirmed: boolean
}

/** The rules a customer agreed to when booking. Later settings changes do not touch them. */
export type Terms = Pick<Settings, 'freeRescheduleHours' | 'rescheduleFee' | 'freeCancelHours' | 'lateCancelRefundPct' | 'afterAcceptRefundPct'>

// ---------- access ----------
export const users = pgTable('users', {
  id: id(), email: text('email').notNull().unique(), passwordHash: text('password_hash').notNull(), role: text('role').$type<Role>().notNull(),
  emailVerifiedAt: at('email_verified_at'), disabled: boolean('disabled').notNull().default(false),
  tours: jsonb('tours').$type<Record<string, 'done' | 'skipped'>>().notNull().default({}), createdAt: createdAt(),
})
export const sessions = pgTable('sessions', {
  id: id(), userId: uuid('user_id').notNull().references(() => users.id), kind: text('kind').$type<'web' | 'app'>().notNull(),
  tokenHash: text('token_hash').notNull().unique(), expiresAt: at('expires_at').notNull(),
  refreshHash: text('refresh_hash').unique(), prevRefreshHash: text('prev_refresh_hash'), refreshExpiresAt: at('refresh_expires_at'), createdAt: createdAt(),
}, (t) => [index().on(t.userId), index().on(t.prevRefreshHash)])
export const otps = pgTable('otps', {
  id: id(), userId: uuid('user_id').notNull().references(() => users.id), purpose: text('purpose').$type<'signup' | 'reset'>().notNull(),
  codeHash: text('code_hash').notNull(), expiresAt: at('expires_at').notNull(), attempts: integer('attempts').notNull().default(0), usedAt: at('used_at'), createdAt: at('created_at').notNull(),
}, (t) => [index().on(t.userId, t.purpose)])
export const throttles = pgTable('throttles', { id: id(), key: text('key').notNull(), at: at('at').notNull() }, (t) => [index().on(t.key, t.at)])

// ---------- catalog ----------
export const sectors = pgTable('sectors', {
  id: text('id').primaryKey(), name: text('name').notNull(), short: text('short').notNull(), icon: text('icon').notNull(), description: text('description').notNull(),
  exclusion: text('exclusion'), factor: doublePrecision('factor').notNull().default(1), enabled: boolean('enabled').notNull().default(false), sort: integer('sort').notNull().default(0),
})
export const services = pgTable('services', {
  id: text('id').primaryKey(), name: text('name').notNull(), unit: text('unit').notNull(), price: paise('price').notNull(), active: boolean('active').notNull().default(true),
  equipment: jsonb('equipment').$type<string[]>().notNull(), sizes: jsonb('sizes').$type<Record<string, number>>(), qtyLabel: text('qty_label').notNull(),
  isBundle: boolean('is_bundle').notNull().default(false), sort: integer('sort').notNull().default(0),
})
export const serviceSectors = pgTable('service_sectors', {
  serviceId: text('service_id').notNull().references(() => services.id), sectorId: text('sector_id').notNull().references(() => sectors.id),
}, (t) => [primaryKey({ columns: [t.serviceId, t.sectorId] })])
export const cities = pgTable('cities', {
  id: text('id').primaryKey(), name: text('name').notNull().unique(), state: text('state').notNull(), stateCode: text('state_code').notNull(),
  lat: doublePrecision('lat').notNull(), lng: doublePrecision('lng').notNull(), active: boolean('active').notNull().default(true), sort: integer('sort').notNull().default(0),
})
export const localities = pgTable('localities', {
  id: id(), cityId: text('city_id').notNull().references(() => cities.id), name: text('name').notNull(), lat: doublePrecision('lat').notNull(), lng: doublePrecision('lng').notNull(),
}, (t) => [uniqueIndex().on(t.cityId, t.name)])
export const settings = pgTable('settings', { id: integer('id').primaryKey(), data: jsonb('data').$type<Settings>().notNull() })

// ---------- people ----------
export const customers = pgTable('customers', {
  id: id(), userId: uuid('user_id').notNull().unique().references(() => users.id), companyName: text('company_name').notNull(), contactName: text('contact_name').notNull(),
  phone: text('phone').notNull(), sectorId: text('sector_id').references(() => sectors.id), gstin: text('gstin').notNull().default(''), address: text('address').notNull().default(''),
  cityId: text('city_id').references(() => cities.id), createdAt: createdAt(),
})
export const vendors = pgTable('vendors', {
  id: id(), userId: uuid('user_id').notNull().unique().references(() => users.id), name: text('name').notNull(), contactName: text('contact_name').notNull(),
  email: text('email').notNull().default(''), mobile: text('mobile').notNull().default(''), gstin: text('gstin').notNull().default(''), aadhaarLast4: text('aadhaar_last4').notNull().default(''),
  address: text('address').notNull().default(''), cityId: text('city_id').references(() => cities.id), localityId: uuid('locality_id').references(() => localities.id),
  lat: doublePrecision('lat'), lng: doublePrecision('lng'), radiusKm: integer('radius_km').notNull().default(30),
  status: text('status').$type<VendorStatus>().notNull().default('draft'), active: boolean('active').notNull().default(true),
  rejectionReason: text('rejection_reason'), infoRequest: text('info_request'), checklist: jsonb('checklist').$type<Record<string, boolean>>().notNull().default({}), submittedAt: at('submitted_at'),
  rating: doublePrecision('rating').notNull().default(0), ratingCount: integer('rating_count').notNull().default(0),
  acceptanceRate: doublePrecision('acceptance_rate').notNull().default(100), jobsCompleted: integer('jobs_completed').notNull().default(0), createdAt: createdAt(),
}, (t) => [index().on(t.status)])
export const vendorSectors = pgTable('vendor_sectors', {
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id), sectorId: text('sector_id').notNull().references(() => sectors.id),
}, (t) => [primaryKey({ columns: [t.vendorId, t.sectorId] })])
export const vendorServices = pgTable('vendor_services', {
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id), serviceId: text('service_id').notNull().references(() => services.id),
}, (t) => [primaryKey({ columns: [t.vendorId, t.serviceId] })])
export const vendorDocuments = pgTable('vendor_documents', {
  id: id(), vendorId: uuid('vendor_id').notNull().references(() => vendors.id), kind: text('kind').$type<'gst' | 'aadhaar' | 'other'>().notNull(),
  filename: text('filename').notNull(), mime: text('mime').notNull(), size: integer('size').notNull(), storageKey: text('storage_key').notNull(), createdAt: createdAt(),
}, (t) => [index().on(t.vendorId)])
export const employees = pgTable('employees', {
  id: id(), vendorId: uuid('vendor_id').notNull().references(() => vendors.id), name: text('name').notNull(), phone: text('phone').notNull(),
  skill: text('skill').notNull().default(''), active: boolean('active').notNull().default(true), createdAt: createdAt(),
}, (t) => [index().on(t.vendorId)])

// ---------- bookings ----------
export const bookingSeq = pgSequence('booking_number_seq')
export const bookingDrafts = pgTable('booking_drafts', { userId: uuid('user_id').primaryKey().references(() => users.id), data: jsonb('data').notNull(), updatedAt: at('updated_at').notNull().defaultNow() })
export const bookings = pgTable('bookings', {
  id: id(), number: text('number').notNull().unique(), customerId: uuid('customer_id').notNull().references(() => customers.id),
  sectorId: text('sector_id').notNull().references(() => sectors.id), items: jsonb('items').$type<BookingItem[]>().notNull(), title: text('title').notNull(),
  cityId: text('city_id').notNull().references(() => cities.id), locality: text('locality').notNull(), address: text('address').notNull(), lat: doublePrecision('lat').notNull(), lng: doublePrecision('lng').notNull(),
  date: date('date', { mode: 'string' }).notNull(), slot: smallint('slot').notNull(), companyName: text('company_name').notNull(), contactName: text('contact_name').notNull(), contactPhone: text('contact_phone').notNull(),
  gstin: text('gstin').notNull().default(''), notes: text('notes').notNull().default(''),
  status: text('status').$type<BookingStatus>().notNull(), paymentStatus: text('payment_status').$type<PaymentStatus>().notNull(), paymentFlow: text('payment_flow').$type<'A' | 'B'>().notNull(),
  lines: jsonb('lines').$type<PriceLine[]>().notNull(), gstPct: doublePrecision('gst_pct').notNull(), base: paise('base').notNull(), gst: paise('gst').notNull(), total: paise('total').notNull(),
  terms: jsonb('terms').$type<Terms>().notNull(), movedLate: boolean('moved_late').notNull().default(false),
  commissionPct: doublePrecision('commission_pct'), commissionOnRepairs: boolean('commission_on_repairs'), vendorId: uuid('vendor_id').references(() => vendors.id), employeeId: uuid('employee_id').references(() => employees.id), offerId: uuid('offer_id'),
  unpaidUntil: at('unpaid_until'), acceptBy: at('accept_by'), assignBy: at('assign_by'),
  acceptedAt: at('accepted_at'), assignedAt: at('assigned_at'), startedAt: at('started_at'), completedAt: at('completed_at'),
  completion: jsonb('completion').$type<{ checklist: string[]; notes: string }>(), cancel: jsonb('cancel').$type<{ reason: string; by: string; refund: number; refundPct: number }>(), cancelledAt: at('cancelled_at'),
  reschedules: integer('reschedules').notNull().default(0), needsAttention: text('needs_attention'), createdAt: at('created_at').notNull(),
}, (t) => [
  index().on(t.customerId), index().on(t.vendorId), index().on(t.status), index().on(t.createdAt),
  uniqueIndex('one_job_per_technician_slot').on(t.employeeId, t.date, t.slot).where(sql`${t.status} in ('assigned','on_the_way','in_progress','price_pending')`),
])
export const bookingOffers = pgTable('booking_offers', {
  id: id(), bookingId: uuid('booking_id').notNull().references(() => bookings.id), vendorId: uuid('vendor_id').notNull().references(() => vendors.id), round: integer('round').notNull().default(0),
  status: text('status').$type<'offered' | 'accepted' | 'rejected' | 'expired' | 'withdrawn'>().notNull(), reason: text('reason').notNull().default(''), distanceKm: doublePrecision('distance_km').notNull(),
  offeredAt: at('offered_at').notNull(), closedAt: at('closed_at'),
}, (t) => [index().on(t.bookingId), index().on(t.vendorId)])
export const priceAdjustments = pgTable('price_adjustments', {
  id: id(), bookingId: uuid('booking_id').notNull().references(() => bookings.id), originalBase: paise('original_base').notNull(), newBase: paise('new_base').notNull(),
  reason: text('reason').notNull(), details: text('details').notNull().default(''), status: text('status').$type<'pending' | 'approved' | 'rejected' | 'withdrawn'>().notNull().default('pending'), createdAt: at('created_at').notNull(), respondedAt: at('responded_at'),
}, (t) => [index().on(t.bookingId)])
export const repairQuotes = pgTable('repair_quotes', {
  id: id(), bookingId: uuid('booking_id').notNull().references(() => bookings.id), amount: paise('amount').notNull(), description: text('description').notNull(),
  status: text('status').$type<'pending' | 'approved' | 'declined' | 'withdrawn'>().notNull().default('pending'), createdAt: at('created_at').notNull(), respondedAt: at('responded_at'),
}, (t) => [index().on(t.bookingId), uniqueIndex('one_pending_repair').on(t.bookingId).where(sql`${t.status} = 'pending'`)])
export const jobPhotos = pgTable('job_photos', { id: id(), bookingId: uuid('booking_id').notNull().references(() => bookings.id), mime: text('mime').notNull(), storageKey: text('storage_key').notNull(), createdAt: createdAt() }, (t) => [index().on(t.bookingId)])

// ---------- money ----------
export const payments = pgTable('payments', {
  id: id(), bookingId: uuid('booking_id').notNull().references(() => bookings.id), amount: paise('amount').notNull(), status: text('status').$type<'created' | 'paid' | 'failed'>().notNull(),
  provider: text('provider').$type<'razorpay' | 'fake' | 'vendor_collected'>().notNull(), orderId: text('order_id').unique(), gatewayPaymentId: text('gateway_payment_id').unique(),
  method: text('method').notNull().default(''), createdAt: at('created_at').notNull(), paidAt: at('paid_at'),
}, (t) => [index().on(t.bookingId)])
export const refunds = pgTable('refunds', {
  id: id(), bookingId: uuid('booking_id').notNull().references(() => bookings.id), paymentId: uuid('payment_id').notNull().references(() => payments.id), amount: paise('amount').notNull(), reason: text('reason').notNull(),
  status: text('status').$type<'pending' | 'processed' | 'failed'>().notNull().default('pending'), attempts: integer('attempts').notNull().default(0), nextTryAt: at('next_try_at').notNull(), gatewayRefundId: text('gateway_refund_id'), lastError: text('last_error'),
  createdAt: at('created_at').notNull(), processedAt: at('processed_at'),
}, (t) => [index().on(t.bookingId), index().on(t.status)])
export const webhookEvents = pgTable('webhook_events', { id: text('id').primaryKey(), createdAt: createdAt() })
export const invoiceCounters = pgTable('invoice_counters', { fy: text('fy').primaryKey(), seq: integer('seq').notNull() })
export const settlements = pgTable('settlements', {
  id: id(), vendorId: uuid('vendor_id').notNull().references(() => vendors.id), direction: text('direction').$type<'to_vendor' | 'from_vendor'>().notNull(), amount: paise('amount').notNull(),
  reference: text('reference').notNull(), paidOn: date('paid_on', { mode: 'string' }).notNull(), invoiceCount: integer('invoice_count').notNull(), createdAt: at('created_at').notNull(),
})
export const invoices = pgTable('invoices', {
  id: id(), number: text('number').notNull().unique(), bookingId: uuid('booking_id').notNull().unique().references(() => bookings.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id), issuedAt: at('issued_at').notNull(), lines: jsonb('lines').$type<PriceLine[]>().notNull(),
  base: paise('base').notNull(), gstPct: doublePrecision('gst_pct').notNull(), cgst: paise('cgst').notNull(), sgst: paise('sgst').notNull(), igst: paise('igst').notNull(), total: paise('total').notNull(),
  commissionPct: doublePrecision('commission_pct').notNull(), commission: paise('commission').notNull(), payout: paise('payout').notNull(), paymentFlow: text('payment_flow').$type<'A' | 'B'>().notNull(),
  parties: jsonb('parties').$type<Record<'supplier' | 'customer', { name: string; gstin: string; address: string }> & { placeOfSupply: string }>().notNull(),
  settlementId: uuid('settlement_id').references(() => settlements.id),
}, (t) => [index().on(t.vendorId), index().on(t.issuedAt)])

// ---------- other ----------
export const feedback = pgTable('feedback', {
  id: id(), bookingId: uuid('booking_id').notNull().unique().references(() => bookings.id), vendorId: uuid('vendor_id').notNull().references(() => vendors.id), customerId: uuid('customer_id').notNull().references(() => customers.id),
  rating: smallint('rating').notNull(), tags: jsonb('tags').$type<string[]>().notNull().default([]), comment: text('comment').notNull().default(''), hidden: boolean('hidden').notNull().default(false), flagged: boolean('flagged').notNull().default(false), createdAt: at('created_at').notNull(),
}, (t) => [index().on(t.vendorId)])
export const notifications = pgTable('notifications', {
  id: id(), userId: uuid('user_id').notNull().references(() => users.id), title: text('title').notNull(), body: text('body').notNull(), href: text('href').notNull().default(''), readAt: at('read_at'), createdAt: at('created_at').notNull(),
}, (t) => [index().on(t.userId, t.createdAt)])
export const emails = pgTable('emails', {
  id: id(), to: text('to').notNull(), subject: text('subject').notNull(), body: text('body').notNull(), status: text('status').$type<'pending' | 'sent' | 'failed'>().notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0), nextTryAt: at('next_try_at').notNull(), createdAt: at('created_at').notNull(),
}, (t) => [index().on(t.status, t.nextTryAt)])
export const activityLog = pgTable('activity_log', {
  id: id(), at: at('at').notNull(), actorId: uuid('actor_id'), actor: text('actor').notNull(), action: text('action').notNull(), bookingId: uuid('booking_id').references(() => bookings.id), vendorId: uuid('vendor_id').references(() => vendors.id),
  from: text('from'), to: text('to'), note: text('note').notNull().default(''),
}, (t) => [index().on(t.bookingId), index().on(t.at)])
