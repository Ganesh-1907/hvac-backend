import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import { hash, verify } from '@node-rs/argon2'
import { and, count, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { CatalogService } from '../catalog/catalog.service.js'
import { AppError, bad, conflict } from '../common/errors.js'
import { Clock } from '../common/time.js'
import { DB, type Db, isUniqueError, type Q } from '../db/db.js'
import * as s from '../db/schema.js'
import { Outbox } from '../notifications/outbox.js'
import type { CurrentUser } from './access.js'

const MIN = 60_000, DAY = 86400_000
const WEB_SESSION = 30 * DAY, APP_ACCESS = 15 * MIN, APP_REFRESH = 60 * DAY, OTP_LIFE = 10 * MIN
const sha = (x: string) => createHash('sha256').update(x).digest('hex')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const token = () => randomBytes(32).toString('base64url')
export type Client = 'web' | 'app'
export type SignIn = { token: string; refreshToken?: string; expiresAt: Date }
let dummyHash: Promise<string> | undefined

@Injectable()
export class AuthService {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(Outbox) private outbox: Outbox, @Inject(CatalogService) private catalog: CatalogService) {}

  /** Counts this try before the work starts, so tries sent at the same instant see each other. Returns a way to uncount it. */
  private async attempt(limits: (readonly [key: string, max: number])[], windowMs: number, message: string) {
    const now = this.clock.now()
    const mine = await this.db.insert(s.throttles).values(limits.map(([key]) => ({ key, at: now }))).returning({ id: s.throttles.id })
    const undo = () => this.db.delete(s.throttles).where(inArray(s.throttles.id, mine.map((x) => x.id)))
    for (const [key, max] of limits) {
      const [{ n }] = await this.db.select({ n: count() }).from(s.throttles).where(and(eq(s.throttles.key, key), gt(s.throttles.at, new Date(now.getTime() - windowMs))))
      // Refused tries are not kept, so hammering cannot keep the owner locked out for longer.
      if (n > max) { await undo(); throw new AppError(429, 'too_many', message) }
    }
    return undo
  }

  async register(role: 'customer' | 'vendor', d: { email: string; password: string; companyName: string; contactName: string; phone: string }, ip: string) {
    await this.attempt([[`register:${ip}`, 20]], 60 * MIN, 'Too many signups from this network. Try again later.')
    const passwordHash = await hash(d.password), { defaultRadiusKm: radiusKm } = await this.catalog.settings()
    const [old] = await this.db.select().from(s.users).where(eq(s.users.email, d.email))
    if (old?.emailVerifiedAt) throw conflict('An account with this email already exists. Please sign in.')
    try {
      await this.db.transaction(async (tx) => {
        if (old) {
          // Never verified, so nobody has proved they own this email. Replace it, keeping its OTP count for the hourly limit.
          await tx.delete(s.customers).where(eq(s.customers.userId, old.id))
          await tx.delete(s.vendors).where(eq(s.vendors.userId, old.id))
          await tx.update(s.users).set({ passwordHash, role }).where(eq(s.users.id, old.id))
        }
        const userId = old?.id ?? (await tx.insert(s.users).values({ email: d.email, passwordHash, role }).returning())[0].id
        if (role === 'customer') await tx.insert(s.customers).values({ userId, companyName: d.companyName, contactName: d.contactName, phone: d.phone })
        else await tx.insert(s.vendors).values({ userId, name: d.companyName, contactName: d.contactName, mobile: d.phone, email: d.email, radiusKm })
      })
    } catch (e) {
      if (isUniqueError(e)) throw conflict('An account with this email already exists. Please sign in.')
      throw e
    }
    await this.sendOtp(d.email, 'signup')
  }

  /** Returns quietly when the account does not qualify, so callers cannot learn which emails exist. */
  async sendOtp(email: string, purpose: 'signup' | 'reset', strict = false) {
    const [u] = await this.db.select().from(s.users).where(eq(s.users.email, email))
    if (!u || u.disabled || (purpose === 'signup') === !!u.emailVerifiedAt) return
    const now = this.clock.now()
    const sent = await this.db.select().from(s.otps).where(and(eq(s.otps.userId, u.id), eq(s.otps.purpose, purpose), gt(s.otps.createdAt, new Date(now.getTime() - 60 * MIN)))).orderBy(desc(s.otps.createdAt))
    const recent = sent[0] && now.getTime() - sent[0].createdAt.getTime() < MIN
    if (recent || sent.length >= 5) {
      if (strict) throw new AppError(429, 'too_many', recent ? 'Wait a minute before asking for another code.' : 'Too many codes requested. Try again in an hour.')
      return
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    await this.db.transaction(async (tx) => {
      await tx.update(s.otps).set({ usedAt: now }).where(and(eq(s.otps.userId, u.id), eq(s.otps.purpose, purpose), isNull(s.otps.usedAt)))
      await tx.insert(s.otps).values({ userId: u.id, purpose, codeHash: sha(`${u.id}:${code}`), expiresAt: new Date(now.getTime() + OTP_LIFE), createdAt: now })
      await this.outbox.queueEmail(tx, u.email, purpose === 'signup' ? 'Your verification code' : 'Your password reset code',
        `Your code is ${code}\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email. Never share this code with anyone.`)
    })
  }

  private async useOtp(email: string, purpose: 'signup' | 'reset', code: string, check?: (u: typeof s.users.$inferSelect) => Promise<void>) {
    const wrong = () => bad('That code is wrong or has expired.', { code: 'That code is wrong or has expired.' })
    const [u] = await this.db.select().from(s.users).where(eq(s.users.email, email))
    if (!u) throw wrong()
    const now = this.clock.now()
    // One atomic step per guess, so parallel guesses cannot exceed the limit.
    const [otp] = await this.db.update(s.otps).set({ attempts: sql`${s.otps.attempts} + 1` })
      .where(and(eq(s.otps.userId, u.id), eq(s.otps.purpose, purpose), isNull(s.otps.usedAt), gt(s.otps.expiresAt, now), lt(s.otps.attempts, 5))).returning()
    if (!otp || !same(otp.codeHash, sha(`${u.id}:${code}`))) throw wrong()
    await check?.(u)
    const used = await this.db.update(s.otps).set({ usedAt: now }).where(and(eq(s.otps.id, otp.id), isNull(s.otps.usedAt))).returning()
    if (!used.length) throw wrong()
    return u
  }

  async verifySignup(email: string, code: string, password: string, client: Client) {
    // Until the code is used, anyone can sign up again with this email. The password shows the details are still this person's.
    const replaced = () => bad('Your signup details were changed. Go back and sign up again.')
    const u = await this.useOtp(email, 'signup', code, async (x) => { if (!(await verify(x.passwordHash, password))) throw replaced() })
    const done = await this.db.update(s.users).set({ emailVerifiedAt: this.clock.now() }).where(and(eq(s.users.id, u.id), eq(s.users.passwordHash, u.passwordHash))).returning()
    if (!done.length) throw replaced()
    return this.startSession(this.db, u.id, client)
  }
  async resetPassword(email: string, code: string, password: string) {
    const u = await this.useOtp(email, 'reset', code)
    const passwordHash = await hash(password)
    await this.db.transaction(async (tx) => {
      await tx.update(s.users).set({ passwordHash }).where(eq(s.users.id, u.id))
      await tx.delete(s.sessions).where(eq(s.sessions.userId, u.id))
    })
  }

  async login(email: string, password: string, ip: string, client: Client) {
    const notWrong = await this.attempt([[`login:${email}:${ip}`, 5], [`login:${email}`, 30]], 15 * MIN, 'Too many failed attempts. Try again in 15 minutes.')
    const [u] = await this.db.select().from(s.users).where(eq(s.users.email, email))
    // Same work for unknown emails, so timing gives nothing away.
    const ok = await verify(u?.passwordHash ?? (await (dummyHash ??= hash('not-a-real-password'))), password)
    if (!u || !ok || u.disabled) throw new AppError(401, 'bad_login', 'Email or password is incorrect.')
    await notWrong()
    if (!u.emailVerifiedAt) {
      await this.sendOtp(email, 'signup')
      throw new AppError(403, 'otp_required', 'Enter the code we emailed you to finish signing up.')
    }
    return this.startSession(this.db, u.id, client)
  }

  private async startSession(q: Q, userId: string, kind: Client): Promise<SignIn> {
    const now = this.clock.now().getTime()
    const t = token(), refreshToken = kind === 'app' ? token() : undefined
    const expiresAt = new Date(now + (kind === 'app' ? APP_ACCESS : WEB_SESSION))
    await q.insert(s.sessions).values({ userId, kind, tokenHash: sha(t), expiresAt, refreshHash: refreshToken && sha(refreshToken), refreshExpiresAt: refreshToken ? new Date(now + APP_REFRESH) : undefined })
    return { token: t, refreshToken, expiresAt }
  }
  async refresh(refreshToken: string): Promise<SignIn> {
    const h = sha(refreshToken), now = this.clock.now()
    const out = new AppError(401, 'signed_out', 'Please sign in again.')
    const t = token(), next = token(), expiresAt = new Date(now.getTime() + APP_ACCESS)
    const [ok] = await this.db.update(s.sessions).set({ tokenHash: sha(t), expiresAt, refreshHash: sha(next), prevRefreshHash: h, refreshExpiresAt: new Date(now.getTime() + APP_REFRESH) })
      .where(and(eq(s.sessions.refreshHash, h), gt(s.sessions.refreshExpiresAt, now))).returning()
    if (ok) return { token: t, refreshToken: next, expiresAt }
    // A token used twice may have been stolen, so end that session.
    await this.db.delete(s.sessions).where(or(eq(s.sessions.prevRefreshHash, h), eq(s.sessions.refreshHash, h)))
    throw out
  }
  logout(sessionId: string) { return this.db.delete(s.sessions).where(eq(s.sessions.id, sessionId)) }

  async userFromToken(t: string, kind: Client): Promise<CurrentUser | undefined> {
    const [r] = await this.db.select({ u: s.users, sessionId: s.sessions.id, c: s.customers, v: s.vendors }).from(s.sessions)
      .innerJoin(s.users, eq(s.users.id, s.sessions.userId)).leftJoin(s.customers, eq(s.customers.userId, s.users.id)).leftJoin(s.vendors, eq(s.vendors.userId, s.users.id))
      .where(and(eq(s.sessions.tokenHash, sha(t)), eq(s.sessions.kind, kind), gt(s.sessions.expiresAt, this.clock.now()), eq(s.users.disabled, false)))
    if (!r) return undefined
    return { userId: r.u.id, email: r.u.email, role: r.u.role, sessionId: r.sessionId, customerId: r.c?.id, vendorId: r.v?.id, name: r.c?.companyName ?? r.v?.name ?? 'Super Admin', tours: r.u.tours }
  }
  async setTour(userId: string, tour: string, state: 'done' | 'skipped') {
    await this.db.update(s.users).set({ tours: sql`${s.users.tours} || ${JSON.stringify({ [tour]: state })}::jsonb` }).where(eq(s.users.id, userId))
  }
  async cleanUp() {
    const now = this.clock.now().getTime()
    await this.db.delete(s.throttles).where(lt(s.throttles.at, new Date(now - DAY)))
    await this.db.delete(s.sessions).where(and(lt(s.sessions.expiresAt, new Date(now)), or(isNull(s.sessions.refreshExpiresAt), lt(s.sessions.refreshExpiresAt, new Date(now)))))
  }
}
export { hash as hashPassword }
