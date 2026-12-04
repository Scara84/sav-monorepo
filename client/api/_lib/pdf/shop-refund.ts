import { createElement as h } from 'react'
import { formatEurFromCents } from './formatEurPdf'

interface ShopRefund {
  savReference: string
  totalAmountCents: number
  refundReference: string
  confirmedAt: string
  testMode: boolean
  manual?: boolean | undefined
}

export async function renderShopRefundPdf(refund: ShopRefund): Promise<Buffer> {
  const { Document, Page, Text, View, renderToBuffer } = await import('@react-pdf/renderer')
  const amount = formatEurFromCents(refund.totalAmountCents).replace(/[\u202f\u00a0]/g, ' ')
  const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' })
    .format(new Date(refund.confirmedAt))
  const live = refund.manual === true && refund.testMode === false
  const title = 'Justificatif de remboursement Stripe'
  return renderToBuffer(h(Document, { title }, h(Page, {
    size: 'A4', style: { padding: 48, fontFamily: 'Helvetica', fontSize: 12, color: '#302b26' },
  },
  h(Text, { style: { color: '#aa4c00', fontFamily: 'Helvetica-Bold' } }, 'Fruitstock  /  Service après-vente'),
  h(Text, { style: { marginTop: 38, fontSize: 28 } }, title),
  h(Text, { style: { marginTop: 12 } }, live ? 'Remboursement confirmé dans Stripe' : 'Simulation — mode test Stripe'),
  h(View, { style: { marginVertical: 28, padding: 24, backgroundColor: '#fff3e5' } },
    h(Text, null, live ? 'Montant TTC du remboursement' : 'Montant TTC du remboursement simulé'),
    h(Text, { style: { marginTop: 8, fontSize: 32 } }, amount)),
  h(Text, null, 'Référence SAV : ' + refund.savReference),
  h(Text, { style: { marginTop: 10 } }, 'Référence du remboursement : ' + refund.refundReference),
  h(Text, { style: { marginTop: 10 } }, 'Confirmation enregistrée le ' + date),
  h(Text, { style: { marginTop: 24 } }, live ? 'Le délai d’apparition du crédit dépend de votre banque.' : 'Cette simulation ne donne lieu à aucun crédit bancaire réel.'),
  )))
}
