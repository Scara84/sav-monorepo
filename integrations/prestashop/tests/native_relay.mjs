import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { createVoucherRelay } from '../voucher-relay.mjs'

const relay = createVoucherRelay({
  apiUrl: process.env.SHOP_VOUCHER_PRESTASHOP_API_URL,
  apiKey: process.env.SHOP_VOUCHER_PRESTASHOP_KEY,
  token: process.env.SHOP_CODE_RELAY_TOKEN,
})
let dropFirstConfirmation = true
const server = createServer({
  cert: readFileSync(process.env.NODE_EXTRA_CA_CERTS),
  key: readFileSync(process.env.SAV_FIXTURE_TLS_KEY),
}, (req, res) => {
  const send = res.end.bind(res)
  res.end = (body, ...args) => {
    if (dropFirstConfirmation && res.statusCode === 200) {
      dropFirstConfirmation = false
      writeFileSync(join(process.env.SAV_FIXTURE_DIR, 'lost-response'), body)
      res.destroy()
      return res
    }
    return send(body, ...args)
  }
  void relay(req, res)
})
server.listen(0, '127.0.0.1', () => console.log(server.address().port))
