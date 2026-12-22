import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module.js'
import { env } from './common/env.js'
import { setupApp } from './setup.js'

const app = setupApp(await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true }))
// The website keeps its connections open and asks for news every 15 seconds. Node closes idle ones after 5,
// and a request sent at that moment fails. These must stay open longer than any proxy in front waits.
const server = app.getHttpServer()
server.keepAliveTimeout = 75_000
server.headersTimeout = 80_000
await app.listen(env().PORT)
