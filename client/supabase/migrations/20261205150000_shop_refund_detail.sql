BEGIN;

-- Les montants HT sont ceux de l'arbitrage. La réservation arrondit la TVA par ligne.
CREATE FUNCTION shop_compensation_private.refund_detail(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('invoiceReference', s.invoice_ref, 'lines',
    (SELECT jsonb_agg(jsonb_build_object(
      'name', l.product_name_snapshot, 'code', l.product_code_snapshot,
      'quantity', l.qty_arbitrated, 'unit', coalesce(l.unit_arbitrated, l.unit_invoiced),
      'unitNetCents', round(coalesce(l.unit_price_ttc_arbitrated_cents,l.unit_price_ttc_cents)::numeric
        * 10000 / (10000 + l.vat_rate_bp_snapshot)), 'coefficient', l.credit_coefficient,
      'netCents', l.credit_amount_cents, 'rateBp', l.vat_rate_bp_snapshot,
      'taxCents', round(l.credit_amount_cents::numeric * l.vat_rate_bp_snapshot / 10000)
    ) ORDER BY l.position, l.id) FROM public.sav_lines l
      WHERE l.sav_id=s.id AND l.qty_arbitrated > 0))
  FROM public.sav s WHERE s.id=p_sav_id AND s.invoice_source='prestashop';
$$;

CREATE FUNCTION shop_compensation_private.capture_refund_detail()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.template_data := NEW.template_data || shop_compensation_private.refund_detail(NEW.sav_id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION shop_compensation_private.refund_detail(bigint),
  shop_compensation_private.capture_refund_detail() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER capture_refund_detail BEFORE INSERT ON public.email_outbox
  FOR EACH ROW WHEN (NEW.kind='sav_shop_refund')
  EXECUTE FUNCTION shop_compensation_private.capture_refund_detail();

-- Les lignes financières d’un remboursement confirmé sont verrouillées par guard_lines.
UPDATE public.email_outbox e SET template_data=e.template_data || shop_compensation_private.refund_detail(e.sav_id)
WHERE e.kind='sav_shop_refund' AND e.status IN ('pending','failed')
  AND e.last_error IS DISTINCT FROM 'mark_sent_failed_unverified';
COMMIT;
