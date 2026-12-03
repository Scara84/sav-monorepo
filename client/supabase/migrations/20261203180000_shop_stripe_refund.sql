BEGIN;

ALTER TABLE shop_compensation_private.reservations
  ADD COLUMN retry_of uuid UNIQUE REFERENCES shop_compensation_private.reservations(id),
  ADD COLUMN stripe_needs_action boolean NOT NULL DEFAULT false,
  ADD COLUMN stripe_charge_id text,
  ADD COLUMN stripe_attempted_at timestamptz,
  ADD CHECK ((stripe_charge_id IS NULL) = (stripe_attempted_at IS NULL)),
  ADD CHECK (stripe_charge_id IS NULL OR (mode = 'stripe_refund' AND stripe_charge_id ~ '^ch_[A-Za-z0-9_]+$')),
  -- 2.2 : la référence ne pouvait être écrite que lors de la confirmation.
  DROP CONSTRAINT reservations_check1,
  ADD CHECK (stripe_attempted_at IS NOT NULL OR (external_reference IS NULL) = (confirmed_at IS NULL)),
  ADD CHECK (confirmed_at IS NULL OR external_reference IS NOT NULL),
  DROP COLUMN status;
ALTER TABLE shop_compensation_private.reservations ADD COLUMN status text GENERATED ALWAYS AS (
  CASE WHEN refused_at IS NOT NULL AND external_reference IS NOT NULL THEN 'failed'
       WHEN refused_at IS NOT NULL THEN 'refused'
       WHEN confirmed_at IS NOT NULL THEN 'confirmed'
       WHEN external_reference IS NOT NULL AND stripe_needs_action THEN 'needs_action'
       WHEN external_reference IS NOT NULL THEN 'pending'
       ELSE 'reserved' END
) STORED;

-- En attente chez Stripe, la compensation garde les mêmes protections que la réservation.
CREATE FUNCTION shop_compensation_private.guard_pending_stripe_closure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT FROM shop_compensation_private.reservations WHERE sav_id = OLD.id AND status IN ('pending','needs_action')) THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_PENDING';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_pending_stripe_closure AFTER UPDATE ON public.sav FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('closed','cancelled'))
EXECUTE FUNCTION shop_compensation_private.guard_pending_stripe_closure();

CREATE OR REPLACE FUNCTION public.get_shop_compensation(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (to_jsonb(r) - 'invoice_ref' - 'beneficiary_email') ||
    jsonb_build_object('stripe_charge_id', NULL)
    FROM shop_compensation_private.reservations r WHERE r.sav_id = p_sav_id
    ORDER BY (r.refused_at IS NULL) DESC, r.refused_at DESC, r.reserved_at DESC LIMIT 1;
$$;

-- Garde la signature 2.2 et ses règles de calcul. La surcharge à cinq arguments
-- lie une nouvelle tentative au refus que le décideur a effectivement vu.
ALTER FUNCTION public.reserve_shop_compensation(bigint,text,bigint,bigint) SET SCHEMA shop_compensation_private;
CREATE FUNCTION public.reserve_shop_compensation(p_sav_id bigint, p_mode text, p_amount_cents bigint,
  p_actor_operator_id bigint, p_expected_previous_reservation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  dossier public.sav;
  previous shop_compensation_private.reservations;
  successor shop_compensation_private.reservations;
  result jsonb;
BEGIN
  IF p_mode = 'shop_code' AND p_expected_previous_reservation_id IS NULL THEN
    RETURN shop_compensation_private.reserve_shop_compensation(p_sav_id,p_mode,p_amount_cents,p_actor_operator_id);
  END IF;
  SELECT * INTO dossier FROM public.sav WHERE id = p_sav_id FOR UPDATE;
  IF NOT FOUND OR dossier.invoice_source IS DISTINCT FROM 'prestashop' THEN RAISE EXCEPTION 'SHOP_COMPENSATION_SOURCE'; END IF;
  PERFORM 1 FROM public.operators WHERE id = p_actor_operator_id AND is_active
    AND (role = 'admin' OR (role = 'sav-operator' AND id = dossier.assigned_to)) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_COMPENSATION_FORBIDDEN'; END IF;

  IF p_expected_previous_reservation_id IS NOT NULL THEN
    -- Une réponse à la demande explicite a pu se perdre, y compris si son successeur a déjà échoué.
    SELECT * INTO successor FROM shop_compensation_private.reservations
      WHERE sav_id = p_sav_id AND retry_of = p_expected_previous_reservation_id FOR UPDATE;
    IF FOUND THEN
      IF successor.mode IS DISTINCT FROM p_mode OR successor.amount_cents IS DISTINCT FROM p_amount_cents THEN
        RAISE EXCEPTION 'SHOP_COMPENSATION_CONFLICT';
      END IF;
      RETURN to_jsonb(successor);
    END IF;
    SELECT * INTO previous FROM shop_compensation_private.reservations WHERE sav_id = p_sav_id
      ORDER BY (refused_at IS NULL) DESC, refused_at DESC, reserved_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR previous.refused_at IS NULL OR previous.id <> p_expected_previous_reservation_id THEN
      RAISE EXCEPTION 'SHOP_COMPENSATION_CONFLICT';
    END IF;
  ELSIF p_mode = 'stripe_refund' THEN
    SELECT * INTO previous FROM shop_compensation_private.reservations
      WHERE sav_id = p_sav_id AND (refused_at IS NULL OR mode = 'stripe_refund')
      ORDER BY (refused_at IS NULL) DESC, refused_at DESC, reserved_at DESC LIMIT 1 FOR UPDATE;
    IF FOUND AND previous.refused_at IS NOT NULL THEN
      IF previous.amount_cents IS DISTINCT FROM p_amount_cents THEN RAISE EXCEPTION 'SHOP_COMPENSATION_CONFLICT'; END IF;
      RETURN to_jsonb(previous);
    END IF;
  END IF;
  result := shop_compensation_private.reserve_shop_compensation(p_sav_id,p_mode,p_amount_cents,p_actor_operator_id);
  IF p_expected_previous_reservation_id IS NOT NULL THEN
    UPDATE shop_compensation_private.reservations SET retry_of = p_expected_previous_reservation_id
      WHERE id = (result->>'id')::uuid RETURNING * INTO successor;
    RETURN to_jsonb(successor);
  END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION public.reserve_shop_compensation(p_sav_id bigint, p_mode text, p_amount_cents bigint, p_actor_operator_id bigint)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.reserve_shop_compensation(p_sav_id,p_mode,p_amount_cents,p_actor_operator_id,NULL::uuid);
$$;

-- Les appels historiques restent possibles pour les opérations 2.2. Une fois
-- l’envoi Stripe marqué, seule une observation de Stripe peut le finaliser.
ALTER FUNCTION public.confirm_shop_compensation(uuid, text) SET SCHEMA shop_compensation_private;
ALTER FUNCTION public.refuse_shop_compensation(uuid) SET SCHEMA shop_compensation_private;

CREATE FUNCTION shop_compensation_private.ensure_not_dispatched(p_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  attempted timestamptz;
BEGIN
  SELECT stripe_attempted_at INTO attempted FROM shop_compensation_private.reservations WHERE id = p_id FOR UPDATE;
  IF attempted IS NOT NULL THEN RAISE EXCEPTION 'SHOP_STRIPE_ALREADY_ATTEMPTED'; END IF;
END;
$$;
CREATE FUNCTION public.confirm_shop_compensation(p_reservation_id uuid, p_external_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT FROM shop_compensation_private.reservations
             WHERE id = p_reservation_id AND mode = 'stripe_refund') THEN
    RAISE EXCEPTION 'SHOP_STRIPE_OBSERVATION_REQUIRED';
  END IF;
  RETURN shop_compensation_private.confirm_shop_compensation(p_reservation_id, p_external_reference);
END;
$$;
CREATE FUNCTION public.refuse_shop_compensation(p_reservation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM shop_compensation_private.ensure_not_dispatched(p_reservation_id);
  RETURN shop_compensation_private.refuse_shop_compensation(p_reservation_id);
END;
$$;

CREATE FUNCTION shop_compensation_private.lock_stripe_refund(p_id uuid)
RETURNS shop_compensation_private.reservations LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations;
BEGIN
  SELECT * INTO r FROM shop_compensation_private.reservations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_COMPENSATION_NOT_FOUND'; END IF;
  IF r.mode <> 'stripe_refund' THEN RAISE EXCEPTION 'SHOP_STRIPE_MODE_CONFLICT'; END IF;
  RETURN r;
END;
$$;

CREATE FUNCTION public.start_shop_stripe_refund(p_reservation_id uuid, p_charge_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations := shop_compensation_private.lock_stripe_refund(p_reservation_id);
  first_dispatch boolean := false;
BEGIN
  IF p_charge_id IS NULL OR p_charge_id !~ '^ch_[A-Za-z0-9_]+$' THEN RAISE EXCEPTION 'SHOP_STRIPE_INVALID_CHARGE'; END IF;
  IF r.stripe_attempted_at IS NULL THEN
    IF r.status <> 'reserved' THEN RAISE EXCEPTION 'SHOP_STRIPE_TERMINAL'; END IF;
    UPDATE shop_compensation_private.reservations
      SET stripe_charge_id = p_charge_id, stripe_attempted_at = clock_timestamp()
      WHERE id = r.id RETURNING * INTO r;
    first_dispatch := true;
  ELSIF p_charge_id <> r.stripe_charge_id THEN
    RAISE EXCEPTION 'SHOP_STRIPE_CHARGE_CONFLICT';
  END IF;
  RETURN (to_jsonb(r) - 'beneficiary_email' - 'invoice_ref') || jsonb_build_object('dispatch_started', first_dispatch);
END;
$$;

CREATE FUNCTION public.refuse_unattempted_shop_stripe_refund(p_reservation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations := shop_compensation_private.lock_stripe_refund(p_reservation_id);
BEGIN
  IF r.stripe_attempted_at IS NOT NULL THEN RAISE EXCEPTION 'SHOP_STRIPE_ALREADY_ATTEMPTED'; END IF;
  RETURN shop_compensation_private.refuse_shop_compensation(r.id);
END;
$$;

-- Le relais doit certifier la non-création définitive pour la clé de cette
-- réservation et cette charge. Une erreur de transport ne donne aucun droit de libération.
CREATE FUNCTION public.refuse_attempted_shop_stripe_refund(p_reservation_id uuid, p_charge_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations := shop_compensation_private.lock_stripe_refund(p_reservation_id);
BEGIN
  IF r.stripe_attempted_at IS NULL THEN RAISE EXCEPTION 'SHOP_STRIPE_NOT_ATTEMPTED'; END IF;
  IF p_charge_id IS DISTINCT FROM r.stripe_charge_id THEN RAISE EXCEPTION 'SHOP_STRIPE_CHARGE_CONFLICT'; END IF;
  IF r.external_reference IS NOT NULL OR r.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'SHOP_STRIPE_REFUND_ALREADY_OBSERVED';
  END IF;
  IF r.refused_at IS NULL THEN
    UPDATE shop_compensation_private.reservations SET refused_at = clock_timestamp()
      WHERE id = r.id RETURNING * INTO r;
  END IF;
  RETURN to_jsonb(r) - 'invoice_ref' - 'beneficiary_email' - 'stripe_charge_id';
END;
$$;

CREATE FUNCTION public.observe_shop_stripe_refund(p_reservation_id uuid, p_charge_id text, p_external_reference text, p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations := shop_compensation_private.lock_stripe_refund(p_reservation_id);
BEGIN
  IF r.stripe_attempted_at IS NULL THEN RAISE EXCEPTION 'SHOP_STRIPE_NOT_ATTEMPTED'; END IF;
  IF p_charge_id IS DISTINCT FROM r.stripe_charge_id THEN RAISE EXCEPTION 'SHOP_STRIPE_CHARGE_CONFLICT'; END IF;
  IF p_external_reference IS NULL OR p_external_reference !~ '^re_[A-Za-z0-9_]+$'
    OR p_status IS NULL OR p_status NOT IN ('pending','needs_action','confirmed','failed') THEN
    RAISE EXCEPTION 'SHOP_STRIPE_INVALID_OBSERVATION';
  END IF;
  IF r.external_reference IS NOT NULL AND r.external_reference <> p_external_reference THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_REFERENCE_CONFLICT';
  END IF;
  IF r.status IN ('failed','confirmed','refused') AND r.status <> p_status THEN
    RAISE EXCEPTION 'SHOP_STRIPE_TERMINAL';
  END IF;
  IF r.status <> p_status THEN
    UPDATE shop_compensation_private.reservations SET external_reference = p_external_reference,
      stripe_needs_action = (p_status = 'needs_action'),
      confirmed_at = CASE WHEN p_status = 'confirmed' THEN clock_timestamp() END,
      refused_at = CASE WHEN p_status = 'failed' THEN clock_timestamp() END
      WHERE id = r.id RETURNING * INTO r;
  END IF;
  RETURN to_jsonb(r) - 'invoice_ref' - 'beneficiary_email' - 'stripe_charge_id';
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_shop_compensation(bigint,text,bigint,bigint),
  public.reserve_shop_compensation(bigint,text,bigint,bigint,uuid),
  public.confirm_shop_compensation(uuid,text), public.refuse_shop_compensation(uuid),
  public.start_shop_stripe_refund(uuid,text), public.refuse_unattempted_shop_stripe_refund(uuid),
  public.refuse_attempted_shop_stripe_refund(uuid,text),
  public.observe_shop_stripe_refund(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_shop_compensation(bigint,text,bigint,bigint),
  public.reserve_shop_compensation(bigint,text,bigint,bigint,uuid),
  public.confirm_shop_compensation(uuid,text), public.refuse_shop_compensation(uuid),
  public.start_shop_stripe_refund(uuid,text), public.refuse_unattempted_shop_stripe_refund(uuid),
  public.refuse_attempted_shop_stripe_refund(uuid,text),
  public.observe_shop_stripe_refund(uuid,text,text,text) TO service_role;
COMMIT;
