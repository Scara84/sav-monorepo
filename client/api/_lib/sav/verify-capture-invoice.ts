import { lineUnitTtcCents } from '../../../shared/invoice-line-prices'
import { invoiceSource } from '../../../shared/invoice-reference'
import { findShopInvoice } from '../clients/prestashop'
import type { CaptureWebhookPayload } from '../schemas/capture-webhook'

/** Retourne null si la référence ou la sélection ne correspond pas à la facture. */
export async function verifyCaptureInvoice(
  payload: CaptureWebhookPayload
): Promise<CaptureWebhookPayload | null> {
  const invoice = payload.invoice
  if (!invoice) return payload
  const source = invoiceSource(invoice.ref)
  if (!source && /^\s*(?:#\s*(?:FA|IN)|(?:FA|IN)\s*\d)/i.test(invoice.ref)) return null
  if (invoice.source && invoice.source !== source) return null
  if (source !== 'prestashop') {
    return source ? { ...payload, invoice: { ...invoice, source } } : payload
  }

  const bill = await findShopInvoice(invoice.ref, payload.customer.email, 'capture')
  if (!bill) return null
  const remaining = new Map(bill.line_items.map((line) => [line.id, line]))
  const items: CaptureWebhookPayload['items'] = []
  for (const claim of payload.items) {
    const line = remaining.get(claim.invoiceLineId ?? '')
    if (!line) return null
    remaining.delete(line.id)
    const cents = lineUnitTtcCents(line)
    items.push({
      ...(cents !== null ? { unitPriceTtcCents: cents } : {}),
      ...(line.vatRateBp != null ? { vatRateBp: line.vatRateBp } : {}),
      invoiceLineId: line.id,
      productCode: line.code.trim(),
      productName: line.label,
      qtyInvoiced: line.quantity,
      unitInvoiced: 'piece',
      qtyRequested: claim.qtyRequested,
      unit: claim.unit,
      cause: claim.cause,
    })
  }
  return {
    customer: {
      email: bill.customer.emails[0]!,
      firstName: bill.customer.firstName,
      lastName: bill.customer.lastName,
    },
    invoice: { ref: bill.invoice_number, source },
    items,
    files: payload.files,
    metadata:
      typeof payload.metadata.dossierSavUrl === 'string'
        ? { dossierSavUrl: payload.metadata.dossierSavUrl }
        : {},
  }
}
