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
import { AnalyticsController, AnalyticsService } from './analytics/analytics.controller.js'
import { AdminBookingsController, CustomerBookingsController, InvoiceController, VendorOrdersController } from './bookings/bookings.controller.js'
import { MatchingService } from './bookings/matching.service.js'
import { ViewsService } from './bookings/views.service.js'
import { WorkflowService } from './bookings/workflow.service.js'
import { FilesController, Storage } from './common/storage.js'
import { Worker } from './common/worker.js'
import { FeedbackController, FeedbackService } from './feedback/feedback.controller.js'
import { NotificationsService } from './notifications/notifications.service.js'
import { FakeGateway, GATEWAY, RazorpayGateway } from './payments/gateway.js'
import { InvoicesService } from './payments/invoices.service.js'
import { PaymentsController } from './payments/payments.controller.js'
import { PaymentsService } from './payments/payments.service.js'
import { AdminVendorsController, VendorController } from './vendors/vendors.controller.js'
import { VendorsService } from './vendors/vendors.service.js'
import { ConsoleMailer, MAILER, Outbox, SmtpMailer } from './notifications/outbox.js'

@Module({
  controllers: [HealthController, AuthController, CatalogController, FilesController, InvoiceController, CustomerBookingsController, VendorOrdersController, AdminBookingsController, VendorController, AdminVendorsController, PaymentsController, FeedbackController, AnalyticsController],
  providers: [
    { provide: POOL, useFactory: makePool }, { provide: DB, useFactory: makeDb, inject: [POOL] },
    { provide: MAILER, useFactory: () => (env().SMTP_URL ? new SmtpMailer() : new ConsoleMailer()) },
    { provide: GATEWAY, useFactory: () => (env().PAYMENT_GATEWAY === 'razorpay' ? new RazorpayGateway() : new FakeGateway()) },
    { provide: APP_GUARD, useClass: AccessGuard }, { provide: APP_FILTER, useClass: ErrorFilter },
    Clock, Outbox, AuthService, CatalogService, Storage, NotificationsService, MatchingService, InvoicesService, WorkflowService, ViewsService, VendorsService, PaymentsService, FeedbackService, AnalyticsService, Worker,
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private pool: pg.Pool) {}
  async onApplicationShutdown() { await this.pool.end() }
}
