import { ModulesContainer, Reflector } from '@nestjs/core'
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { ACCESS } from '../src/auth/access.js'
import { ORIGIN, startApp, type T } from './helpers.js'

/** Who may call each route, written down by hand. A new route fails this test until it is added here on purpose. */
const EXPECTED = `
DELETE /api/booking-drafts/current customer
GET /api/admin/activity-log admin
GET /api/admin/analytics/customers admin
GET /api/admin/analytics/overview admin
GET /api/admin/analytics/ranking admin
GET /api/admin/analytics/turnover admin
GET /api/admin/analytics/vendor admin
GET /api/admin/analytics/vendor-network admin
GET /api/admin/bookings admin
GET /api/admin/bookings/:n admin
GET /api/admin/bookings/:n/candidates admin
GET /api/admin/cities admin
GET /api/admin/commission admin
GET /api/admin/feedback admin
GET /api/admin/services admin
GET /api/admin/settlements admin
GET /api/admin/settings admin
GET /api/admin/vendor-documents/:id/url admin
GET /api/admin/vendors admin
GET /api/admin/vendors/:id admin
GET /api/auth/me customer,vendor,admin
GET /api/booking-drafts/current customer
GET /api/bookings customer
GET /api/bookings/:n customer
GET /api/bookings/:n/cancel-preview customer
GET /api/bookings/:n/invoice.pdf customer,vendor,admin
GET /api/bookings/:n/reschedule-preview customer
GET /api/cities public
GET /api/customer/profile customer
GET /api/files/:token public
GET /api/health public
GET /api/notifications customer,vendor,admin
GET /api/sectors public
GET /api/sectors/:id/services public
GET /api/settings/public public
GET /api/slots public
GET /api/vendor/analytics vendor
GET /api/vendor/calendar vendor
GET /api/vendor/checklist vendor
GET /api/vendor/commission vendor
GET /api/vendor/employees vendor
GET /api/vendor/feedback vendor
GET /api/vendor/orders vendor
GET /api/vendor/orders/:n vendor
GET /api/vendor/profile vendor
PATCH /api/admin/cities/:id admin
PATCH /api/admin/feedback/:id admin
PATCH /api/admin/sectors/:id admin
PATCH /api/admin/services/:id admin
PATCH /api/admin/settings admin
PATCH /api/admin/vendors/:id/checklist admin
PATCH /api/auth/me/tours customer,vendor,admin
PATCH /api/customer/profile customer
PATCH /api/vendor/employees/:id vendor
PATCH /api/vendor/profile vendor
POST /api/admin/bookings/:n/cancel admin
POST /api/admin/bookings/:n/reassign admin
POST /api/admin/cities admin
POST /api/admin/cities/:id/localities admin
POST /api/admin/refunds/:id/retry admin
POST /api/admin/sectors admin
POST /api/admin/services admin
POST /api/admin/settlements admin
POST /api/admin/vendors/:id/approve admin
POST /api/admin/vendors/:id/reactivate admin
POST /api/admin/vendors/:id/reject admin
POST /api/admin/vendors/:id/request-info admin
POST /api/admin/vendors/:id/suspend admin
POST /api/auth/forgot-password public
POST /api/auth/login public
POST /api/auth/logout customer,vendor,admin
POST /api/auth/register/customer public
POST /api/auth/register/vendor public
POST /api/auth/resend-otp public
POST /api/auth/reset-password public
POST /api/auth/token/refresh public
POST /api/auth/verify-otp public
POST /api/availability public
POST /api/bookings customer
POST /api/bookings/:n/adjustment/respond customer
POST /api/bookings/:n/cancel customer
POST /api/bookings/:n/feedback customer
POST /api/bookings/:n/payments customer
POST /api/bookings/:n/repair/respond customer
POST /api/bookings/:n/reschedule customer
POST /api/notifications/read customer,vendor,admin
POST /api/payments/verify customer
POST /api/payments/webhook public
POST /api/pricing/quote public
POST /api/vendor/documents vendor
POST /api/vendor/employees vendor
POST /api/vendor/employees/:id/active vendor
POST /api/vendor/orders/:n/accept vendor
POST /api/vendor/orders/:n/adjustment vendor
POST /api/vendor/orders/:n/withdraw-quote vendor
POST /api/vendor/orders/:n/assign vendor
POST /api/vendor/orders/:n/complete vendor
POST /api/vendor/orders/:n/on-the-way vendor
POST /api/vendor/orders/:n/photos vendor
POST /api/vendor/orders/:n/reject vendor
POST /api/vendor/orders/:n/repair vendor
POST /api/vendor/orders/:n/start vendor
PUT /api/booking-drafts/current customer
PUT /api/vendor/application vendor
`.trim().split('\n').sort()

const VERBS = ['get', 'post', 'put', 'delete', 'patch'] as const
type Route = { verb: (typeof VERBS)[number]; path: string; access: 'public' | string[] | undefined }
let t: T, routes: Route[]
beforeAll(async () => {
  t = await startApp()
  const reflector = t.app.get(Reflector)
  const controllers = [...t.app.get(ModulesContainer).values()].flatMap((m) => [...m.controllers.values()])
  routes = controllers.flatMap(({ metatype }: any) => Object.getOwnPropertyNames(metatype.prototype).flatMap((name) => {
    const fn = metatype.prototype[name]
    const verb = typeof fn === 'function' && name !== 'constructor' ? Reflect.getMetadata(METHOD_METADATA, fn) : undefined
    if (verb === undefined) return []
    const path = `/api/${Reflect.getMetadata(PATH_METADATA, metatype)}/${Reflect.getMetadata(PATH_METADATA, fn)}`.replace(/\/+/g, '/').replace(/\/$/, '')
    return [{ verb: VERBS[verb], path, access: reflector.getAllAndOverride(ACCESS, [fn, metatype]) } as Route]
  }))
})
afterAll(() => t.stop())

it('every route is on the reviewed access list', () => {
  expect(routes.map((r) => `${r.verb.toUpperCase()} ${r.path} ${Array.isArray(r.access) ? r.access.join(',') : r.access}`).sort()).toEqual(EXPECTED)
})
it('refuses signed-out visitors and other roles on every protected route', async () => {
  const agents = { customer: await t.customer(), vendor: await t.vendor('v@test.in'), admin: await t.admin() }
  const wrong: string[] = []
  for (const r of routes) {
    if (r.access === 'public') continue
    const url = r.path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000')
    const out = await request(t.app.getHttpServer())[r.verb](url).set('Origin', ORIGIN)
    if (out.status !== 401) wrong.push(`signed out ${r.verb} ${url}: ${out.status}`)
    for (const [role, a] of Object.entries(agents)) if (!r.access!.includes(role)) {
      const res = await a[r.verb](url)
      if (res.status !== 403) wrong.push(`${role} ${r.verb} ${url}: ${res.status}`)
    }
  }
  expect(wrong).toEqual([])
})
