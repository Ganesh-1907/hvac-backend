import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { z } from 'zod'
import { actorOf, type CurrentUser, Me, Roles } from '../auth/access.js'
import { WorkflowService } from '../bookings/workflow.service.js'
import { isUuid, notFound, parse } from '../common/errors.js'
import { MAX_FILE } from '../common/storage.js'
import { zText } from '../common/validators.js'
import { applicationInput, employeeInput, profileInput, VendorsService, VERIFY_CHECKLIST } from './vendors.service.js'

export const upload = () => UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE, files: 1 } }))
const status = z.enum(['draft', 'pending', 'approved', 'rejected', 'suspended'])
const checklist = z.strictObject(Object.fromEntries(Object.keys(VERIFY_CHECKLIST).map((k) => [k, z.boolean()])) as Record<keyof typeof VERIFY_CHECKLIST, z.ZodBoolean>).partial()

@Roles('vendor') @Controller('vendor')
export class VendorController {
  constructor(@Inject(VendorsService) private vendors: VendorsService, @Inject(WorkflowService) private flow: WorkflowService) {}
  @Get('profile') profile(@Me() me: CurrentUser) { return this.vendors.detail(me.vendorId!) }
  @Patch('profile') update(@Me() me: CurrentUser, @Body() b: unknown) { return this.vendors.updateProfile(actorOf(me), me.vendorId!, parse(profileInput, b)) }
  @Put('application') submit(@Me() me: CurrentUser, @Body() b: unknown) { return this.vendors.submit(actorOf(me), me.vendorId!, parse(applicationInput, b)) }
  @Post('documents') @upload() document(@Me() me: CurrentUser, @Body() b: unknown, @UploadedFile() file?: Express.Multer.File) { return this.vendors.addDocument(me.vendorId!, parse(z.object({ kind: z.enum(['gst', 'aadhaar', 'other']) }), b).kind, file) }
  @Get('employees') employees(@Me() me: CurrentUser) { return this.vendors.employees(me.vendorId!) }
  @Post('employees') addEmployee(@Me() me: CurrentUser, @Body() b: unknown) { return this.vendors.saveEmployee(actorOf(me), me.vendorId!, null, parse(employeeInput, b)) }
  @Patch('employees/:id') editEmployee(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.vendors.saveEmployee(actorOf(me), me.vendorId!, id, parse(employeeInput, b)) }
  @Post('employees/:id/active') @HttpCode(200) setActive(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) {
    if (!isUuid(id)) throw notFound('Technician')
    return this.flow.setEmployeeActive(actorOf(me), me.vendorId!, id, parse(z.object({ active: z.boolean() }), b).active)
  }
}

@Roles('admin') @Controller('admin')
export class AdminVendorsController {
  constructor(@Inject(VendorsService) private vendors: VendorsService, @Inject(WorkflowService) private flow: WorkflowService) {}
  @Get('vendors') list(@Query() q: unknown) { return this.vendors.adminList(parse(z.object({ status: status.optional(), cityId: z.string().optional(), q: z.string().max(100).optional() }), q)) }
  @Get('vendors/:id') get(@Param('id') id: string) { return this.vendors.detail(id) }
  @Patch('vendors/:id/checklist') check(@Param('id') id: string, @Body() b: unknown) { return this.vendors.setChecklist(id, parse(checklist, b) as Record<string, boolean>) }
  @Post('vendors/:id/approve') @HttpCode(200) approve(@Me() me: CurrentUser, @Param('id') id: string) { return this.vendors.review(actorOf(me), id, 'approve') }
  @Post('vendors/:id/reject') @HttpCode(200) reject(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.vendors.review(actorOf(me), id, 'reject', parse(z.object({ reason: zText('Reason', 1000, 3) }), b).reason) }
  @Post('vendors/:id/request-info') @HttpCode(200) info(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.vendors.review(actorOf(me), id, 'request-info', parse(z.object({ message: zText('Message', 1000, 3) }), b).message) }
  @Post('vendors/:id/suspend') @HttpCode(200) async suspend(@Me() me: CurrentUser, @Param('id') id: string) { await this.vendors.detail(id); return this.flow.suspendVendor(actorOf(me), id) }
  @Post('vendors/:id/reactivate') @HttpCode(200) reactivate(@Me() me: CurrentUser, @Param('id') id: string) { return this.vendors.reactivate(actorOf(me), id) }
  @Get('vendor-documents/:id/url') doc(@Me() me: CurrentUser, @Param('id') id: string) { return this.vendors.documentLink(actorOf(me), id) }
}
