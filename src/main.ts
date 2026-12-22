import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module.js'
import { env } from './common/env.js'
import { setupApp } from './setup.js'

const app = setupApp(await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true }))
await app.listen(env().PORT)
