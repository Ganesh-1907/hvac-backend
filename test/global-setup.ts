import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

/** One migrated database per test worker (hvac_test_1 … hvac_test_4), so files run in parallel. */
export default async function () {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://hvac:hvac@localhost:5432/hvac_test')
  const name = url.pathname.slice(1)
  if (!/^\w*test\w*$/.test(name)) throw new Error('Refusing to wipe a database without "test" in its name.')
  const pool = new pg.Pool({ connectionString: url.href })
  await pool.query('drop schema public cascade; create schema public; drop schema if exists drizzle cascade')
  await migrate(drizzle(pool), { migrationsFolder: 'drizzle' })
  await pool.end()
  const root = new URL(url); root.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: root.href })
  await admin.connect()
  for (let i = 1; i <= 4; i++) {
    await admin.query(`drop database if exists ${name}_${i} with (force)`)
    await admin.query(`create database ${name}_${i} template ${name}`)
  }
  await admin.end()
}
