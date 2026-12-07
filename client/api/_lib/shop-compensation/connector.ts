export const shopVoucherCodePattern = /^(?:[A-Z0-9]{8}|SAV-[A-F0-9]{24})$/

// Le relais local porte l'identité dédiée au prestataire. Aucune clé du
// prestataire ne traverse le serveur SAV ni la réponse envoyée au navigateur.
export function shopCodeConnector(): URL | 'preview-function' | null {
  const value = process.env.SHOP_CODE_CONNECTOR_URL
  if (value === 'preview-function' && process.env.VERCEL_ENV === 'preview') return value
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) return null
    return url
  } catch {
    return null
  }
}
