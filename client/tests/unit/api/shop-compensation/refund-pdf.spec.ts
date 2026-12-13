import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import router from '../../../../api/sav'
import { signJwt } from '../../../../api/_lib/middleware/with-auth'
import * as pdf from '../../../../api/_lib/pdf/shop-refund'
import type { ApiHandler } from '../../../../api/_lib/types'
import { mockReq, mockRes } from '../_lib/test-helpers'
import { refundFixture } from './refund-fixture'

const { rpc, from, match } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), match: vi.fn() }))
vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({ supabaseAdmin: () => ({ rpc, from }) }))
vi.mock('../../../../api/_lib/middleware/with-rate-limit', () => ({ withRateLimit: () => (handler: ApiHandler) => handler }))
const testSecret = 'refund-pdf-local-test-session-only'

async function read(actor: 'operator' | 'member' | null, method = 'GET', id = '1') {
  const token = actor && signJwt({ sub: 2, type: actor, exp: Math.floor(Date.now() / 1000) + 60 }, testSecret)
  const res = mockRes()
  await router(mockReq({ method, query: { op: 'shop-refund-pdf', id },
    headers: token ? { cookie: `sav_session=${token}` } : {} }), res)
  return res
}

beforeEach(() => {
  vi.stubEnv('SESSION_COOKIE_SECRET', testSecret)
  vi.resetAllMocks()
  const { sav, operation, row } = refundFixture()
  rpc.mockResolvedValue({ data: { operation } })
  match.mockReturnValue({ maybeSingle: async () => ({ data: row }) })
  from.mockImplementation(table => ({ select: () => table === 'sav'
    ? { eq: () => ({ maybeSingle: async () => ({ data: sav }) }) } : { match } }))
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('justificatif de remboursement', () => {
  it('rend uniquement la pièce jointe de la réservation confirmée', async () => {
    const { operation, snapshot } = refundFixture()
    const renderer = vi.spyOn(pdf, 'renderShopRefundPdf').mockResolvedValue(Buffer.from('%PDF-fixture'))
    const res = await read('operator')
    expect(rpc.mock.calls).toEqual([['get_shop_compensation_detail', { p_sav_id: 1 }]])
    expect(from.mock.calls).toEqual([['sav'], ['email_outbox']])
    expect(match).toHaveBeenCalledWith({ sav_id: 1, kind: 'sav_shop_refund', refund_reservation_id: operation.id })
    expect(renderer).toHaveBeenCalledWith(snapshot)
    expect(res.statusCode).toBe(200)
    expect(res.headers).toMatchObject({ 'cache-control': 'private, no-store', 'content-type': 'application/pdf',
      'content-disposition': 'inline; filename="justificatif-remboursement-1.pdf"' })
    expect(res.chunks[0]?.subarray(0, 5).toString()).toBe('%PDF-')
    expect(res.headers['content-length']).toBe(res.chunks[0]?.length)
  })

  it('reprend un ancien remboursement de test documenté', async () => {
    const renderer = vi.spyOn(pdf, 'renderShopRefundPdf').mockResolvedValue(Buffer.from('%PDF-fixture'))
    const { operation, row, snapshot } = refundFixture()
    rpc.mockResolvedValue({ data: { operation: { ...operation, manual_test_mode: null, stripe_attempted_at: operation.confirmed_at } } })
    match.mockReturnValue({ maybeSingle: async () => ({ data: { ...row,
      template_data: { ...snapshot, testMode: true, manual: undefined } } }) })
    const res = await read('operator')
    expect(res.statusCode).toBe(200)
    expect(renderer).toHaveBeenCalledWith({ ...snapshot, testMode: true, manual: undefined })
    expect(res.chunks[0]?.subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('refuse la lecture anonyme, adhérent, hors GET ou sans dossier valide', async () => {
    expect((await read(null)).statusCode).toBe(401)
    expect((await read('member')).statusCode).toBe(403)
    expect((await read('operator', 'POST')).statusCode).toBe(405)
    expect((await read('operator', 'GET', 'bad')).statusCode).toBe(400)
    expect(from).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuse une compensation différente, non confirmée ou un membre anonymisé', async () => {
    const { sav, operation } = refundFixture()
    for (const change of [{ mode: 'shop_code' }, { status: 'pending' }, { status: 'failed' }, { sav_id: 2 }]) {
      rpc.mockResolvedValue({ data: { operation: { ...operation, ...change } } })
      expect((await read('operator')).statusCode).toBe(404)
    }
    rpc.mockResolvedValue({ data: { operation } })
    from.mockReturnValueOnce({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: { ...sav, member: { anonymized_at: operation.confirmed_at } },
    }) }) }) })
    expect((await read('operator')).statusCode).toBe(404)
    expect(match).not.toHaveBeenCalled()
  })

  it('refuse les données absentes ou étrangères sans divulguer le journal', async () => {
    const { row, snapshot } = refundFixture()
    const renderer = vi.spyOn(pdf, 'renderShopRefundPdf')
    const invalid = [{ savId: 2 }, { savReference: 'autre' }, { invoiceReference: '#FA000123' },
      { refundReference: 're_other' }, { confirmedAt: row.sent_at }, { testMode: true }, { lines: [] },
      { lines: [{ ...snapshot.lines[0], rateBp: 2000 }] },
      { totalAmountCents: 1000, lines: [{ ...snapshot.lines[0], taxCents: 0 }] }]
    for (const data of [null, { ...row, recipient_member_id: 4 }, { ...row, recipient_operator_id: 2 },
      { ...row, recipient_email: 'other@example.invalid' },
      ...invalid.map(change => ({ ...row, template_data: { ...snapshot, ...change } }))]) {
      match.mockReturnValue({ maybeSingle: async () => ({ data }) })
      const res = await read('operator')
      expect(res.statusCode).toBe(404)
      expect(JSON.stringify(res.jsonBody)).not.toContain('example.invalid')
    }
    expect(renderer).not.toHaveBeenCalled()
    match.mockReturnValue({ maybeSingle: async () => ({ error: { message: 'source indisponible' } }) })
    expect((await read('operator')).statusCode).toBe(503)
  })
})
