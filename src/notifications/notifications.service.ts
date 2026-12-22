import { Inject, Injectable } from '@nestjs/common'
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm'
import { env } from '../common/env.js'
import { Clock } from '../common/time.js'
import { DB, type Db, type Q } from '../db/db.js'
import * as s from '../db/schema.js'
import { Outbox } from './outbox.js'

type Target = { customerId: string } | { vendorId: string } | 'admins'

@Injectable()
export class NotificationsService {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(Outbox) private outbox: Outbox) {}

  async notify(q: Q, target: Target, title: string, body: string, href = '') {
    const base = q.select({ id: s.users.id, email: s.users.email }).from(s.users).$dynamic()
    const people = target === 'admins' ? await base.where(and(eq(s.users.role, 'admin'), eq(s.users.disabled, false)))
      : 'vendorId' in target ? await base.innerJoin(s.vendors, eq(s.vendors.userId, s.users.id)).where(eq(s.vendors.id, target.vendorId))
      : await base.innerJoin(s.customers, eq(s.customers.userId, s.users.id)).where(eq(s.customers.id, target.customerId))
    for (const p of people) {
      await q.insert(s.notifications).values({ userId: p.id, title, body, href, createdAt: this.clock.now() })
      await this.outbox.queueEmail(q, p.email, title, `${body}${href ? `\n\nOpen: ${env().WEB_URL}${href}` : ''}`)
    }
  }
  async list(userId: string) {
    const items = await this.db.select().from(s.notifications).where(eq(s.notifications.userId, userId)).orderBy(desc(s.notifications.createdAt)).limit(40)
    const [{ unread }] = await this.db.select({ unread: count() }).from(s.notifications).where(and(eq(s.notifications.userId, userId), isNull(s.notifications.readAt)))
    return { items: items.map(({ userId: _, ...n }) => n), unread }
  }
  markRead(userId: string, ids?: string[]) {
    return this.db.update(s.notifications).set({ readAt: this.clock.now() }).where(and(eq(s.notifications.userId, userId), isNull(s.notifications.readAt), ids ? inArray(s.notifications.id, ids) : undefined))
  }
}
