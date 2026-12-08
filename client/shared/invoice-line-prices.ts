import Decimal from 'decimal.js'

interface InvoiceLineAmounts {
  quantity?: unknown
  unit_price_tax_incl?: unknown
  total_price_tax_incl?: unknown
  currency_amount?: unknown
  unit_amount?: unknown
  amount?: unknown
}

function decimal(value: unknown): Decimal | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const raw = String(value).trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return null
  return new Decimal(raw)
}

function billedTotal(line: InvoiceLineAmounts) {
  return decimal(line.total_price_tax_incl) ?? decimal(line.currency_amount) ?? decimal(line.amount)
}

export function lineTotalTtc(line: InvoiceLineAmounts) {
  return billedTotal(line)?.toNumber() ?? null
}

export function lineUnitTtcCents(line: InvoiceLineAmounts, source?: string) {
  const quantity = decimal(line.quantity)
  const total = billedTotal(line)
  const unitFromTotal = total && quantity?.isPositive() && !quantity.isZero() ? total.div(quantity) : null
  // Les anciens payloads transmettaient un PU TTC. Sur les lignes Pennylane v2
  // identifiées, unit_amount seul n'établit pas si la TVA ou la remise est incluse.
  const legacyUnit = source === 'pennylane' ? null : decimal(line.unit_amount)
  const unit = decimal(line.unit_price_tax_incl) ?? unitFromTotal ?? legacyUnit
  return unit?.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() ?? null
}
