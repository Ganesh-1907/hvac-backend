import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common'
import type { Response } from 'express'
import { type ZodType, z } from 'zod'

export class AppError extends HttpException {
  constructor(status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message, status) }
}
export const bad = (message: string, fields?: Record<string, string>) => new AppError(400, 'invalid', message, fields)
export const conflict = (message: string) => new AppError(409, 'conflict', message)
export const notFound = (what = 'Item') => new AppError(404, 'not_found', `${what} not found.`)
export const forbidden = (message = 'You do not have access to this.') => new AppError(403, 'forbidden', message)

export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input ?? {})
  if (r.success) return r.data
  const fields: Record<string, string> = {}
  for (const i of r.error.issues) fields[i.path.join('.') || 'form'] ??= i.message
  throw bad(Object.values(fields)[0] ?? 'Check the form and try again.', fields)
}
const uuid = z.uuid()
export const isUuid = (s: string) => uuid.safeParse(s).success

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private log = new Logger('Error')
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>()
    if (e instanceof AppError) return void res.status(e.getStatus()).json({ code: e.code, message: e.message, fields: e.fields })
    if (e instanceof HttpException) return void res.status(e.getStatus()).json({ code: e.getStatus() === 404 ? 'not_found' : 'request_error', message: e.message })
    if (typeof e?.status === 'number' && e.status >= 400 && e.status < 500) return void res.status(e.status).json({ code: 'request_error', message: 'The request could not be read.' })
    // Query parameters can hold personal data, so log only the cause and stack.
    this.log.error(e?.cause?.message ?? e?.name ?? 'Unknown error', String(e?.stack ?? '').split('\n').filter((l) => l.trim().startsWith('at ')).slice(0, 8).join('\n'))
    res.status(500).json({ code: 'server_error', message: 'Something went wrong. Please try again.' })
  }
}
