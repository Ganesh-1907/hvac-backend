import { Inject, Injectable } from '@nestjs/common'
import { eq, sql } from 'drizzle-orm'
import PDFDocument from 'pdfkit'
import type { Booking } from '../bookings/state-machine.js'
import { CatalogService } from '../catalog/catalog.service.js'
import { commissionFor, commissionPct } from '../catalog/pricing.js'
import { Clock, fyLabel, istDate } from '../common/time.js'
import type { Tx } from '../db/db.js'
import * as s from '../db/schema.js'

export type Invoice = typeof s.invoices.$inferSelect
@Injectable()
export class InvoicesService {
  constructor(@Inject(Clock) private clock: Clock, @Inject(CatalogService) private catalog: CatalogService) {}

  async issue(tx: Tx, b: Booking): Promise<Invoice> {
    const now = this.clock.now(), fy = fyLabel(now)
    const [v] = await tx.select().from(s.vendors).where(eq(s.vendors.id, b.vendorId!))
    const [city] = await tx.select().from(s.cities).where(eq(s.cities.id, b.cityId))
    const settings = await this.catalog.settings(tx)
    const pct = b.commissionPct ?? commissionPct(settings, b), commission = commissionFor(b, pct, b.commissionOnRepairs ?? settings.commissionOnRepairs)
    // GST place of supply is the site. The first two GSTIN digits are the vendor's state.
    const local = v.gstin.slice(0, 2) === city.stateCode, cgst = local ? Math.floor(b.gst / 2) : 0
    // The counter row stays locked until this transaction ends, so numbers have no gaps or repeats.
    const [{ seq }] = await tx.insert(s.invoiceCounters).values({ fy, seq: 1 }).onConflictDoUpdate({ target: s.invoiceCounters.fy, set: { seq: sql`${s.invoiceCounters.seq} + 1` } }).returning()
    const [inv] = await tx.insert(s.invoices).values({
      number: `HVAC/${fy}/${String(seq).padStart(4, '0')}`, bookingId: b.id, customerId: b.customerId, vendorId: v.id, issuedAt: now, lines: b.lines, base: b.base, gstPct: b.gstPct,
      cgst, sgst: local ? b.gst - cgst : 0, igst: local ? 0 : b.gst, total: b.total, commissionPct: pct, commission, payout: b.base - commission, paymentFlow: b.paymentFlow,
      parties: { supplier: { name: v.name, gstin: v.gstin, address: v.address }, customer: { name: b.companyName, gstin: b.gstin, address: `${b.address}, ${b.locality}, ${city.name}` }, placeOfSupply: `${city.state} (${city.stateCode})` },
    }).returning()
    return inv
  }

  pdf(inv: Invoice, bookingNumber: string): Promise<Buffer> {
    // The built-in PDF font has no rupee sign.
    const rs = (p: number) => `Rs. ${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Invoice ${inv.number}` } })
    const chunks: Buffer[] = []
    const done = new Promise<Buffer>((ok, no) => { doc.on('data', (c: Buffer) => chunks.push(c)); doc.on('end', () => ok(Buffer.concat(chunks))); doc.on('error', no) })
    const { supplier, customer, placeOfSupply } = inv.parties
    doc.font('Helvetica-Bold').fontSize(18).text('TAX INVOICE').font('Helvetica').fontSize(10).moveDown(0.5)
    doc.text(`Invoice number: ${inv.number}`).text(`Date: ${istDate(inv.issuedAt)}`).text(`Booking: ${bookingNumber}`).text(`Place of supply: ${placeOfSupply}`).moveDown()
    const y = doc.y
    const party = (title: string, p: typeof supplier, x: number) => { doc.font('Helvetica-Bold').text(title, x, y, { width: 240 }).font('Helvetica').text(p.name, { width: 240 }).text(p.address, { width: 240 }).text(p.gstin ? `GSTIN: ${p.gstin}` : 'GSTIN: not provided', { width: 240 }); return doc.y }
    const bottom = Math.max(party('Service by', supplier, 48), party('Billed to', customer, 310)) + 20
    const row = (at: number, cells: string[], bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica')
      const h = doc.heightOfString(cells[0], { width: 250 })
      doc.text(cells[0], 48, at, { width: 250 }).text(cells[1], 305, at, { width: 60, align: 'right' }).text(cells[2], 370, at, { width: 80, align: 'right' }).text(cells[3], 455, at, { width: 92, align: 'right' })
      return at + h + 8
    }
    let at = row(bottom, ['Description', 'Qty', 'Rate', 'Amount'], true)
    for (const l of inv.lines) { if (at > 740) { doc.addPage(); at = 48 } at = row(at, [`${l.label} (${l.unit})`, String(l.qty), rs(l.rate), rs(l.amount)]) }
    if (at > 640) { doc.addPage(); at = 48 }
    at += 8
    const sum = (label: string, n: number, bold = false) => { at = row(at, ['', '', label, rs(n)], bold) }
    sum('Subtotal', inv.base)
    if (inv.igst || !inv.cgst) sum(`IGST ${inv.gstPct}%`, inv.igst)
    else { sum(`CGST ${inv.gstPct / 2}%`, inv.cgst); sum(`SGST ${inv.gstPct / 2}%`, inv.sgst) }
    sum('Total', inv.total, true)
    doc.end()
    return done
  }
}
