import { supabaseAdmin } from '../clients/supabase-admin'
import { sendError } from '../errors'
import { withRateLimit } from '../middleware/with-rate-limit'
import { renderShopRefundPdf } from '../pdf/shop-refund'
import { ensureRequestId } from '../request-id'
import type { ApiHandler } from '../types'
import { readRefundDocument, type RefundSav } from './refund-document'

export function refundPdfHandler(savId: number): ApiHandler {
  return withRateLimit({
    bucketPrefix: 'sav:shop-refund-pdf',
    keyFrom: req => req.user?.type === 'operator' ? `op:${req.user.sub}` : undefined,
    max: 30,
    window: '1m',
  })(async (req, res) => {
    const requestId = ensureRequestId(req)
    res.setHeader('Cache-Control', 'private, no-store')
    if (req.user?.type !== 'operator') return sendError(res, 'FORBIDDEN', 'Accès gestionnaire requis.', requestId)
    try {
      const admin = supabaseAdmin()
      const { data: sav, error } = await admin.from('sav')
        .select('id, reference, invoice_source, invoice_ref, member_id, member:members!inner(anonymized_at)')
        .eq('id', savId).maybeSingle<RefundSav>()
      if (error) throw error
      if (!sav) return sendError(res, 'NOT_FOUND', 'Justificatif indisponible.', requestId)
      const detail = await admin.rpc('get_shop_compensation_detail', { p_sav_id: savId })
      if (detail.error) throw detail.error
      const refund = detail.data?.operation?.status === 'confirmed'
        ? await readRefundDocument(admin, sav, detail.data.operation)
        : null
      if (!refund?.document) return sendError(res, 'NOT_FOUND', 'Justificatif indisponible.', requestId)
      const pdf = await renderShopRefundPdf(refund.document)
      res.status(200)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="justificatif-remboursement-${savId}.pdf"`)
      res.setHeader('Content-Length', pdf.length)
      return res.end(pdf)
    } catch {
      return sendError(res, 'DEPENDENCY_DOWN', 'Lecture du justificatif indisponible.', requestId)
    }
  })
}
