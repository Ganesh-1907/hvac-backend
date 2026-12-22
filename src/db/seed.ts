import { makeDb, makePool } from './db.js'
import { seedReference } from './seed-reference.js'

const pool = makePool()
await seedReference(makeDb(pool))
await pool.end()
console.log('Sectors, services, cities and default settings are ready.')
