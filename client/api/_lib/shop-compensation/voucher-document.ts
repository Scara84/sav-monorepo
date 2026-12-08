import { z } from 'zod'
import { shopVoucherCodePattern } from './connector'

export const voucherDocument = z.object({
  savReference: z.string().min(1),
  code: z.string().regex(shopVoucherCodePattern),
  totalAmountCents: z.number().int().positive().safe(),
  beneficiaryEmail: z.string().email(),
})
