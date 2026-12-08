import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import router from '../../../../api/sav'
import { signJwt } from '../../../../api/_lib/middleware/with-auth'
import * as pdf from '../../../../api/_lib/pdf/shop-voucher'
import type { ApiHandler } from '../../../../api/_lib/types'
import { mockReq, mockRes } from '../_lib/test-helpers'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({ supabaseAdmin: () => ({ rpc }) }))
vi.mock('../../../../api/_lib/middleware/with-rate-limit', () => ({ withRateLimit: () => (handler: ApiHandler) => handler }))
const testSecret = 'voucher-pdf-local-test-session-only'

async function read(actor: 'operator' | 'member' | null, method = 'GET', id = '7') {
  const token = actor && signJwt({ sub: 2, type: actor, exp: Math.floor(Date.now() / 1000) + 60 }, testSecret)
  const res = mockRes()
  await router(mockReq({ method, query: { op: 'shop-voucher-pdf', id },
    headers: token ? { cookie: `sav_session=${token}` } : {} }), res)
  return res
}

beforeEach(() => {
  vi.stubEnv('SESSION_COOKIE_SECRET', testSecret)
  rpc.mockReset()
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('lecture gestionnaire du bon boutique', () => {
  it.each(['AB12CD34', 'SAV-1234567890ABCDEF12345678'])('rend le code %s comme la pièce jointe', async code => {
    const snapshot = { code, savReference: 'SAV-2026-00007', totalAmountCents: 1785, beneficiaryEmail: 'client@example.invalid' }
    rpc.mockResolvedValue({ data: snapshot })
    const renderer = vi.spyOn(pdf, 'renderShopVoucherPdf').mockResolvedValue(Buffer.from('%PDF-fixture'))
    const res = await read('operator')
    expect(rpc.mock.calls).toEqual([['read_shop_voucher', { p_sav_id: 7 }]])
    expect(renderer).toHaveBeenCalledWith(snapshot)
    expect(res.statusCode).toBe(200)
    expect(res.headers).toMatchObject({ 'cache-control': 'private, no-store', 'content-type': 'application/pdf',
      'content-disposition': 'inline; filename="bon-boutique-7.pdf"' })
    expect(res.chunks[0]?.subarray(0, 5).toString()).toBe('%PDF-')
    expect(res.headers['content-length']).toBe(res.chunks[0]?.length)
  })

  it('refuse la lecture anonyme, adhérent, hors GET ou sans dossier valide', async () => {
    expect((await read(null)).statusCode).toBe(401)
    expect((await read('member')).statusCode).toBe(403)
    expect((await read('operator', 'POST')).statusCode).toBe(405)
    expect((await read('operator', 'GET', 'bad')).statusCode).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('retourne une erreur sans divulguer les données du bon', async () => {
    for (const data of [null, { beneficiaryEmail: 'incomplet@example.invalid' }]) {
      rpc.mockResolvedValue({ data })
      const res = await read('operator')
      expect(res.statusCode).toBe(404)
      expect(JSON.stringify(res.jsonBody)).not.toContain('example.invalid')
    }
    rpc.mockResolvedValue({ error: { message: 'source indisponible' } })
    expect((await read('operator')).statusCode).toBe(503)
  })
})
