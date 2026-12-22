import { z } from 'zod'

const schema = z.object({
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
  DATABASE_URL: z.string().min(1),
  APP_SECRET: z.string().min(32),
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000').transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),
  WEB_URL: z.string().default('http://localhost:3000'),
  SMTP_URL: z.string().default(''),
  MAIL_FROM: z.string().default('HVAC Platform <no-reply@example.com>'),
  PAYMENT_GATEWAY: z.enum(['razorpay', 'fake']).default('fake'),
  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
  STORAGE: z.enum(['local', 's3']).default('local'),
  UPLOAD_DIR: z.string().default('./uploads'),
  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('ap-south-1'),
  S3_BUCKET: z.string().default(''),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
}).superRefine((e, ctx) => {
  const need = (key: keyof typeof e, why: string) => { if (!e[key]) ctx.addIssue({ code: 'custom', path: [key], message: why }) }
  if (e.APP_ENV === 'production' && e.PAYMENT_GATEWAY === 'fake') ctx.addIssue({ code: 'custom', path: ['PAYMENT_GATEWAY'], message: 'the fake gateway is not allowed in production' })
  if (e.APP_ENV === 'production' || e.APP_ENV === 'staging') need('SMTP_URL', 'required because signup OTPs are emailed')
  if (e.PAYMENT_GATEWAY === 'razorpay') for (const k of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'] as const) need(k, 'required when PAYMENT_GATEWAY=razorpay')
  if (e.STORAGE === 's3') for (const k of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) need(k, 'required when STORAGE=s3')
})
export type Env = z.infer<typeof schema>

export function parseEnv(source: Record<string, string | undefined>): Env {
  const r = schema.safeParse(source)
  if (!r.success) throw new Error('Invalid environment:\n' + r.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n'))
  return r.data
}
let cached: Env | undefined
export const env = (): Env => (cached ??= parseEnv(process.env))
