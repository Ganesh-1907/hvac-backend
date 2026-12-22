import type { Q } from '../db/db.js'
import { activityLog } from '../db/schema.js'

export type Actor = { userId?: string; label: string }
export const SYSTEM: Actor = { label: 'System' }
type Entry = { action: string; bookingId?: string; vendorId?: string | null; from?: string; to?: string; note?: string }
export const logActivity = (q: Q, now: Date, actor: Actor, e: Entry) =>
  q.insert(activityLog).values({ at: now, actorId: actor.userId, actor: actor.label, ...e, vendorId: e.vendorId ?? undefined })
