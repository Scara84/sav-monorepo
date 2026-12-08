export const shopVoucherCodePattern = /^(?:[A-Z0-9]{8}|SAV-[A-F0-9]{24})$/

export function shopCodeConnector(): { url: URL; authorization?: string; direct?: true } | 'preview-function' | null {
  const value = process.env.SHOP_CODE_CONNECTOR_URL
  if (value === 'preview-function' && process.env.VERCEL_ENV === 'preview') return value
  if (!value) return null
  const direct = value === 'prestashop-direct'
  try {
    const url = new URL(direct ? process.env.PRESTASHOP_API_URL ?? '' : value)
    if (url.username || url.password || url.search || url.hash) return null
    if (direct) {
      const key = process.env.SHOP_CODE_PRESTASHOP_API_KEY
      if (url.protocol !== 'https:' || !/\/api\/?$/.test(url.pathname)
        || !key || key.length !== 32 || /[^A-Za-z0-9]/.test(key)
        || key.toLowerCase() === process.env.PRESTASHOP_API_KEY?.toLowerCase()) return null
      url.pathname = url.pathname.replace(/\/$/, '') + '/sav_vouchers'
      url.searchParams.set('output_format', 'JSON')
      return { url, authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'), direct: true }
    }
    if (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)) return { url }
    const token = process.env.SHOP_CODE_RELAY_TOKEN
    if (url.protocol === 'https:' && url.pathname === '/sav-vouchers' && token
      && token.length >= 43 && token.length <= 128 && !/[^A-Za-z0-9_-]/.test(token)) {
      return { url, authorization: `Bearer ${token}` }
    }
    return null
  } catch {
    return null
  }
}
