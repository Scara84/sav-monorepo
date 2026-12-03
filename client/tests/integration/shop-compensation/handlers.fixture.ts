import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { shopCodeHandler } from '../../../api/_lib/shop-compensation/code-handler'
import { stripeRefundHandler } from '../../../api/_lib/shop-compensation/refund-handler'
import { mockReq, mockRes } from '../../unit/api/_lib/test-helpers'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../api/_lib/clients/supabase-admin', () => ({ supabaseAdmin: () => ({ rpc }) }))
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
  const { email, actor } = JSON.parse(await sql(`SELECT json_build_object('email',m.email,'actor',s.assigned_to)
    FROM sav s JOIN members m ON m.id=s.member_id WHERE s.id=${id}`))
  return {
    id, email,
    state: async () => JSON.parse(await sql(`SET ROLE service_role; SELECT get_shop_compensation(${id})`)),
    count: async () => Number(await sql(`SELECT count(*) FROM shop_compensation_private.reservations WHERE sav_id=${id}`)),
    async request(mode: Mode, body: { amountCents: number } | { refreshReservationId: string } = { amountCents: 19 }) {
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
  vi.stubEnv('SHOP_PAYMENT_CONNECTOR_URL', local + '/payment')
  vi.stubEnv('STRIPE_TEST_CONNECTOR_URL', local + '/stripe')
  const codes = new Map<string, { code: string, amount: number }>()
  const refunds = new Map<string, { object: string, id: string, charge: string, currency: string,
    amount: number, status: string, metadata: { sav_operation_id: string } }>()
  const control = { dropResponse: false, block: false, refuse: false, status: 'succeeded', refundPosts: 0,
    attemptedAmount: 0, emitted: latch(), release: latch() }
  const charge = 'ch_' + d.id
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
    const stripe = (value: unknown, status = 200) => Response.json(value, {
      status, headers: { 'X-SAV-Stripe-Projection': 'refund-test-v1' },
    })
    switch (url.pathname) {
      case '/voucher': {
        const body = JSON.parse(String(init?.body))
        expect(body).toMatchObject({ beneficiary_email: d.email, invoice_ref: '#FA000735' })
        if (!codes.has(body.operation_id)) {
          codes.set(body.operation_id, { code: 'SAV-' + body.operation_id.replaceAll('-', '').slice(0,24).toUpperCase(), amount: body.amount_cents })
        }
        await afterEmission()
        return Response.json({ code: codes.get(body.operation_id)!.code })
      }
      case '/payment':
        expect(url.searchParams.get('invoice_ref')).toBe('#FA000735')
        return Response.json({ invoice_ref: '#FA000735', invoice_id: 735, order_id: d.id, cart_id: d.id,
          order_reference: 'FIXTURE', beneficiary_email_sha256: createHash('sha256').update(d.email).digest('hex'),
          paid_amount_cents: 100, currency: 'EUR', payment_id: charge })
      case '/stripe/v1/charges/' + charge:
        return stripe({ object: 'charge', id: charge, livemode: false, amount: 100, amount_captured: 100,
          amount_refunded: 0, currency: 'eur', paid: true, captured: true, status: 'succeeded',
          payment_intent: null, metadata: { id_order: String(d.id) } })
      case '/stripe/v1/refunds/re_' + d.id: {
        expect(init?.method ?? 'GET').toBe('GET')
        const refund = [...refunds.values()].find(item => url.pathname === '/stripe/v1/refunds/' + item.id)
        return refund ? stripe(refund) : stripe({ error: { code: 'resource_missing' } }, 404)
      }
      case '/stripe/v1/refunds': {
        if (init?.method !== 'POST') {
          expect(url.searchParams.get('charge')).toBe(charge)
          return stripe({ object: 'list', has_more: false, data: [...refunds.values()] })
        }
        control.refundPosts++
        const body = new URLSearchParams(String(init.body))
        const operation = body.get('metadata[sav_operation_id]')!
        expect(new Headers(init.headers).get('Idempotency-Key')).toBe(operation)
        expect(body.get('charge')).toBe(charge)
        control.attemptedAmount = Number(body.get('amount'))
        if (control.refuse) return stripe({ code: 'SAV_STRIPE_REFUND_NOT_CREATED', operation_id: operation,
          charge, amount: control.attemptedAmount, currency: 'eur', livemode: false }, 400)
        if (!refunds.has(operation)) refunds.set(operation, { object: 'refund', id: 're_' + d.id, charge,
          amount: control.attemptedAmount, currency: 'eur', metadata: { sav_operation_id: operation }, status: control.status })
        await afterEmission()
        return stripe(refunds.get(operation))
      }
      default: throw new Error('Route de test inconnue')
    }
  })
  return { codes, refunds, control }
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it.each(['shop_code', 'stripe_refund'] as const)('exclut le mode concurrent pendant l’émission %s', async mode => {
  const d = await dossier()
  const { codes, refunds, control } = providers(d)
  control.block = true
  const winner = d.request(mode)
  try {
    await Promise.race([control.emitted.promise, winner.then(() => { throw new Error('Émission absente') })])
    const loser = await d.request(mode === 'shop_code' ? 'stripe_refund' : 'shop_code')
    expect(loser.statusCode).toBe(409)
  } finally { control.release.open() }
  expect((await winner).statusCode).toBe(200)
  const state = await d.state()
  const external = codes.get(state.id)?.code ?? refunds.get(state.id)?.id
  expect(external).toBeTruthy()
  expect(state).toMatchObject({ mode, status: 'confirmed', amount_cents: 19, external_reference: external })
  expect(codes.size + refunds.size).toBe(1)
  expect(await d.count()).toBe(1)
})

it.each(['shop_code', 'stripe_refund'] as const)('rapproche %s après perte de réponse', async mode => {
  const d = await dossier()
  const { codes, refunds, control } = providers(d)
  control.dropResponse = true
  expect((await d.request(mode)).statusCode).toBe(503)
  const reserved = await d.state()
  expect(reserved).toMatchObject({ mode, status: 'reserved', external_reference: null })
  const effect = mode === 'shop_code' ? codes.get(reserved.id) : refunds.get(reserved.id)
  expect(effect?.amount).toBe(19)
  const reference = effect && ('code' in effect ? effect.code : effect.id)
  const replay = await d.request(mode)
  expect(replay.statusCode).toBe(200)
  expect(replay.jsonBody).toEqual(mode === 'shop_code' ? { code: reference } : { status: 'confirmed', reference })
  expect(await d.state()).toMatchObject({ id: reserved.id, status: 'confirmed', amount_cents: 19, external_reference: reference })
  expect(codes.size + refunds.size).toBe(1)
  expect(control.refundPosts).toBe(mode === 'stripe_refund' ? 1 : 0)
  expect(await d.count()).toBe(1)
})

it('conserve le refus certifié sans référence et le montant demandé', async () => {
  const d = await dossier()
  const { control, refunds } = providers(d)
  control.refuse = true
  expect((await d.request('stripe_refund')).statusCode).toBe(422)
  expect(control.attemptedAmount).toBe(19)
  expect(await d.state()).toMatchObject({ amount_cents: control.attemptedAmount, status: 'refused', external_reference: null })
  expect(refunds.size).toBe(0)
})

it('suit un remboursement en attente jusqu’à confirmation sur la même référence', async () => {
  const d = await dossier()
  const { control, refunds } = providers(d)
  control.status = 'pending'
  expect((await d.request('stripe_refund')).statusCode).toBe(200)
  const state = await d.state()
  const refund = refunds.get(state.id)!
  expect(state).toMatchObject({ status: refund.status, amount_cents: refund.amount, external_reference: refund.id })
  refund.status = 'succeeded'
  expect((await d.request('stripe_refund')).jsonBody).toEqual({ status: 'confirmed', reference: refund.id })
  expect(await d.state()).toMatchObject({ status: 'confirmed', external_reference: refund.id })
  expect(control.refundPosts).toBe(1)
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


it('actualise le remboursement confirmé puis en action requise jusqu’à son échec', async () => {
  const d = await dossier()
  const { refunds, control } = providers(d)
  const issued = await d.request('stripe_refund')
  const state = await d.state()
  const refund = refunds.get(state.id)!
  expect(issued.statusCode).toBe(200)
  expect(issued.jsonBody).toEqual({ status: 'confirmed', reference: refund.id })
  expect(state).toMatchObject({ status: 'confirmed', external_reference: refund.id })

  for (const [providerStatus, expectedStatus] of [['requires_action', 'needs_action'], ['failed', 'failed']]) {
    refund.status = providerStatus
    const refresh = await d.request('stripe_refund', { refreshReservationId: state.id })
    expect(refresh.statusCode).toBe(200)
    expect(refresh.jsonBody).toEqual({ status: expectedStatus, reference: refund.id })
    expect(await d.state()).toMatchObject({
      id: state.id, status: expectedStatus, external_reference: refund.id, amount_cents: refund.amount,
    })
  }
  expect(control.refundPosts).toBe(1)
  expect(refunds.size).toBe(1)
  expect(await d.count()).toBe(1)
})
