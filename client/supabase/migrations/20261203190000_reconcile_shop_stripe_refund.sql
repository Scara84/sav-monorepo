BEGIN;

ALTER TABLE shop_compensation_private.reservations
  ADD COLUMN observation_version bigint NOT NULL DEFAULT 0,
  ADD COLUMN stripe_reconciled_at timestamptz;

-- Les observations ordinaires changent la version lorsqu’elles modifient l’état.
-- Une lecture explicite réussie invalide les lectures concurrentes même à état égal.
CREATE FUNCTION shop_compensation_private.version_stripe_observation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.observation_version := OLD.observation_version + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER version_stripe_observation BEFORE UPDATE ON shop_compensation_private.reservations
FOR EACH ROW WHEN (OLD.mode = 'stripe_refund' AND (
  (OLD.external_reference, OLD.stripe_needs_action, OLD.confirmed_at, OLD.refused_at)
    IS DISTINCT FROM (NEW.external_reference, NEW.stripe_needs_action, NEW.confirmed_at, NEW.refused_at)
  OR NEW.observation_version IS DISTINCT FROM OLD.observation_version))
EXECUTE FUNCTION shop_compensation_private.version_stripe_observation();

ALTER FUNCTION public.observe_shop_stripe_refund(uuid,text,text,text) SET SCHEMA shop_compensation_private;
CREATE FUNCTION public.observe_shop_stripe_refund(p_reservation_id uuid, p_charge_id text, p_external_reference text, p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations := shop_compensation_private.lock_stripe_refund(p_reservation_id);
BEGIN
  -- Une réponse à la création peut arriver après le GET de rapprochement.
  IF r.stripe_reconciled_at IS NOT NULL AND r.status IS DISTINCT FROM p_status THEN
    RAISE EXCEPTION 'SHOP_STRIPE_STALE_OBSERVATION';
  END IF;
  RETURN shop_compensation_private.observe_shop_stripe_refund(p_reservation_id,p_charge_id,p_external_reference,p_status);
END;
$$;

CREATE FUNCTION shop_compensation_private.tracked_stripe_refund(p_sav_id bigint, p_actor_operator_id bigint, p_reservation_id uuid)
RETURNS shop_compensation_private.reservations LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  dossier public.sav;
  r shop_compensation_private.reservations;
BEGIN
  SELECT * INTO dossier FROM public.sav WHERE id = p_sav_id FOR SHARE;
  IF NOT FOUND OR dossier.invoice_source IS DISTINCT FROM 'prestashop' THEN RAISE EXCEPTION 'SHOP_STRIPE_NOT_TRACKABLE'; END IF;
  PERFORM 1 FROM public.operators WHERE id = p_actor_operator_id AND is_active
    AND (role = 'admin' OR (role = 'sav-operator' AND id = dossier.assigned_to)) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_COMPENSATION_FORBIDDEN'; END IF;
  SELECT * INTO r FROM shop_compensation_private.reservations
    WHERE id = p_reservation_id AND sav_id = p_sav_id AND mode = 'stripe_refund'
      AND stripe_charge_id IS NOT NULL AND external_reference IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_STRIPE_NOT_TRACKABLE'; END IF;
  RETURN r;
END;
$$;

CREATE FUNCTION public.read_shop_stripe_refund(p_sav_id bigint, p_actor_operator_id bigint, p_reservation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations :=
    shop_compensation_private.tracked_stripe_refund(p_sav_id,p_actor_operator_id,p_reservation_id);
BEGIN
  RETURN jsonb_build_object('id',r.id,'sav_id',r.sav_id,'amount_cents',r.amount_cents,
    'status',r.status,'external_reference',r.external_reference,'stripe_charge_id',r.stripe_charge_id,
    'observation_version',r.observation_version);
END;
$$;

CREATE FUNCTION public.reconcile_shop_stripe_refund(p_sav_id bigint, p_actor_operator_id bigint, p_reservation_id uuid,
  p_charge_id text, p_external_reference text, p_status text, p_expected_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations :=
    shop_compensation_private.tracked_stripe_refund(p_sav_id,p_actor_operator_id,p_reservation_id);
BEGIN
  IF p_charge_id IS DISTINCT FROM r.stripe_charge_id THEN RAISE EXCEPTION 'SHOP_STRIPE_CHARGE_CONFLICT'; END IF;
  IF p_external_reference IS DISTINCT FROM r.external_reference THEN RAISE EXCEPTION 'SHOP_COMPENSATION_REFERENCE_CONFLICT'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('pending','needs_action','confirmed','failed') THEN
    RAISE EXCEPTION 'SHOP_STRIPE_INVALID_OBSERVATION';
  END IF;
  IF p_expected_version IS DISTINCT FROM r.observation_version THEN RAISE EXCEPTION 'SHOP_STRIPE_STALE_OBSERVATION'; END IF;
  IF r.refused_at IS NOT NULL AND p_status <> r.status THEN RAISE EXCEPTION 'SHOP_STRIPE_TERMINAL'; END IF;

  UPDATE shop_compensation_private.reservations SET
    stripe_needs_action = (p_status = 'needs_action'),
    confirmed_at = CASE WHEN p_status = 'confirmed' THEN coalesce(confirmed_at,clock_timestamp()) END,
    refused_at = CASE WHEN p_status = 'failed' THEN coalesce(refused_at,clock_timestamp()) END,
    stripe_reconciled_at = clock_timestamp(), observation_version = observation_version + 1
    WHERE id = r.id RETURNING * INTO r;
  RETURN jsonb_build_object('id',r.id,'sav_id',r.sav_id,'amount_cents',r.amount_cents,
    'status',r.status,'external_reference',r.external_reference,'observation_version',r.observation_version);
END;
$$;

REVOKE ALL ON FUNCTION public.observe_shop_stripe_refund(uuid,text,text,text),
  public.read_shop_stripe_refund(bigint,bigint,uuid), public.reconcile_shop_stripe_refund(bigint,bigint,uuid,text,text,text,bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.observe_shop_stripe_refund(uuid,text,text,text),
  public.read_shop_stripe_refund(bigint,bigint,uuid), public.reconcile_shop_stripe_refund(bigint,bigint,uuid,text,text,text,bigint)
  TO service_role;
COMMIT;
