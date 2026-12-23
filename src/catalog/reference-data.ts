import type { Settings } from '../db/schema.js'

export const DEFAULT_SETTINGS: Settings = {
  commissionMode: 'global', commissionRate: 12, serviceRates: {}, vendorRates: {}, commissionOnRepairs: true,
  paymentFlow: 'A', acceptWindowMin: 5, assignmentWindowMin: 10, defaultRadiusKm: 30, gstPct: 18, unpaidHoldMin: 15,
  freeRescheduleHours: 24, rescheduleFee: 50000, freeCancelHours: 24, lateCancelRefundPct: 50, afterAcceptRefundPct: 80, ratesConfirmed: false,
}

/** Pictures the website can draw for a sector (hvac-app/components/sector-icon.tsx). */
export const SECTOR_ICONS = ['Building2', 'Factory', 'ShoppingBag', 'Hotel', 'Snowflake', 'HeartPulse', 'FlaskConical', 'Server'] as const

/** Sample data for a new database. Admins add and change sectors in the admin panel. Launch order from the brief: the first five sectors open, the higher-risk three stay closed. */
export const SECTORS = [
  { id: 'industrial', name: 'Industrial & manufacturing', short: 'Industrial', icon: 'Factory', factor: 1, enabled: true, description: 'Factories, plants and warehouses with AHUs, chillers and cooling towers.' },
  { id: 'offices', name: 'Commercial offices & IT parks', short: 'Offices', icon: 'Building2', factor: 1, enabled: true, description: 'Office towers and tech parks running VRF, FCU and central plants.' },
  { id: 'retail', name: 'Shopping malls & supermarkets', short: 'Retail', icon: 'ShoppingBag', factor: 1.05, enabled: true, description: 'Malls and supermarkets with chillers, AHUs and display cold rooms.' },
  { id: 'hotels', name: 'Hotels & hospitality', short: 'Hotels', icon: 'Hotel', factor: 1.05, enabled: true, description: 'Guest-room ACs, kitchen hoods, walk-in freezers and plant rooms.' },
  { id: 'cold', name: 'Cold storage & food processing', short: 'Cold chain', icon: 'Snowflake', factor: 1.1, enabled: true, description: 'Cold rooms, freezers and condenser / evaporator coils.' },
  { id: 'hospitals', name: 'Hospitals & healthcare', short: 'Hospitals', icon: 'HeartPulse', factor: 1.15, enabled: false, description: 'General-area AHUs, FCUs, chillers and exhaust systems.', exclusion: 'Operating theatres, ICUs and isolation rooms are excluded. Only general areas are serviced.' },
  { id: 'pharma', name: 'Pharma & biotechnology', short: 'Pharma', icon: 'FlaskConical', factor: 1.15, enabled: false, description: 'Non-cleanroom AHUs, chillers, cooling towers and admin-area ACs.', exclusion: 'Cleanrooms, HEPA systems and validation work are excluded.' },
  { id: 'datacentres', name: 'Data centres', short: 'Data centres', icon: 'Server', factor: 1.2, enabled: false, description: 'CRAC / CRAH units, precision ACs, chillers and cooling towers.' },
]

const SIZES = { Small: 1, Medium: 1.4, Large: 1.9 }
const ALL = SECTORS.map((s) => s.id)
type Svc = { id: string; name: string; unit: string; rupees: number; sectors: string[]; equipment: string[]; qtyLabel: string; sizes?: Record<string, number>; isBundle?: boolean }
/** Prices are placeholders until the rate card is confirmed (settings.ratesConfirmed). */
export const SERVICES: Svc[] = [
  { id: 'split', name: 'Split / VRF indoor unit servicing', unit: 'per unit', rupees: 950, sectors: ['industrial', 'offices', 'hotels', 'pharma'], equipment: ['Split AC', 'VRF cassette', 'VRF ducted', 'Packaged AC'], qtyLabel: 'Number of units' },
  { id: 'fcu', name: 'FCU servicing', unit: 'per unit', rupees: 1250, sectors: ['offices', 'retail', 'hotels', 'hospitals'], equipment: ['Ceiling FCU', 'Floor FCU', 'Ducted FCU'], qtyLabel: 'Number of FCUs' },
  { id: 'ahu', name: 'AHU servicing', unit: 'per AHU', rupees: 4200, sectors: ['industrial', 'offices', 'retail', 'hotels', 'hospitals', 'pharma'], equipment: ['Single-skin AHU', 'Double-skin AHU', 'Treated fresh air unit'], sizes: SIZES, qtyLabel: 'Number of AHUs' },
  { id: 'chiller', name: 'Chiller preventive maintenance', unit: 'per TR', rupees: 185, sectors: ['industrial', 'offices', 'retail', 'hotels', 'hospitals', 'pharma', 'datacentres'], equipment: ['Water-cooled screw', 'Water-cooled centrifugal', 'Air-cooled scroll', 'Air-cooled screw'], qtyLabel: 'Total capacity (TR)' },
  { id: 'tower', name: 'Cooling tower cleaning', unit: 'per tower', rupees: 6800, sectors: ['industrial', 'offices', 'retail', 'hospitals', 'pharma', 'datacentres'], equipment: ['Induced draft', 'Forced draft', 'Cross flow'], qtyLabel: 'Number of towers' },
  { id: 'filter', name: 'Filter replacement (standard)', unit: 'per filter', rupees: 480, sectors: ALL, equipment: ['Pre-filter', 'Fine filter (non-HEPA)', 'Bag filter'], sizes: SIZES, qtyLabel: 'Number of filters' },
  { id: 'coil', name: 'Condenser / evaporator coil cleaning', unit: 'per unit', rupees: 2100, sectors: ['offices', 'cold', 'datacentres'], equipment: ['Condenser coil', 'Evaporator coil'], qtyLabel: 'Number of coils' },
  { id: 'duct', name: 'Duct cleaning', unit: 'per sq ft', rupees: 18, sectors: ['industrial', 'offices', 'retail', 'hospitals'], equipment: ['GI supply duct', 'Return duct', 'Fresh air duct'], qtyLabel: 'Duct surface area (sq ft)' },
  { id: 'exhaust', name: 'Exhaust fan servicing', unit: 'per fan', rupees: 850, sectors: ['industrial', 'retail', 'hospitals', 'pharma'], equipment: ['Axial fan', 'Centrifugal fan', 'Inline fan'], qtyLabel: 'Number of fans' },
  { id: 'kitchen', name: 'Kitchen hood and duct cleaning', unit: 'per hood', rupees: 4900, sectors: ['hotels'], equipment: ['Wall canopy hood', 'Island hood'], qtyLabel: 'Number of hoods' },
  { id: 'crac', name: 'CRAC / CRAH & precision AC maintenance', unit: 'per unit', rupees: 5400, sectors: ['datacentres'], equipment: ['CRAC (DX)', 'CRAH (chilled water)', 'In-row precision AC'], qtyLabel: 'Number of units' },
  { id: 'coldroom', name: 'Cold room / walk-in freezer maintenance', unit: 'per unit', rupees: 3600, sectors: ['retail', 'hotels', 'cold'], equipment: ['Walk-in chiller', 'Walk-in freezer', 'Display case'], sizes: SIZES, qtyLabel: 'Number of rooms' },
  { id: 'amc', name: 'AMC bundle', unit: 'per equipment', rupees: 720, sectors: ALL, equipment: ['Annual maintenance contract'], qtyLabel: 'Equipment count', isBundle: true },
]

type L = [string, number, number]
export const CITIES: { id: string; name: string; state: string; stateCode: string; lat: number; lng: number; localities: L[] }[] = [
  { id: 'hyderabad', name: 'Hyderabad', state: 'Telangana', stateCode: '36', lat: 17.4065, lng: 78.4772, localities: [['HITEC City', 17.4474, 78.3762], ['Gachibowli', 17.4401, 78.3489], ['Madhapur', 17.4483, 78.3915], ['Kondapur', 17.47, 78.357], ['Banjara Hills', 17.4156, 78.4347], ['Jubilee Hills', 17.4319, 78.4073], ['Secunderabad', 17.4399, 78.4983], ['Patancheru', 17.5326, 78.2649]] },
  { id: 'bangalore', name: 'Bangalore', state: 'Karnataka', stateCode: '29', lat: 12.9716, lng: 77.5946, localities: [['Whitefield', 12.9698, 77.75], ['Electronic City', 12.8452, 77.6602], ['Koramangala', 12.9352, 77.6245], ['Peenya', 13.0285, 77.5197], ['Hebbal', 13.0358, 77.597], ['Indiranagar', 12.9784, 77.6408], ['Marathahalli', 12.9569, 77.7011]] },
  { id: 'chennai', name: 'Chennai', state: 'Tamil Nadu', stateCode: '33', lat: 13.0827, lng: 80.2707, localities: [['Guindy', 13.0067, 80.2206], ['Ambattur', 13.1143, 80.1548], ['Sholinganallur', 12.901, 80.2279], ['T Nagar', 13.0418, 80.2341], ['Sriperumbudur', 12.9675, 79.9419], ['Porur', 13.0382, 80.1565]] },
  { id: 'coimbatore', name: 'Coimbatore', state: 'Tamil Nadu', stateCode: '33', lat: 11.0168, lng: 76.9558, localities: [['Peelamedu', 11.03, 77.02], ['RS Puram', 11.0089, 76.95], ['Saravanampatti', 11.079, 76.999], ['Gandhipuram', 11.0168, 76.9674], ['Singanallur', 10.999, 77.03], ['Kurichi', 10.96, 76.96]] },
  { id: 'mumbai', name: 'Mumbai', state: 'Maharashtra', stateCode: '27', lat: 19.076, lng: 72.8777, localities: [['Andheri East', 19.1136, 72.8697], ['Powai', 19.1176, 72.906], ['BKC', 19.066, 72.865], ['Lower Parel', 18.995, 72.83], ['Thane (Wagle Estate)', 19.2, 72.96], ['Vashi', 19.0771, 72.9986], ['Bhiwandi', 19.2813, 73.0483]] },
]
