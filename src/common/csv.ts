const cell = (v: unknown) => {
  let x = v == null ? '' : String(v)
  // Spreadsheets run cells that start with these characters as formulas.
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(x)) x = `'${x}`
  return `"${x.replace(/"/g, '""')}"`
}
export const toCsv = (rows: Record<string, unknown>[], columns: Record<string, string>) =>
  [Object.values(columns).map(cell).join(','), ...rows.map((r) => Object.keys(columns).map((k) => cell(r[k])).join(','))].join('\r\n')
