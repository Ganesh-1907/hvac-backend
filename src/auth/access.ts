import { type CanActivate, createParamDecorator, type ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Request } from 'express'
import type { Actor } from '../common/activity.js'
import { env } from '../common/env.js'
import { AppError, forbidden } from '../common/errors.js'
import type { Role } from '../db/schema.js'
import { AuthService } from './auth.service.js'

export type CurrentUser = { userId: string; email: string; role: Role; sessionId: string; customerId?: string; vendorId?: string; name: string; tours: Record<string, string> }
export const ACCESS = 'access'
/** Every route must carry one of these. A route with neither is refused. */
export const Public = () => SetMetadata(ACCESS, 'public')
export const Roles = (...roles: Role[]) => SetMetadata(ACCESS, roles)
export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user as CurrentUser)
export const actorOf = (u: CurrentUser): Actor => ({ userId: u.userId, label: u.role === 'admin' ? 'Super Admin' : `${u.role === 'vendor' ? 'Vendor' : 'Customer'} · ${u.name}` })

export const COOKIE = 'hvac_session'
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(@Inject(Reflector) private reflector: Reflector, @Inject(AuthService) private auth: AuthService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request & { user?: CurrentUser }>()
    const access = this.reflector.getAllAndOverride<'public' | Role[] | undefined>(ACCESS, [ctx.getHandler(), ctx.getClass()])
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined
    const cookie = bearer ? undefined : (req.cookies?.[COOKIE] as string | undefined)
    if (!SAFE.has(req.method)) {
      const origin = req.headers.origin
      if (origin ? !env().ALLOWED_ORIGINS.includes(origin) : !!cookie) throw forbidden('This request came from an unknown website.')
    }
    if (access === 'public') return true
    if (!access) throw forbidden()
    const token = bearer ?? cookie
    req.user = token ? await this.auth.userFromToken(token, bearer ? 'app' : 'web') : undefined
    if (!req.user) throw new AppError(401, 'signed_out', 'Please sign in to continue.')
    if (!access.includes(req.user.role)) throw forbidden()
    return true
  }
}
