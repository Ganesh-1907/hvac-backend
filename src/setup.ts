import type { NestExpressApplication } from '@nestjs/platform-express'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import { env } from './common/env.js'

export function setupApp(app: NestExpressApplication) {
  app.setGlobalPrefix('api')
  app.set('trust proxy', env().TRUST_PROXY)
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }))
  app.use(cookieParser())
  app.enableCors({ origin: env().ALLOWED_ORIGINS, credentials: true, allowedHeaders: ['Content-Type', 'Authorization', 'X-Client'],
    // The phone app is another origin. Without this, every refresh would ask for permission first.
    maxAge: 86_400 })
  app.enableShutdownHooks()
  return app
}
