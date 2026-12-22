import { eq } from 'drizzle-orm'
import { type Actor, logActivity } from '../common/activity.js'
import { conflict } from '../common/errors.js'
import type { Tx } from '../db/db.js'
import * as s from '../db/schema.js'
import type { BookingStatus } from '../db/schema.js'

export type Booking = typeof s.bookings.$inferSelect
export const ALLOWED: Record<BookingStatus, BookingStatus[]> = {
  unpaid: ['new', 'expired', 'cancelled'],
  new: ['offered', 'awaiting_vendor', 'cancelled'],
  awaiting_vendor: ['offered', 'awaiting_vendor', 'cancelled'],
  offered: ['accepted', 'offered', 'awaiting_vendor', 'cancelled'],
  accepted: ['assigned', 'offered', 'awaiting_vendor', 'cancelled'],
  assigned: ['on_the_way', 'in_progress', 'price_pending', 'accepted', 'offered', 'awaiting_vendor', 'cancelled'],
  on_the_way: ['in_progress', 'price_pending', 'accepted', 'offered', 'awaiting_vendor', 'cancelled'],
  in_progress: ['price_pending', 'completed', 'offered', 'cancelled'],
  price_pending: ['in_progress', 'offered', 'cancelled'],
  completed: ['invoiced'],
  invoiced: [], cancelled: [], expired: [],
}
/** Statuses in which a technician is committed to the slot. */
export const ACTIVE_JOB: BookingStatus[] = ['assigned', 'on_the_way', 'in_progress', 'price_pending']
/** A price change belongs to the vendor who sent it. After a reassignment it no longer counts. */
export const isCurrent = (a: { createdAt: Date }, b: Booking) => !!b.acceptedAt && a.createdAt >= b.acceptedAt
export const CLOSED: BookingStatus[] = ['completed', 'invoiced', 'cancelled', 'expired']

/** The only place a booking's status changes. Call it with the booking row locked. */
export async function transition(tx: Tx, now: Date, actor: Actor, b: Booking, to: BookingStatus, action: string, note = '', set: Partial<Booking> = {}): Promise<Booking> {
  if (!ALLOWED[b.status].includes(to)) throw conflict('This booking has moved on. Refresh to see its current status.')
  const [next] = await tx.update(s.bookings).set({ ...set, status: to }).where(eq(s.bookings.id, b.id)).returning()
  await logActivity(tx, now, actor, { action, bookingId: b.id, vendorId: next.vendorId, from: b.status, to, note })
  return next
}
