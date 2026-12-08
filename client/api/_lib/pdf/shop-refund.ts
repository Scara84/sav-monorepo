import { createElement as h } from 'react'
import { formatEurFromCents } from './formatEurPdf'

import type { RefundLine } from '../emails/transactional/types'

interface ShopRefund {
  savReference: string
  invoiceReference: string
  beneficiaryEmail: string
  totalAmountCents: number
  refundReference: string
  confirmedAt: string
  testMode: boolean
  manual?: boolean | undefined
  lines: RefundLine[]
}

const money = (cents: number) => formatEurFromCents(cents).replace(/[\u202f\u00a0]/g, ' ')
const number = (value: number) => value.toLocaleString('fr-FR', {maximumFractionDigits: 6}).replace(/[\u202f\u00a0]/g, ' ')
const units: Record<string, string> = { piece: 'pce', kg: 'kg', liter: 'L' }

export async function renderShopRefundPdf(refund: ShopRefund): Promise<Buffer> {
  const { Document, Page, Text, View, renderToBuffer } = await import('@react-pdf/renderer')
  const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' })
    .format(new Date(refund.confirmedAt))
  const live = refund.manual === true && !refund.testMode
  const title = 'Justificatif de remboursement Stripe'
  const groups = new Map<number, { net: number; tax: number }>()
  let net = 0
  let tax = 0
  for (const line of refund.lines) {
    const group = groups.get(line.rateBp) ?? { net: 0, tax: 0 }
    group.net += line.netCents
    group.tax += line.taxCents
    groups.set(line.rateBp, group)
    net += line.netCents
    tax += line.taxCents
  }
  if (!refund.lines.length || net + tax !== refund.totalAmountCents) throw new Error('SHOP_REFUND_DETAIL_MISMATCH')
  const widths = ['30%', '11%', '13%', '12%', '9%', '12%', '13%']
  function row(values: string[], heading = false) {
    return h(View, { wrap: false, style: { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: 0.5,
      borderBottomColor: '#d8d6d3', backgroundColor: heading ? '#fff3e5' : 'white', fontSize: 9 } },
      ...values.map((value, i) => h(Text, { key: i, style: { width: widths[i], paddingHorizontal: 2,
        fontFamily: heading ? 'Helvetica-Bold' : 'Helvetica', textAlign: i ? 'right' : 'left' } }, value)))
  }
  const heading = { marginTop: 16, marginBottom: 5, fontSize: 12, fontFamily: 'Helvetica-Bold' }
  return renderToBuffer(h(Document, { title }, h(Page, {
    size: 'A4', style: { padding: 38, fontFamily: 'Helvetica', fontSize: 10, color: '#302b26' },
  },
  h(Text, { style: { color: '#914500', fontFamily: 'Helvetica-Bold' } }, 'Fruitstock  /  Service après-vente'),
  h(Text, { style: { marginVertical: 12, fontSize: 23 } }, title),
  h(Text, null, live ? 'Remboursement confirmé dans Stripe' : 'Simulation — mode test Stripe'),
  h(Text, { style: { marginTop: 10 } }, 'Facture ' + refund.invoiceReference + '   |   Dossier ' + refund.savReference),
  h(Text, null, 'Bénéficiaire : ' + refund.beneficiaryEmail),
  h(Text, null, 'Référence du remboursement : ' + refund.refundReference),
  h(Text, null, 'Confirmation enregistrée le ' + date),
  h(Text, { style: heading, minPresenceAhead: 45 }, 'Articles remboursés'),
  row(['Article / référence', 'Quantité', 'P.U. HT', 'Base HT', 'Taux', 'TVA', 'TTC'], true),
  ...refund.lines.map(line => row([
    [line.name || 'Article', line.code, line.coefficient !== 1 ? 'Prise en charge : ' + number(line.coefficient * 100) + ' %' : null].filter(Boolean).join('\n'),
    number(line.quantity) + ' ' + (units[line.unit] ?? line.unit), money(line.unitNetCents),
    money(line.netCents), number(line.rateBp / 100) + ' %', money(line.taxCents), money(line.netCents + line.taxCents),
  ])),
  h(Text, { style: heading, minPresenceAhead: 25 }, 'Récapitulatif de TVA'),
  ...Array.from(groups).sort(([a], [b]) => a - b).map(([rate, group]) => h(Text, {
    key: rate, style: { marginBottom: 4 } }, 'TVA ' + number(rate / 100) + ' %    ·    Base HT ' + money(group.net) + '    ·    TVA ' + money(group.tax))),
  h(View, { wrap: false, style: { marginTop: 10, padding: 12, backgroundColor: '#fff3e5' } },
    h(Text, null, 'Total HT   ' + money(net) + '       Total TVA   ' + money(tax)),
    h(Text, { style: { marginTop: 6, fontSize: 15, fontFamily: 'Helvetica-Bold' } }, 'Total TTC remboursé   ' + money(refund.totalAmountCents))),
  h(Text, { style: { marginTop: 14 } }, live ? 'Le délai d’apparition du crédit dépend de votre banque.' : 'Cette simulation ne donne lieu à aucun crédit bancaire réel.'),
  )))
}
