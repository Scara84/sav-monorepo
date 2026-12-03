import { z } from 'zod'
import { supabaseAdmin } from '../clients/supabase-admin'
import { sendError } from '../errors'
import { withRateLimit } from '../middleware/with-rate-limit'
import { ensureRequestId } from '../request-id'
import type { ApiHandler, ApiResponse } from '../types'
import { CertifiedRefundRefusal, createRefund, PaymentRefusal, readCharge, readKnownRefund, reconcile, refundConnectors, refundStatus, stripeTestEndpoint, resolveCharge, resolveNativePayment } from './stripe-refund-client'

const requestBody = z.object({
  amountCents: z.number().int().positive().safe(), expectedPreviousReservationId: z.string().uuid().optional(),
}).strict()
const reservation = z.object({
  id: z.string().uuid(), mode: z.literal('stripe_refund'), status: z.enum(['reserved', 'pending', 'needs_action', 'confirmed', 'failed', 'refused']),
  amount_cents: z.number().int().positive().safe(), invoice_ref: z.string(), beneficiary_email: z.string().email(),
  stripe_charge_id: z.string().nullable(), stripe_attempted_at: z.string().nullable(),
  external_reference: z.string().regex(/^re_[A-Za-z0-9_]+$/).nullable(),
})
const observed = z.object({
  status: z.enum(['pending', 'needs_action', 'confirmed', 'failed']), external_reference: z.string().regex(/^re_[A-Za-z0-9_]+$/),
})

const refreshBody = z.object({ refreshReservationId: z.string().uuid() }).strict()
const trackable = z.object({
  id: z.string().uuid(), sav_id: z.number().int(), amount_cents: z.number().int().positive().safe(),
  external_reference: z.string().regex(/^re_[A-Za-z0-9_]+$/), stripe_charge_id: z.string().regex(/^ch_[A-Za-z0-9_]+$/),
  observation_version: z.number().int().nonnegative().safe(),
})

export function stripeRefundAvailable(knownRefund = false) {
  return knownRefund ? stripeTestEndpoint() !== null : refundConnectors() !== null
}

async function refreshKnownRefund(savId: number, actorId: number, id: string, res: ApiResponse, requestId: string, expectedReference?: string) {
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
    if (expectedReference && saved.external_reference !== expectedReference) throw new Error('Référence de réservation incohérente')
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
    if (!input.success) return sendError(res, 'VALIDATION_FAILED', 'Montant TTC invalide.', requestId)
    const connectors = refundConnectors()
    if (!connectors) return sendError(res, 'DEPENDENCY_DOWN', 'Connexion au remboursement de test indisponible.', requestId)

    try {
      const admin = supabaseAdmin()
      const reserved = await admin.rpc('reserve_shop_compensation', {
        p_sav_id: savId, p_mode: 'stripe_refund', p_amount_cents: input.data.amountCents, p_actor_operator_id: actor.sub,
        ...(input.data.expectedPreviousReservationId && { p_expected_previous_reservation_id: input.data.expectedPreviousReservationId }),
      })
      if (reserved.error) {
        const code = reserved.error.message
        if (code === 'SHOP_COMPENSATION_FORBIDDEN') return sendError(res, 'FORBIDDEN', 'Action réservée au gestionnaire assigné ou à un administrateur.', requestId)
        if (code === 'SHOP_COMPENSATION_CONFLICT') return sendError(res, 'CONFLICT', 'Le suivi de la compensation a changé. Rechargez la fiche avant de confirmer.', requestId)
        if (['SHOP_COMPENSATION_SOURCE', 'SHOP_COMPENSATION_INELIGIBLE', 'SHOP_COMPENSATION_LINES_INVALID', 'SHOP_COMPENSATION_AMOUNT_MISMATCH'].includes(code)) {
          return sendError(res, 'BUSINESS_RULE', 'Le dossier ou le montant ne permet plus ce remboursement.', requestId)
        }
        throw reserved.error
      }
      const op = reservation.parse(reserved.data)
      if (op.amount_cents !== input.data.amountCents) throw new Error('Montant de réservation incohérent')
      if (op.status === 'pending' || op.status === 'needs_action') {
        if (!op.external_reference) throw new Error('Référence du remboursement manquante')
        return await refreshKnownRefund(savId, actor.sub, op.id, res, requestId, op.external_reference)
      }
      if (op.status === 'confirmed' || (op.status === 'failed' && op.external_reference)) {
        const result = observed.parse(op)
        return res.status(200).json({ status: result.status, reference: result.external_reference })
      }
      if (op.status === 'refused' || op.status === 'failed') return sendError(res, 'BUSINESS_RULE', 'Remboursement refusé.', requestId)
      try {
        const charge = op.stripe_charge_id ? await readCharge(connectors.stripe, op.stripe_charge_id)
          : await resolveCharge(connectors.stripe,
            await resolveNativePayment(connectors.resolver, op.invoice_ref, op.beneficiary_email), op.beneficiary_email)
        const history = await reconcile(connectors.stripe, charge, op.id, op.amount_cents, op.external_reference)
        const available = charge.paid && charge.captured && charge.status === 'succeeded' && history.available >= op.amount_cents
        if (!history.match && !available && !op.stripe_charge_id) {
          throw new PaymentRefusal('Le montant disponible sur le paiement d’origine est insuffisant.')
        }
        let startedAt = op.stripe_attempted_at
        if (!op.stripe_charge_id) {
          const start = await admin.rpc('start_shop_stripe_refund', { p_reservation_id: op.id, p_charge_id: charge.id })
          if (start.error || start.data?.stripe_charge_id !== charge.id) throw new Error('Paiement non épinglé')
          if (start.data.status === 'confirmed' || (start.data.status === 'failed' && start.data.external_reference)) {
            const result = observed.parse(start.data)
            return res.status(200).json({ status: result.status, reference: result.external_reference })
          }
          if (start.data.status === 'refused' || start.data.status === 'failed') {
            return sendError(res, 'BUSINESS_RULE', 'Le remboursement a été définitivement refusé.', requestId)
          }
          if (start.data.external_reference && start.data.external_reference !== history.match?.id) {
            throw new Error('Une observation plus récente doit être rapprochée')
          }
          startedAt = start.data.stripe_attempted_at
        }
        if (!startedAt) throw new Error('Tentative non datée')
        const refund = history.match ?? await createRefund(connectors.stripe, charge.id, op.id, op.amount_cents, startedAt, available)
        const status = refundStatus(refund)
        const observation = await admin.rpc('observe_shop_stripe_refund', {
          p_reservation_id: op.id, p_charge_id: charge.id, p_external_reference: refund.id, p_status: status,
        })
        if (observation.error) throw observation.error
        const result = observed.parse(observation.data)
        if (result.external_reference !== refund.id) throw new Error('Référence de remboursement incohérente')
        return res.status(200).json({ status: result.status, reference: result.external_reference })
      } catch (error) {
        if (error instanceof CertifiedRefundRefusal) {
          const refusal = await admin.rpc('refuse_attempted_shop_stripe_refund', {
            p_reservation_id: op.id, p_charge_id: error.charge,
          })
          if (!refusal.error && ['failed', 'refused'].includes(refusal.data?.status)) {
            return sendError(res, 'BUSINESS_RULE', error.message, requestId)
          }
        }
        if (error instanceof PaymentRefusal && !op.stripe_charge_id) {
          // SQL refuses to release if another request pinned the charge after our read.
          const refusal = await admin.rpc('refuse_unattempted_shop_stripe_refund', { p_reservation_id: op.id })
          if (!refusal.error && refusal.data?.status === 'refused') return sendError(res, 'BUSINESS_RULE', error.message, requestId)
        }
        throw error
      }
    } catch {
      return sendError(res, 'DEPENDENCY_DOWN', 'Résultat du remboursement incertain. Reprenez la même opération pour le vérifier.', requestId)
    }
  })
}
