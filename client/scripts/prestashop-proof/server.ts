import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Connect } from 'vite'
import { pathToFileURL } from 'node:url'
import { captureWebhookSchema } from '../../api/_lib/schemas/capture-webhook'
import { lookup, shopReader, validWitness } from './shop'

export function proofApi(
  origin: string,
  folder: string,
  reference: string,
  pdfLanguage: string,
  read: ReturnType<typeof shopReader>
): Connect.NextHandleFunction {
  const tokens = new Set<string>()
  let sequence = 0

  return async (req, res, next) => {
    const url = new URL(req.url || '/', origin)
    if (!url.pathname.startsWith('/api/')) return next()
    function reply(status: number, body: unknown) {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(body))
    }
    if (
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return reply(403, {})
    try {
      if (req.method === 'GET' && url.pathname === '/api/invoices/lookup') {
        const bill = await lookup(
          read,
          reference,
          url.searchParams.get('invoiceNumber') || '',
          url.searchParams.get('email') || '',
          pdfLanguage
        )
        return bill
          ? reply(200, { invoice: bill })
          : reply(404, { error: { message: 'Référence facture incorrecte.' } })
      }
      if (req.method === 'POST' && url.pathname === '/api/folder-share-link') {
        return reply(200, { success: true, shareLink: origin + '/dossier-local' })
      }
      if (req.method === 'GET' && url.pathname === '/api/self-service/submit-token') {
        const token = randomUUID()
        tokens.add(token)
        return reply(200, { data: { token } })
      }
      if (req.method === 'POST' && url.pathname === '/api/webhooks/capture') {
        if (!tokens.delete(String(req.headers['x-capture-token']))) return reply(403, {})
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          const buffer = Buffer.from(chunk)
          size += buffer.length
          if (size > 65536) return reply(413, {})
          chunks.push(buffer)
        }
        let body: unknown
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          return reply(400, {})
        }
        const parsed = captureWebhookSchema.safeParse(body)
        if (!parsed.success) return reply(400, {})
        const payload = parsed.data
        const bill = await lookup(
          read,
          reference,
          payload.invoice?.ref || '',
          payload.customer.email,
          pdfLanguage
        )
        if (
          !bill ||
          payload.customer.pennylaneCustomerId ||
          !payload.items.every((item) =>
            bill.line_items.some(
              (line) =>
                line.id === item.invoiceLineId &&
                line.code === item.productCode &&
                line.label === item.productName &&
                line.quantity === item.qtyInvoiced
            )
          )
        )
          return reply(400, {})
        const savId = ++sequence
        const receipt = { savId, reference: 'SAV-LOCAL-' + savId }
        const record = {
          receipt,
          payload,
          notifications: [{ channel: 'local', event: 'sav.received' }],
        }
        await writeFile(join(folder, savId + '.json'), JSON.stringify(record), {
          mode: 0o600,
          flag: 'wx',
        })
        return reply(201, { data: receipt })
      }
      return reply(404, {})
    } catch {
      return reply(502, { error: { message: 'Recette locale indisponible.' } })
    }
  }
}

async function start() {
  const reference = process.env.PRESTASHOP_PROOF_INVOICE || ''
  const pdfLanguage = process.env.PRESTASHOP_PROOF_PDF_LANGUAGE || 'fr'
  if (!validWitness(reference, pdfLanguage))
    throw new Error('Référence incompatible avec la langue du PDF.')
  const read = shopReader(
    process.env.PRESTASHOP_API_URL || '',
    process.env.PRESTASHOP_API_KEY || ''
  )
  const folder = await mkdtemp(join(tmpdir(), 'sav-prestashop-proof-'))
  const origin = 'http://127.0.0.1:5187'
  const server = await createServer({
    mode: 'prestashop-proof',
    envDir: folder,
    envPrefix: 'LOCAL_PROOF_PUBLIC_',
    server: {
      host: '127.0.0.1',
      port: 5187,
      strictPort: true,
      open: false,
      cors: false,
      headers: {
        'Content-Security-Policy':
          "connect-src 'self' ws://127.0.0.1:5187; img-src 'self' data: blob:; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
      },
    },
    plugins: [
      {
        name: 'local-proof-api',
        configureServer(vite) {
          vite.middlewares.use(proofApi(origin, folder, reference, pdfLanguage, read))
        },
      },
    ],
  })
  await server.listen()
  console.log(origin, '— dossiers et notifications :', folder)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  start().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
