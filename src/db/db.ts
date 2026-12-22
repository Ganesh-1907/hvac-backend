import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { env } from '../common/env.js'
import * as schema from './schema.js'

export const DB = Symbol('DB')
export const POOL = Symbol('POOL')
export const makePool = () => new pg.Pool({ connectionString: env().DATABASE_URL, max: 15, connectionTimeoutMillis: 5000 })
export const makeDb = (pool: pg.Pool) => drizzle(pool, { schema })
export type Db = ReturnType<typeof makeDb>
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
export type Q = Db | Tx

/** True when a write broke the named unique index. */
export const isUniqueError = (e: any, name?: string): boolean => {
  const x = e?.code ? e : e?.cause
  return x?.code === '23505' && (!name || x.constraint === name)
}
