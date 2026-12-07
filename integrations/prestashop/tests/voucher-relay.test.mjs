import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createVoucherRelay } from '../voucher-relay.mjs'

const options = { apiUrl: 'https://shop.example.test/api/', apiKey: 'F'.repeat(32), token: 'T'.repeat(43) }
const localFetch = globalThis.fetch

test('refuse une configuration de boutique non canonique', () => {
  for (const apiUrl of [undefined, 'http://shop.example.test/api', 'https://shop.example.test/other',
    'https://shop.example.test/api?x=1', 'https://shop.example.test/api#secret']) {
    assert.throws(() => createVoucherRelay({ ...options, apiUrl }), /Configuration/)
  }
  assert.throws(() => createVoucherRelay({ ...options, token: 'court' }), /Configuration/)
})

test('authentifie, borne le transfert et restitue uniquement le résultat utile', async context => {
  const server = createServer(createVoucherRelay(options))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => new Promise(resolve => server.close(resolve)))
  const origin = `http://127.0.0.1:${server.address().port}`
  const url = '/sav-vouchers'
  const body = JSON.stringify({ operation_id: 'fixture' })
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${options.token}` }
  const post = (values = {}, path = url) => localFetch(origin + path, { method: 'POST', headers, body, ...values })
  const upstream = context.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'FIXTURE8', ignored: 'interne' }))

  assert.equal((await post({ headers: { 'Content-Type': 'application/json' } })).status, 401)
  assert.equal((await post({ headers: { ...headers, Authorization: 'Bearer faux' } })).status, 401)
  assert.equal((await post({ method: 'GET', body: undefined })).status, 405)
  assert.equal((await post({}, '/ailleurs')).status, 404)
  assert.equal((await post({ headers: { ...headers, 'Content-Type': 'text/plain' } })).status, 415)
  assert.equal((await post({ body: 'x'.repeat(2049) })).status, 413)
  assert.equal(upstream.mock.callCount(), 0)

  const success = await post()
  assert.equal(success.status, 200)
  assert.deepEqual(await success.json(), { code: 'FIXTURE8' })
  const [target, forwarded] = upstream.mock.calls[0].arguments
  assert.equal(String(target), 'https://shop.example.test/api/sav_vouchers?output_format=JSON')
  assert.equal(forwarded.method, 'POST')
  assert.equal(forwarded.redirect, 'error')
  assert.equal(forwarded.headers.Authorization, 'Basic ' + Buffer.from(options.apiKey + ':').toString('base64'))
  assert.equal(forwarded.body.toString(), body)

  upstream.mock.mockImplementation(async () => Response.json({ errors: [{ code: '22001', message: 'interne' }] }, { status: 400 }))
  const refusal = await post()
  assert.equal(refusal.status, 400)
  assert.deepEqual(await refusal.json(), { errors: [{ code: 22001 }] })

  for (const response of [new Response(null, { status: 302 }), Response.json({ code: 'code-invalide' }),
    Response.json({ errors: [{ code: 409 }] }, { status: 400 }), new Response('x'.repeat(4097))]) {
    upstream.mock.mockImplementation(async () => response)
    assert.equal((await post()).status, 502)
  }
  upstream.mock.mockImplementation(async () => { throw new Error('test interruption') })
  assert.equal((await post()).status, 502)
})
