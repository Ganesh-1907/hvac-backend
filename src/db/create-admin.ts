import { hashPassword } from '../auth/auth.service.js'
import { parse } from '../common/errors.js'
import { zEmail, zPassword } from '../common/validators.js'
import { makeDb, makePool } from './db.js'
import { users } from './schema.js'

// Usage: ADMIN_EMAIL=... ADMIN_PASSWORD=... pnpm admin:create
const email = parse(zEmail, process.env.ADMIN_EMAIL ?? ''), password = parse(zPassword, process.env.ADMIN_PASSWORD ?? '')
const pool = makePool()
const added = await makeDb(pool).insert(users).values({ email, passwordHash: await hashPassword(password), role: 'admin', emailVerifiedAt: new Date() }).onConflictDoNothing().returning()
await pool.end()
console.log(added.length ? 'Super admin created.' : 'That email already has an account. Nothing was changed.')
