import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common'
import { APP_FILTER, APP_GUARD } from '@nestjs/core'
import type pg from 'pg'
import { AccessGuard } from './auth/access.js'
import { AuthController } from './auth/auth.controller.js'
import { AuthService } from './auth/auth.service.js'
import { CatalogController } from './catalog/catalog.controller.js'
import { CatalogService } from './catalog/catalog.service.js'
import { env } from './common/env.js'
import { ErrorFilter } from './common/errors.js'
import { HealthController } from './common/health.controller.js'
import { Clock } from './common/time.js'
import { DB, makeDb, makePool, POOL } from './db/db.js'
import { ConsoleMailer, MAILER, Outbox, SmtpMailer } from './notifications/outbox.js'

@Module({
  controllers: [HealthController, AuthController, CatalogController],
  providers: [
    { provide: POOL, useFactory: makePool }, { provide: DB, useFactory: makeDb, inject: [POOL] },
    { provide: MAILER, useFactory: () => (env().SMTP_URL ? new SmtpMailer() : new ConsoleMailer()) },
    { provide: APP_GUARD, useClass: AccessGuard }, { provide: APP_FILTER, useClass: ErrorFilter },
    Clock, Outbox, AuthService, CatalogService,
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private pool: pg.Pool) {}
  async onApplicationShutdown() { await this.pool.end() }
}
