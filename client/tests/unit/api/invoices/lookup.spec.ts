import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockReq, mockRes } from '../_lib/test-helpers'

/**
 * Story 5.7 AC #11.1 — `GET /api/invoices/lookup` (op=lookup).
 * Mocks : pennylane client, supabase rate-limit RPC.
 */

const mocks = vi.hoisted(() => ({
  shop: vi.fn(),
  penny: vi.fn(),
  rateLimitAllowed: true as boolean,
  retryAfter: 30,
  pennylaneImpl: null as
    | (() => Promise<{
        invoice_number: string
        customer: { id: number | string; emails: string[] }
        [k: string]: unknown
      } | null>)
    | null,
}))

vi.mock('../../../../api/_lib/clients/supabase-admin', () => ({
  supabaseAdmin: () => ({
    rpc: (fn: string) => {
      if (fn === 'increment_rate_limit') {
        return Promise.resolve({
          data: [{ allowed: mocks.rateLimitAllowed, retry_after: mocks.retryAfter }],
          error: null,
        })
      }
      return Promise.resolve({ data: null, error: null })
    },
  }),
  __resetSupabaseAdminForTests: () => undefined,
}))

vi.mock('../../../../api/_lib/clients/prestashop', () => ({ findShopInvoice: mocks.shop }))

vi.mock('../../../../api/_lib/clients/pennylane', async () => {
  const actual = await vi.importActual<typeof import('../../../../api/_lib/clients/pennylane')>(
    '../../../../api/_lib/clients/pennylane'
  )
  return {
    ...actual,
    findInvoiceByNumber: async (n: string) => {
      mocks.penny(n)
      if (mocks.pennylaneImpl) return mocks.pennylaneImpl()
      return null
    },
  }
})

import handler from '../../../../api/invoices'
import {
  PennylaneTimeoutError,
  PennylaneUnauthorizedError,
  PennylaneUpstreamError,
} from '../../../../api/_lib/clients/pennylane'

beforeEach(() => {
  mocks.shop.mockReset()
  mocks.penny.mockClear()
  mocks.rateLimitAllowed = true
  mocks.retryAfter = 30
  mocks.pennylaneImpl = null
  vi.stubEnv('PENNYLANE_API_KEY', 'test-key')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function getReq(query: Record<string, string>): ReturnType<typeof mockReq> {
  return mockReq({
    method: 'GET',
    query,
    headers: { 'x-forwarded-for': '203.0.113.1' },
    ip: '203.0.113.1',
  })
}

describe('IL-01 happy path', () => {
  it('200 + { invoice } si Pennylane retourne invoice avec email matching', async () => {
    mocks.pennylaneImpl = async () => ({
      invoice_number: 'F-2025-37039',
      special_mention: '709_25S39_68_20',
      customer: { id: 1833, emails: ['user@example.com'], name: 'User' },
    })
    const res = mockRes()
    await handler(
      getReq({
        op: 'lookup',
        invoiceNumber: 'F-2025-37039',
        email: 'USER@example.com', // case-insensitive
      }),
      res
    )
    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as { invoice: { invoice_number: string } }
    expect(body.invoice).toMatchObject({
      invoice_number: 'F-2025-37039',
      source: 'pennylane',
      special_mention: '709_25S39_68_20',
      customer: { id: 1833 },
    })
    expect(mocks.shop).not.toHaveBeenCalled()
    expect(res.headers['cache-control']).toBe('no-store')
  })
})

describe('routage et confidentialité', () => {
  async function search(invoiceNumber: string) {
    const res = mockRes()
    await handler(getReq({ op: 'lookup', invoiceNumber, email: 'user@example.com' }), res)
    return res
  }

  async function setupRealShop() {
    const actual = await vi.importActual<typeof import('../../../../api/_lib/clients/prestashop')>(
      '../../../../api/_lib/clients/prestashop'
    )
    mocks.shop.mockImplementation(actual.findShopInvoice)
    vi.stubEnv('PRESTASHOP_API_URL', 'http://127.0.0.1/api')
    vi.stubEnv('PRESTASHOP_API_KEY', 'local-test')
    const get = vi.fn()
    vi.stubGlobal('fetch', get)
    return get
  }

  it('réserve le prénom et le nom du propriétaire vérifié aux lectures internes', async () => {
    const get = await setupRealShop()
    const rows = {
      order_invoices: [{ id: 7, id_order: 19, number: 42 }],
      orders: [{ id: 19, id_customer: 5 }],
      customers: [{ id: 5, email: 'user@example.com', firstname: ' Camille ', lastname: ' Recette ' }],
      order_details: [{ id: 4, id_order_invoice: 7, id_order: 19, product_quantity: 1, product_name: 'Poire' }],
    }
    const fields: string[] = []
    get.mockImplementation((url: URL) => {
      const resource = url.pathname.split('/').pop() as keyof typeof rows
      if (resource === 'customers') fields.push(url.searchParams.get('display')!)
      return Promise.resolve(new Response(JSON.stringify({ [resource]: rows[resource] })))
    })
    const result = await search('#FA000042')
    expect(result.statusCode).toBe(200)
    expect(result.jsonBody).toMatchObject({ invoice: { customer: { emails: ['user@example.com'] } } })
    expect(JSON.stringify(result.jsonBody)).not.toContain('Recette')
    const actual = await vi.importActual<typeof import('../../../../api/_lib/clients/prestashop')>(
      '../../../../api/_lib/clients/prestashop'
    )
    expect((await actual.findShopInvoice('#FA000042', 'user@example.com', 'capture'))?.customer)
      .toEqual({ emails: ['user@example.com'], firstName: 'Camille', lastName: 'Recette' })
    expect(await actual.findShopInvoiceOwner('#FA000042', 'other@example.com')).toBeUndefined()
    expect(fields).toEqual(['[id,email]', '[id,email,firstname,lastname]', '[id,email,firstname,lastname]'])
  })

  it('refuse la collection JSON vide de la boutique sans repli', async () => {
    const get = await setupRealShop()
    get.mockResolvedValue(new Response('[]'))
    const res = await search('#FA000042')
    expect(res.statusCode).toBe(404)
    expect(get).toHaveBeenCalledOnce()
    expect(mocks.penny).not.toHaveBeenCalled()
  })

  it('refuse HTTP local en production avant le GET', async () => {
    const get = await setupRealShop()
    vi.stubEnv('NODE_ENV', 'production')
    expect((await search('#FA000042')).statusCode).toBe(503)
    expect(get).not.toHaveBeenCalled()
    expect(mocks.penny).not.toHaveBeenCalled()
  })

  it.each(['orders', 'customers'])(
    'refuse sans révéler la facture si la lecture de %s échoue',
    async (failure) => {
      const get = await setupRealShop()
      const { logger } = await import('../../../../api/_lib/logger')
      const warn = vi.spyOn(logger, 'warn')
      get.mockResolvedValueOnce(
        new Response(JSON.stringify({ order_invoices: [{ id: 7, id_order: 19, number: 42 }] }))
      )
      if (failure === 'customers')
        get.mockResolvedValueOnce(
          new Response(JSON.stringify({ orders: [{ id: 19, id_customer: 5 }] }))
        )
      get.mockResolvedValueOnce(new Response('', { status: 503 }))
      const result = await search('#FA000042')
      expect(result.statusCode).toBe(404)
      expect(result.jsonBody).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Facture ou adresse e-mail incorrecte',
          requestId: expect.any(String),
        },
      })
      expect(warn).toHaveBeenCalledWith('prestashop.read.failed', {
        resource: failure,
        reason: 'read_failed',
      })
      expect(new Set(get.mock.calls.map((call) => call[1].signal)).size).toBe(1)
      expect(mocks.penny).not.toHaveBeenCalled()
    }
  )

  it('préserve le statut 500 pour une configuration Pennylane invalide', async () => {
    mocks.pennylaneImpl = async () => {
      throw new Error('configuration')
    }
    const result = await search('F-2026-1')
    expect(result.statusCode).toBe(500)
    expect(mocks.shop).not.toHaveBeenCalled()
  })

  it.each(['#FA000042', '#IN000042'])('interroge uniquement la boutique pour %s', async (ref) => {
    const bill = {
      invoice_number: ref,
      customer: { emails: ['user@example.com'] },
      line_items: [{ id: '7', quantity: 3 }],
    }
    mocks.shop.mockResolvedValue(bill)
    const result = await search(ref)
    expect(result.statusCode).toBe(200)
    expect(result.jsonBody).toEqual({ invoice: { ...bill, source: 'prestashop' } })
    expect(mocks.shop).toHaveBeenCalledWith(ref, 'user@example.com')
    expect(mocks.penny).not.toHaveBeenCalled()
  })

  it('rend le même refus pour les deux sources, facture inconnue ou email différent', async () => {
    mocks.pennylaneImpl = async () => ({
      invoice_number: 'F-2025-1',
      customer: { id: 1, emails: ['other@example.com'] },
    })
    const mismatch = await search('F-2025-1')
    mocks.pennylaneImpl = async () => null
    mocks.shop.mockResolvedValue(null)
    for (const result of [mismatch, await search('F-2025-1'), await search('#FA000042')]) {
      expect(result.statusCode).toBe(404)
      expect(result.jsonBody).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Facture ou adresse e-mail incorrecte',
          requestId: expect.any(String),
        },
      })
    }
  })

  it('rend un échec générique en cas de panne boutique', async () => {
    mocks.shop.mockRejectedValue(new Error('détail confidentiel'))
    const res = await search('#IN000042')
    expect(res.statusCode).toBe(503)
    expect(res.jsonBody).toEqual({
      error: {
        code: 'DEPENDENCY_DOWN',
        message: 'Service de recherche indisponible',
        requestId: expect.any(String),
      },
    })
    expect(mocks.penny).not.toHaveBeenCalled()
  })

  it.each(['#FA12345', '#FA1234567', '#DE123456', 'F-2025-123456789'])(
    'refuse %s sans lecture',
    async (ref) => {
      expect((await search(ref)).statusCode).toBe(400)
      expect(mocks.penny).not.toHaveBeenCalled()
      expect(mocks.shop).not.toHaveBeenCalled()
    }
  )
})

describe('IL-03 format invoiceNumber invalide → 400', () => {
  it('regex F-YYYY-NNNNN refuse hashid legacy 10 chars', async () => {
    const res = mockRes()
    await handler(
      getReq({ op: 'lookup', invoiceNumber: 'ZF4SLLB1CU', email: 'user@example.com' }),
      res
    )
    expect(res.statusCode).toBe(400)
  })

  it('refuse format incomplet F-25-X', async () => {
    const res = mockRes()
    await handler(getReq({ op: 'lookup', invoiceNumber: 'F-25-X', email: 'user@example.com' }), res)
    expect(res.statusCode).toBe(400)
  })
})

describe('IL-04 invoice_not_found → 404', () => {
  it('Pennylane retourne null → 404', async () => {
    mocks.pennylaneImpl = async () => null
    const res = mockRes()
    await handler(
      getReq({ op: 'lookup', invoiceNumber: 'F-2099-99999', email: 'user@example.com' }),
      res
    )
    expect(res.statusCode).toBe(404)
  })
})

describe('IL-05 Pennylane 5xx → 503 (DEPENDENCY_DOWN) avec Retry-After', () => {
  it('upstream error → 503', async () => {
    mocks.pennylaneImpl = async () => {
      throw new PennylaneUpstreamError(500, 'boom')
    }
    const res = mockRes()
    await handler(
      getReq({ op: 'lookup', invoiceNumber: 'F-2025-37039', email: 'user@example.com' }),
      res
    )
    expect(res.statusCode).toBe(503)
    expect(res.headers['retry-after']).toBe('30')
  })
})

describe('IL-06 Pennylane timeout → 503 (DEPENDENCY_DOWN)', () => {
  it('timeout error → 503', async () => {
    mocks.pennylaneImpl = async () => {
      throw new PennylaneTimeoutError()
    }
    const res = mockRes()
    await handler(
      getReq({ op: 'lookup', invoiceNumber: 'F-2025-37039', email: 'user@example.com' }),
      res
    )
    expect(res.statusCode).toBe(503)
  })
})

describe('IL-07 Pennylane 401 → 503 + log error fail-fast', () => {
  it('clé API invalide → 503 (caché derrière dependency-down côté client)', async () => {
    mocks.pennylaneImpl = async () => {
      throw new PennylaneUnauthorizedError()
    }
    const res = mockRes()
    await handler(
      getReq({ op: 'lookup', invoiceNumber: 'F-2025-37039', email: 'user@example.com' }),
      res
    )
    expect(res.statusCode).toBe(503)
  })
})

describe('IL-08 rate limit → 429', () => {
  it('rateLimitAllowed=false → 429 + Retry-After', async () => {
    mocks.rateLimitAllowed = false
    mocks.retryAfter = 45
    const res = mockRes()
    await handler(
      getReq({ op: 'lookup', invoiceNumber: 'F-2025-37039', email: 'user@example.com' }),
      res
    )
    expect(res.statusCode).toBe(429)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(String(res.headers['retry-after'])).toBe('45')
  })
})

describe('IL-09 méthode non GET → 405', () => {
  it('POST refusé', async () => {
    mocks.pennylaneImpl = async () => null
    const res = mockRes()
    const req = mockReq({
      method: 'POST',
      query: { op: 'lookup' },
      headers: { 'x-forwarded-for': '203.0.113.1' },
      ip: '203.0.113.1',
    })
    await handler(req, res)
    expect(res.statusCode).toBe(405)
  })
})

describe('IL-10 op manquant → 404', () => {
  it('sans op=lookup → 404 (pas de route)', async () => {
    const res = mockRes()
    const req = mockReq({
      method: 'GET',
      query: {},
      headers: { 'x-forwarded-for': '203.0.113.1' },
      ip: '203.0.113.1',
    })
    await handler(req, res)
    expect(res.statusCode).toBe(404)
  })
})
