BEGIN;

-- NULL désigne les opérations antérieures, y compris les anciennes confirmations sans charge Stripe.
ALTER TABLE shop_compensation_private.reservations ADD COLUMN manual_test_mode boolean,
  ADD CHECK (manual_test_mode IS NULL OR (mode = 'stripe_refund' AND confirmed_at IS NOT NULL
    AND external_reference ~ '^re_[A-Za-z0-9_]+$' AND stripe_attempted_at IS NULL));

-- Conserver le destinataire vérifié lors de la capture, même si sa fiche change ensuite.
CREATE TABLE shop_compensation_private.order_recipients (
  sav_id bigint PRIMARY KEY REFERENCES public.sav ON DELETE CASCADE,
  member_id bigint NOT NULL REFERENCES public.members ON DELETE CASCADE,
  email text NOT NULL
);
ALTER TABLE shop_compensation_private.order_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON shop_compensation_private.order_recipients FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION shop_compensation_private.capture_order_recipient()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.invoice_ref,OLD.member_id,OLD.invoice_source) IS NOT DISTINCT FROM
      (NEW.invoice_ref,NEW.member_id,NEW.invoice_source) THEN RETURN NULL; END IF;
  DELETE FROM shop_compensation_private.order_recipients WHERE sav_id = NEW.id;
  INSERT INTO shop_compensation_private.order_recipients
    SELECT NEW.id, id, email FROM public.members WHERE id = NEW.member_id
      AND TG_OP='INSERT' AND NEW.invoice_source = 'prestashop' AND NEW.invoice_ref ~ '^#(FA|IN)[0-9]{6}$'
      AND anonymized_at IS NULL FOR SHARE;
  RETURN NULL;
END;
$$;
CREATE TRIGGER capture_order_recipient AFTER INSERT OR UPDATE OF member_id, invoice_ref, invoice_source
  ON public.sav FOR EACH ROW EXECUTE FUNCTION shop_compensation_private.capture_order_recipient();

-- Pour les anciens dossiers, seule une trace de réception nominative atteste le destinataire.
INSERT INTO shop_compensation_private.order_recipients
SELECT DISTINCT ON (s.id) s.id, m.id, e.recipient_email
FROM public.sav s JOIN public.members m ON m.id=s.member_id
JOIN public.email_outbox e ON e.sav_id=s.id AND e.kind='sav_received' AND e.recipient_member_id=m.id
WHERE s.invoice_source='prestashop' AND s.invoice_ref ~ '^#(FA|IN)[0-9]{6}$' AND m.anonymized_at IS NULL ORDER BY s.id,e.id;

CREATE FUNCTION shop_compensation_private.erase_order_recipients()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM shop_compensation_private.order_recipients WHERE member_id = NEW.id;
  UPDATE shop_compensation_private.reservations r SET beneficiary_email = NEW.email
    FROM public.sav s WHERE r.sav_id=s.id AND s.member_id=NEW.id AND r.manual_test_mode IS NOT NULL;
  RETURN NULL;
END;
$$;
CREATE TRIGGER erase_order_recipients AFTER UPDATE OF anonymized_at ON public.members
  FOR EACH ROW WHEN (OLD.anonymized_at IS NULL AND NEW.anonymized_at IS NOT NULL)
  EXECUTE FUNCTION shop_compensation_private.erase_order_recipients();

CREATE OR REPLACE VIEW shop_compensation_private.confirmed_stripe_refunds AS
  SELECT * FROM shop_compensation_private.reservations
   WHERE mode = 'stripe_refund' AND status = 'confirmed' AND external_reference ~ '^re_[A-Za-z0-9_]+$'
     AND (manual_test_mode IS NOT NULL OR (stripe_attempted_at IS NOT NULL AND stripe_charge_id ~ '^ch_[A-Za-z0-9_]+$'));

ALTER FUNCTION public.reserve_shop_compensation(bigint,text,bigint,bigint,uuid) SET SCHEMA shop_compensation_private;
CREATE FUNCTION public.reserve_shop_compensation(p_sav_id bigint,p_mode text,p_amount_cents bigint,
  p_actor_operator_id bigint,p_expected_previous_reservation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_mode IS DISTINCT FROM 'shop_code' THEN RAISE EXCEPTION 'SHOP_MANUAL_REFUND_REQUIRED'; END IF;
  RETURN shop_compensation_private.reserve_shop_compensation(p_sav_id,p_mode,p_amount_cents,p_actor_operator_id,p_expected_previous_reservation_id);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_shop_compensation(bigint,text,bigint,bigint,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_shop_compensation(bigint,text,bigint,bigint,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.start_shop_stripe_refund(uuid,text) FROM service_role;

CREATE FUNCTION public.confirm_manual_shop_refund(p_sav_id bigint,p_actor_operator_id bigint,p_amount_cents bigint,
  p_reference text,p_test_mode boolean,p_expected_previous_reservation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  dossier public.sav;
  previous shop_compensation_private.reservations;
  op_id uuid;
  order_email text;
  queued_id bigint;
BEGIN
  IF p_reference IS NULL OR p_reference !~ '^re_[A-Za-z0-9_]+$' OR length(p_reference)>255 OR p_test_mode IS NULL THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE';
  END IF;
  SELECT * INTO dossier FROM public.sav WHERE id=p_sav_id FOR UPDATE;
  IF NOT FOUND OR dossier.invoice_source IS DISTINCT FROM 'prestashop' THEN RAISE EXCEPTION 'SHOP_COMPENSATION_SOURCE'; END IF;
  PERFORM FROM public.operators WHERE id=p_actor_operator_id AND is_active
    AND (role='admin' OR (role='sav-operator' AND id=dossier.assigned_to)) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_COMPENSATION_FORBIDDEN'; END IF;
  SELECT * INTO previous FROM shop_compensation_private.reservations WHERE sav_id=p_sav_id
    ORDER BY (refused_at IS NULL) DESC, refused_at DESC, reserved_at DESC LIMIT 1 FOR UPDATE;
  IF previous.manual_test_mode IS NOT NULL AND previous.external_reference=p_reference
      AND previous.amount_cents=p_amount_cents THEN
    RETURN jsonb_build_object('status','confirmed','external_reference',p_reference);
  END IF;
  IF previous.id IS NOT NULL AND (previous.refused_at IS NULL OR previous.id IS DISTINCT FROM p_expected_previous_reservation_id)
     OR previous.id IS NULL AND p_expected_previous_reservation_id IS NOT NULL THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_CONFLICT';
  END IF;
  IF dossier.status <> 'in_progress' THEN RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE'; END IF;
  SELECT o.email INTO order_email FROM shop_compensation_private.order_recipients o
    JOIN public.members m ON m.id=o.member_id WHERE o.sav_id=p_sav_id AND m.id=dossier.member_id
      AND m.anonymized_at IS NULL FOR SHARE OF m;
  IF order_email IS NULL THEN RAISE EXCEPTION 'SHOP_REFUND_ORDER_EMAIL_UNKNOWN'; END IF;
  IF order_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE';
  END IF;
  -- Les prix TTC et quantités facturés bornent le montant, même après un arbitrage majoré.
  IF p_amount_cents > (SELECT sum(round(qty_invoiced * unit_price_ttc_cents))
                        FROM public.sav_lines WHERE sav_id=p_sav_id) THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_AMOUNT_MISMATCH';
  END IF;
  op_id := (shop_compensation_private.reserve_shop_compensation(p_sav_id,'stripe_refund',p_amount_cents,
    p_actor_operator_id,p_expected_previous_reservation_id)->>'id')::uuid;
  BEGIN
    UPDATE shop_compensation_private.reservations SET manual_test_mode=p_test_mode, beneficiary_email=order_email,
      external_reference=p_reference, confirmed_at=clock_timestamp() WHERE id=op_id;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'SHOP_COMPENSATION_CONFLICT';
  END;
  SELECT t.email_outbox_id INTO queued_id FROM public.transition_sav_status(p_sav_id,'validated',
    (SELECT version::int FROM public.sav WHERE id=p_sav_id),p_actor_operator_id) t;
  IF queued_id IS NULL THEN RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE'; END IF;
  UPDATE public.email_outbox SET template_data=template_data || jsonb_build_object('manual',true,'testMode',p_test_mode),
    subject=CASE WHEN p_test_mode THEN subject ELSE 'Justificatif de remboursement Stripe — ' || dossier.reference END
    WHERE id=queued_id AND refund_reservation_id=op_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE'; END IF;
  RETURN jsonb_build_object('status','confirmed','external_reference',p_reference);
END;
$$;

-- Une ligne héritée ne peut être rendue comme une remise réelle, y compris si un
-- autre traitement a modifié son instantané avant la prise en charge.
CREATE OR REPLACE FUNCTION public.shop_refund_notification_ready(p_id bigint, p_snapshot jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.email_outbox e
    JOIN shop_compensation_private.confirmed_stripe_refunds r ON r.id = e.refund_reservation_id
    JOIN public.members m ON m.id = e.recipient_member_id
    WHERE e.id = p_id AND e.kind = 'sav_shop_refund' AND e.status IN ('pending','failed')
      AND e.last_error IS DISTINCT FROM 'mark_sent_failed_unverified' AND r.sav_id = e.sav_id
      AND e.recipient_email = r.beneficiary_email AND m.anonymized_at IS NULL
      AND e.template_data = p_snapshot AND p_snapshot->>'refundReference' = r.external_reference
      AND p_snapshot->'totalAmountCents' = to_jsonb(r.amount_cents)
      AND p_snapshot->'testMode' = to_jsonb(coalesce(r.manual_test_mode,true))
      AND CASE WHEN r.manual_test_mode IS NULL THEN NOT (p_snapshot ? 'manual')
               ELSE p_snapshot->'manual' = 'true'::jsonb END
  );
$$;

CREATE FUNCTION shop_compensation_private.manual_delivery_status(p_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce((SELECT status FROM public.email_outbox WHERE refund_reservation_id=p_id),'unavailable');
$$;

CREATE FUNCTION shop_compensation_private.guard_manual_refund_closure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT FROM shop_compensation_private.reservations r WHERE r.sav_id=NEW.id AND r.manual_test_mode IS NOT NULL
      AND shop_compensation_private.manual_delivery_status(r.id) <> 'sent') THEN
    RAISE EXCEPTION 'SHOP_REFUND_DELIVERY_PENDING';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_manual_refund_closure BEFORE UPDATE OF status ON public.sav
  FOR EACH ROW WHEN (NEW.status='closed' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION shop_compensation_private.guard_manual_refund_closure();

CREATE OR REPLACE FUNCTION public.get_shop_compensation(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (to_jsonb(r) - 'invoice_ref' - 'beneficiary_email') || jsonb_build_object('stripe_charge_id', NULL) ||
    CASE WHEN r.manual_test_mode IS NOT NULL THEN jsonb_build_object('manual_delivery_status',
      shop_compensation_private.manual_delivery_status(r.id)) ELSE '{}'::jsonb END ||
    CASE WHEN shop_compensation_private.refund_blocks_closure(p_sav_id)
      THEN '{"refund_blocks_closure":true}'::jsonb ELSE '{}'::jsonb END
    FROM shop_compensation_private.reservations r WHERE r.sav_id = p_sav_id
    ORDER BY (r.refused_at IS NULL) DESC, r.refused_at DESC, r.reserved_at DESC LIMIT 1;
$$;

CREATE FUNCTION public.get_shop_compensation_detail(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('operation', public.get_shop_compensation(p_sav_id), 'order_email_known',
    EXISTS (SELECT FROM shop_compensation_private.order_recipients o WHERE o.sav_id=p_sav_id
      AND o.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'));
$$;
REVOKE ALL ON FUNCTION public.get_shop_compensation_detail(bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_shop_compensation_detail(bigint) TO service_role;
REVOKE ALL ON FUNCTION public.confirm_manual_shop_refund(bigint,bigint,bigint,text,boolean,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_manual_shop_refund(bigint,bigint,bigint,text,boolean,uuid) TO service_role;
COMMIT;
