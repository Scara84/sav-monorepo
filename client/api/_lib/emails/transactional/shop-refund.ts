import { escapeHtml, formatEurFr, stripCrlf, wrapHtml } from './_layout'
import type { TransitionEmailData } from './types'

export function renderShopRefund(data: TransitionEmailData) {
  const reference = stripCrlf(data.savReference ?? '')
  const live = data.manual === true && data.testMode === false
  const subject = (live ? 'Justificatif de remboursement Stripe — ' : 'Simulation de remboursement Stripe — ') + reference
  const body = live
    ? `Vous trouverez en pièce jointe le justificatif du remboursement de ${formatEurFr(data.totalAmountCents)} TTC pour votre dossier ${reference}. Le délai d’apparition du crédit dépend de votre banque.`
    : `Vous trouverez en pièce jointe le justificatif du remboursement simulé de ${formatEurFr(data.totalAmountCents)} TTC pour votre dossier ${reference}. Ce remboursement a été effectué en mode test. Aucun crédit bancaire réel ne sera effectué.`
  return {
    subject,
    text: `Bonjour,\n\n${body}\n\nL’équipe SAV Fruitstock.`,
    html: wrapHtml(`<p>Bonjour,</p><p>${escapeHtml(body)}</p><p>L’équipe SAV Fruitstock.</p>`, {
      dossierUrl: data.dossierUrl ?? null,
      unsubscribeUrl: null,
    }),
  }
}
