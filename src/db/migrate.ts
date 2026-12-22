import path from 'node:path'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { makeDb, makePool } from './db.js'

const pool = makePool()
await migrate(makeDb(pool), { migrationsFolder: path.resolve('drizzle') })
await pool.end()
console.log('Migrations are up to date.')
