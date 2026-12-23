import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common'
import { z } from 'zod'
import { actorOf, type CurrentUser, Me, Public, Roles } from '../auth/access.js'
import { parse } from '../common/errors.js'
import { SLOTS } from '../common/time.js'
import { CatalogService, cityInput, localityInput, sectorInput, sectorPatch, serviceInput, settingsPatch } from './catalog.service.js'
import { priceItems } from './pricing.js'

export const zItems = z.array(z.object({
  serviceId: z.string().min(1), qty: z.number().default(1), equipment: z.string().max(100).default(''), size: z.string().max(30).optional(),
  bundle: z.array(z.object({ serviceId: z.string(), count: z.number().int().min(0) })).max(30).optional(),
})).min(1, 'Add at least one service.').max(20)

@Controller()
export class CatalogController {
  constructor(@Inject(CatalogService) private catalog: CatalogService) {}
  @Public() @Get('sectors') sectors() { return this.catalog.sectors() }
  @Public() @Get('sectors/:id/services') services(@Param('id') id: string) { return this.catalog.sectorServices(id) }
  @Public() @Get('cities') cities() { return this.catalog.cities() }
  @Public() @Get('slots') slots() { return SLOTS }
  @Public() @Get('settings/public') settings() { return this.catalog.publicSettings() }
  @Public() @Post('pricing/quote') @HttpCode(200) async quote(@Body() b: unknown) {
    const d = parse(z.object({ sectorId: z.string(), items: zItems }), b)
    const [sector, services, settings] = await Promise.all([this.catalog.sector(d.sectorId), this.catalog.services(), this.catalog.settings()])
    return { ...priceItems(sector, services, d.items, settings.gstPct), gstPct: settings.gstPct, ratesConfirmed: settings.ratesConfirmed }
  }

  @Roles('admin') @Get('admin/services') allServices() { return this.catalog.services() }
  @Roles('admin') @Post('admin/services') addService(@Me() me: CurrentUser, @Body() b: unknown) { return this.catalog.saveService(actorOf(me), null, parse(serviceInput, b)) }
  @Roles('admin') @Patch('admin/services/:id') editService(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.catalog.saveService(actorOf(me), id, parse(serviceInput.partial(), b)) }
  @Roles('admin') @Post('admin/sectors') addSector(@Me() me: CurrentUser, @Body() b: unknown) { return this.catalog.addSector(actorOf(me), parse(sectorInput, b)) }
  @Roles('admin') @Patch('admin/sectors/:id') editSector(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.catalog.updateSector(actorOf(me), id, parse(sectorPatch, b)) }
  @Roles('admin') @Get('admin/cities') allCities() { return this.catalog.cities(true) }
  @Roles('admin') @Post('admin/cities') addCity(@Me() me: CurrentUser, @Body() b: unknown) { return this.catalog.addCity(actorOf(me), parse(cityInput, b)) }
  @Roles('admin') @Patch('admin/cities/:id') editCity(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.catalog.updateCity(actorOf(me), id, parse(z.object({ active: z.boolean() }), b)) }
  @Roles('admin') @Post('admin/cities/:id/localities') addLocality(@Me() me: CurrentUser, @Param('id') id: string, @Body() b: unknown) { return this.catalog.addLocality(actorOf(me), id, parse(localityInput, b)) }
  @Roles('admin') @Get('admin/settings') allSettings() { return this.catalog.settings() }
  @Roles('admin') @Patch('admin/settings') editSettings(@Me() me: CurrentUser, @Body() b: unknown) { return this.catalog.updateSettings(actorOf(me), parse(settingsPatch, b)) }
}
