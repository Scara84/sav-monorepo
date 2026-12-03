import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shopCodeHandler } from '../../../../api/_lib/shop-compensation/code-handler'
import { mockReq, mockRes } from '../_lib/test-helpers'
import type { ApiHandler } from '../../../../api/_lib/types'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../api/_lib/middleware/with-rate-limit', () => ({ withRateLimit: () => (handler: ApiHandler) => handler }))
vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({
  supabaseAdmin: () => ({ rpc, from: () => ({ select: () => ({ eq: () => ({
    single: async () => ({ data: { invoice_ref: '#FA000995', member: { email: 'guest@example.invalid' } } }),
  }) }) }) }),
}))

const op = { id: '7881ff35-87ed-4919-8c61-acba7380cb85', status: 'reserved', amount_cents: 1990, invoice_ref: '#FA000995', beneficiary_email: 'guest@example.invalid' }
async function issue(body: unknown = { amountCents: 1990 }) {
  const request = mockReq({ method: 'POST', headers: {}, body })
  request.user = { sub: 4, type: 'operator', role: 'sav-operator', exp: 9999999999 }
  const response = mockRes()
  await shopCodeHandler(9)(request, response)
  return response
}

beforeEach(() => {
  rpc.mockReset()
  vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'http://127.0.0.1:12345/api/sav_vouchers')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('émission du code pour un dossier arbitré', () => {
  it('refuse une surcharge de bénéficiaire avant toute réservation', async () => {
    expect((await issue({ amountCents: 1990, email: 'other@example.invalid' })).statusCode).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuse un relais absent ou externe avant toute écriture', async () => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'https://example.invalid')
    expect((await issue()).statusCode).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([['SHOP_COMPENSATION_FORBIDDEN',403],['SHOP_COMPENSATION_CONFLICT',409],
    ['SHOP_COMPENSATION_AMOUNT_MISMATCH',422]])('respecte le refus %s', async (message, status) => {
    rpc.mockResolvedValue({ error: { message } })
    const post = vi.fn()
    vi.stubGlobal('fetch',post)
    expect((await issue()).statusCode).toBe(status)
    expect(post).not.toHaveBeenCalled()
  })

  it('transmet la confirmation du nouvel essai et conserve un refus déjà connu sans émettre', async () => {
    rpc.mockResolvedValue({ data: { ...op, status: 'refused' } })
    const post = vi.fn()
    vi.stubGlobal('fetch', post)
    expect((await issue({ amountCents: 1990, expectedPreviousReservationId: op.id })).statusCode).toBe(422)
    expect(rpc).toHaveBeenCalledWith('reserve_shop_compensation', expect.objectContaining({
      p_expected_previous_reservation_id: op.id, p_mode: 'shop_code',
    }))
    expect(post).not.toHaveBeenCalled()
  })

  it('libère la réservation uniquement sur refus durable du prestataire', async () => {
    rpc.mockImplementation(async name => ({ data: name === 'reserve_shop_compensation' ? op : { status: 'refused' } }))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ errors: [{ code: 22001 }] }, { status: 400 })))
    expect((await issue()).statusCode).toBe(422)
    expect(rpc).toHaveBeenCalledWith('refuse_shop_compensation', { p_reservation_id: op.id })
  })

  it('retrouve le même code après création et perte de la réponse du prestataire', async () => {
    let confirmed: string | null = null
    const issued = new Map<string,string>()
    rpc.mockImplementation(async (name, args) => {
      if (name === 'reserve_shop_compensation') {
        expect(args).toEqual({ p_sav_id: 9, p_mode: 'shop_code', p_amount_cents: 1990, p_actor_operator_id: 4 })
        return { data: { ...op, status: confirmed ? 'confirmed' : 'reserved', external_reference: confirmed } }
      }
      expect(name).toBe('confirm_shop_compensation')
      confirmed = args.p_external_reference
      return { data: { ...op, status: 'confirmed', external_reference: confirmed } }
    })
    let dropResponse = true
    const post = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      expect(body).toEqual({ operation_id: op.id, invoice_ref: '#FA000995',
        beneficiary_email: 'guest@example.invalid', amount_cents: 1990 })
      if (!issued.has(body.operation_id)) issued.set(body.operation_id,'SAV-A012345678901234567890AB')
      if (dropResponse) { dropResponse = false; throw new Error('test interruption') }
      return Response.json({ code: issued.get(body.operation_id) })
    })
    vi.stubGlobal('fetch',post)
    expect((await issue()).statusCode).toBe(503)
    expect((await issue()).jsonBody).toEqual({ code: 'SAV-A012345678901234567890AB' })
    expect((await issue()).jsonBody).toEqual({ code: 'SAV-A012345678901234567890AB' })
    expect(issued.size).toBe(1)
    expect(post).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls.filter(([name]) => name === 'confirm_shop_compensation')).toHaveLength(2)
  })
})
