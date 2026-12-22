import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, type RawBodyRequest, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { actorOf, type CurrentUser, Me, Public, Roles } from '../auth/access.js'
import { toCsv } from '../common/csv.js'
import { parse } from '../common/errors.js'
import { zDate, zPaise, zText } from '../common/validators.js'
import { PaymentsService } from './payments.service.js'

@Controller()
export class PaymentsController {
  constructor(@Inject(PaymentsService) private pay: PaymentsService) {}
  @Roles('customer') @Post('bookings/:n/payments') start(@Me() me: CurrentUser, @Param('n') n: string) { return this.pay.start(me.customerId!, n) }
  @Roles('customer') @Post('payments/verify') @HttpCode(200) verify(@Me() me: CurrentUser, @Body() b: unknown) { return this.pay.verify(me.customerId!, parse(z.object({ orderId: z.string().max(100), paymentId: z.string().max(100), signature: z.string().max(200) }), b)) }
  @Public() @Post('payments/webhook') @HttpCode(200) async webhook(@Req() req: RawBodyRequest<Request>, @Headers('x-razorpay-signature') sig = '', @Headers('x-razorpay-event-id') id = '') { await this.pay.webhook(req.rawBody, sig, id); return { ok: true } }

  @Roles('vendor') @Get('vendor/commission') async mine(@Me() me: CurrentUser) { const [summary] = await this.pay.commissionByVendor(me.vendorId); return { summary, invoices: await this.pay.invoiceRows(me.vendorId) } }
  @Roles('admin') @Get('admin/commission') async commission(@Query('format') format: string, @Res({ passthrough: true }) res: Response) {
    const rows = await this.pay.commissionByVendor()
    if (format !== 'csv') return rows
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="commission.csv"' })
    const r = (n: number) => n / 100
    return toCsv(rows.map((x) => ({ ...x, billed: r(x.billed), commission: r(x.commission), owedToVendor: r(x.owedToVendor), owedToUs: r(x.owedToUs) })), { vendor: 'Vendor', city: 'City', jobs: 'Jobs', billed: 'Billed (Rs)', commission: 'Commission (Rs)', owedToVendor: 'We owe vendor (Rs)', owedToUs: 'Vendor owes us (Rs)' })
  }
  @Roles('admin') @Get('admin/settlements') settlements() { return this.pay.settlements() }
  @Roles('admin') @Post('admin/settlements') settle(@Me() me: CurrentUser, @Body() b: unknown) { return this.pay.settle(actorOf(me), parse(z.object({ vendorId: z.uuid(), direction: z.enum(['to_vendor', 'from_vendor']), amount: zPaise, reference: zText('Bank reference', 100, 3), paidOn: zDate }), b)) }
  @Roles('admin') @Post('admin/refunds/:id/retry') @HttpCode(200) retry(@Me() me: CurrentUser, @Param('id') id: string) { return this.pay.retryRefund(actorOf(me), id) }
}
