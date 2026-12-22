import { CITIES, DEFAULT_SETTINGS, SECTORS, SERVICES } from '../catalog/reference-data.js'
import type { Db } from './db.js'
import * as s from './schema.js'

/** Adds missing reference data only. Anything an admin has edited stays as it is. */
export async function seedReference(db: Db) {
  await db.transaction(async (tx) => {
    await tx.insert(s.settings).values({ id: 1, data: DEFAULT_SETTINGS }).onConflictDoNothing()
    await tx.insert(s.sectors).values(SECTORS.map((x, sort) => ({ ...x, sort }))).onConflictDoNothing()
    for (const [sort, { rupees, sectors, ...x }] of SERVICES.entries()) {
      const added = await tx.insert(s.services).values({ ...x, price: rupees * 100, sort }).onConflictDoNothing().returning()
      if (added.length) await tx.insert(s.serviceSectors).values(sectors.map((sectorId) => ({ serviceId: x.id, sectorId })))
    }
    for (const [sort, { localities, ...c }] of CITIES.entries()) {
      const added = await tx.insert(s.cities).values({ ...c, sort }).onConflictDoNothing().returning()
      if (added.length) await tx.insert(s.localities).values(localities.map(([name, lat, lng]) => ({ cityId: c.id, name, lat, lng })))
    }
  })
}
