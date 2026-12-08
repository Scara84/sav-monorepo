import { describe, it, expect, vi, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mockReq, mockRes } from '../_lib/test-helpers'
import fixturePayload from '../../../fixtures/webhook-capture-sample.json'

/**
 * Story 5.7 — `webhooks/capture.ts` post-cutover Make.
 * Tests historiques de la Story 2.2 (HMAC) refactorés en capture-token.
 */

const LINK_SECRET = 'magic-secret-at-least-32-bytes-longABCD'

const db = vi.hoisted(() => ({
  inboxInserts: [] as Array<Record<string, unknown>>,
  inboxUpdates: [] as Array<{ id: number; patch: Record<string, unknown> }>,
  inboxNextId: 1,
  auditInserts: [] as Array<Record<string, unknown>>,
  rpcCalls: [] as Array<Record<string, unknown>>,
  rpcResult: {
    data: [{ sav_id: 42, reference: 'SAV-2026-00001', line_count: 3, file_count: 2 }] as Array<{
      sav_id: number
      reference: string
      line_count: number
      file_count: number
    }> | null,
    error: null as null | { code?: string; message?: string },
  },
  rateLimitAllowed: true,
  consumeCalls: [] as Array<{ jti: string }>,
}))

vi.mock('../../../../api/_lib/clients/supabase-admin', () => {
  const client = {
    from: (table: string) => {
      if (table === 'webhook_inbox') {
        return {
          insert: (row: Record<string, unknown>) => {
            const id = db.inboxNextId++
            db.inboxInserts.push({ ...row, id })
            return {
              select: () => ({
                single: () => Promise.resolve({ data: { id }, error: null }),
              }),
            }
          },
          update: (patch: Record<string, unknown>) => ({
            eq: (_col: string, id: number) => {
              db.inboxUpdates.push({ id, patch })
              return Promise.resolve({ error: null })
            },
          }),
        }
      }
      if (table === 'audit_trail') {
        return {
          insert: (row: Record<string, unknown>) => {
            db.auditInserts.push(row)
            return Promise.resolve({ error: null })
          },
        }
      }
      if (table === 'sav_submit_tokens') {
        return {
          update: (_row: Record<string, unknown>) => ({
            eq: (_col: string, jti: string) => ({
              is: () => ({
                gt: () => ({
                  select: () => {
                    db.consumeCalls.push({ jti })
                    return Promise.resolve({ data: [{ jti }], error: null })
                  },
                }),
              }),
            }),
          }),
        }
      }
      return {}
    },
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === 'capture_sav_from_webhook') {
        db.rpcCalls.push(args)
        return Promise.resolve(db.rpcResult)
      }
      if (fn === 'increment_rate_limit') {
        return Promise.resolve({
          data: [{ allowed: db.rateLimitAllowed, retry_after: 1 }],
          error: null,
        })
      }
      return Promise.resolve({ data: null, error: { message: `rpc ${fn} not mocked` } })
    },
  }
  return {
    supabaseAdmin: () => client,
    __resetSupabaseAdminForTests: () => undefined,
  }
})

vi.mock('../../../../api/_lib/clients/smtp', () => ({
  sendMail: async (args: { to: string }) => ({
    messageId: '<msg@x>',
    accepted: [args.to],
    rejected: [],
  }),
  __resetSmtpTransporterForTests: () => undefined,
}))

import handler from '../../../../api/webhooks/capture'
import {
  signCaptureToken,
  SAV_SUBMIT_TOKEN_TTL_SEC,
} from '../../../../api/_lib/self-service/submit-token-handler'

vi.mock('../../../../api/_lib/clients/prestashop', () => ({ findShopInvoice: vi.fn() }))
import { findShopInvoice } from '../../../../api/_lib/clients/prestashop'

const bill = {
  invoice_number: '#FA000735',
  customer: { emails: ['shop@example.com'], firstName: 'Camille', lastName: 'Recette' },
  line_items: [
    { id: '18', code: 'A101', label: 'Avocat', quantity: 3, vatRateBp: 550, unit_price_tax_incl: 19.9, total_price_tax_incl: 59.7 },
    { id: '23', code: 'A101', label: 'Avocat mûr', quantity: 2, unit_price_tax_incl: 0, total_price_tax_incl: 0 },
  ],
}

async function submitShop(ref: string, ids: string[], source?: string) {
  const res = mockRes()
  await handler(mockReq({
    method: 'POST', headers: { 'x-capture-token': makeToken() },
    body: {
      customer: { email: 'shop@example.com', firstName: 'Faux', lastName: 'Client', pennylaneCustomerId: '37', externalCustomerId: '37' },
      invoice: { ref, source, specialMention: 'groupe' },
      items: ids.map(id => ({
        invoiceLineId: id, productCode: 'inventé', productName: 'inventé',
        qtyRequested: 250, unit: 'g', vatRateBp: 2000, qtyInvoiced: 200, unitPriceTtcCents: 500,
      })),
      files: fixturePayload.files,
      metadata: { invoice_ref: 'inventée' },
    },
  }), res)
  return res.statusCode
}

function makeToken(): string {
  const jti = randomUUID()
  const now = Math.floor(Date.now() / 1000)
  return signCaptureToken(jti, LINK_SECRET, now, SAV_SUBMIT_TOKEN_TTL_SEC)
}

describe('POST /api/webhooks/capture', () => {
  beforeEach(() => {
    vi.mocked(findShopInvoice).mockResolvedValue(bill)
    db.inboxInserts = []
    db.inboxUpdates = []
    db.auditInserts = []
    db.rpcCalls = []
    db.consumeCalls = []
    db.rpcResult = {
      data: [{ sav_id: 42, reference: 'SAV-2026-00001', line_count: 3, file_count: 2 }],
      error: null,
    }
    db.rateLimitAllowed = true
    db.inboxNextId = 1
    vi.stubEnv('MAGIC_LINK_SECRET', LINK_SECRET)
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('SMTP_SAV_HOST', 'mail.infomaniak.com')
    vi.stubEnv('SMTP_SAV_USER', 'sav@fruitstock.eu')
    vi.stubEnv('SMTP_SAV_PASSWORD', 'pwd')
    vi.stubEnv('SMTP_SAV_FROM', 'SAV Fruitstock <sav@fruitstock.eu>')
  })

  it('201 + persistence quand capture-token valide + payload valide', async () => {
    const token = makeToken()
    const req = mockReq({
      method: 'POST',
      headers: { 'x-capture-token': token, 'x-forwarded-for': '1.2.3.4' },
      body: fixturePayload,
    })
    const res = mockRes()
    await handler(req, res)

    expect(res.statusCode).toBe(201)
    expect(res.jsonBody).toEqual({
      data: { savId: 42, reference: 'SAV-2026-00001', lineCount: 3, fileCount: 2 },
    })
    expect(db.rpcCalls).toHaveLength(1)
    expect(
      (
        db.rpcCalls[0]?.['p_payload'] as {
          customer?: { externalCustomerId?: string }
        }
      ).customer?.externalCustomerId
    ).toBe('9373')
    expect(db.consumeCalls).toHaveLength(1)
    expect(db.inboxInserts).toHaveLength(1)
    expect(db.inboxInserts[0]).toMatchObject({ source: 'sav-form' })
    expect(String(db.inboxInserts[0]?.['signature'])).toMatch(/^capture-token:/)
    expect(db.inboxUpdates).toHaveLength(1)
    expect(db.inboxUpdates[0]?.patch).toHaveProperty('processed_at')
    expect(db.inboxUpdates[0]?.patch).not.toHaveProperty('error')
    expect(db.auditInserts).toHaveLength(1)
    expect(db.auditInserts[0]).toMatchObject({
      entity_type: 'sav',
      entity_id: 42,
      action: 'created',
      actor_system: 'webhook-capture',
    })
  })

  it('identifie la boutique sans source et reconstruit les lignes facturées', async () => {
    expect(await submitShop(bill.invoice_number, ['23', '18'])).toBe(201)
    expect(findShopInvoice).toHaveBeenCalledWith(bill.invoice_number, 'shop@example.com', 'capture')
    expect(db.rpcCalls[0]?.p_payload).toEqual({
      customer: { email: 'shop@example.com', firstName: 'Camille', lastName: 'Recette' },
      invoice: { ref: bill.invoice_number, source: 'prestashop' },
      files: fixturePayload.files,
      metadata: {},
      items: [
        { invoiceLineId: '23', productCode: 'A101', productName: 'Avocat mûr', qtyInvoiced: 2, unitPriceTtcCents: 0,
          unitInvoiced: 'piece', qtyRequested: 0.25, unit: 'kg' },
        { invoiceLineId: '18', productCode: 'A101', productName: 'Avocat', qtyInvoiced: 3, vatRateBp: 550, unitPriceTtcCents: 1990,
          unitInvoiced: 'piece', qtyRequested: 0.25, unit: 'kg' },
      ],
    })
  })

  it('ignore le nom du navigateur quand la boutique ne fournit aucun nom', async () => {
    vi.mocked(findShopInvoice).mockResolvedValueOnce({ ...bill, customer: { emails: bill.customer.emails } })
    expect(await submitShop(bill.invoice_number, ['18'])).toBe(201)
    const payload = db.rpcCalls[0]?.p_payload as { customer: object }
    expect(payload.customer).toEqual({ email: 'shop@example.com' })
  })

  it.each([' #fa000735 ', '#IN00073', '#FA 000735', 'IN000735'])('refuse la référence boutique mal formée %s', async (ref) => {
    expect(await submitShop(ref, ['18'])).toBe(400)
    expect(db.rpcCalls).toHaveLength(0)
    expect(findShopInvoice).not.toHaveBeenCalled()
  })

  it('conserve uniquement l’identifiant de ligne en l’absence de code catalogue', async () => {
    vi.mocked(findShopInvoice).mockResolvedValueOnce({
      ...bill, line_items: [{ ...bill.line_items[0]!, code: '' }],
    })
    expect(await submitShop(bill.invoice_number, ['18'])).toBe(201)
    expect(db.rpcCalls[0]?.p_payload).toMatchObject({
      items: [{ productCode: '', invoiceLineId: '18' }],
    })
  })

  it('renvoie 503 sans créer de dossier si la lecture du client boutique échoue', async () => {
    const actual = await vi.importActual<typeof import('../../../../api/_lib/clients/prestashop')>(
      '../../../../api/_lib/clients/prestashop'
    )
    vi.mocked(findShopInvoice).mockImplementationOnce(actual.findShopInvoice)
    vi.stubEnv('PRESTASHOP_API_URL', 'http://127.0.0.1/api')
    vi.stubEnv('PRESTASHOP_API_KEY', 'local-test')
    const get = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ order_invoices: [{ id: 1, number: 735, id_order: 2 }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ orders: [{ id: 2, id_customer: 3 }] })))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
    try {
      expect(await submitShop(bill.invoice_number, ['18'])).toBe(503)
      expect(db.rpcCalls).toHaveLength(0)
    } finally {
      get.mockRestore()
    }
  })

  it.each([
    ['#IN000735', ['18'], 'pennylane'],
    ['F-2026-735', ['18'], 'prestashop'],
    ['#FA000735', ['18', '99'], 'prestashop'],
    ['#FA000735', ['18', '18'], 'prestashop'],
  ] as const)('refuse la sélection incohérente %s %s %s', async (ref, ids, source) => {
    expect(await submitShop(ref, [...ids], source)).toBe(400)
    expect(db.rpcCalls).toHaveLength(0)
  })

  it('401 quand aucun header auth (NO_AUTH_HEADER)', async () => {
    const req = mockReq({
      method: 'POST',
      headers: { 'x-forwarded-for': '1.2.3.4' },
      body: fixturePayload,
    })
    const res = mockRes()
    await handler(req, res)

    expect(res.statusCode).toBe(401)
    expect(db.rpcCalls).toHaveLength(0)
    expect(db.inboxInserts).toHaveLength(1)
    expect(db.inboxUpdates[0]?.patch).toMatchObject({ error: 'NO_AUTH_HEADER' })
  })

  it('400 sur échec Zod + webhook_inbox.error rempli', async () => {
    const badPayload = { ...fixturePayload, items: [] }
    const token = makeToken()
    const req = mockReq({
      method: 'POST',
      headers: { 'x-capture-token': token, 'x-forwarded-for': '1.2.3.4' },
      body: badPayload,
    })
    const res = mockRes()
    await handler(req, res)
    expect(res.statusCode).toBe(400)
    expect((res.jsonBody as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED')
    expect(db.rpcCalls).toHaveLength(0)
    expect((db.inboxUpdates[0]?.patch as { error: string }).error).toMatch(/^VALIDATION_FAILED/)
  })

  it('2 POST identiques → 2 SAV distincts (pas de dédup côté serveur)', async () => {
    db.rpcResult = {
      data: [{ sav_id: 100, reference: 'SAV-2026-00100', line_count: 3, file_count: 2 }],
      error: null,
    }
    const res1 = mockRes()
    await handler(
      mockReq({
        method: 'POST',
        headers: { 'x-capture-token': makeToken(), 'x-forwarded-for': '1.2.3.4' },
        body: fixturePayload,
      }),
      res1
    )
    expect(res1.statusCode).toBe(201)

    db.rpcResult = {
      data: [{ sav_id: 101, reference: 'SAV-2026-00101', line_count: 3, file_count: 2 }],
      error: null,
    }
    const res2 = mockRes()
    await handler(
      mockReq({
        method: 'POST',
        headers: { 'x-capture-token': makeToken(), 'x-forwarded-for': '1.2.3.4' },
        body: fixturePayload,
      }),
      res2
    )
    expect(res2.statusCode).toBe(201)
    expect((res1.jsonBody as { data: { savId: number } }).data.savId).toBe(100)
    expect((res2.jsonBody as { data: { savId: number } }).data.savId).toBe(101)
    expect(db.rpcCalls).toHaveLength(2)
  })

  it('500 quand RPC Postgres retourne une erreur', async () => {
    db.rpcResult = { data: null, error: { code: 'P0001', message: 'custom raise' } }
    const req = mockReq({
      method: 'POST',
      headers: { 'x-capture-token': makeToken(), 'x-forwarded-for': '1.2.3.4' },
      body: fixturePayload,
    })
    const res = mockRes()
    await handler(req, res)
    expect(res.statusCode).toBe(500)
    expect((db.inboxUpdates[0]?.patch as { error: string }).error).toMatch(/^RPC_ERROR/)
  })

  it('rate-limit keyFrom utilise req.ip + fallback XFF rightmost (pas de crash)', async () => {
    const res = mockRes()
    await handler(
      mockReq({
        method: 'POST',
        headers: {
          'x-capture-token': makeToken(),
          'x-forwarded-for': 'leftmost-spoofed, 10.0.0.1, 10.0.0.2',
        },
        body: fixturePayload,
      }),
      res
    )
    expect(res.statusCode).toBe(201)
  })

  it('429 quand rate limit atteint', async () => {
    db.rateLimitAllowed = false
    const req = mockReq({
      method: 'POST',
      headers: { 'x-capture-token': makeToken(), 'x-forwarded-for': '1.2.3.4' },
      body: fixturePayload,
    })
    const res = mockRes()
    await handler(req, res)
    expect(res.statusCode).toBe(429)
    expect(db.rpcCalls).toHaveLength(0)
  })
})
