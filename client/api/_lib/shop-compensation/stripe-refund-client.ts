import { createHash } from 'node:crypto'
import { z } from 'zod'

const cents = z.number().int().nonnegative().safe()
const chargeId = z.string().regex(/^ch_[A-Za-z0-9_]+$/)
const intentId = z.string().regex(/^pi_[A-Za-z0-9_]+$/)
const refundId = z.string().regex(/^re_[A-Za-z0-9_]+$/)
const metadata = z.record(z.string(), z.string())
const nativePayment = z.object({
  invoice_ref: z.string(), invoice_id: cents.positive(), order_id: cents.positive(),
  cart_id: cents.positive(), order_reference: z.string().min(1), beneficiary_email_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  paid_amount_cents: cents.positive(), currency: z.string(), payment_id: z.union([chargeId, intentId]),
})
const chargeObject = z.object({
  object: z.literal('charge'), id: chargeId, livemode: z.boolean(), amount: cents,
  amount_captured: cents, amount_refunded: cents, currency: z.string(), paid: z.boolean(),
  captured: z.boolean(), status: z.string(), payment_intent: intentId.nullable(),
  metadata, billing_details: z.object({ email: z.string().nullable() }).optional(),
})
const intentObject = z.object({
  object: z.literal('payment_intent'), id: intentId, livemode: z.boolean(),
  latest_charge: chargeId.nullable(), status: z.string(), currency: z.string(), amount_received: cents, metadata,
})
const refundObject = z.object({
  object: z.literal('refund'), id: refundId, charge: chargeId, amount: cents.positive(),
  currency: z.string(), metadata, livemode: z.literal(false).optional(),
  status: z.enum(['pending', 'requires_action', 'succeeded', 'failed', 'canceled']),
})

type NativePayment = z.infer<typeof nativePayment>
type Charge = z.infer<typeof chargeObject>
type Refund = z.infer<typeof refundObject>
export class PaymentRefusal extends Error {}
export class CertifiedRefundRefusal extends Error {
  constructor(readonly charge: string) { super('Stripe a définitivement refusé ce remboursement.') }
}

function localEndpoint(value: string | undefined) {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash ? url : null
  } catch { return null }
}

export function stripeTestEndpoint() {
  return localEndpoint(process.env.STRIPE_TEST_CONNECTOR_URL)
}

export function refundConnectors() {
  const resolver = localEndpoint(process.env.SHOP_PAYMENT_CONNECTOR_URL)
  const stripe = stripeTestEndpoint()
  if (!resolver || !stripe || resolver.href === stripe.href) return null
  return { resolver, stripe }
}

function relayFetch(url: URL, init?: RequestInit) {
  return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000), credentials: 'omit' })
}

// The local Stripe test relay owns authentication and projects the fields used here.
// In particular, it must never forward PaymentIntent.client_secret or charge receipt URLs.
function stripeUrl(base: URL, path: string) {
  const url = new URL(base)
  url.pathname = base.pathname.replace(/\/$/, '') + '/v1/' + path
  return url
}

export async function resolveNativePayment(endpoint: URL, invoice: string, email: string) {
  const url = new URL(endpoint)
  url.searchParams.set('invoice_ref', invoice)
  const response = await relayFetch(url)
  if (response.status === 400) {
    const result = await response.json()
    const code = String(result?.errors?.[0]?.code)
    if (['23001', '23002'].includes(code)) throw new PaymentRefusal('Paiement boutique absent, ambigu ou incohérent.')
  }
  if (!response.ok) throw new Error('Résolution indisponible')
  const payment = nativePayment.parse(await response.json())
  const hash = createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
  if (payment.invoice_ref !== invoice || payment.beneficiary_email_sha256 !== hash || payment.currency !== 'EUR') {
    throw new PaymentRefusal('La facture, le bénéficiaire ou la devise du paiement ne concorde pas.')
  }
  return payment
}

async function stripeFetch(url: URL, init?: RequestInit) {
  const projection = 'refund-test-v1'
  const headers = new Headers(init?.headers)
  headers.set('X-SAV-Stripe-Projection', projection)
  const response = await relayFetch(url, { ...init, headers })
  if (response.headers.get('X-SAV-Stripe-Projection') !== projection) {
    throw new Error('Projection Stripe de test non attestée')
  }
  return response
}

async function stripeRead(base: URL, path: string) {
  const response = await stripeFetch(stripeUrl(base, path), { method: 'GET', cache: 'no-store' })
  if (response.status === 404 && (await response.json())?.error?.code === 'resource_missing') {
    throw new PaymentRefusal('Paiement Stripe de test introuvable.')
  }
  if (!response.ok) throw new Error('Lecture Stripe indisponible')
  return response.json()
}

function compare(value: boolean) {
  if (!value) throw new PaymentRefusal('Le paiement Stripe ne correspond pas à la commande encaissée.')
}

export async function readCharge(base: URL, id: string) {
  const charge = chargeObject.parse(await stripeRead(base, 'charges/' + chargeId.parse(id)))
  compare(charge.id === id && !charge.livemode && charge.currency === 'eur')
  return charge
}

async function readIntent(base: URL, id: string, native: NativePayment) {
  const intent = intentObject.parse(await stripeRead(base, 'payment_intents/' + intentId.parse(id)))
  compare(intent.id === id && !intent.livemode && intent.status === 'succeeded' && intent.currency === 'eur'
    && intent.amount_received === native.paid_amount_cents && intent.latest_charge !== null)
  return intent
}

export async function resolveCharge(base: URL, native: NativePayment, beneficiaryEmail: string) {
  const firstIntent = native.payment_id.startsWith('pi_') ? await readIntent(base, native.payment_id, native) : null
  const charge = await readCharge(base, firstIntent?.latest_charge ?? native.payment_id)
  const intent = firstIntent ?? (charge.payment_intent ? await readIntent(base, charge.payment_intent, native) : null)
  if (intent) compare(intent.latest_charge === charge.id && intent.id === charge.payment_intent)
  compare(charge.paid && charge.captured && charge.status === 'succeeded'
    && charge.amount_captured === native.paid_amount_cents && charge.amount >= charge.amount_captured)
  const identifiers = [charge.metadata, intent?.metadata ?? {}]
  for (const data of identifiers) {
    if (data.id_cart !== undefined) compare(data.id_cart === String(native.cart_id))
    if (data.id_order !== undefined) compare(data.id_order === String(native.order_id))
    if (data.order_reference !== undefined) compare(data.order_reference === native.order_reference)
  }
  const email = charge.billing_details?.email
  if (email) compare(email.trim().toLowerCase() === beneficiaryEmail.trim().toLowerCase())
  compare(Boolean(email) || identifiers.some(data =>
    data.id_cart !== undefined || data.id_order !== undefined || data.order_reference !== undefined))
  return charge
}

function assertMatch(refund: Refund, charge: string, operation: string, amount: number, known: string | null) {
  if (refund.charge !== charge || refund.currency !== 'eur' || refund.amount !== amount
    || refund.metadata.sav_operation_id !== operation || (known !== null && refund.id !== known)) {
    throw new Error('Correspondance du remboursement incertaine')
  }
}

export function refundStatus(refund: Refund) {
  return {
    succeeded: 'confirmed', failed: 'failed', canceled: 'failed', pending: 'pending', requires_action: 'needs_action',
  }[refund.status]
}

export async function readKnownRefund(base: URL, charge: string, operation: string, amount: number, reference: string) {
  await readCharge(base, charge)
  const refund = refundObject.parse(await stripeRead(base, 'refunds/' + refundId.parse(reference)))
  assertMatch(refund, charge, operation, amount, reference)
  return refund
}

export async function reconcile(base: URL, charge: Charge, operation: string, amount: number, known: string | null) {
  const seen = new Set<string>()
  const url = stripeUrl(base, 'refunds')
  url.searchParams.set('charge', charge.id)
  url.searchParams.set('limit', '100')
  let match: Refund | null = null
  let committed = 0
  for (;;) {
    const response = await stripeFetch(url)
    if (!response.ok) throw new Error('Rapprochement indisponible')
    const page = z.object({ object: z.literal('list'), has_more: z.boolean(), data: z.array(refundObject) }).parse(await response.json())
    for (const refund of page.data) {
      if (seen.has(refund.id) || refund.charge !== charge.id || refund.currency !== 'eur') throw new Error('Liste incohérente')
      seen.add(refund.id)
      if (refund.status !== 'failed' && refund.status !== 'canceled') committed += refund.amount
      if (refund.metadata.sav_operation_id === operation || refund.id === known) {
        assertMatch(refund, charge.id, operation, amount, known)
        if (match) throw new Error('Plusieurs remboursements pour la même opération')
        match = refund
      }
    }
    if (!page.has_more) break
    const last = page.data.at(-1)
    if (!last) throw new Error('Pagination incomplète')
    url.searchParams.set('starting_after', last.id)
  }
  if (known && !match) throw new Error('Remboursement enregistré introuvable')
  return { match, available: charge.amount_captured - Math.max(charge.amount_refunded, committed) }
}

function checkClosure(body: unknown, charge: string, operation: string, amount: number) {
  const certificate = z.object({
    code: z.literal('SAV_STRIPE_REFUND_NOT_CREATED'), operation_id: z.literal(operation),
    charge: z.literal(charge), amount: z.literal(amount), currency: z.literal('eur'), livemode: z.literal(false),
  }).safeParse(body)
  if (certificate.success) throw new CertifiedRefundRefusal(charge)
}

export async function createRefund(base: URL, charge: string, operation: string, amount: number, startedAt: string, available: boolean) {
  const age = Date.now() - Date.parse(startedAt)
  if (!Number.isFinite(age) || age < 0) throw new Error('Horodatage de tentative incohérent')
  if (age >= 23 * 60 * 60_000) {
    // Relay-local read-only evidence. An absent key is not proof of durable non-creation.
    const url = new URL(base)
    url.pathname = base.pathname.replace(/\/$/, '') + '/sav-refund-closures/' + encodeURIComponent(operation)
    const evidence = await stripeFetch(url, { method: 'GET', cache: 'no-store' })
    if (evidence.status === 200) checkClosure(await evidence.json(), charge, operation, amount)
    throw new Error('Reprise limitée au rapprochement')
  }
  if (!available) throw new Error('Montant disponible insuffisant après le début de la tentative')
  const response = await stripeFetch(stripeUrl(base, 'refunds'), {
    method: 'POST', headers: { 'Idempotency-Key': operation, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ charge, amount: String(amount), 'metadata[sav_operation_id]': operation }),
  })
  if (response.status === 400) {
    // The test relay can attest that it durably closed this exact key without issuing a refund.
    // A native Stripe validation error alone does not close an idempotency key.
    checkClosure(await response.json(), charge, operation, amount)
  }
  if (!response.ok) throw new Error('Résultat de création incertain')
  const refund = refundObject.parse(await response.json())
  assertMatch(refund, charge, operation, amount, null)
  return refund
}
