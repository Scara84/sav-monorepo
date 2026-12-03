import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiHandler } from '../../../../api/_lib/types'
import { stripeRefundHandler, stripeRefundAvailable } from '../../../../api/_lib/shop-compensation/refund-handler'
import { mockReq, mockRes } from '../_lib/test-helpers'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../api/_lib/middleware/with-rate-limit', () => ({ withRateLimit: () => (handler: ApiHandler) => handler }))
vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({ supabaseAdmin: () => ({ rpc }) }))

const operation = '87ab3bb8-a1c0-491b-aba1-cc8b77c7e360'
const email = 'guest@example.invalid'
const chargeId = 'ch_testfixture'
async function issue(body: unknown = { amountCents: 500 }) {
  const request = mockReq({ method: 'POST', headers: {}, body })
  request.user = { sub: 4, type: 'operator', role: 'sav-operator', exp: 9999999999 }
  const response = mockRes()
  await stripeRefundHandler(11)(request, response)
  return response
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'X-SAV-Stripe-Projection': 'refund-test-v1' } })
}

function setup() {
  const state = {
    id: operation, sav_id: 11, observation_version: 0, mode: 'stripe_refund', status: 'reserved', invoice_ref: '#IN000123',
    beneficiary_email: email, amount_cents: 500, external_reference: null as string | null,
    stripe_charge_id: null as string | null, stripe_attempted_at: null as string | null,
  }
  rpc.mockImplementation(async (name, args) => {
    switch (name) {
      case 'read_shop_stripe_refund':
        expect(args).toEqual({ p_sav_id: 11, p_actor_operator_id: 4, p_reservation_id: operation })
        break
      case 'reconcile_shop_stripe_refund':
        expect(args.p_expected_version).toBe(state.observation_version)
        state.observation_version++
        state.status = args.p_status
        break
      case 'reserve_shop_compensation':
        expect(args).toEqual({ p_sav_id: 11, p_actor_operator_id: 4, p_mode: 'stripe_refund', p_amount_cents: 500 })
        break
      case 'start_shop_stripe_refund':
        state.stripe_charge_id = args.p_charge_id
        state.stripe_attempted_at ??= new Date().toISOString()
        break
      case 'observe_shop_stripe_refund':
        state.status = args.p_status
        state.external_reference = args.p_external_reference
        break
      case 'refuse_unattempted_shop_stripe_refund':
        if (state.stripe_charge_id) return { error: { message: 'SHOP_STRIPE_ALREADY_ATTEMPTED' } }
        state.status = 'refused'
        break
      case 'refuse_attempted_shop_stripe_refund':
        state.status = 'refused'
        break
      default: throw new Error('RPC inattendue')
    }
    return { data: { ...state } }
  })
  const native = {
    invoice_ref: '#IN000123', invoice_id: 123, order_id: 100, cart_id: 200,
    order_reference: 'ORDER123', beneficiary_email_sha256: createHash('sha256').update(email).digest('hex'),
    paid_amount_cents: 1400, currency: 'EUR', payment_id: chargeId,
  }
  const payment = {
    id: chargeId, object: 'charge', amount: 1400, amount_captured: 1400, amount_refunded: 200,
    paid: true, captured: true, status: 'succeeded', currency: 'eur', livemode: false,
    metadata: { id_cart: '200' }, payment_intent: 'pi_test', billing_details: { email },
  }
  const intent = { id: 'pi_test', object: 'payment_intent', latest_charge: chargeId,
    amount_received: 1400, status: 'succeeded', currency: 'eur', livemode: false, metadata: { id_cart: '200' } }
  const refund = {
    object: 'refund', id: 're_test', charge: chargeId, amount: 500, currency: 'eur',
    metadata: { sav_operation_id: operation }, status: 'succeeded',
  }
  const rows: (typeof refund)[] = []
  const keys = new Map<string, typeof refund>()
  const control = {
    loseResponse: false, resolverError: 0, pageSize: 100, ambiguousPost: false,
    closure: null as null | Record<string, unknown>, closureReads: 0,
    postRefusal: null as null | Record<string, unknown>, plainProjection: false,
  }
  const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input)
    expect(init?.redirect).toBe('error')
    if (url.port === '7151' && url.pathname === '/sav-original-payments') {
      expect([...url.searchParams]).toEqual([['invoice_ref', '#IN000123']])
      return control.resolverError ? Response.json({ errors: [{ code: control.resolverError }] }, { status: 400 }) : Response.json(native)
    }
    expect(new Headers(init?.headers).get('X-SAV-Stripe-Projection')).toBe('refund-test-v1')
    expect(url.port).toBe('7152')
    if (url.pathname === '/sav-refund-closures/' + operation) {
      expect(init?.method).toBe('GET')
      expect(init?.cache).toBe('no-store')
      control.closureReads++
      return control.closure ? json(control.closure) : json({}, 404)
    }
    if (url.pathname === '/v1/charges/' + chargeId) return control.plainProjection ? Response.json(payment) : json(payment)
    if (url.pathname === '/v1/payment_intents/pi_test') return json(intent)
    if (url.pathname === '/v1/refunds/' + refund.id) {
      expect(init?.method).toBe('GET')
      expect(init?.cache).toBe('no-store')
      return json(refund)
    }
    expect(url.pathname).toBe('/v1/refunds')
    if (init?.method !== 'POST') {
      expect(url.searchParams.get('charge')).toBe(chargeId)
      expect(url.searchParams.get('limit')).toBe('100')
      const last = url.searchParams.get('starting_after')
      const start = last ? rows.findIndex(row => row.id === last) + 1 : 0
      return json({ object: 'list', data: rows.slice(start, start + control.pageSize), has_more: start + control.pageSize < rows.length })
    }
    const key = new Headers(init.headers).get('Idempotency-Key')
    expect(key).toBe(operation)
    expect(String(init.body)).toBe(new URLSearchParams({ charge: chargeId, amount: '500', 'metadata[sav_operation_id]': operation }).toString())
    if (control.postRefusal) return json(control.postRefusal, 400)
    if (control.ambiguousPost) return json({ error: { code: 'charge_already_refunded' } }, 400)
    if (!keys.has(key!)) {
      keys.set(key!, refund)
      rows.push(refund)
    }
    if (control.loseResponse) { control.loseResponse = false; throw new Error('Réponse perdue') }
    return json(keys.get(key!))
  })
  vi.stubGlobal('fetch', fetchMock)
  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').length
  return { state, native, payment, intent, refund, rows, keys, control, fetchMock, posts }
}

beforeEach(() => {
  rpc.mockReset()
  vi.stubEnv('SHOP_PAYMENT_CONNECTOR_URL', 'http://127.0.0.1:7151/sav-original-payments')
  vi.stubEnv('STRIPE_TEST_CONNECTOR_URL', 'http://127.0.0.1:7152')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('remboursement sur le paiement de test d’origine', () => {
  it('refuse un relais non local ou la surcharge de la charge', async () => {
    setup()
    expect((await issue({ amountCents: 500, charge: chargeId })).statusCode).toBe(400)
    vi.stubEnv('STRIPE_TEST_CONNECTOR_URL', 'https://stripe.invalid')
    expect(stripeRefundAvailable()).toBe(false)
    expect((await issue()).statusCode).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([['SHOP_COMPENSATION_CONFLICT', 409], ['SHOP_COMPENSATION_FORBIDDEN', 403], ['SHOP_COMPENSATION_INELIGIBLE', 422]])(
    'respecte l’exclusion du code et les droits : %s', async (message, status) => {
      const fixture = setup()
      rpc.mockResolvedValue({ error: { message } })
      expect((await issue()).statusCode).toBe(status)
      expect(fixture.fetchMock).not.toHaveBeenCalled()
    })

  it.each(['charge', 'intent'])('confirme le remboursement partiel via %s', async kind => {
    const f = setup()
    if (kind === 'intent') f.native.payment_id = 'pi_test'
    expect((await issue()).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect((await issue()).statusCode).toBe(200)
    expect(f.posts()).toBe(1)
  })

  it.each(['livemode', 'email', 'cart', 'currency', 'captured', 'charge', 'remaining', 'owner', 'order', 'invoice', 'missing_ownership'])(
    'refuse la preuve incohérente avant émission : %s', async reason => {
      const f = setup()
      if (reason === 'livemode') f.payment.livemode = true
      if (reason === 'email') f.payment.billing_details.email = 'other@example.invalid'
      if (reason === 'cart') f.intent.metadata.id_cart = '999'
      if (reason === 'currency') f.payment.currency = 'usd'
      if (reason === 'captured') f.payment.amount_captured--
      if (reason === 'charge') f.intent.latest_charge = 'ch_wrong'
      if (reason === 'remaining') f.payment.amount_refunded = 950
      if (reason === 'owner') f.native.beneficiary_email_sha256 = 'f'.repeat(64)
      if (reason === 'order') Object.assign(f.payment.metadata, { order_reference: 'OTHER' })
      if (reason === 'missing_ownership') {
        Object.assign(f.payment, { metadata: {}, payment_intent: null, billing_details: { email: null } })
      }
      if (reason === 'invoice') f.native.invoice_ref = '#IN000333'
      expect((await issue()).statusCode).toBe(422)
      expect(f.state.status).toBe('refused')
      expect(f.posts()).toBe(0)
    })

  it.each([23001, 23002])('signale un paiement absent ou ambigu (%i)', async code => {
    const f = setup()
    f.control.resolverError = code
    expect((await issue()).statusCode).toBe(422)
    expect(f.posts()).toBe(0)
    expect(f.state.status).toBe('refused')
  })

  it('retrouve l’échec si sa réponse est perdue ; une nouvelle confirmation désigne le refus précédent', async () => {
    const f = setup()
    f.refund.status = 'failed'
    expect((await issue()).jsonBody).toEqual({ status: 'failed', reference: 're_test' })
    expect((await issue()).jsonBody).toEqual({ status: 'failed', reference: 're_test' })
    expect(f.posts()).toBe(1)
    rpc.mockResolvedValueOnce({ error: { message: 'SHOP_COMPENSATION_CONFLICT' } })
    expect((await issue({ amountCents: 500, expectedPreviousReservationId: operation })).statusCode).toBe(409)
    expect(rpc).toHaveBeenLastCalledWith('reserve_shop_compensation', expect.objectContaining({
      p_expected_previous_reservation_id: operation, p_mode: 'stripe_refund',
    }))
    expect(f.posts()).toBe(1)
  })

  it('émet la nouvelle réservation autorisée après le refus et retrouve sa référence au rejeu', async () => {
    const f = setup()
    const previous = '41c6ba55-8bd5-4d12-8d14-cd77c30b034c'
    rpc.mockResolvedValueOnce({ data: { ...f.state, id: previous, status: 'failed', external_reference: 're_previous' } })
    expect((await issue()).jsonBody).toEqual({ status: 'failed', reference: 're_previous' })
    expect(f.posts()).toBe(0)
    const input = { amountCents: 500, expectedPreviousReservationId: previous }
    rpc.mockResolvedValueOnce({ data: { ...f.state } })
    expect((await issue(input)).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect(rpc).toHaveBeenCalledWith('reserve_shop_compensation', expect.objectContaining({ p_expected_previous_reservation_id: previous }))
    rpc.mockResolvedValueOnce({ data: { ...f.state } })
    expect((await issue(input)).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect(f.posts()).toBe(1)
  })

  it('suit une intervention requise sur le même remboursement jusqu’à sa confirmation', async () => {
    const f = setup()
    f.refund.status = 'requires_action'
    expect((await issue()).jsonBody).toEqual({ status: 'needs_action', reference: 're_test' })
    f.refund.status = 'succeeded'
    expect((await issue()).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect(f.posts()).toBe(1)
  })

  it.each([['failed', 'failed'], ['requires_action', 'needs_action']])('relit un confirmé devenu %s, sans réservation ni envoi', async (remote, expected) => {
    const f = setup()
    expect((await issue()).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    rpc.mockClear()
    f.fetchMock.mockClear()
    f.refund.status = remote
    vi.stubEnv('SHOP_PAYMENT_CONNECTOR_URL', '')
    expect((await issue({ refreshReservationId: operation })).jsonBody).toEqual({ status: expected, reference: 're_test' })
    expect(f.state.status).toBe(expected)
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['read_shop_stripe_refund', 'reconcile_shop_stripe_refund'])
    expect(f.fetchMock.mock.calls.map(([url, init]) => [new URL(url).pathname, init?.method])).toEqual([
      ['/v1/charges/' + chargeId, 'GET'], ['/v1/refunds/re_test', 'GET'],
    ])
  })

  it.each(['pending', 'requires_action'])('un rejeu par montant après actualisation utilise le rapprochement pour %s', async remote => {
    const f = setup()
    f.refund.status = remote
    await issue()
    await issue({ refreshReservationId: operation })
    f.refund.status = 'succeeded'
    rpc.mockClear()
    f.fetchMock.mockClear()
    expect((await issue()).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'reserve_shop_compensation', 'read_shop_stripe_refund', 'reconcile_shop_stripe_refund',
    ])
    expect(f.posts()).toBe(0)
  })

  it('refuse le rejeu par montant si la référence relue diffère de la réservation', async () => {
    const f = setup()
    f.refund.status = 'pending'
    await issue()
    rpc.mockResolvedValueOnce({ data: { ...f.state } })
      .mockResolvedValueOnce({ data: { ...f.state, external_reference: 're_other' } })
    f.fetchMock.mockClear()
    expect((await issue()).statusCode).toBe(503)
    expect(f.fetchMock).not.toHaveBeenCalled()
  })

  it('relit la référence après une observation concurrente et abandonne la réponse périmée', async () => {
    const f = setup()
    await issue()
    const original = rpc.getMockImplementation()!
    let stale = true
    rpc.mockImplementation(async (name, args) => {
      if (name === 'reconcile_shop_stripe_refund' && stale) {
        stale = false
        f.state.observation_version++
        f.refund.status = 'failed'
        return { error: { message: 'SHOP_STRIPE_STALE_OBSERVATION' } }
      }
      return original(name, args)
    })
    f.fetchMock.mockClear()
    expect((await issue({ refreshReservationId: operation })).jsonBody).toEqual({ status: 'failed', reference: 're_test' })
    expect(f.fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === '/v1/refunds/re_test')).toHaveLength(2)
    expect(f.posts()).toBe(0)
  })

  it('conserve le statut en cas de réponse discordante et refuse le mélange lecture/création', async () => {
    const f = setup()
    await issue()
    rpc.mockClear()
    f.fetchMock.mockClear()
    f.refund.metadata.sav_operation_id = 'autre'
    expect((await issue({ refreshReservationId: operation })).statusCode).toBe(503)
    expect(f.state.status).toBe('confirmed')
    expect((await issue({ refreshReservationId: operation, amountCents: 500 })).statusCode).toBe(400)
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['read_shop_stripe_refund'])
    expect(f.posts()).toBe(0)
  })

  it('refuse une lecture non autorisée avant toute consultation distante', async () => {
    const f = setup()
    rpc.mockResolvedValueOnce({ error: { message: 'SHOP_COMPENSATION_FORBIDDEN' } })
    expect((await issue({ refreshReservationId: operation })).statusCode).toBe(403)
    expect(f.fetchMock).not.toHaveBeenCalled()
  })

  it('refuse de lire une réponse Stripe non projetée', async () => {
    const f = setup()
    f.control.plainProjection = true
    expect((await issue()).statusCode).toBe(503)
    expect(f.state.status).toBe('reserved')
    expect(f.posts()).toBe(0)
  })

  it('compte les remboursements en attente sans consulter le solde marchand', async () => {
    const f = setup()
    f.rows.push({ ...f.refund, id: 're_previous', amount: 1100, metadata: { sav_operation_id: 'other' }, status: 'pending' })
    expect((await issue()).statusCode).toBe(422)
    expect(f.posts()).toBe(0)
  })

  it.each(['failed', 'canceled', 'succeeded'])('rapproche un état en attente puis %s', async status => {
    const f = setup()
    f.refund.status = 'pending'
    expect((await issue()).jsonBody).toEqual({ status: 'pending', reference: 're_test' })
    f.refund.status = status
    expect((await issue()).jsonBody).toEqual({ status: status === 'succeeded' ? 'confirmed' : 'failed', reference: 're_test' })
    expect(f.posts()).toBe(1)
  })

  it('rapproche une réponse perdue sur une page suivante au-delà de 24 heures', async () => {
    const f = setup()
    f.control.loseResponse = true
    expect((await issue()).statusCode).toBe(503)
    f.state.stripe_attempted_at = new Date(Date.now() - 48 * 3600000).toISOString()
    f.control.pageSize = 1
    f.rows.unshift({ ...f.refund, id: 're_other', metadata: { sav_operation_id: 'other' } })
    expect((await issue()).jsonBody).toEqual({ status: 'confirmed', reference: 're_test' })
    expect(f.posts()).toBe(1)
  })

  it('préserve une tentative ancienne sans référence retrouvée', async () => {
    const f = setup()
    f.state.stripe_charge_id = chargeId
    f.state.stripe_attempted_at = new Date(Date.now() - 23 * 3600000).toISOString()
    expect((await issue()).statusCode).toBe(503)
    expect(f.state.status).toBe('reserved')
    expect(f.posts()).toBe(0)
  })

  it.each(['exact', 'absent', 'wrong_operation', 'wrong_charge', 'wrong_amount', 'live'])('consulte le certificat après 23 heures sans émettre : %s', async variant => {
    const f = setup()
    f.state.stripe_charge_id = chargeId
    f.state.stripe_attempted_at = new Date(Date.now() - 48 * 3600000).toISOString()
    f.payment.amount_refunded = 1400
    if (variant !== 'absent') f.control.closure = {
      code: 'SAV_STRIPE_REFUND_NOT_CREATED', operation_id: variant === 'wrong_operation' ? 'unknown' : operation,
      charge: variant === 'wrong_charge' ? 'ch_other' : chargeId, amount: variant === 'wrong_amount' ? 510 : 500,
      currency: 'eur', livemode: variant === 'live',
    }
    expect((await issue()).statusCode).toBe(variant === 'exact' ? 422 : 503)
    expect(f.state.status).toBe(variant === 'exact' ? 'refused' : 'reserved')
    expect(f.control.closureReads).toBe(1)
    expect(f.posts()).toBe(0)
  })

  it.each(['duplicate', 'amount', 'charge', 'known_missing'])('bloque une concordance douteuse : %s', async reason => {
    const f = setup()
    f.state.stripe_charge_id = chargeId
    f.state.stripe_attempted_at = new Date().toISOString()
    if (reason === 'known_missing') f.state.external_reference = 're_missing'
    else f.rows.push({ ...f.refund })
    if (reason === 'amount') f.rows[0]!.amount++
    if (reason === 'charge') f.rows[0]!.charge = 'ch_other'
    if (reason === 'duplicate') f.rows.push({ ...f.refund, id: 're_second' })
    expect((await issue()).statusCode).toBe(503)
    expect(f.state.status).toBe('reserved')
    expect(f.posts()).toBe(0)
  })

  it('préserve la réservation après un refus HTTP sans preuve durable', async () => {
    const f = setup()
    f.control.ambiguousPost = true
    expect((await issue()).statusCode).toBe(503)
    expect(f.state.status).toBe('reserved')
    expect(f.posts()).toBe(1)
  })

  it.each(['exact', 'another_operation', 'wrong_charge', 'wrong_amount', 'live'])('vérifie la preuve durable du relais après envoi : %s', async variant => {
    const f = setup()
    f.control.postRefusal = {
      code: 'SAV_STRIPE_REFUND_NOT_CREATED', operation_id: variant === 'another_operation' ? 'unknown' : operation,
      charge: variant === 'wrong_charge' ? 'ch_other' : chargeId, amount: variant === 'wrong_amount' ? 510 : 500,
      currency: 'eur', livemode: variant === 'live',
    }
    expect((await issue()).statusCode).toBe(variant === 'exact' ? 422 : 503)
    expect(f.state.status).toBe(variant === 'exact' ? 'refused' : 'reserved')
    expect(f.posts()).toBe(1)
  })

  it('deux confirmations concurrentes utilisent la même clé et le même remboursement', async () => {
    const f = setup()
    const result = await Promise.all([issue(), issue()])
    expect(result.map(r => r.jsonBody)).toEqual(Array(2).fill({ status: 'confirmed', reference: 're_test' }))
    expect(f.keys.size).toBe(1)
  })
})
