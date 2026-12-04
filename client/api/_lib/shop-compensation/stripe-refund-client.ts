import { z } from 'zod'

const cents = z.number().int().nonnegative().safe()
const chargeId = z.string().regex(/^ch_[A-Za-z0-9_]+$/)
const intentId = z.string().regex(/^pi_[A-Za-z0-9_]+$/)
const refundId = z.string().regex(/^re_[A-Za-z0-9_]+$/)
const metadata = z.record(z.string(), z.string())
const chargeObject = z.object({
  object: z.literal('charge'), id: chargeId, livemode: z.boolean(), amount: cents,
  amount_captured: cents, amount_refunded: cents, currency: z.string(), paid: z.boolean(),
  captured: z.boolean(), status: z.string(), payment_intent: intentId.nullable(),
  metadata, billing_details: z.object({ email: z.string().nullable() }).optional(),
})
const refundObject = z.object({
  object: z.literal('refund'), id: refundId, charge: chargeId, amount: cents.positive(),
  currency: z.string(), metadata, livemode: z.literal(false).optional(),
  status: z.enum(['pending', 'requires_action', 'succeeded', 'failed', 'canceled']),
})

type Refund = z.infer<typeof refundObject>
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
    throw new Error('Paiement Stripe de test introuvable.')
  }
  if (!response.ok) throw new Error('Lecture Stripe indisponible')
  return response.json()
}

function compare(value: boolean) {
  if (!value) throw new Error('Le paiement Stripe ne correspond pas à la commande encaissée.')
}

async function readCharge(base: URL, id: string) {
  const charge = chargeObject.parse(await stripeRead(base, 'charges/' + chargeId.parse(id)))
  compare(charge.id === id && !charge.livemode && charge.currency === 'eur')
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
