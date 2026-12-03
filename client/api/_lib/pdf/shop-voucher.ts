import { createElement as h } from 'react'
import { formatEurFromCents } from './formatEurPdf'

export interface ShopVoucher {
  code: string
  savReference: string
  totalAmountCents: number
  beneficiaryEmail: string
}

export async function renderShopVoucherPdf(voucher: ShopVoucher): Promise<Buffer> {
  const { Document, Page, Text, View, renderToBuffer } = await import('@react-pdf/renderer')
  const page = h(
    Page,
    {
      size: 'A4',
      style: {
        padding: 48,
        paddingTop: 54,
        fontFamily: 'Helvetica',
        color: '#302b26',
        fontSize: 12,
      },
    },
    h(
      Text,
      { style: { color: '#aa4c00', fontFamily: 'Helvetica-Bold' } },
      'Fruitstock  /  Service après-vente',
    ),
    h(
      Text,
      { style: { marginTop: 38, fontSize: 31, fontFamily: 'Helvetica-Bold' } },
      'Bon de réduction boutique',
    ),
    h(Text, { style: { marginTop: 10, color: '#615a53' } }, 'Dossier ' + voucher.savReference),
    h(
      View,
      {
        style: {
          marginVertical: 28,
          padding: 24,
          backgroundColor: '#fff3e5',
          borderLeftWidth: 4,
          borderLeftColor: '#ea7500',
        },
      },
      h(Text, null, 'Montant de votre bon'),
      h(
        Text,
        { style: { marginTop: 5, fontSize: 34, fontFamily: 'Helvetica-Bold' } },
        formatEurFromCents(voucher.totalAmountCents).replace(/[\u202f\u00a0]/g, ' '),
      ),
      h(Text, { style: { marginTop: 20 } }, 'Code à saisir dans votre panier'),
      h(Text, { style: { marginTop: 6, fontFamily: 'Courier-Bold', fontSize: 18 } }, voucher.code),
    ),
    h(
      Text,
      { style: { fontSize: 16, fontFamily: 'Helvetica-Bold', marginBottom: 12 } },
      'Comment utiliser votre bon',
    ),
    h(
      Text,
      { style: { lineHeight: 1.6 } },
      'Sur la boutique Fruitstock, utilisez l’adresse bénéficiaire de votre commande, y compris si vous commandez en invité. Saisissez le code dans votre panier avant de régler.',
    ),
    h(
      Text,
      { style: { marginTop: 12, lineHeight: 1.6 } },
      'Le bon est valable 12 mois à compter de son émission, sans minimum d’achat. Le code est utilisable une fois. Si votre commande coûte moins que le montant du bon, vous conservez le solde sous forme d’un nouveau code.',
    ),
    h(
      Text,
      { style: { marginTop: 18, fontSize: 11 } },
      'Adresse bénéficiaire : ' + voucher.beneficiaryEmail,
    ),
  )
  return renderToBuffer(h(Document, { title: 'Bon de réduction boutique Fruitstock' }, page))
}
