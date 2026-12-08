import { escapeHtml, formatEurFr, stripCrlf, wrapHtml } from './_layout'
import type { TransitionEmailData } from './types'

export function renderShopVoucher(data: TransitionEmailData) {
  const reference = stripCrlf(data.savReference ?? '')
  const subject = 'Votre bon de réduction boutique — ' + reference
  const body = `Vous trouverez en pièce jointe le bon de réduction de ${formatEurFr(data.totalAmountCents)} accordé pour votre dossier ${reference}. Il est utilisable sur la boutique Fruitstock. Le PDF contient votre code et ses conditions d’utilisation.`
  return {
    subject,
    text: `Bonjour,\n\n${body}\n\nL’équipe SAV Fruitstock.`,
    html: wrapHtml(`<p>Bonjour,</p><p>${escapeHtml(body)}</p><p>L’équipe SAV Fruitstock.</p>`, {
      dossierUrl: data.dossierUrl ?? null,
      unsubscribeUrl: null,
    }),
  }
}
