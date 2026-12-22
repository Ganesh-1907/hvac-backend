import { Inject, Injectable, Logger } from '@nestjs/common'
import { and, eq, lte, sql } from 'drizzle-orm'
import nodemailer, { type Transporter } from 'nodemailer'
import { env } from '../common/env.js'
import { Clock } from '../common/time.js'
import { DB, type Db, type Q } from '../db/db.js'
import * as s from '../db/schema.js'

export const MAILER = Symbol('MAILER')
export interface Mailer { send(m: { to: string; subject: string; text: string }): Promise<void> }

export class SmtpMailer implements Mailer {
  private t: Transporter = nodemailer.createTransport(env().SMTP_URL)
  async send(m: { to: string; subject: string; text: string }) { await this.t.sendMail({ from: env().MAIL_FROM, ...m }) }
}
/** Local development only: prints emails instead of sending them. */
export class ConsoleMailer implements Mailer {
  private log = new Logger('Email')
  async send(m: { to: string; subject: string; text: string }) { this.log.log(`To ${m.to}\n${m.subject}\n${m.text}`) }
}

@Injectable()
export class Outbox {
  private log = new Logger('Outbox')
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(MAILER) private mailer: Mailer) {}

  /** Saved with the business change, sent later by the worker, so an email outage never blocks a booking. */
  queueEmail(q: Q, to: string, subject: string, body: string) {
    const now = this.clock.now()
    return q.insert(s.emails).values({ to, subject, body, nextTryAt: now, createdAt: now })
  }
  /** Sends one queued email. Returns false when none is due. */
  async sendNext() {
    return this.db.transaction(async (tx) => {
      const now = this.clock.now()
      const [m] = await tx.select().from(s.emails).where(and(eq(s.emails.status, 'pending'), lte(s.emails.nextTryAt, now))).orderBy(s.emails.createdAt).limit(1).for('update', { skipLocked: true })
      if (!m) return false
      try {
        await this.mailer.send({ to: m.to, subject: m.subject, text: m.body })
        // The body may contain an OTP, so it is not kept.
        await tx.update(s.emails).set({ status: 'sent', body: '', attempts: sql`${s.emails.attempts} + 1` }).where(eq(s.emails.id, m.id))
      } catch (e: any) {
        const attempts = m.attempts + 1
        this.log.warn(`Email ${m.id} failed (try ${attempts}): ${e?.code ?? e?.name}`)
        await tx.update(s.emails).set({ attempts, status: attempts >= 8 ? 'failed' : 'pending', body: attempts >= 8 ? '' : m.body, nextTryAt: new Date(now.getTime() + Math.min(3600, 5 * 2 ** attempts) * 1000) }).where(eq(s.emails.id, m.id))
      }
      return true
    })
  }
}
