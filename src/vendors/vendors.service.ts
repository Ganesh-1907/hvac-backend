import { Inject, Injectable } from '@nestjs/common'
import { and, asc, desc, eq, ilike, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { type Actor, logActivity } from '../common/activity.js'
import { bad, conflict, forbidden, isUuid, notFound } from '../common/errors.js'
import { Storage } from '../common/storage.js'
import { Clock } from '../common/time.js'
import { zEmail, zGstin, zPhone, zText } from '../common/validators.js'
import { DB, type Db, type Q, type Tx } from '../db/db.js'
import * as s from '../db/schema.js'
import type { VendorStatus } from '../db/schema.js'
import { NotificationsService } from '../notifications/notifications.service.js'

export const VERIFY_CHECKLIST = { gst: 'GST number format verified', aadhaar: 'Aadhaar identity verified', address: 'Business address confirmed', documents: 'Documents reviewed', capability: 'Service capability confirmed' }
const serves = { radiusKm: z.number().int('Enter whole kilometres.').min(1, 'Enter at least 1 km.').max(500), sectorIds: z.array(z.string()).min(1, 'Choose at least one sector.'), serviceIds: z.array(z.string()).min(1, 'Choose at least one service.') }
const contact = { email: zEmail, mobile: zPhone, address: zText('Address', 400, 5), cityId: z.string().min(1, 'Choose a city.'), localityId: z.uuid('Choose a locality.') }
export const applicationInput = z.object({
  name: zText('Business name', 200, 2), contactName: zText('Contact name', 120, 2), gstin: zGstin,
  aadhaarLast4: z.string().regex(/^\d{4}$/, 'Enter only the last 4 digits of the Aadhaar number.'), ...contact, ...serves,
})
export const profileInput = z.object({ ...contact, ...serves, active: z.boolean() }).partial()
export const employeeInput = z.object({ name: zText('Name', 120, 2), phone: zPhone, skill: z.string().trim().max(120).default('') })

@Injectable()
export class VendorsService {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock, @Inject(Storage) private storage: Storage, @Inject(NotificationsService) private notes: NotificationsService) {}

  private async row(q: Q, id: string) {
    const [v] = isUuid(id) ? await q.select().from(s.vendors).where(eq(s.vendors.id, id)) : []
    if (!v) throw notFound('Vendor')
    return v
  }
  async detail(id: string) {
    const v = await this.row(this.db, id)
    const [sectors, services, documents, employees, place] = await Promise.all([
      this.db.select().from(s.vendorSectors).where(eq(s.vendorSectors.vendorId, id)), this.db.select().from(s.vendorServices).where(eq(s.vendorServices.vendorId, id)),
      this.db.select().from(s.vendorDocuments).where(eq(s.vendorDocuments.vendorId, id)).orderBy(desc(s.vendorDocuments.createdAt)), this.employees(id),
      this.db.select({ city: s.cities.name, locality: s.localities.name }).from(s.localities).innerJoin(s.cities, eq(s.cities.id, s.localities.cityId)).where(v.localityId ? eq(s.localities.id, v.localityId) : sql`false`),
    ])
    const { userId: _, ...pub } = v
    return { ...pub, city: place[0]?.city ?? '', locality: place[0]?.locality ?? '', sectorIds: sectors.map((x) => x.sectorId), serviceIds: services.map((x) => x.serviceId), documents: documents.map(({ storageKey: _k, vendorId: _v, ...d }) => d), employees }
  }

  private async write(tx: Tx, id: string, d: z.infer<typeof profileInput> & Partial<z.infer<typeof applicationInput>>, set: Partial<typeof s.vendors.$inferInsert> = {}) {
    const { sectorIds, serviceIds, localityId, cityId, ...rest } = d
    let place = {}
    if (localityId || cityId) {
      const [l] = localityId ? await tx.select().from(s.localities).where(eq(s.localities.id, localityId)) : []
      if (!l || (cityId && l.cityId !== cityId)) throw bad('Choose a city and locality from the list.', { localityId: 'Choose a locality.' })
      place = { cityId: l.cityId, localityId: l.id, lat: l.lat, lng: l.lng }
    }
    const values = { ...rest, ...place, ...set }
    if (Object.keys(values).length) await tx.update(s.vendors).set(values).where(eq(s.vendors.id, id))
    if (sectorIds) {
      if ((await tx.select().from(s.sectors).where(inArray(s.sectors.id, sectorIds))).length !== new Set(sectorIds).size) throw bad('Choose sectors from the list.')
      await tx.delete(s.vendorSectors).where(eq(s.vendorSectors.vendorId, id))
      await tx.insert(s.vendorSectors).values([...new Set(sectorIds)].map((sectorId) => ({ vendorId: id, sectorId })))
    }
    if (serviceIds) {
      if ((await tx.select().from(s.services).where(inArray(s.services.id, serviceIds))).length !== new Set(serviceIds).size) throw bad('Choose services from the list.')
      await tx.delete(s.vendorServices).where(eq(s.vendorServices.vendorId, id))
      await tx.insert(s.vendorServices).values([...new Set(serviceIds)].map((serviceId) => ({ vendorId: id, serviceId })))
    }
  }
  private editable(v: { status: VendorStatus; infoRequest: string | null }) { return v.status === 'draft' || v.status === 'rejected' || (v.status === 'pending' && !!v.infoRequest) }
  /** Saves the form and sends it for review in one step. */
  async submit(actor: Actor, id: string, d: z.infer<typeof applicationInput>) {
    await this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(s.vendors).where(eq(s.vendors.id, id)).for('update')
      if (!this.editable(v)) throw conflict('Your application is already being reviewed.')
      const kinds = new Set((await tx.select({ kind: s.vendorDocuments.kind }).from(s.vendorDocuments).where(eq(s.vendorDocuments.vendorId, id))).map((x) => x.kind))
      if (!kinds.has('gst')) throw bad('Upload your GST certificate.', { gstDocument: 'Upload your GST certificate.' })
      if (!kinds.has('aadhaar')) throw bad('Upload your Aadhaar document.', { aadhaarDocument: 'Upload your Aadhaar document.' })
      const again = v.status !== 'draft'
      await this.write(tx, id, d, { status: 'pending', submittedAt: this.clock.now(), rejectionReason: null, infoRequest: null, checklist: {} })
      await logActivity(tx, this.clock.now(), actor, { action: again ? 'vendor resubmitted' : 'vendor applied', vendorId: id, from: v.status, to: 'pending' })
      await this.notes.notify(tx, 'admins', again ? 'Vendor resubmitted' : 'New vendor request', `${d.name} is waiting for verification.`, `/admin/vendor-requests?id=${id}`)
    })
    return this.detail(id)
  }
  async addDocument(id: string, kind: 'gst' | 'aadhaar' | 'other', file?: Express.Multer.File) {
    const v = await this.row(this.db, id)
    if (!this.editable(v)) throw conflict('Documents can be changed only while your application is open.')
    const count = await this.db.$count(s.vendorDocuments, eq(s.vendorDocuments.vendorId, id))
    if (count >= 20) throw bad('You have uploaded the maximum of 20 documents.')
    const saved = await this.storage.save(`vendors/${id}`, file)
    const filename = Buffer.from(file!.originalname, 'latin1').toString('utf8').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(-120)
    const [{ storageKey: _, vendorId: _v, ...doc }] = await this.db.insert(s.vendorDocuments).values({ ...saved, vendorId: id, kind, filename }).returning()
    return doc
  }
  async updateProfile(actor: Actor, id: string, d: z.infer<typeof profileInput>) {
    const v = await this.row(this.db, id)
    if (v.status !== 'approved') throw forbidden(v.status === 'suspended' ? 'Suspended accounts are read-only.' : 'Your account is not approved yet.')
    await this.db.transaction(async (tx) => {
      await this.write(tx, id, d)
      await logActivity(tx, this.clock.now(), actor, { action: 'vendor profile updated', vendorId: id, note: Object.keys(d).join(', ') })
    })
    return this.detail(id)
  }

  employees(vendorId: string) { return this.db.select().from(s.employees).where(eq(s.employees.vendorId, vendorId)).orderBy(desc(s.employees.active), asc(s.employees.name)) }
  async saveEmployee(actor: Actor, vendorId: string, id: string | null, d: Partial<z.infer<typeof employeeInput>>) {
    const v = await this.row(this.db, vendorId)
    if (v.status !== 'approved') throw forbidden('Your account cannot be changed right now.')
    const [e] = id ? (isUuid(id) ? await this.db.update(s.employees).set(d).where(and(eq(s.employees.id, id), eq(s.employees.vendorId, vendorId))).returning() : [])
      : await this.db.insert(s.employees).values({ ...(d as z.infer<typeof employeeInput>), vendorId }).returning()
    if (!e) throw notFound('Technician')
    await logActivity(this.db, this.clock.now(), actor, { action: id ? 'technician updated' : 'technician added', vendorId, note: e.name })
    return e
  }

  // ---------- admin ----------
  adminList(f: { status?: VendorStatus; cityId?: string; q?: string }) {
    return this.db.select({ id: s.vendors.id, name: s.vendors.name, contactName: s.vendors.contactName, mobile: s.vendors.mobile, status: s.vendors.status, active: s.vendors.active, city: s.cities.name, rating: s.vendors.rating, ratingCount: s.vendors.ratingCount, acceptanceRate: s.vendors.acceptanceRate, jobsCompleted: s.vendors.jobsCompleted, submittedAt: s.vendors.submittedAt, infoRequest: s.vendors.infoRequest })
      .from(s.vendors).leftJoin(s.cities, eq(s.cities.id, s.vendors.cityId))
      .where(and(f.status ? eq(s.vendors.status, f.status) : ne(s.vendors.status, 'draft'), f.cityId ? eq(s.vendors.cityId, f.cityId) : undefined, f.q ? ilike(s.vendors.name, `%${f.q.replace(/[%_\\]/g, '\\$&')}%`) : undefined))
      .orderBy(desc(s.vendors.submittedAt), asc(s.vendors.name)).limit(500)
  }
  async setChecklist(id: string, patch: Record<string, boolean>) {
    await this.row(this.db, id)
    await this.db.update(s.vendors).set({ checklist: sql`${s.vendors.checklist} || ${JSON.stringify(patch)}::jsonb` }).where(eq(s.vendors.id, id))
    return this.detail(id)
  }
  async review(actor: Actor, id: string, decision: 'approve' | 'reject' | 'request-info', note = '') {
    await this.row(this.db, id)
    await this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(s.vendors).where(eq(s.vendors.id, id)).for('update'), now = this.clock.now()
      if (v.status !== 'pending') throw conflict('This application is not waiting for review.')
      if (decision === 'approve') {
        if (!Object.keys(VERIFY_CHECKLIST).every((k) => v.checklist[k])) throw bad('Complete all 5 verification checks before approving.')
        await tx.update(s.vendors).set({ status: 'approved', active: true, infoRequest: null }).where(eq(s.vendors.id, id))
        if (!(await tx.$count(s.employees, eq(s.employees.vendorId, id)))) await tx.insert(s.employees).values({ vendorId: id, name: v.contactName, phone: v.mobile, skill: 'Lead technician' })
      } else if (decision === 'reject') await tx.update(s.vendors).set({ status: 'rejected', rejectionReason: note }).where(eq(s.vendors.id, id))
      else await tx.update(s.vendors).set({ infoRequest: note }).where(eq(s.vendors.id, id))
      const to = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'pending'
      await logActivity(tx, now, actor, { action: { approve: 'vendor approved', reject: 'vendor rejected', 'request-info': 'more information requested' }[decision], vendorId: id, from: 'pending', to, note })
      await this.notes.notify(tx, { vendorId: id }, { approve: 'Application approved', reject: 'Application not approved', 'request-info': 'More information needed' }[decision], decision === 'approve' ? 'Your vendor panel is active. Add your technicians to start receiving orders.' : note, decision === 'approve' ? '/vendor' : '/vendor/application')
    })
    return this.detail(id)
  }
  async reactivate(actor: Actor, id: string) {
    await this.row(this.db, id)
    const [v] = await this.db.update(s.vendors).set({ status: 'approved' }).where(and(eq(s.vendors.id, id), eq(s.vendors.status, 'suspended'))).returning()
    if (!v) throw conflict('Only a suspended vendor can be reactivated.')
    await logActivity(this.db, this.clock.now(), actor, { action: 'vendor reactivated', vendorId: id, from: 'suspended', to: 'approved' })
    await this.notes.notify(this.db, { vendorId: id }, 'Account reactivated', 'You can receive orders again.', '/vendor')
    return this.detail(id)
  }
  async documentLink(actor: Actor, docId: string) {
    const [d] = isUuid(docId) ? await this.db.select().from(s.vendorDocuments).where(eq(s.vendorDocuments.id, docId)) : []
    if (!d) throw notFound('Document')
    await logActivity(this.db, this.clock.now(), actor, { action: 'document viewed', vendorId: d.vendorId, note: d.kind })
    return { url: this.storage.link(d.storageKey, d.mime) }
  }
}
