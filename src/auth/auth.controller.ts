import { Body, Controller, Get, HttpCode, Inject, Ip, Patch, Post, Req, Res } from '@nestjs/common'
import type { CookieOptions, Request, Response } from 'express'
import { z } from 'zod'
import { env } from '../common/env.js'
import { parse } from '../common/errors.js'
import { zEmail, zPassword, zPhone, zText } from '../common/validators.js'
import { COOKIE, type CurrentUser, Me, Public, Roles } from './access.js'
import { AuthService, type SignIn } from './auth.service.js'

const register = z.object({ email: zEmail, password: zPassword, companyName: zText('Company name', 200, 2), contactName: zText('Contact name', 120, 2), phone: zPhone })
const code = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.')
const cookieOptions = (): CookieOptions => ({ httpOnly: true, sameSite: 'lax', secure: ['staging', 'production'].includes(env().APP_ENV), path: '/' })
const clientOf = (req: Request) => (req.headers['x-client'] === 'app' ? 'app' as const : 'web' as const)

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService) {}

  private reply(req: Request, res: Response, s: SignIn) {
    if (clientOf(req) === 'app') return { accessToken: s.token, refreshToken: s.refreshToken, expiresAt: s.expiresAt }
    res.cookie(COOKIE, s.token, { ...cookieOptions(), expires: s.expiresAt })
    return { ok: true }
  }
  @Public() @Post('register/customer') async customer(@Body() b: unknown, @Ip() ip: string) { await this.auth.register('customer', parse(register, b), ip); return { ok: true } }
  @Public() @Post('register/vendor') async vendor(@Body() b: unknown, @Ip() ip: string) { await this.auth.register('vendor', parse(register, b), ip); return { ok: true } }
  @Public() @Post('verify-otp') @HttpCode(200) async verify(@Body() b: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const d = parse(z.object({ email: zEmail, code, password: z.string().min(1, 'Enter your password.').max(200) }), b)
    return this.reply(req, res, await this.auth.verifySignup(d.email, d.code, d.password, clientOf(req)))
  }
  @Public() @Post('resend-otp') @HttpCode(200) async resend(@Body() b: unknown) { await this.auth.sendOtp(parse(z.object({ email: zEmail }), b).email, 'signup', true); return { ok: true } }
  @Public() @Post('login') @HttpCode(200) async login(@Body() b: unknown, @Ip() ip: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const d = parse(z.object({ email: zEmail, password: z.string().min(1, 'Enter your password.').max(200) }), b)
    return this.reply(req, res, await this.auth.login(d.email, d.password, ip, clientOf(req)))
  }
  @Public() @Post('token/refresh') @HttpCode(200) async refresh(@Body() b: unknown) {
    const r = await this.auth.refresh(parse(z.object({ refreshToken: z.string().min(1).max(200) }), b).refreshToken)
    return { accessToken: r.token, refreshToken: r.refreshToken, expiresAt: r.expiresAt }
  }
  @Public() @Post('forgot-password') @HttpCode(200) async forgot(@Body() b: unknown) { await this.auth.sendOtp(parse(z.object({ email: zEmail }), b).email, 'reset'); return { ok: true } }
  @Public() @Post('reset-password') @HttpCode(200) async reset(@Body() b: unknown) {
    const d = parse(z.object({ email: zEmail, code, password: zPassword }), b)
    await this.auth.resetPassword(d.email, d.code, d.password)
    return { ok: true }
  }
  @Roles('customer', 'vendor', 'admin') @Post('logout') @HttpCode(200) async logout(@Me() me: CurrentUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(me.sessionId)
    res.clearCookie(COOKIE, cookieOptions())
    return { ok: true }
  }
  @Roles('customer', 'vendor', 'admin') @Get('me') me(@Me() { sessionId: _, ...me }: CurrentUser) { return me }
  @Roles('customer', 'vendor', 'admin') @Patch('me/tours') async tours(@Me() me: CurrentUser, @Body() b: unknown) {
    const d = parse(z.object({ tour: z.enum(['customer', 'vendor', 'vendor-application', 'admin']), state: z.enum(['done', 'skipped']) }), b)
    await this.auth.setTour(me.userId, d.tour, d.state)
    return { ok: true }
  }
}
