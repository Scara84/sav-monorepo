import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shopCodeHandler } from '../../../../api/_lib/shop-compensation/code-handler'
import { mockReq, mockRes } from '../_lib/test-helpers'
import type { ApiHandler } from '../../../../api/_lib/types'

const invoke = vi.hoisted(() => vi.fn())
const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../api/_lib/middleware/with-rate-limit', () => ({ withRateLimit: () => (handler: ApiHandler) => handler }))
vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({
  supabaseAdmin: () => ({ rpc, functions: { invoke }, from: () => ({ select: () => ({ eq: () => ({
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
  vi.stubEnv('SHOP_CODE_RELAY_TOKEN', '')
  vi.stubEnv('PRESTASHOP_API_URL', '')
  vi.stubEnv('PRESTASHOP_API_KEY', '')
  vi.stubEnv('SHOP_CODE_PRESTASHOP_API_KEY', '')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('émission du code pour un dossier arbitré', () => {
  it('réserve le relais de recette aux previews et transmet la réservation authentifiée', async () => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'preview-function')
    vi.stubEnv('VERCEL_ENV', 'production')
    expect((await issue()).statusCode).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
    vi.stubEnv('VERCEL_ENV', 'preview')
    rpc.mockResolvedValue({ data: op })
    invoke.mockResolvedValue({ data: { code: 'WICAR4W1' }, error: null })
    expect((await issue()).jsonBody).toEqual({ code: 'WICAR4W1' })
    expect(invoke).toHaveBeenCalledWith('sav-voucher', { body: {
      operation_id: op.id, invoice_ref: op.invoice_ref,
      beneficiary_email: op.beneficiary_email, amount_cents: op.amount_cents,
    } })
  })

  it('refuse une surcharge de bénéficiaire avant toute réservation', async () => {
    expect((await issue({ amountCents: 1990, email: 'other@example.invalid' })).statusCode).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuse un relais HTTPS sans authentification avant toute écriture', async () => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'https://example.invalid/sav-vouchers')
    expect((await issue()).statusCode).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each(['http://example.invalid/sav-vouchers', 'https://example.invalid/other',
    'https://example.invalid/sav-vouchers?redirect=1'])('refuse la cible %s même avec un jeton', async (url) => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', url)
    vi.stubEnv('SHOP_CODE_RELAY_TOKEN', 'A'.repeat(43))
    expect((await issue()).statusCode).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('transmet la réservation au relais HTTPS authentifié en production', async () => {
    const url = 'https://example.invalid/sav-vouchers'
    const token = 'A'.repeat(43)
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', url)
    vi.stubEnv('SHOP_CODE_RELAY_TOKEN', token)
    vi.stubEnv('VERCEL_ENV', 'production')
    rpc.mockResolvedValue({ data: op })
    const post = vi.fn(async () => Response.json({ code: 'WICAR4W1' }))
    vi.stubGlobal('fetch', post)

    expect((await issue()).jsonBody).toEqual({ code: 'WICAR4W1' })
    expect(post).toHaveBeenCalledWith(new URL(url), expect.objectContaining({
      method: 'POST', redirect: 'error', headers: {
        'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
      }, body: JSON.stringify({
        operation_id: op.id, invoice_ref: op.invoice_ref,
        beneficiary_email: op.beneficiary_email, amount_cents: op.amount_cents,
      }),
    }))
  })

  it('envoie le POST direct à la boutique de lecture avec la clé d’émission seule', async () => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'prestashop-direct')
    vi.stubEnv('PRESTASHOP_API_URL', 'https://shop.example.invalid/boutique/api/')
    vi.stubEnv('PRESTASHOP_API_KEY', 'R'.repeat(32))
    vi.stubEnv('SHOP_CODE_PRESTASHOP_API_KEY', 'W'.repeat(32))
    vi.stubEnv('SHOP_CODE_RELAY_TOKEN', 'T'.repeat(43))
    rpc.mockResolvedValue({ data: op })
    const post = vi.fn(async () => Response.json({ code: 'WICAR4W1' }))
    vi.stubGlobal('fetch', post)

    expect((await issue()).jsonBody).toEqual({ code: 'WICAR4W1' })
    expect(post).toHaveBeenCalledWith(new URL('https://shop.example.invalid/boutique/api/sav_vouchers?output_format=JSON'),
      expect.objectContaining({
        method: 'POST', redirect: 'error', headers: {
          'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from('W'.repeat(32) + ':').toString('base64'),
        }, body: JSON.stringify({
          operation_id: op.id, invoice_ref: op.invoice_ref,
          beneficiary_email: op.beneficiary_email, amount_cents: op.amount_cents,
        }),
      }))
  })

  it.each([
    ['https://shop.example.invalid/api', ''],
    ['https://shop.example.invalid/api', 'r'.repeat(32)],
    ['https://shop.example.invalid/api', 'clé saisie incorrectement'],
    ['http://127.0.0.1/api', 'W'.repeat(32)],
    ['https://shop.example.invalid/boutique', 'W'.repeat(32)],
    ['https://shop.example.invalid/api?target=other', 'W'.repeat(32)],
    ['https://shop.example.invalid/api#other', 'W'.repeat(32)],
    ['https://user@shop.example.invalid/api', 'W'.repeat(32)],
  ])('refuse une configuration directe invalide avant toute réservation (%s)', async (url, key) => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'prestashop-direct')
    vi.stubEnv('PRESTASHOP_API_URL', url)
    vi.stubEnv('PRESTASHOP_API_KEY', 'R'.repeat(32))
    vi.stubEnv('SHOP_CODE_PRESTASHOP_API_KEY', key)
    const post = vi.fn()
    vi.stubGlobal('fetch', post)

    expect((await issue()).statusCode).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    [202, { code: 'WICAR4W1' }],
    [200, { code: 'WICAR4W1', details: 'x'.repeat(4096) }],
    [400, { errors: [{ code: 22001, details: 'x'.repeat(4096) }] }],
  ])('conserve la réservation après une réponse directe incertaine (HTTP %i)', async (status, body) => {
    vi.stubEnv('SHOP_CODE_CONNECTOR_URL', 'prestashop-direct')
    vi.stubEnv('PRESTASHOP_API_URL', 'https://shop.example.invalid/api')
    vi.stubEnv('SHOP_CODE_PRESTASHOP_API_KEY', 'W'.repeat(32))
    rpc.mockResolvedValue({ data: op })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })))

    expect((await issue()).statusCode).toBe(503)
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_shop_compensation'])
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

  it.each(['WICAR4W1', 'SAV-A012345678901234567890AB'])('retrouve le code %s après perte de la réponse du prestataire', async code => {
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
      if (!issued.has(body.operation_id)) issued.set(body.operation_id,code)
      if (dropResponse) { dropResponse = false; throw new Error('test interruption') }
      return Response.json({ code: issued.get(body.operation_id) })
    })
    vi.stubGlobal('fetch',post)
    expect((await issue()).statusCode).toBe(503)
    expect((await issue()).jsonBody).toEqual({ code })
    expect((await issue()).jsonBody).toEqual({ code })
    expect(issued.size).toBe(1)
    expect(post).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls.filter(([name]) => name === 'confirm_shop_compensation')).toHaveLength(2)
  })
})
