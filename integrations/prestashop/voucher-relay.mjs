import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const digest = value => createHash('sha256').update(value).digest()

async function boundedBody(chunks, maximum) {
  const body = []
  let length = 0
  for await (const chunk of chunks) {
    length += chunk.length
    if (length > maximum) return null
    body.push(chunk)
  }
  return Buffer.concat(body)
}

export function createVoucherRelay({ apiUrl, apiKey, token }) {
  const upstream = URL.parse(apiUrl)
  if (!upstream || upstream.protocol !== 'https:' || !/\/api\/?$/.test(upstream.pathname)
    || upstream.username || upstream.password || upstream.search || upstream.hash
    || typeof apiKey !== 'string' || apiKey.length !== 32 || /[^A-Za-z0-9]/.test(apiKey)
    || typeof token !== 'string' || token.length < 43 || token.length > 128 || /[^A-Za-z0-9_-]/.test(token)) {
    throw new Error('Configuration du relais PrestaShop invalide.')
  }
  upstream.pathname = upstream.pathname.replace(/\/$/, '') + '/sav_vouchers'
  upstream.searchParams.set('output_format', 'JSON')
  const expected = digest(`Bearer ${token}`)
  const authorization = 'Basic ' + Buffer.from(apiKey + ':').toString('base64')

  return async (req, res) => {
    function reply(status, body) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.url !== '/sav-vouchers') return reply(404, { error: 'Route inconnue.' })
    if (req.method !== 'POST') return reply(405, { error: 'POST requis.' })
    if (!timingSafeEqual(expected, digest(req.headers.authorization ?? ''))) {
      return reply(401, { error: 'Relais non autorisé.' })
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply(415, { error: 'JSON requis.' })
    }
    try {
      const body = await boundedBody(req.iterator({ destroyOnReturn: false }), 2048)
      if (!body) return reply(413, { error: 'Demande trop volumineuse.' })
      const response = await fetch(upstream, {
        method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body, redirect: 'error', signal: AbortSignal.timeout(6000),
      })
      const data = await boundedBody(response.body ?? [], 4096)
      const result = data?.length ? JSON.parse(data.toString('utf8')) : null
      if (response.status === 200 && typeof result?.code === 'string'
        && /^(?:[A-Z0-9]{8}|SAV-[A-F0-9]{24})$/.test(result.code) && !/\s/.test(result.code)) {
        return reply(200, { code: result.code })
      }
      if (response.status === 400 && [22001, '22001'].includes(result?.errors?.[0]?.code)) {
        return reply(400, { errors: [{ code: 22001 }] })
      }
    } catch {
      // Une réponse incertaine doit permettre de rejouer la même réservation.
    }
    return reply(502, { error: 'Émission non confirmée.' })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? '8080')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port du relais PrestaShop invalide.')
  const handler = createVoucherRelay({
    apiUrl: process.env.SHOP_VOUCHER_PRESTASHOP_API_URL,
    apiKey: process.env.SHOP_VOUCHER_PRESTASHOP_KEY,
    token: process.env.SHOP_CODE_RELAY_TOKEN,
  })
  // Le frontal de l'hébergeur termine TLS pour l'adresse publique du relais.
  createServer({ headersTimeout: 5000, requestTimeout: 5000, connectionsCheckingInterval: 1000 }, handler)
    .listen(port, '0.0.0.0')
}
