import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiHandler } from '../../../../api/_lib/types'
import { stripeRefundHandler } from '../../../../api/_lib/shop-compensation/refund-handler'
import { mockReq, mockRes } from '../_lib/test-helpers'

vi.mock('../../../../api/_lib/cron-runners/retry-emails', () => ({ runRetryEmails: async () => ({}) }))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../api/_lib/middleware/with-rate-limit', () => ({ withRateLimit: () => (handler: ApiHandler) => handler }))
vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({ supabaseAdmin: () => ({ rpc }) }))

const operation = '87ab3bb8-a1c0-491b-aba1-cc8b77c7e360'
const chargeId = 'ch_testfixture'
async function issue(body: unknown = { amountCents: 500 }) {
  const request = mockReq({ method: 'POST', headers: {}, body })
  request.user = { sub: 4, type: 'operator', role: 'sav-operator', exp: 9999999999 }
  const response = mockRes()
  await stripeRefundHandler(11)(request, response)
  return response
}

const confirmation = { amountCents: 500, refundReference: 're_test', attested: true }
beforeEach(() => {
  rpc.mockReset()
  vi.stubGlobal('fetch', vi.fn())
  vi.stubEnv('SHOP_MANUAL_REFUND_MODE', '')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('confirmation opérateur', () => {
  it.each([{ amountCents: 500 }, { ...confirmation, attested: false },
    { ...confirmation, testMode: false }, { ...confirmation, refundReference: 'pi_test' }])(
    'rejette une demande incomplète ou un mode imposé', async body => {
      expect((await issue(body)).statusCode).toBe(400)
      expect(rpc).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    })
  it.each([['', true], ['production', true], ['live', false]] as const)(
    'confirme selon la configuration serveur %s sans connexion au paiement', async (mode, testMode) => {
      vi.stubEnv('SHOP_MANUAL_REFUND_MODE', mode)
      rpc.mockResolvedValue({ data: { status: 'confirmed', external_reference: 're_test' } })
      expect((await issue(confirmation)).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
      expect(rpc).toHaveBeenCalledWith('confirm_manual_shop_refund', { p_sav_id: 11,
        p_actor_operator_id: 4, p_amount_cents: 500, p_reference: 're_test', p_test_mode: testMode,
        p_expected_previous_reservation_id: null })
      expect(fetch).not.toHaveBeenCalled()
    })
  it.each([['SHOP_COMPENSATION_CONFLICT',409],['SHOP_COMPENSATION_FORBIDDEN',403],
    ['SHOP_COMPENSATION_AMOUNT_MISMATCH',422]])('remonte le refus %s', async (message, status) => {
    rpc.mockResolvedValue({ error: { message } })
    expect((await issue(confirmation)).statusCode).toBe(status)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('actualise une ancienne opération uniquement en lecture', async () => {
    vi.stubEnv('STRIPE_TEST_CONNECTOR_URL', 'http://127.0.0.1:7152')
    const data = { id: operation, sav_id: 11, amount_cents: 500, observation_version: 0,
      external_reference: 're_test', stripe_charge_id: chargeId }
    rpc.mockResolvedValueOnce({ data }).mockResolvedValueOnce({ data: { ...data, status: 'confirmed' } })
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      expect(init?.method).toBe('GET')
      const projection = String(url).endsWith(chargeId)
        ? { object: 'charge', id: chargeId, amount: 500, amount_captured: 500, amount_refunded: 500,
          paid: true, captured: true, status: 'succeeded', currency: 'eur', livemode: false, metadata: {}, payment_intent: null }
        : { object: 'refund', id: 're_test', charge: chargeId, amount: 500, status: 'succeeded',
          currency: 'eur', metadata: { sav_operation_id: operation } }
      return Response.json(projection, { headers: { 'X-SAV-Stripe-Projection': 'refund-test-v1' } })
    })
    expect((await issue({ refreshReservationId: operation })).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
