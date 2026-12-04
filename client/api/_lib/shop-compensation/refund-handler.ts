import { waitUntilOrVoid } from '../pdf/wait-until'
import { runRetryEmails } from '../cron-runners/retry-emails'
import { z } from 'zod'
import { supabaseAdmin } from '../clients/supabase-admin'
import { sendError } from '../errors'
import { withRateLimit } from '../middleware/with-rate-limit'
import { ensureRequestId } from '../request-id'
import type { ApiHandler, ApiResponse } from '../types'
import { readKnownRefund, refundStatus, stripeTestEndpoint } from './stripe-refund-client'

const requestBody = z.object({
  amountCents: z.number().int().positive().safe(),
  refundReference: z.string().max(255).regex(/^re_[A-Za-z0-9_]+$/),
  attested: z.literal(true),
  expectedPreviousReservationId: z.string().uuid().optional(),
}).strict()
const observed = z.object({
  status: z.enum(['pending', 'needs_action', 'confirmed', 'failed']), external_reference: z.string().regex(/^re_[A-Za-z0-9_]+$/),
})

const refreshBody = z.object({ refreshReservationId: z.string().uuid() }).strict()
const trackable = z.object({
  id: z.string().uuid(), sav_id: z.number().int(), amount_cents: z.number().int().positive().safe(),
  external_reference: z.string().regex(/^re_[A-Za-z0-9_]+$/), stripe_charge_id: z.string().regex(/^ch_[A-Za-z0-9_]+$/),
  observation_version: z.number().int().nonnegative().safe(),
})

export function manualRefundTestMode() {
  return process.env.SHOP_MANUAL_REFUND_MODE !== 'live'
}

export function stripeRefundAvailable() {
  return stripeTestEndpoint() !== null
}

async function refreshKnownRefund(savId: number, actorId: number, id: string, res: ApiResponse, requestId: string) {
  const stripe = stripeTestEndpoint()
  if (!stripe) return sendError(res, 'DEPENDENCY_DOWN', 'Connexion au suivi Stripe indisponible.', requestId)
  const admin = supabaseAdmin()
  const lookup = { p_sav_id: savId, p_actor_operator_id: actorId, p_reservation_id: id }
  // A concurrent observation invalidates the response already read. Fetch it again once.
  for (let attempt = 0; attempt < 2; attempt++) {
    const snapshot = await admin.rpc('read_shop_stripe_refund', lookup)
    if (snapshot.error?.message === 'SHOP_COMPENSATION_FORBIDDEN') return sendError(res, 'FORBIDDEN', 'Accès au suivi refusé.', requestId)
    if (snapshot.error?.message === 'SHOP_STRIPE_NOT_TRACKABLE') return sendError(res, 'CONFLICT', 'Ce remboursement ne peut plus être actualisé.', requestId)
    if (snapshot.error) throw snapshot.error
    const saved = trackable.parse(snapshot.data)
    if (saved.id !== id || saved.sav_id !== savId) throw new Error('Dossier de remboursement incohérent')
    const refund = await readKnownRefund(stripe, saved.stripe_charge_id, id, saved.amount_cents, saved.external_reference)
    const result = await admin.rpc('reconcile_shop_stripe_refund', {
      ...lookup, p_charge_id: saved.stripe_charge_id, p_external_reference: refund.id,
      p_status: refundStatus(refund), p_expected_version: saved.observation_version,
    })
    if (result.error?.message === 'SHOP_STRIPE_STALE_OBSERVATION') continue
    if (result.error?.message === 'SHOP_COMPENSATION_FORBIDDEN') return sendError(res, 'FORBIDDEN', 'Accès au suivi refusé.', requestId)
    if (result.error) throw result.error
    const value = observed.parse(result.data)
    if (value.external_reference !== refund.id) throw new Error('Référence de remboursement incohérente')
    return res.status(200).json({ status: value.status, reference: value.external_reference })
  }
  return sendError(res, 'CONFLICT', 'Le remboursement a évolué pendant la lecture. Actualisez son suivi.', requestId)
}

export function stripeRefundHandler(savId: number): ApiHandler {
  return withRateLimit({
    bucketPrefix: 'shop-compensation:refund',
    keyFrom: req => req.user?.type === 'operator' ? `op:${req.user.sub}` : undefined,
    max: 10, window: '1m',
  })(async (req, res) => {
    const requestId = ensureRequestId(req)
    const actor = req.user
    if (actor?.type !== 'operator') return sendError(res, 'FORBIDDEN', 'Accès gestionnaire requis.', requestId)
    const followup = refreshBody.safeParse(req.body)
    if (followup.success) {
      try {
        return await refreshKnownRefund(savId, actor.sub, followup.data.refreshReservationId, res, requestId)
      } catch {
        return sendError(res, 'DEPENDENCY_DOWN', 'Actualisation du remboursement indisponible. Réessayez depuis la fiche.', requestId)
      }
    }
    const input = requestBody.safeParse(req.body)
    if (!input.success) return sendError(res, 'VALIDATION_FAILED', 'Référence, montant TTC et attestation du remboursement requis.', requestId)
    try {
      const { data, error } = await supabaseAdmin().rpc('confirm_manual_shop_refund', {
        p_sav_id: savId, p_actor_operator_id: actor.sub, p_amount_cents: input.data.amountCents,
        p_reference: input.data.refundReference, p_test_mode: manualRefundTestMode(),
        p_expected_previous_reservation_id: input.data.expectedPreviousReservationId ?? null,
      })
      if (error) {
        if (error.message === 'SHOP_COMPENSATION_FORBIDDEN') return sendError(res, 'FORBIDDEN', 'Action réservée au gestionnaire assigné ou à un administrateur.', requestId)
        if (error.message === 'SHOP_REFUND_ORDER_EMAIL_UNKNOWN') return sendError(res, 'BUSINESS_RULE', 'Adresse de commande non vérifiable pour ce dossier. Le justificatif ne peut pas être envoyé.', requestId)
        if (error.message === 'SHOP_COMPENSATION_CONFLICT') return sendError(res, 'CONFLICT', 'Référence déjà utilisée ou compensation incompatible. Rechargez la fiche.', requestId)
        if (['SHOP_COMPENSATION_SOURCE', 'SHOP_COMPENSATION_INELIGIBLE', 'SHOP_COMPENSATION_LINES_INVALID', 'SHOP_COMPENSATION_AMOUNT_MISMATCH'].includes(error.message)) {
          return sendError(res, 'BUSINESS_RULE', 'Vérifiez les lignes arbitrées, le montant facturé et le destinataire du dossier.', requestId)
        }
        throw error
      }
      const result = observed.parse(data)
      if (result.status !== 'confirmed' || result.external_reference !== input.data.refundReference) throw new Error('Confirmation incohérente')
      waitUntilOrVoid(runRetryEmails({ requestId, savId }).catch(() => undefined))
      return res.status(200).json({ status: result.status, reference: result.external_reference })
    } catch {
      return sendError(res, 'DEPENDENCY_DOWN', 'Confirmation indisponible. Rechargez la fiche avant de reprendre.', requestId)
    }
  })
}
