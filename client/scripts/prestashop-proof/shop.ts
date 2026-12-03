import { z } from 'zod'

const id = z.coerce.number().int().positive().safe()
const invoice = z.object({ id, number: id, id_order: id })
const order = z.object({ id, id_customer: id })
// Préfixes vérifiés dans la configuration du clone du témoin.
const printedPrefixes: Record<string, string> = { fr: '#FA', en: '#IN' }
const customer = z.object({ id, email: z.string().email() })
const detail = z.object({
  id,
  id_order: id,
  id_order_invoice: id,
  product_reference: z.string(),
  product_name: z.string().min(1),
  product_quantity: id,
})

export function validWitness(reference: string, language: string) {
  return /^#(?:FA|IN)\d{6}$/.test(reference) && reference.slice(0, 3) === printedPrefixes[language]
}

export function shopReader(apiUrl: string, key: string, get = fetch) {
  const base = new URL(apiUrl)
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    !['127.0.0.1', '[::1]'].includes(base.hostname) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !key
  )
    throw new Error('Une API locale et sa clé GET sont requises.')

  return async function read<T extends z.ZodRawShape>(
    resource: string,
    fields: z.ZodObject<T>,
    filters: Record<string, number>
  ) {
    const url = new URL(base)
    url.pathname = base.pathname.replace(/\/$/, '') + '/' + resource
    url.searchParams.set('output_format', 'JSON')
    url.searchParams.set('display', '[' + Object.keys(fields.shape).join(',') + ']')
    for (const [field, value] of Object.entries(filters))
      url.searchParams.set('filter[' + field + ']', '[' + value + ']')
    const response = await get(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') },
    })
    if (!response.ok) throw new Error('Lecture boutique impossible (' + response.status + ').')
    const data = await response.json()
    // Le webservice JSON encode une collection vide par [].
    if (Array.isArray(data) && data.length === 0) return []
    return fields.array().parse(data[resource])
  }
}

export async function lookup(
  read: ReturnType<typeof shopReader>,
  witness: string,
  reference: string,
  email: string,
  pdfLanguage = 'fr'
) {
  const match = /^#(?:FA|IN)(\d{6})$/.exec(witness)
  if (!match || reference !== witness || !z.string().email().safeParse(email.trim()).success)
    return null
  const number = Number(match[1])
  const invoices = await read('order_invoices', invoice, { number })
  if (invoices.length !== 1 || invoices[0]!.number !== number) return null
  const bill = invoices[0]!
  const orders = await read('orders', order, { id: bill.id_order })
  if (orders.length !== 1 || orders[0]!.id !== bill.id_order) return null
  const buyer = orders[0]!.id_customer
  const customers = await read('customers', customer, { id: buyer })
  if (
    customers.length !== 1 ||
    customers[0]!.id !== buyer ||
    customers[0]!.email.toLowerCase() !== email.trim().toLowerCase()
  )
    return null
  const prefix = printedPrefixes[pdfLanguage]
  if (!prefix) return null
  const printedNumber = prefix + String(bill.number).padStart(6, '0')
  if (printedNumber !== reference) return null
  const lines = await read('order_details', detail, {
    id_order_invoice: bill.id,
    id_order: bill.id_order,
  })
  if (
    !lines.length ||
    lines.some((line) => line.id_order_invoice !== bill.id || line.id_order !== bill.id_order)
  ) {
    throw new Error('Lignes de facture incohérentes.')
  }
  return {
    invoice_number: printedNumber,
    customer: { emails: [customers[0]!.email] },
    line_items: lines.map((line) => ({
      id: String(line.id),
      code: line.product_reference,
      label: line.product_name,
      quantity: line.product_quantity,
    })),
  }
}
