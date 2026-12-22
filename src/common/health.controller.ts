import { Controller, Get, Inject } from '@nestjs/common'
import type pg from 'pg'
import { Public } from '../auth/access.js'
import { POOL } from '../db/db.js'
import { AppError } from './errors.js'

@Controller('health')
export class HealthController {
  constructor(@Inject(POOL) private pool: pg.Pool) {}
  @Public() @Get() async get() {
    try { await this.pool.query('select 1') } catch { throw new AppError(503, 'db_down', 'The database is not reachable.') }
    return { status: 'ok', db: 'up' }
  }
}
