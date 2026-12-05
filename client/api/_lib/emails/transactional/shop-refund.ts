import { escapeHtml, formatEurFr, stripCrlf, wrapHtml } from './_layout'
import type { TransitionEmailData } from './types'

export function renderShopRefund(data: TransitionEmailData) {
  const reference = stripCrlf(data.savReference ?? '')
  const live = data.manual === true && data.testMode === false
  const subject = (live ? 'Justificatif de remboursement Stripe — ' : 'Simulation de remboursement Stripe — ') + reference
  const body = live
    ? `Vous trouverez en pièce jointe le justificatif du remboursement de ${formatEurFr(data.totalAmountCents)} TTC pour votre dossier ${reference}. Le délai d’apparition du crédit dépend de votre banque.`
    : `Vous trouverez en pièce jointe le justificatif du remboursement simulé de ${formatEurFr(data.totalAmountCents)} TTC pour votre dossier ${reference}. Ce remboursement a été effectué en mode test. Aucun crédit bancaire réel ne sera effectué.`
  const items = (data.lines ?? []).map(line => {
    const unit = line.unit === 'piece' ? 'pce' : line.unit === 'liter' ? 'L' : line.unit
    const product = [line.name, line.code].filter(Boolean).join(' / ') || 'Article'
    return product + ' · ' + line.quantity.toLocaleString('fr-FR') + ' ' + unit +
      ' · HT ' + formatEurFr(line.netCents) + ' · TVA ' + (line.rateBp / 100).toLocaleString('fr-FR') +
      ' % (' + formatEurFr(line.taxCents) + ') · TTC ' + formatEurFr(line.netCents + line.taxCents)
  })
  const caption = 'Articles remboursés' + (data.invoiceReference ? ' · Facture ' + data.invoiceReference : '')
  const detailText = items.length ? '\n\n' + caption + '\n' + items.join('\n') : ''
  const detailHtml = items.length ? '<p><strong>' + escapeHtml(caption) + '</strong></p><ul>' +
    items.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>' : ''
  return {
    subject,
    text: `Bonjour,\n\n${body}${detailText}\n\nL’équipe SAV Fruitstock.`,
    html: wrapHtml(`<p>Bonjour,</p><p>${escapeHtml(body)}</p>${detailHtml}<p>L’équipe SAV Fruitstock.</p>`, {
      dossierUrl: data.dossierUrl ?? null,
      unsubscribeUrl: null,
    }),
  }
}
