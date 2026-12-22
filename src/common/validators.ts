import { z } from 'zod'
import { isRealDate } from './time.js'

export const zEmail = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'))
export const zPhone = z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number.')
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
export const zGstin = z.string().trim().toUpperCase().regex(GSTIN_RE, 'GSTIN format looks wrong, for example 36AABCW1234F1Z5.')
export const zOptionalGstin = z.union([z.literal(''), zGstin]).default('')
export const zPassword = z.string().min(10, 'Use at least 10 characters.').max(200)
export const zText = (label: string, max = 200, min = 1) => z.string({ error: `${label} is required.` }).trim().min(min, min > 1 ? `${label} must be at least ${min} characters.` : `${label} is required.`).max(max, `${label} is too long.`)
export const zDate = z.string().refine(isRealDate, 'Choose a valid date.')
export const zSlot = z.number({ error: 'Choose a time slot.' }).int().min(0).max(2)
export const zPaise = z.number().int().positive('Enter an amount above zero.').max(1_000_000_000_00)
