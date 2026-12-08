const shopReference = /^#(?:FA|IN)(\d{6})$/

export function shopInvoiceNumber(reference: string) {
  const match = shopReference.exec(reference)
  return match ? Number(match[1]) : null
}

export function invoiceSource(reference: string) {
  if (/^F-\d{4}-\d{1,8}$/.test(reference)) return 'pennylane'
  if (shopInvoiceNumber(reference) !== null) return 'prestashop'
  return null
}
