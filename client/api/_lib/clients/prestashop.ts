import { z } from 'zod'
import { logger } from '../logger'
import { shopInvoiceNumber } from '../../../shared/invoice-reference'

const id = z.coerce.number().int().positive().safe()
const invoice = z.object({ id, number: id, id_order: id })
const order = z.object({ id, id_customer: id })
const customer = z.object({ id, email: z.string().email() })
const customerWithName = customer.extend({
  firstname: z.string().nullish(),
  lastname: z.string().nullish(),
})
// Le webservice fournit les décimales sous forme de chaînes. Une valeur vide reste inconnue.
const price = z
  .union([z.number().nonnegative(), z.string().regex(/^\d+(?:\.\d+)?$/)])
  .transform(Number)
  .nullish()
  .or(z.literal('').transform(() => undefined))
const tax = z.object({ id, rate: price })
const detail = z.object({
  id,
  id_order: id,
  id_order_invoice: id,
  product_reference: z.string().nullish(),
  product_name: z.string().min(1),
  product_quantity: id,
  unit_price_tax_incl: price,
  total_price_tax_incl: price,
  total_price_tax_excl: price,
  associations: z.object({ taxes: z.array(z.object({ id })).optional() }).optional(),
})

class ShopIdentityReadError extends Error {}

export function createShopReader(
  apiUrl: string,
  key: string,
  allowLocalHttp: boolean,
  get = fetch
) {
  const base = new URL(apiUrl)
  if (
    (base.protocol !== 'https:' &&
      !(
        allowLocalHttp &&
        base.protocol === 'http:' &&
        ['127.0.0.1', '[::1]'].includes(base.hostname)
      )) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !key
  )
    throw new Error('Configuration de lecture boutique incorrecte.')

  return async function read<T extends z.ZodRawShape>(
    resource: string,
    fields: z.ZodObject<T>,
    filters: Record<string, number>,
    signal: AbortSignal
  ) {
    const url = new URL(base)
    url.pathname = base.pathname.replace(/\/$/, '') + '/' + resource
    url.searchParams.set('output_format', 'JSON')
    url.searchParams.set('display', '[' + Object.keys(fields.shape).map(field => field === 'associations' ? 'taxes[id]' : field).join(',') + ']')
    for (const [field, value] of Object.entries(filters))
      url.searchParams.set('filter[' + field + ']', '[' + value + ']')
    try {
      const response = await get(url, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: { Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') },
      })
      if (resource === 'taxes' && [401, 403].includes(response.status)) {
        logger.warn('prestashop.tax.read.denied', { resource })
        return []
      }
      if (!response.ok) throw new Error('Lecture boutique impossible (' + response.status + ').')
      const data = await response.json()
      // Le webservice JSON encode une collection vide par [].
      if (Array.isArray(data) && data.length === 0) return []
      return fields.array().parse(data[resource])
    } catch (error) {
      logger.warn('prestashop.read.failed', {
        resource,
        reason: signal.aborted ? 'timeout' : 'read_failed',
      })
      if (resource === 'orders' || resource === 'customers') throw new ShopIdentityReadError()
      throw error
    }
  }
}

async function readInvoiceOwner(
  read: ReturnType<typeof createShopReader>,
  reference: string,
  email: string,
  includeName: boolean,
  signal: AbortSignal
) {
  const number = shopInvoiceNumber(reference)
  if (number === null || !z.string().email().safeParse(email.trim()).success) return null
  const invoices = await read('order_invoices', invoice, { number }, signal)
  if (invoices.length !== 1 || invoices[0]!.number !== number) return null
  const bill = invoices[0]!
  const orders = await read('orders', order, { id: bill.id_order }, signal)
  if (orders.length !== 1 || orders[0]!.id !== bill.id_order) return null
  const buyer = orders[0]!.id_customer
  const customers: z.infer<typeof customerWithName>[] = includeName
    ? await read('customers', customerWithName, { id: buyer }, signal)
    : await read('customers', customer, { id: buyer }, signal)
  if (
    customers.length !== 1 ||
    customers[0]!.id !== buyer ||
    customers[0]!.email.toLowerCase() !== email.trim().toLowerCase()
  )
    return null
  const owner = customers[0]!
  const lastName = owner.lastname?.trim()
  const firstName = owner.firstname?.trim()
  const name: { firstName?: string; lastName?: string } = includeName && lastName && lastName !== '(Inconnu)'
    ? { lastName, ...(firstName && { firstName }) }
    : {}
  return { bill, customer: { emails: [owner.email], ...name } }
}

export async function readShopInvoice(
  read: ReturnType<typeof createShopReader>,
  reference: string,
  email: string,
  purpose: 'lookup' | 'capture' = 'lookup'
) {
  const signal = AbortSignal.timeout(7000)
  const owner = await readInvoiceOwner(read, reference, email, purpose === 'capture', signal)
  if (!owner) return null
  const { bill } = owner
  const lines = await read(
    'order_details',
    detail,
    {
      id_order_invoice: bill.id,
      id_order: bill.id_order,
    },
    signal
  )
  if (
    !lines.length ||
    lines.some((line) => line.id_order_invoice !== bill.id || line.id_order !== bill.id_order)
  )
    return null
  // Seule une taxe unique dont le taux concorde avec les montants facturés
  // peut être figée. Une taxe composée ou modifiée reste à vérifier sur la facture.
  const rates = new Map<number, number>()
  const taxIds = new Set(lines.flatMap(line => {
    const taxes = line.associations?.taxes
    return taxes?.length === 1 ? [taxes[0]!.id] : []
  }))
  for (const taxId of taxIds) {
    const rows = await read('taxes', tax, { id: taxId }, signal)
    const row = rows[0]
    if (rows.length === 1 && row?.id === taxId && row.rate != null && row.rate <= 100) {
      const bp = Math.round(row.rate * 100)
      if (bp / 100 === row.rate) rates.set(taxId, bp)
    }
  }
  function invoiceVat(line: typeof lines[number]) {
    const taxes = line.associations?.taxes
    const bp = taxes?.length === 1 ? rates.get(taxes[0]!.id) : undefined
    const ht = line.total_price_tax_excl
    const ttc = line.total_price_tax_incl
    if (bp === undefined || ht == null || ttc == null || ht <= 0) return {}
    const factor = 1 + bp / 10000
    // Les deux totaux peuvent avoir été arrondis indépendamment au centime.
    return Math.abs(ht * factor - ttc) <= 0.005 * (1 + factor) + 1e-8 ? { vatRateBp: bp } : {}
  }
  return {
    invoice_number: reference,
    customer: owner.customer,
    line_items: lines.map((line) => ({
      id: String(line.id),
      code: line.product_reference?.trim() || '',
      label: line.product_name,
      quantity: line.product_quantity,
      ...invoiceVat(line),
      ...(line.unit_price_tax_incl != null
        ? { unit_price_tax_incl: line.unit_price_tax_incl }
        : {}),
      ...(line.total_price_tax_incl != null
        ? { total_price_tax_incl: line.total_price_tax_incl }
        : {}),
    })),
  }
}

function configuredReader() {
  const local = ['development', 'test'].includes(process.env.NODE_ENV || '')
  return createShopReader(
    process.env.PRESTASHOP_API_URL || '',
    process.env.PRESTASHOP_API_KEY || '',
    local
  )
}

export async function findShopInvoiceOwner(reference: string, email: string) {
  const owner = await readInvoiceOwner(configuredReader(), reference, email, true, AbortSignal.timeout(7000))
  return owner?.customer
}

export async function findShopInvoice(reference: string, email: string, purpose: 'lookup' | 'capture' = 'lookup') {
  try {
    return await readShopInvoice(configuredReader(), reference, email, purpose)
  } catch (error) {
    if (purpose === 'lookup' && error instanceof ShopIdentityReadError) return null
    throw error
  }
}
