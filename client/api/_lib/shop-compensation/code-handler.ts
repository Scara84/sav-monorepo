import { z } from 'zod'
import { supabaseAdmin } from '../clients/supabase-admin'
import { sendError } from '../errors'
import { withRateLimit } from '../middleware/with-rate-limit'
import { ensureRequestId } from '../request-id'
import type { ApiHandler } from '../types'
import { shopCodeConnector, shopVoucherCodePattern } from './connector'

const requestBody = z.object({
  amountCents: z.number().int().positive().safe(), expectedPreviousReservationId: z.string().uuid().optional(),
}).strict()
const voucher = z.object({ code: z.string().regex(shopVoucherCodePattern) })

async function readVoucherResponse(response: Response, direct: boolean) {
  if (!direct) return response.json()
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Réponse boutique vide')
  const body = Buffer.alloc(4096)
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.length > body.length - length) {
        await reader.cancel()
        throw new Error('Réponse boutique trop volumineuse')
      }
      body.set(value, length)
      length += value.length
    }
    return JSON.parse(body.toString('utf8', 0, length))
  } finally {
    reader.releaseLock()
  }
}

export function shopCodeHandler(savId: number): ApiHandler {
  return withRateLimit({
    bucketPrefix: 'shop-compensation:code',
    keyFrom: req => req.user?.type === 'operator' ? `op:${req.user.sub}` : undefined,
    max: 10,
    window: '1m',
  })(async (req, res) => {
    const requestId = ensureRequestId(req)
    const actor = req.user
    if (actor?.type !== 'operator') return sendError(res, 'FORBIDDEN', 'Accès gestionnaire requis.', requestId)
    const input = requestBody.safeParse(req.body)
    if (!input.success) return sendError(res, 'VALIDATION_FAILED', 'Montant TTC invalide.', requestId)
    const endpoint = shopCodeConnector()
    if (!endpoint) return sendError(res, 'DEPENDENCY_DOWN', 'Émission du code indisponible.', requestId)
    const direct = endpoint !== 'preview-function' && endpoint.direct === true
    const admin = supabaseAdmin()
    try {
      const reservation = await admin.rpc('reserve_shop_compensation', {
        p_sav_id: savId, p_mode: 'shop_code', p_amount_cents: input.data.amountCents,
        p_actor_operator_id: actor.sub,
        ...(input.data.expectedPreviousReservationId && { p_expected_previous_reservation_id: input.data.expectedPreviousReservationId }),
      })
      if (reservation.error) {
        const error = reservation.error.message
        if (error === 'SHOP_COMPENSATION_FORBIDDEN') return sendError(res, 'FORBIDDEN', 'Action réservée au gestionnaire assigné ou à un administrateur.', requestId)
        if (error === 'SHOP_COMPENSATION_CONFLICT') return sendError(res, 'CONFLICT', 'Le suivi de la compensation a changé. Rechargez la fiche avant de confirmer.', requestId)
        if (['SHOP_COMPENSATION_SOURCE','SHOP_COMPENSATION_INELIGIBLE','SHOP_COMPENSATION_LINES_INVALID','SHOP_COMPENSATION_AMOUNT_MISMATCH'].includes(error)) {
          return sendError(res, 'BUSINESS_RULE', 'Le dossier ou le montant ne permet plus cette compensation.', requestId)
        }
        throw reservation.error
      }
      const operation = reservation.data
      if (operation.status === 'refused') return sendError(res, 'BUSINESS_RULE', 'La boutique a refusé cette émission. Aucun code créé.', requestId)
      if (operation.status === 'confirmed') {
        const replay = await admin.rpc('confirm_shop_compensation', {
          p_reservation_id: operation.id, p_external_reference: operation.external_reference,
        })
        if (replay.error) throw replay.error
        return res.status(200).json({ code: operation.external_reference })
      }
      const body = { operation_id: operation.id, invoice_ref: operation.invoice_ref,
        beneficiary_email: operation.beneficiary_email, amount_cents: operation.amount_cents }
      let response: Response
      if (endpoint === 'preview-function') {
        const issued = await admin.functions.invoke('sav-voucher', { body })
        if (issued.error && !(issued.error.context instanceof Response)) throw issued.error
        response = issued.error ? issued.error.context : Response.json(issued.data)
      } else {
        response = await fetch(endpoint.url, {
          method: 'POST', headers: {
            'Content-Type': 'application/json',
            ...(endpoint.authorization && { Authorization: endpoint.authorization }),
          },
          redirect: 'error', signal: AbortSignal.timeout(8_000), body: JSON.stringify(body),
        })
      }
      if (response.status === 400) {
        const refusal = await readVoucherResponse(response, direct)
        if (refusal?.errors?.[0]?.code === 22001 || refusal?.errors?.[0]?.code === '22001') {
          const state = await admin.rpc('refuse_shop_compensation', { p_reservation_id: operation.id })
          if (state.error) throw state.error
          return sendError(res, 'BUSINESS_RULE', 'La boutique a refusé la facture ou le bénéficiaire. Aucun code créé.', requestId)
        }
      }
      if (!response.ok || (direct && response.status !== 200)) {
        if (direct && !response.bodyUsed) await response.body?.cancel()
        throw new Error('Émission non confirmée')
      }
      const result = voucher.parse(await readVoucherResponse(response, direct))
      const confirmed = await admin.rpc('confirm_shop_compensation', {
        p_reservation_id: operation.id, p_external_reference: result.code,
      })
      if (confirmed.error) throw confirmed.error
      return res.status(200).json({ code: result.code })
    } catch {
      return sendError(res, 'DEPENDENCY_DOWN', 'Émission non confirmée. Rechargez la fiche puis reprenez la même demande.', requestId)
    }
  })
}
