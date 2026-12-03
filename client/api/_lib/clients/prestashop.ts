import { z } from 'zod'
import { logger } from '../logger'
import { shopInvoiceNumber } from '../../../shared/invoice-reference'

const id = z.coerce.number().int().positive().safe()
const invoice = z.object({ id, number: id, id_order: id })
const order = z.object({ id, id_customer: id })
const customer = z.object({ id, email: z.string().email() })
const detail = z.object({
  id,
  id_order: id,
  id_order_invoice: id,
  product_reference: z.string(),
  product_name: z.string().min(1),
  product_quantity: id,
})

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
    url.searchParams.set('display', '[' + Object.keys(fields.shape).join(',') + ']')
    for (const [field, value] of Object.entries(filters))
      url.searchParams.set('filter[' + field + ']', '[' + value + ']')
    try {
      const response = await get(url, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: { Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') },
      })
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
      if (resource === 'orders' || resource === 'customers') return []
      throw error
    }
  }
}

export async function readShopInvoice(
  read: ReturnType<typeof createShopReader>,
  reference: string,
  email: string
) {
  const number = shopInvoiceNumber(reference)
  if (number === null || !z.string().email().safeParse(email.trim()).success) return null
  const signal = AbortSignal.timeout(7000)
  const invoices = await read('order_invoices', invoice, { number }, signal)
  if (invoices.length !== 1 || invoices[0]!.number !== number) return null
  const bill = invoices[0]!
  const orders = await read('orders', order, { id: bill.id_order }, signal)
  if (orders.length !== 1 || orders[0]!.id !== bill.id_order) return null
  const buyer = orders[0]!.id_customer
  const customers = await read('customers', customer, { id: buyer }, signal)
  if (
    customers.length !== 1 ||
    customers[0]!.id !== buyer ||
    customers[0]!.email.toLowerCase() !== email.trim().toLowerCase()
  )
    return null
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
  return {
    invoice_number: reference,
    customer: { emails: [customers[0]!.email] },
    line_items: lines.map((line) => ({
      id: String(line.id),
      code: line.product_reference,
      label: line.product_name,
      quantity: line.product_quantity,
    })),
  }
}

export function findShopInvoice(reference: string, email: string) {
  const local = ['development', 'test'].includes(process.env.NODE_ENV || '')
  const read = createShopReader(
    process.env.PRESTASHOP_API_URL || '',
    process.env.PRESTASHOP_API_KEY || '',
    local
  )
  return readShopInvoice(read, reference, email)
}
