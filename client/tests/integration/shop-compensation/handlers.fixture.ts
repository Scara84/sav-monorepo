import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { shopCodeHandler } from '../../../api/_lib/shop-compensation/code-handler'
import { stripeRefundHandler } from '../../../api/_lib/shop-compensation/refund-handler'
import { mockReq, mockRes } from '../../unit/api/_lib/test-helpers'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../api/_lib/clients/supabase-admin', () => ({ supabaseAdmin: () => ({ rpc }) }))
vi.mock('../../../api/_lib/cron-runners/retry-emails', () => ({ runRetryEmails: async () => ({}) }))
const socket = process.env.SAV_FIXTURE_SOCKET
if (!socket?.startsWith('/tmp/sav-handlers-')) throw new Error('Démarrer la recette avec run.py')
const psql = ['-XqAtw', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', 'fixture', '-d', 'postgres']
async function sql(statement: string, extra: string[] = []) {
  const { stdout } = await promisify(execFile)('psql', [...psql, ...extra, '-c', statement])
  return stdout.trim()
}

rpc.mockImplementation(async (name: string, args: Record<string, string | number>) => {
  const parameters = Object.entries(args).map(([key, value]) => {
    if (!/^p_[a-z_]+$/.test(key)) throw new Error('Argument RPC invalide')
    if (value === null) return key + ' => NULL'
    return key + " => '" + String(value).replaceAll("'", "''") + "'"
  })
  if (!/^[a-z_]+$/.test(name)) throw new Error('Nom RPC invalide')
  try {
    const row = await sql(`SET ROLE service_role; SELECT to_jsonb(r) FROM public.${name}(${parameters.join(',')}) r`)
    return { data: JSON.parse(row), error: null }
  } catch (error) {
    const message = (error as { stderr: string }).stderr.match(/ERROR:\s+([^\n]+)/)?.[1]
    return { data: null, error: { message } }
  }
})

type Mode = 'shop_code' | 'stripe_refund'
async function dossier() {
  const id = Number(await sql('SELECT pg_temp.shop_fixture()', ['-f', 'supabase/tests/rpc/_shop_compensation_fixture.sql']))
  await sql(`UPDATE public.sav SET status='in_progress' WHERE id=${id}`)
  const { email, actor } = JSON.parse(await sql(`SELECT json_build_object('email',m.email,'actor',s.assigned_to)
    FROM sav s JOIN members m ON m.id=s.member_id WHERE s.id=${id}`))
  return {
    id, email, actor,
    state: async () => JSON.parse(await sql(`SET ROLE service_role; SELECT get_shop_compensation(${id})`)),
    count: async () => Number(await sql(`SELECT count(*) FROM shop_compensation_private.reservations WHERE sav_id=${id}`)),
    async request(mode: Mode, body: Record<string, unknown> = mode === 'shop_code' ? { amountCents: 19 } : { amountCents: 19, attested: true, refundReference: 're_' + id }) {
      const req = mockReq({ body, user: { sub: actor, type: 'operator', role: 'sav-operator', exp: 9999999999 } })
      const res = mockRes()
      await (mode === 'shop_code' ? shopCodeHandler(id) : stripeRefundHandler(id))(req, res)
      return res
    },
  }
}

function latch() {
  let open!: () => void
  const promise = new Promise<void>(resolve => { open = resolve })
  return { open, promise }
}

function providers(d: Awaited<ReturnType<typeof dossier>>) {
  const local = 'http://127.0.0.1:19876'
  vi.stubEnv('SHOP_CODE_CONNECTOR_URL', local + '/voucher')
  const codes = new Map<string, { code: string, amount: number }>()
  const control = { dropResponse: false, block: false, emitted: latch(), release: latch() }
  async function afterEmission() {
    control.emitted.open()
    if (control.block) await control.release.promise
    if (control.dropResponse) {
      control.dropResponse = false
      throw new Error('Réponse perdue après émission')
    }
  }
  vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
    if (url.origin !== local) throw new Error('Origine inconnue')
    if (url.pathname !== '/voucher') throw new Error('Connexion paiement inattendue')
    const body = JSON.parse(String(init?.body))
    expect(body).toMatchObject({ beneficiary_email: d.email, invoice_ref: '#FA000735' })
    if (!codes.has(body.operation_id)) {
      codes.set(body.operation_id, { code: 'SAV-' + body.operation_id.replaceAll('-', '').slice(0,24).toUpperCase(), amount: body.amount_cents })
    }
    await afterEmission()
    return Response.json({ code: codes.get(body.operation_id)!.code })
  })
  return { codes, control }
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it('bloque le remboursement pendant une émission de code', async () => {
  const d = await dossier()
  const { control } = providers(d)
  control.block = true
  const winner = d.request('shop_code')
  try {
    await Promise.race([control.emitted.promise, winner.then(() => { throw new Error('Émission absente') })])
    expect((await d.request('stripe_refund')).statusCode).toBe(409)
  } finally { control.release.open() }
  expect((await winner).statusCode).toBe(200)
  expect(await d.count()).toBe(1)
})

it('retrouve le code boutique après perte de réponse', async () => {
  const d = await dossier()
  const { codes, control } = providers(d)
  control.dropResponse = true
  expect((await d.request('shop_code')).statusCode).toBe(503)
  const reserved = await d.state()
  expect(reserved.status).toBe('reserved')
  expect((await d.request('shop_code')).jsonBody).toEqual({ code: codes.get(reserved.id)?.code })
  expect(codes.size).toBe(1)
})

const nativeDir = process.env.SAV_FIXTURE_NATIVE_DIR
const direct = process.env.SHOP_CODE_CONNECTOR_URL === 'prestashop-direct'
const nativeMode = direct ? 'en HTTPS direct' : 'par le vrai relais HTTPS'
it.runIf(!!nativeDir)(`reprend la réservation ${nativeMode} sur la boutique PrestaShop native`, async () => {
  const invoice = process.env.SAV_FIXTURE_INVOICE
  const connectorUrl = process.env.SHOP_CODE_CONNECTOR_URL
  if (!nativeDir || !connectorUrl || !invoice || !/^#IN[0-9]+$/.test(invoice)) throw new Error('Recette native absente')
  const d = await dossier()
  await sql(`
    UPDATE members SET email='beneficiary@example.test' WHERE id=(SELECT member_id FROM sav WHERE id=${d.id});
    UPDATE sav SET invoice_ref='${invoice}' WHERE id=${d.id};
    DELETE FROM sav_lines WHERE sav_id=${d.id};
    INSERT INTO sav_lines(sav_id, product_name_snapshot, product_code_snapshot, position,
      qty_requested, unit_requested, qty_invoiced, unit_invoiced, qty_arbitrated,
      unit_price_ttc_cents, vat_rate_bp_snapshot)
      VALUES (${d.id}, 'Fixture', 'Fixture', 1, 1, 'piece', 1, 'piece', 1, 1990, 0);
  `)
  const body = { amountCents: 1990 }
  const validOperation = JSON.stringify({ operation_id: randomUUID(), invoice_ref: invoice,
    beneficiary_email: 'beneficiary@example.test', amount_cents: 1990 })
  const lostResponse = join(nativeDir, 'lost-response')
  if (direct) {
    const apiUrl = process.env.PRESTASHOP_API_URL
    const readerKey = process.env.PRESTASHOP_API_KEY
    if (!apiUrl || !readerKey) throw new Error('Recette de lecture native absente')
    const auth = { Authorization: 'Basic ' + Buffer.from(readerKey + ':').toString('base64') }
    const invoices = await fetch(apiUrl + '/order_invoices?output_format=JSON', {
      headers: auth, redirect: 'error', signal: AbortSignal.timeout(3000),
    })
    expect(invoices.status).toBe(200)
    await invoices.body?.cancel()
    const denied = await fetch(apiUrl + '/sav_vouchers?output_format=JSON', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: validOperation,
      redirect: 'error', signal: AbortSignal.timeout(3000),
    })
    expect(denied.status).toBe(401)
    expect(Number((await denied.json()).errors?.[0]?.code)).toBe(26)

    const realFetch = globalThis.fetch
    let dropResponse = true
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const response = await realFetch(...args)
      if (dropResponse && response.status === 200) {
        dropResponse = false
        await writeFile(lostResponse, await response.text())
        throw new Error('Réponse native perdue après émission')
      }
      return response
    })
    for (const [setting, value] of [
      ['SHOP_CODE_PRESTASHOP_API_KEY', undefined],
      ['SHOP_CODE_PRESTASHOP_API_KEY', readerKey],
      ['PRESTASHOP_API_URL', apiUrl.replace('https:', 'http:')],
    ] as const) {
      vi.stubEnv(setting, value ?? '')
      if (value === undefined) delete process.env[setting]
      expect((await d.request('shop_code', body)).statusCode).toBe(503)
      expect(await d.count()).toBe(0)
      vi.unstubAllEnvs()
    }
  } else {
    for (const authorization of [undefined, 'Bearer ' + 'x'.repeat(43)]) {
      const denied = await fetch(connectorUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: authorization }) },
        body: validOperation, signal: AbortSignal.timeout(3000),
      })
      expect(denied.status).toBe(401)
      await denied.body?.cancel()
    }
  }
  const interrupted = await d.request('shop_code', body)
  expect(interrupted.statusCode, JSON.stringify(interrupted.jsonBody)).toBe(503)
  const reserved = await d.state()
  expect(reserved.status).toBe('reserved')
  const lost = JSON.parse(await readFile(lostResponse, 'utf8'))
  expect(lost.code).toMatch(/^[A-Z0-9]{8}$/)

  const replay = await d.request('shop_code', body)
  expect(replay.statusCode, JSON.stringify(replay.jsonBody)).toBe(200)
  expect(replay.jsonBody).toEqual({ code: lost.code })
  expect(await d.state()).toMatchObject({ id: reserved.id, status: 'confirmed', external_reference: lost.code })
  expect(await d.count()).toBe(1)
  expect(await sql(`SELECT count(*) FROM email_outbox WHERE sav_id=${d.id}`)).toBe('0')
  await writeFile(join(nativeDir, 'confirmed'), `${lost.code} ${reserved.id}\n`)
})

it('confirme simultanément deux fois avec une seule notification et aucun appel paiement', async () => {
  const d = await dossier()
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const first = await Promise.all([d.request('stripe_refund'), d.request('stripe_refund')])
  expect(first.map(r => r.statusCode)).toEqual([200, 200])
  expect((await d.request('stripe_refund', { amountCents: 19 })).statusCode).toBe(400)
  expect(fetchMock).not.toHaveBeenCalled()
  providers(d)
  expect((await d.request('shop_code')).statusCode).toBe(409)
  expect(await d.count()).toBe(1)
  expect(await sql(`SELECT count(*) FROM email_outbox WHERE sav_id=${d.id} AND kind='sav_shop_refund'`)).toBe('1')
})

it('renvoie le même code aux deux confirmations simultanées', async () => {
  const d = await dossier()
  const { codes, control } = providers(d)
  control.block = true
  const first = d.request('shop_code')
  try {
    await Promise.race([control.emitted.promise, first.then(() => { throw new Error('Émission absente') })])
    control.block = false
    const second = await d.request('shop_code')
    expect(second.statusCode).toBe(200)
    control.release.open()
    expect((await first).jsonBody).toEqual(second.jsonBody)
    const state = await d.state()
    expect(second.jsonBody).toEqual({ code: codes.get(state.id)?.code })
    expect(state.external_reference).toBe(codes.get(state.id)?.code)
    expect(codes.size).toBe(1)
    expect(await d.count()).toBe(1)
  } finally { control.release.open() }
})
