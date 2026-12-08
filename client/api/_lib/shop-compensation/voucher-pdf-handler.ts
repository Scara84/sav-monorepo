import { supabaseAdmin } from '../clients/supabase-admin'
import { sendError } from '../errors'
import { withRateLimit } from '../middleware/with-rate-limit'
import { renderShopVoucherPdf } from '../pdf/shop-voucher'
import { ensureRequestId } from '../request-id'
import type { ApiHandler } from '../types'
import { voucherDocument } from './voucher-document'

export function voucherPdfHandler(savId: number): ApiHandler {
  return withRateLimit({
    bucketPrefix: 'sav:shop-voucher-pdf',
    keyFrom: req => req.user?.type === 'operator' ? `op:${req.user.sub}` : undefined,
    max: 30,
    window: '1m',
  })(async (req, res) => {
    const requestId = ensureRequestId(req)
    res.setHeader('Cache-Control', 'private, no-store')
    if (req.user?.type !== 'operator') return sendError(res, 'FORBIDDEN', 'Accès gestionnaire requis.', requestId)
    try {
      const { data, error } = await supabaseAdmin().rpc('read_shop_voucher', { p_sav_id: savId })
      if (error) throw error
      const document = voucherDocument.safeParse(data)
      if (!document.success) return sendError(res, 'NOT_FOUND', 'Bon boutique indisponible.', requestId)
      const pdf = await renderShopVoucherPdf(document.data)
      res.status(200)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="bon-boutique-${savId}.pdf"`)
      res.setHeader('Content-Length', pdf.length)
      return res.end(pdf)
    } catch {
      return sendError(res, 'DEPENDENCY_DOWN', 'Lecture du bon boutique indisponible.', requestId)
    }
  })
}
