import { Injectable } from '@nestjs/common'

export const SLOTS = [
  { id: 0, label: '8 AM – 11 AM', start: 8 },
  { id: 1, label: '11 AM – 2 PM', start: 11 },
  { id: 2, label: '2 PM – 5 PM', start: 14 },
] as const
const IST_MS = 5.5 * 3600_000

export const slotStart = (date: string, slot: number) => new Date(`${date}T${String(SLOTS[slot].start).padStart(2, '0')}:00:00+05:30`)
/** Calendar date in India, YYYY-MM-DD. */
export const istDate = (at: Date) => new Date(at.getTime() + IST_MS).toISOString().slice(0, 10)
export const istMidnight = (date: string) => new Date(`${date}T00:00:00+05:30`)
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)
/** For messages to people: Thu, 24 Dec 2026. */
export const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
export const isRealDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s
export function fyLabel(at: Date) {
  const [y, m] = istDate(at).split('-').map(Number)
  const start = m >= 4 ? y : y - 1
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`
}

/** The only source of "now", so tests can move time. */
@Injectable()
export class Clock {
  private offset = 0
  now() { return new Date(Date.now() + this.offset) }
  advance(ms: number) { this.offset += ms }
  reset() { this.offset = 0 }
}
