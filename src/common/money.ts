/** Money is whole paise. Lines, GST and commission are rounded to the nearest rupee. */
export const roundToRupee = (paise: number) => Math.round(paise / 100) * 100
export const percentOf = (paise: number, pct: number) => roundToRupee((paise * pct) / 100)
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
