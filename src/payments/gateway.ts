import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { env } from '../common/env.js'

export const GATEWAY = Symbol('GATEWAY')
export type Captured = { paymentId: string; orderId: string; amount: number; method: string }
export interface PaymentGateway {
  name: 'razorpay' | 'fake'
  /** Safe to send to the browser. */
  publicKey: string
  createOrder(amount: number, receipt: string): Promise<string>
  /** Checks the browser's signature and asks the gateway what was really paid. */
  verify(input: { orderId: string; paymentId: string; signature: string }): Promise<Captured | undefined>
  checkWebhook(raw: Buffer, signature: string): boolean
  /** Must be safe to repeat with the same refundId. */
  refund(paymentId: string, amount: number, refundId: string): Promise<string>
}
const hmac = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export class RazorpayGateway implements PaymentGateway {
  name = 'razorpay' as const
  publicKey = env().RAZORPAY_KEY_ID
  private async call(path: string, body?: unknown) {
    const res = await fetch(`https://api.razorpay.com/v1${path}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Basic ${Buffer.from(`${env().RAZORPAY_KEY_ID}:${env().RAZORPAY_KEY_SECRET}`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json: any = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`Razorpay ${res.status}: ${json?.error?.description ?? 'request failed'}`)
    return json
  }
  async createOrder(amount: number, receipt: string) { return (await this.call('/orders', { amount, currency: 'INR', receipt, payment_capture: true })).id as string }
  async verify({ orderId, paymentId, signature }: { orderId: string; paymentId: string; signature: string }) {
    if (!same(signature, hmac(env().RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`))) return undefined
    const p = await this.call(`/payments/${encodeURIComponent(paymentId)}`)
    if (p.order_id !== orderId || p.status !== 'captured' || p.currency !== 'INR') return undefined
    return { paymentId: p.id, orderId, amount: p.amount, method: p.method ?? '' }
  }
  checkWebhook(raw: Buffer, signature: string) { return same(signature, hmac(env().RAZORPAY_WEBHOOK_SECRET, raw)) }
  async refund(paymentId: string, amount: number, refundId: string) {
    // If an earlier try timed out it may still have worked, so look for it first.
    const past = await this.call(`/payments/${encodeURIComponent(paymentId)}/refunds?count=100`)
    const done = past.items?.find((r: any) => r.receipt === refundId)
    return (done ?? (await this.call(`/payments/${encodeURIComponent(paymentId)}/refund`, { amount, speed: 'normal', receipt: refundId }))).id as string
  }
}

/** For development and staging. Never moves money, and env.ts refuses it in production. */
export class FakeGateway implements PaymentGateway {
  name = 'fake' as const
  publicKey = 'fake'
  refundsFail = false
  async createOrder(amount: number) { return `order_fake_${amount}_${randomUUID()}` }
  static sign(orderId: string, paymentId: string) { return hmac(env().APP_SECRET, `${orderId}|${paymentId}`) }
  async verify({ orderId, paymentId, signature }: { orderId: string; paymentId: string; signature: string }) {
    if (signature !== 'fake-ok' && !same(signature, FakeGateway.sign(orderId, paymentId))) return undefined
    return { paymentId, orderId, amount: Number(orderId.split('_')[2]), method: 'test' }
  }
  checkWebhook(raw: Buffer, signature: string) { return same(signature, hmac(env().APP_SECRET, raw)) }
  async refund(_paymentId: string, _amount: number, refundId: string) { if (this.refundsFail) throw new Error('gateway down'); return `rfnd_fake_${refundId}` }
}
