BEGIN;

CREATE FUNCTION public.read_shop_voucher(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN e.id IS NULL THEN jsonb_build_object(
    'savReference', s.reference, 'code', r.external_reference,
    'totalAmountCents', r.amount_cents, 'beneficiaryEmail', r.beneficiary_email
  ) ELSE jsonb_build_object(
    'savReference', e.template_data->'savReference', 'code', e.template_data->'code',
    'totalAmountCents', e.template_data->'totalAmountCents', 'beneficiaryEmail', e.template_data->'beneficiaryEmail'
  ) END
  FROM public.sav s
  JOIN public.members m ON m.id = s.member_id AND m.anonymized_at IS NULL
  JOIN shop_compensation_private.reservations r ON r.sav_id = s.id
  LEFT JOIN public.email_outbox e ON e.sav_id = s.id AND e.kind = 'sav_shop_voucher'
  WHERE s.id = p_sav_id AND s.invoice_source = 'prestashop'
    AND r.mode = 'shop_code' AND r.status = 'confirmed'
    AND (e.id IS NULL OR (
      e.recipient_member_id = m.id AND e.recipient_operator_id IS NULL
      AND e.template_data->'savId' = to_jsonb(e.sav_id)
      AND e.template_data->'memberId' = to_jsonb(e.recipient_member_id)
      AND e.template_data->'beneficiaryEmail' = to_jsonb(e.recipient_email)
    ));
$$;
REVOKE ALL ON FUNCTION public.read_shop_voucher(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_shop_voucher(bigint) TO service_role;

COMMIT;
