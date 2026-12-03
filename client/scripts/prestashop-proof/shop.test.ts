import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { proofApi } from './server'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { shopReader, lookup, validWitness } from './shop'

function setup(extraLine = false) {
  const line = {
    id: '52',
    id_order: '19',
    id_order_invoice: '7',
    product_reference: 'A1',
    product_name: 'Pommes',
    product_quantity: '3',
  }
  const resources: Record<string, unknown> = {
    order_invoices: [{ id: '7', id_order: '19', number: '42' }],
    orders: [{ id: '19', id_customer: '5' }],
    customers: [{ id: '5', email: 'test@example.invalid' }],
    order_details: extraLine ? [line, { ...line, id_order_invoice: '8' }] : [line],
  }
  const get = vi.fn(async (input: URL | RequestInfo, _options?: RequestInit) => {
    const resource = new URL(String(input)).pathname.split('/').pop()!
    return new Response(JSON.stringify({ [resource]: resources[resource] }))
  })
  return { get, read: shopReader('http://127.0.0.1:19021/api', 'local-test', get) }
}

describe('lecture locale de la facture imprimée', () => {
  it('lit les ressources en GET et conserve le détail facturé', async () => {
    const { get, read } = setup()
    const result = await lookup(read, '#FA000042', '#FA000042', ' TEST@example.invalid ')
    expect(result).toEqual({
      invoice_number: '#FA000042',
      customer: { emails: ['test@example.invalid'] },
      line_items: [{ id: '52', code: 'A1', label: 'Pommes', quantity: 3 }],
    })
    expect(get).toHaveBeenCalledTimes(4)
    for (const args of get.mock.calls)
      expect(args[1]).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(
      new URL(String(get.mock.calls[3]![0])).searchParams.get('filter[id_order_invoice]')
    ).toBe('[7]')
  })
  it('refuse une autre adresse avant de lire les articles', async () => {
    const { get, read } = setup()
    expect(await lookup(read, '#FA000042', '#FA000042', 'different@example.invalid')).toBeNull()
    expect(get).toHaveBeenCalledTimes(3)
  })
  it('refuse un autre préfixe et les détails d’une autre facture', async () => {
    const { get, read } = setup(true)
    expect(await lookup(read, '#FA000042', '#IN000042', 'test@example.invalid')).toBeNull()
    expect(get).not.toHaveBeenCalled()
    await expect(lookup(read, '#FA000042', '#FA000042', 'test@example.invalid')).resolves.toBeNull()
  })
  it('recompose le numéro avec la langue du PDF et le préfixe du clone', async () => {
    const { read } = setup()
    expect(await lookup(read, '#FA000042', '#FA000042', 'test@example.invalid', 'en')).toBeNull()
    expect(
      (await lookup(read, '#IN000042', '#IN000042', 'test@example.invalid', 'en'))?.invoice_number
    ).toBe('#IN000042')
  })
  it('restreint les lectures à la boucle locale', () => {
    expect(() => shopReader('https://example.org/api', 'local-test')).toThrow()
  })
})

describe('capture de recette sur disque', () => {
  let folder: string
  let api: ReturnType<typeof proofApi>
  const origin = 'http://127.0.0.1:5187'
  const payload = {
    customer: { email: 'test@example.invalid' },
    invoice: { ref: '#FA000042' },
    items: [
      {
        productCode: 'A1',
        productName: 'Pommes',
        qtyRequested: 1,
        unit: 'piece',
        qtyInvoiced: 3,
        invoiceLineId: '52',
        cause: 'abîmé',
      },
    ],
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'proof-capture-test-'))
    api = proofApi(origin, folder, '#FA000042', 'fr', setup().read)
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  async function send(url: string, method = 'GET', chunks: Buffer[] = [], token = '') {
    const req = Object.assign(Readable.from(chunks), {
      url,
      method,
      headers: { host: new URL(origin).host, 'x-capture-token': token },
    })
    const res = { writeHead: vi.fn(), end: vi.fn() }
    await api(req as unknown as IncomingMessage, res as unknown as ServerResponse, vi.fn())
    return { status: res.writeHead.mock.calls[0]![0], body: JSON.parse(res.end.mock.calls[0]![0]) }
  }
  async function capture(chunks: Buffer[]) {
    const { body } = await send('/api/self-service/submit-token')
    return send('/api/webhooks/capture', 'POST', chunks, body.data.token)
  }
  it('conserve les accents entre fragments et persiste le dossier avec son reçu et sa notification', async () => {
    const bytes = Buffer.from(JSON.stringify(payload))
    const cut = bytes.indexOf(Buffer.from('î')) + 1
    const response = await capture([bytes.subarray(0, cut), bytes.subarray(cut)])
    expect(response.status).toBe(201)
    const receipt = { savId: 1, reference: 'SAV-LOCAL-1' }
    expect(response.body.data).toEqual(receipt)
    expect(JSON.parse(await readFile(join(folder, '1.json'), 'utf8'))).toEqual({
      receipt,
      payload: { ...payload, files: [], metadata: {} },
      notifications: [{ channel: 'local', event: 'sav.received' }],
    })
  })
  it('refuse un code différent, le JSON invalide et les corps de plus de 64 Kio', async () => {
    const wrong = { ...payload, items: [{ ...payload.items[0], productCode: 'B2' }] }
    expect((await capture([Buffer.from(JSON.stringify(wrong))])).status).toBe(400)
    expect((await capture([Buffer.from('bad')])).status).toBe(400)
    expect((await capture([Buffer.from('é'.repeat(32769))])).status).toBe(413)
    expect(await readdir(folder)).toEqual([])
  })
  it('répond de façon identique aux références inconnues et aux adresses différentes', async () => {
    const query = '/api/invoices/lookup?invoiceNumber='
    const wrongNumber = await send(query + '%23FA000099&email=test@example.invalid')
    const wrongEmail = await send(query + '%23FA000042&email=wrong@example.invalid')
    expect(wrongNumber.status).toBe(404)
    expect(wrongNumber).toEqual(wrongEmail)
  })
  it('exige un témoin cohérent avec la langue au démarrage', () => {
    expect(validWitness('#FA000042', 'fr')).toBe(true)
    expect(validWitness('#IN000042', 'en')).toBe(true)
    expect(validWitness('#IN000042', 'fr')).toBe(false)
    expect(validWitness('#FA000042', 'de')).toBe(false)
  })
})

describe('lecteur commun des factures boutique', () => {
  it.each([
    ['5.500', '37.73', '39.80', 550],
    ['20', '37.73', '39.80', undefined],
    ['0', '37.73', '37.73', 0],
    ['5.500', '0', '0', undefined],
    ['forbidden', '37.73', '39.80', undefined],
  ])('vérifie la taxe associée %s sur les totaux %s / %s', async (rate, ht, ttc, expected) => {
    const { readShopInvoice } = await import('../../api/_lib/clients/prestashop')
    const { get } = setup()
    const baseGet = get.getMockImplementation()!
    get.mockImplementation(async (input, options) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/taxes')) {
        expect(url.searchParams.get('filter[id]')).toBe('[4]')
        if (rate === 'forbidden') return new Response(null, { status: 403 })
        return Response.json({ taxes: [{ id: '4', rate }] })
      }
      const result = await baseGet(input, options)
      if (!url.pathname.endsWith('/order_details')) return result
      expect(url.searchParams.get('display')).toContain('taxes[id]')
      const data = await result.json()
      Object.assign(data.order_details[0], { associations: { taxes: [{ id: '4' }] },
        total_price_tax_excl: ht, total_price_tax_incl: ttc })
      return Response.json(data)
    })
    const reader = shopReader('http://127.0.0.1/api', 'local-test', get)
    const result = await readShopInvoice(reader, '#FA000042', 'test@example.invalid')
    expect(result?.line_items[0]?.vatRateBp).toBe(expected)
  })

  it('isole les factures d’une commande pour les deux préfixes imprimés', async () => {
    const { readShopInvoice } = await import('../../api/_lib/clients/prestashop')
    const line = {
      id: '52',
      id_order: '19',
      id_order_invoice: '7',
      product_reference: 'A1',
      product_name: 'Pommes',
      product_quantity: '2',
      unit_price_tax_incl: '19.900000',
      total_price_tax_incl: '39.800000',
    }
    const data: Record<string, Record<string, string>[]> = {
      order_invoices: [
        { id: '7', id_order: '19', number: '42' },
        { id: '8', id_order: '19', number: '43' },
      ],
      orders: [{ id: '19', id_customer: '5' }],
      customers: [{ id: '5', email: 'test@example.invalid' }],
      order_details: [line, { ...line, id: '53', id_order_invoice: '8', product_name: 'Poires' }],
    }
    let ignoreOrderFilter = false
    const get = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      const resource = url.pathname.split('/').pop()!
      let rows = data[resource]!
      for (const [key, value] of url.searchParams) {
        if (ignoreOrderFilter && key === 'filter[id_order]') continue
        if (key.startsWith('filter['))
          rows = rows.filter((row) => row[key.slice(7, -1)] === value.slice(1, -1))
      }
      return new Response(JSON.stringify({ [resource]: rows }))
    })
    const read = shopReader('http://127.0.0.1/api', 'local-test', get)
    for (const ref of ['#FA000042', '#IN000042']) {
      const result = await readShopInvoice(read, ref, 'test@example.invalid')
      expect(result?.invoice_number).toBe(ref)
      expect(result?.line_items).toEqual([{ id: '52', code: 'A1', label: 'Pommes', quantity: 2, unit_price_tax_incl: 19.9, total_price_tax_incl: 39.8 }])
      const url = new URL(String(get.mock.calls.at(-1)![0]))
      expect(url.searchParams.get('filter[id_order]')).toBe('[19]')
      expect(url.searchParams.get('filter[id_order_invoice]')).toBe('[7]')
    }
    expect(
      (await readShopInvoice(read, '#FA000043', 'test@example.invalid'))?.line_items[0]?.label
    ).toBe('Poires')
    data.order_details = [{ ...line, id_order: '20' }]
    ignoreOrderFilter = true
    expect(await readShopInvoice(read, '#FA000042', 'test@example.invalid')).toBeNull()
  })

  it('exige HTTPS sauf sur la boucle locale explicitement autorisée', async () => {
    const { createShopReader } = await import('../../api/_lib/clients/prestashop')
    expect(() => createShopReader('http://127.0.0.1/api', 'key', false)).toThrow()
    expect(() => createShopReader('http://example.invalid/api', 'key', true)).toThrow()
    expect(() => createShopReader('https://example.invalid/api', 'key', false)).not.toThrow()
  })
})
