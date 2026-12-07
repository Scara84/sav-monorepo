export const shopVoucherCodePattern = /^(?:[A-Z0-9]{8}|SAV-[A-F0-9]{24})$/

export function shopCodeConnector(): { url: URL; token?: string } | 'preview-function' | null {
  const value = process.env.SHOP_CODE_CONNECTOR_URL
  if (value === 'preview-function' && process.env.VERCEL_ENV === 'preview') return value
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash) return null
    if (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)) return { url }
    const token = process.env.SHOP_CODE_RELAY_TOKEN
    if (url.protocol === 'https:' && url.pathname === '/sav-vouchers' && token
      && token.length >= 43 && token.length <= 128 && !/[^A-Za-z0-9_-]/.test(token)) return { url, token }
    return null
  } catch {
    return null
  }
}
