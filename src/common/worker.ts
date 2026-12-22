import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common'
import { AuthService } from '../auth/auth.service.js'
import { WorkflowService } from '../bookings/workflow.service.js'
import { Outbox } from '../notifications/outbox.js'
import { PaymentsService } from '../payments/payments.service.js'
import { env } from './env.js'

/** Runs everything that is due. All state lives in PostgreSQL, so a restart loses nothing. */
@Injectable()
export class Worker implements OnApplicationBootstrap, OnApplicationShutdown {
  private log = new Logger('Worker')
  private stopped = false
  private loops: Promise<void>[] = []
  constructor(@Inject(WorkflowService) private flow: WorkflowService, @Inject(Outbox) private outbox: Outbox, @Inject(PaymentsService) private pay: PaymentsService, @Inject(AuthService) private auth: AuthService) {}

  onApplicationBootstrap() {
    if (env().APP_ENV === 'test') return
    this.loops = [
      this.every(2000, () => this.flow.runDeadlines()), this.every(2000, async () => { while (!this.stopped && (await this.outbox.sendNext())); }),
      this.every(5000, async () => { while (!this.stopped && (await this.pay.sendNextRefund())); }), this.every(60_000, () => this.flow.retryUnmatched()), this.every(3600_000, () => this.auth.cleanUp()),
    ]
  }
  // Each job has its own loop, so slow email cannot delay reassignment.
  private async every(ms: number, job: () => Promise<unknown>) {
    while (!this.stopped) {
      try { await job() } catch (e: any) { this.log.error(`Job failed: ${e?.cause?.message ?? e?.name}`, String(e?.stack ?? '').split('\n').filter((l: string) => l.trim().startsWith('at ')).slice(0, 5).join('\n')) }
      for (let t = 0; t < ms && !this.stopped; t += 500) await new Promise((r) => setTimeout(r, Math.min(500, ms - t)))
    }
  }
  async onApplicationShutdown() { this.stopped = true; await Promise.all(this.loops) }
}
