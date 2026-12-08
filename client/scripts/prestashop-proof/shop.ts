import { createShopReader, readShopInvoice } from '../../api/_lib/clients/prestashop'
import { shopInvoiceNumber } from '../../shared/invoice-reference'

// Préfixes vérifiés dans la configuration du clone du témoin.
const printedPrefixes: Record<string, string> = { fr: '#FA', en: '#IN' }
export function validWitness(reference: string, language: string) {
  return (
    shopInvoiceNumber(reference) !== null && reference.slice(0, 3) === printedPrefixes[language]
  )
}

export function shopReader(apiUrl: string, key: string, get = fetch) {
  if (!['127.0.0.1', '[::1]'].includes(new URL(apiUrl).hostname))
    throw new Error('Une API locale est requise.')
  return createShopReader(apiUrl, key, true, get)
}

export async function lookup(
  read: ReturnType<typeof shopReader>,
  witness: string,
  reference: string,
  email: string,
  pdfLanguage = 'fr'
) {
  if (reference !== witness || !validWitness(witness, pdfLanguage)) return null
  return readShopInvoice(read, reference, email)
}
