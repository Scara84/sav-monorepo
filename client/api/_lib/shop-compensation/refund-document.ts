import { z } from 'zod'
import type { supabaseAdmin } from '../clients/supabase-admin'
import { voucherDocument } from './voucher-document'

const cents = z.number().int().safe().nonnegative()
const refundLine = z.object({
  name: z.string().nullable(), code: z.string().nullable(), quantity: z.number().positive(),
  unit: z.string().min(1), unitNetCents: cents, coefficient: z.number().min(0).max(1),
  netCents: cents, rateBp: z.number().int().min(0).max(10000), taxCents: cents,
})

export const refundSnapshot = voucherDocument.omit({ code: true }).extend({
  savId: z.number().int().positive(),
  memberId: z.number().int().positive(),
  invoiceReference: z.string().min(1),
  lines: z.array(refundLine).nonempty(),
  refundReference: z.string().regex(/^re_[A-Za-z0-9_]+$/),
  confirmedAt: z.string().datetime({ offset: true }),
  testMode: z.boolean(),
  manual: z.literal(true).optional(),
}).refine(data => data.testMode || data.manual === true)
  .refine(data => data.lines.reduce((sum, line) => sum + line.netCents + line.taxCents, 0) === data.totalAmountCents)

export interface RefundSav {
  id: number
  reference: string
  invoice_source: string | null
  invoice_ref: string
  member_id: number
  member: { anonymized_at: string | null } | null
}

interface RefundOperation {
  id: string
  sav_id: number
  mode: string
  status: string
  amount_cents: number
  external_reference: string
  confirmed_at: string
  manual_test_mode: boolean | null
  stripe_attempted_at: string | null
}

const deliveryStatus = z.enum(['pending', 'sent', 'failed', 'cancelled'])
const timestamp = z.string().datetime({ offset: true })

export async function readRefundDocument(admin: ReturnType<typeof supabaseAdmin>, sav: RefundSav, op: RefundOperation | null) {
  if (!op?.id || op.mode !== 'stripe_refund' || op.sav_id !== sav.id ||
      sav.invoice_source !== 'prestashop' || sav.member?.anonymized_at !== null) return null

  const { data: row, error } = await admin.from('email_outbox')
    .select('status, sent_at, recipient_member_id, recipient_operator_id, recipient_email, template_data')
    .match({ sav_id: sav.id, kind: 'sav_shop_refund', refund_reservation_id: op.id })
    .maybeSingle()
  if (error) throw error
  const status = deliveryStatus.safeParse(row?.status)
  if (!row || !status.success) return null
  const sentAt = status.data === 'sent' ? timestamp.safeParse(row.sent_at).data ?? null : null
  const email = { status: status.data, sentAt }
  if (op.status !== 'confirmed' || (op.manual_test_mode == null && !op.stripe_attempted_at)) return { email, document: null }
  const snapshot = refundSnapshot.safeParse(row.template_data)
  if (!snapshot.success || (status.data === 'sent' && !sentAt)) return { email, document: null }
  const doc = snapshot.data
  const matches = doc.lines.every(line => Math.round(line.netCents * line.rateBp / 10000) === line.taxCents) &&
    doc.savId === sav.id && doc.savReference === sav.reference && doc.invoiceReference === sav.invoice_ref &&
    doc.memberId === sav.member_id && doc.memberId === row.recipient_member_id && row.recipient_operator_id === null &&
    doc.beneficiaryEmail === row.recipient_email && doc.refundReference === op.external_reference &&
    doc.totalAmountCents === op.amount_cents && Date.parse(doc.confirmedAt) === Date.parse(op.confirmed_at) &&
    doc.testMode === (op.manual_test_mode ?? true) && Boolean(doc.manual) === (op.manual_test_mode != null)
  return { email, document: matches ? doc : null }
}
