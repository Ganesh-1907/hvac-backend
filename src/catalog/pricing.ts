import { bad } from '../common/errors.js'
import { percentOf, roundToRupee } from '../common/money.js'
import type { BookingItem, PriceLine, Settings } from '../db/schema.js'

export type PricingService = { id: string; name: string; unit: string; price: number; active: boolean; sizes: Record<string, number> | null; equipment: string[]; isBundle: boolean; sectorIds: string[] }
export type Price = { lines: PriceLine[]; base: number; gst: number; total: number }
const MAX_QTY = 100_000

export const totals = (lines: PriceLine[], gstPct: number): Price => {
  const base = lines.reduce((s, l) => s + l.amount, 0)
  const gst = percentOf(base, gstPct)
  return { lines, base, gst, total: base + gst }
}

function checkQty(n: number) {
  if (!Number.isInteger(n) || n < 1) throw bad('Quantity must be a whole number of at least 1.')
  if (n > MAX_QTY) throw bad('Quantity looks too large.')
}

export function priceItems(sector: { id: string; factor: number }, services: PricingService[], items: BookingItem[], gstPct: number): Price {
  if (!items.length) throw bad('Add at least one service.')
  if (new Set(items.map((i) => i.serviceId)).size !== items.length) throw bad('Add each service only once.')
  const find = (id: string) => {
    const s = services.find((x) => x.id === id)
    if (!s || !s.active || !s.sectorIds.includes(sector.id)) throw bad('One of the services is not available for this sector.')
    return s
  }
  const lines: PriceLine[] = []
  for (const item of items) {
    const service = find(item.serviceId)
    const rate = roundToRupee(service.price * sector.factor)
    if (service.isBundle) {
      const counts = (item.bundle ?? []).filter((b) => b.count !== 0)
      if (!counts.length) throw bad('Add equipment counts to the AMC bundle.')
      if (new Set(counts.map((b) => b.serviceId)).size !== counts.length) throw bad('Add each equipment type to the AMC bundle only once.')
      for (const b of counts) {
        checkQty(b.count)
        const inner = find(b.serviceId)
        if (inner.isBundle) throw bad('An AMC bundle cannot contain another bundle.')
        lines.push({ kind: 'item', serviceId: service.id, label: `AMC · ${inner.name}`, qty: b.count, unit: service.unit, rate, amount: rate * b.count })
      }
      continue
    }
    checkQty(item.qty)
    if (!service.equipment.includes(item.equipment)) throw bad(`Choose the equipment type for ${service.name}.`)
    let sized = rate
    if (service.sizes) {
      const factor = item.size && Object.hasOwn(service.sizes, item.size) ? service.sizes[item.size] : undefined
      if (!factor) throw bad(`Choose a size for ${service.name}.`)
      sized = roundToRupee(rate * factor)
    }
    lines.push({ kind: 'item', serviceId: service.id, label: `${service.name}${service.sizes ? ` (${item.size})` : ''}`, qty: item.qty, unit: service.unit, rate: sized, amount: sized * item.qty })
  }
  return totals(lines, gstPct)
}

export function commissionPct(settings: Settings, booking: { lines: PriceLine[]; vendorId: string | null }) {
  if (settings.commissionMode === 'vendor' && booking.vendorId) return settings.vendorRates[booking.vendorId] ?? settings.commissionRate
  const items = booking.lines.filter((l) => l.kind === 'item'), base = items.reduce((n, l) => n + l.amount, 0)
  if (settings.commissionMode === 'service' && base) {
    // One rate for the whole job: each service's rate, weighted by its price. Two decimals, so the rate shown is the rate charged.
    const weighted = items.reduce((n, l) => n + l.amount * (settings.serviceRates[l.serviceId ?? ''] ?? settings.commissionRate), 0) / base
    return Math.round(weighted * 100) / 100
  }
  return settings.commissionRate
}
export function commissionFor(booking: { lines: PriceLine[]; base: number }, pct: number, onRepairs: boolean) {
  const repairs = onRepairs ? 0 : booking.lines.filter((l) => l.kind === 'repair').reduce((s, l) => s + l.amount, 0)
  return percentOf(booking.base - repairs, pct)
}
