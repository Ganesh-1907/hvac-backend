import { Inject, Injectable } from '@nestjs/common'
import { asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { type Actor, logActivity } from '../common/activity.js'
import { bad, notFound } from '../common/errors.js'
import { Clock } from '../common/time.js'
import { zPaise, zText } from '../common/validators.js'
import { DB, type Db, type Q } from '../db/db.js'
import * as s from '../db/schema.js'
import { SECTOR_ICONS } from './reference-data.js'

const pct = z.number().min(0, 'Percentages must be between 0 and 100.').max(100, 'Percentages must be between 0 and 100.')
const minutes = z.number().int().min(1, 'Enter at least 1 minute.').max(1440)
const hours = z.number().int().min(0).max(720)
export const settingsPatch = z.strictObject({
  commissionMode: z.enum(['global', 'service', 'vendor']), commissionRate: pct, serviceRates: z.record(z.string(), pct), vendorRates: z.record(z.string(), pct), commissionOnRepairs: z.boolean(),
  paymentFlow: z.enum(['A', 'B']), acceptWindowMin: minutes, assignmentWindowMin: minutes, defaultRadiusKm: z.number().int().min(1).max(500), gstPct: pct, unpaidHoldMin: minutes,
  freeRescheduleHours: hours, rescheduleFee: z.number().int().min(0, 'The fee cannot be negative.').max(10_000_000), freeCancelHours: hours, lateCancelRefundPct: pct, afterAcceptRefundPct: pct, ratesConfirmed: z.boolean(),
}).partial()
export const serviceInput = z.object({
  name: zText('Name'), unit: zText('Unit', 60), price: zPaise, active: z.boolean(), equipment: z.array(zText('Equipment type', 80)).min(1, 'Add at least one equipment type.').max(30),
  sizes: z.record(z.string().min(1).max(30), z.number().positive().max(100)).nullable(), qtyLabel: zText('Quantity label', 80), sectorIds: z.array(z.string()).min(1, 'Choose at least one sector.'),
})
const sectorFields = z.strictObject({
  name: zText('Name', 80), short: zText('Short name', 30), icon: z.enum(SECTOR_ICONS), enabled: z.boolean(), factor: z.number().positive('Enter a number above 0.').max(10, 'Enter 10 or less.'),
  description: zText('Description', 300), exclusion: z.string().trim().max(500).nullable(),
})
export const sectorInput = sectorFields.extend({ icon: z.enum(SECTOR_ICONS).default('Building2'), enabled: z.boolean().default(true), factor: sectorFields.shape.factor.default(1), exclusion: sectorFields.shape.exclusion.default(null) })
export const sectorPatch = sectorFields.partial()
export const cityInput = z.object({ name: zText('City', 80), state: zText('State', 80), stateCode: z.string().regex(/^\d{2}$/, 'Enter the 2-digit GST state code.'), lat: z.number().min(6).max(38), lng: z.number().min(68).max(98), active: z.boolean().default(true) })
export const localityInput = z.object({ name: zText('Locality', 80), lat: z.number().min(6).max(38), lng: z.number().min(68).max(98) })
const slug = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)

@Injectable()
export class CatalogService {
  constructor(@Inject(DB) private db: Db, @Inject(Clock) private clock: Clock) {}

  async settings(q: Q = this.db) { return (await q.select().from(s.settings).where(eq(s.settings.id, 1)))[0].data }
  async publicSettings() {
    const { paymentFlow, gstPct, ratesConfirmed, acceptWindowMin, assignmentWindowMin, freeRescheduleHours, freeCancelHours, rescheduleFee, afterAcceptRefundPct, lateCancelRefundPct, defaultRadiusKm } = await this.settings()
    return { paymentFlow, gstPct, ratesConfirmed, acceptWindowMin, assignmentWindowMin, freeRescheduleHours, freeCancelHours, rescheduleFee, afterAcceptRefundPct, lateCancelRefundPct, defaultRadiusKm }
  }
  async updateSettings(actor: Actor, patch: z.infer<typeof settingsPatch>) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(s.settings).where(eq(s.settings.id, 1)).for('update')
      const next = { ...row.data, ...patch }
      const changes = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => JSON.stringify(row.data[k]) !== JSON.stringify(next[k]))
      await tx.update(s.settings).set({ data: next }).where(eq(s.settings.id, 1))
      for (const k of changes) await logActivity(tx, this.clock.now(), actor, { action: 'setting changed', from: JSON.stringify(row.data[k]), to: JSON.stringify(next[k]), note: k })
      return next
    })
  }

  sectors() { return this.db.select().from(s.sectors).orderBy(asc(s.sectors.sort), asc(s.sectors.name)) }
  async sector(id: string, q: Q = this.db) {
    const [x] = await q.select().from(s.sectors).where(eq(s.sectors.id, id))
    if (!x) throw notFound('Sector')
    return x
  }
  private async sectorNameFree(name: string, except?: string) {
    if ((await this.sectors()).some((x) => x.id !== except && x.name.toLowerCase() === name.toLowerCase())) throw bad('That sector already exists.', { name: 'That sector already exists.' })
  }
  async addSector(actor: Actor, input: z.infer<typeof sectorInput>) {
    await this.sectorNameFree(input.name)
    const base = slug(input.name) || 'sector', taken = new Set((await this.sectors()).map((x) => x.id))
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
    const [x] = await this.db.insert(s.sectors).values({ ...input, id, sort: 100 }).onConflictDoNothing().returning()
    if (!x) throw bad('That sector already exists.', { name: 'That sector already exists.' })
    await logActivity(this.db, this.clock.now(), actor, { action: 'sector added', note: x.name })
    return x
  }
  async updateSector(actor: Actor, id: string, patch: z.infer<typeof sectorPatch>) {
    await this.sector(id)
    if (patch.name) await this.sectorNameFree(patch.name, id)
    if (Object.keys(patch).length) await this.db.update(s.sectors).set(patch).where(eq(s.sectors.id, id))
    await logActivity(this.db, this.clock.now(), actor, { action: 'sector updated', note: `${id}: ${JSON.stringify(patch)}` })
    return this.sector(id)
  }

  async services(q: Q = this.db) {
    const [rows, tags] = [await q.select().from(s.services).orderBy(asc(s.services.sort), asc(s.services.name)), await q.select().from(s.serviceSectors)]
    return rows.map((r) => ({ ...r, sectorIds: tags.filter((t) => t.serviceId === r.id).map((t) => t.sectorId) }))
  }
  async sectorServices(sectorId: string) {
    await this.sector(sectorId)
    return (await this.services()).filter((x) => x.active && x.sectorIds.includes(sectorId))
  }
  async saveService(actor: Actor, id: string | null, input: Partial<z.infer<typeof serviceInput>>) {
    const { sectorIds, ...data } = input
    return this.db.transaction(async (tx) => {
      if (sectorIds) {
        const known = new Set((await tx.select({ id: s.sectors.id }).from(s.sectors)).map((x) => x.id))
        if (sectorIds.some((x) => !known.has(x))) throw bad('Choose sectors from the list.')
      }
      let serviceId = id
      if (id) {
        const [old] = await tx.select().from(s.services).where(eq(s.services.id, id))
        if (!old) throw notFound('Service')
        if (Object.keys(data).length) await tx.update(s.services).set(data).where(eq(s.services.id, id))
      } else {
        const base = slug(data.name!) || 'service'
        const taken = new Set((await tx.select({ id: s.services.id }).from(s.services)).map((x) => x.id))
        serviceId = base
        for (let n = 2; taken.has(serviceId); n++) serviceId = `${base}-${n}`
        await tx.insert(s.services).values({ ...(data as Required<typeof data>), id: serviceId, sort: 100 })
      }
      if (sectorIds) {
        await tx.delete(s.serviceSectors).where(eq(s.serviceSectors.serviceId, serviceId!))
        await tx.insert(s.serviceSectors).values([...new Set(sectorIds)].map((sectorId) => ({ serviceId: serviceId!, sectorId })))
      }
      await logActivity(tx, this.clock.now(), actor, { action: id ? 'service updated' : 'service added', note: `${serviceId}: ${Object.keys(input).join(', ')}` })
      return (await this.services(tx)).find((x) => x.id === serviceId)!
    })
  }

  async cities(all = false) {
    const [rows, locs] = await Promise.all([this.db.select().from(s.cities).orderBy(asc(s.cities.sort), asc(s.cities.name)), this.db.select().from(s.localities).orderBy(asc(s.localities.name))])
    return rows.filter((c) => all || c.active).map((c) => ({ ...c, localities: locs.filter((l) => l.cityId === c.id).map(({ id, name, lat, lng }) => ({ id, name, lat, lng })) }))
  }
  async addCity(actor: Actor, input: z.infer<typeof cityInput>) {
    const [c] = await this.db.insert(s.cities).values({ ...input, id: slug(input.name), sort: 100 }).onConflictDoNothing().returning()
    if (!c) throw bad('That city already exists.', { name: 'That city already exists.' })
    await logActivity(this.db, this.clock.now(), actor, { action: 'city added', note: c.name })
    return { ...c, localities: [] }
  }
  async updateCity(actor: Actor, id: string, patch: { active?: boolean }) {
    const [c] = await this.db.update(s.cities).set({ active: patch.active }).where(eq(s.cities.id, id)).returning()
    if (!c) throw notFound('City')
    await logActivity(this.db, this.clock.now(), actor, { action: 'city updated', note: `${c.name}: ${patch.active ? 'open' : 'closed'}` })
    return c
  }
  async addLocality(actor: Actor, cityId: string, input: z.infer<typeof localityInput>) {
    const [c] = await this.db.select().from(s.cities).where(eq(s.cities.id, cityId))
    if (!c) throw notFound('City')
    const [l] = await this.db.insert(s.localities).values({ ...input, cityId }).onConflictDoNothing().returning()
    if (!l) throw bad('That locality already exists.', { name: 'That locality already exists.' })
    await logActivity(this.db, this.clock.now(), actor, { action: 'locality added', note: `${l.name}, ${c.name}` })
    return l
  }
}
