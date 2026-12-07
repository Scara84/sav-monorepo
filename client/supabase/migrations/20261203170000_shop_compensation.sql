-- Les droits génériques de Supabase sur public ne doivent pas permettre de
-- modifier directement une réservation, y compris depuis le client serveur.
CREATE SCHEMA shop_compensation_private;
REVOKE ALL ON SCHEMA shop_compensation_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE shop_compensation_private.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sav_id bigint NOT NULL REFERENCES public.sav(id),
  invoice_ref text NOT NULL CHECK (btrim(invoice_ref) <> ''),
  beneficiary_email text NOT NULL CHECK (btrim(beneficiary_email) <> ''),
  mode text NOT NULL CHECK (mode IN ('shop_code', 'stripe_refund')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  reserved_by_operator_id bigint NOT NULL REFERENCES public.operators(id),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_at timestamptz,
  refused_at timestamptz,
  CHECK (confirmed_at IS NULL OR refused_at IS NULL),
  external_reference text CHECK (external_reference <> '' AND external_reference !~ '^[[:space:]]|[[:space:]]$'),
  CHECK ((external_reference IS NULL) = (confirmed_at IS NULL)),
  status text GENERATED ALWAYS AS
    (CASE WHEN refused_at IS NOT NULL THEN 'refused' WHEN confirmed_at IS NOT NULL THEN 'confirmed' ELSE 'reserved' END) STORED,
  UNIQUE (mode, external_reference)
);
ALTER TABLE shop_compensation_private.reservations ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX shop_compensation_one_active
  ON shop_compensation_private.reservations(sav_id) WHERE refused_at IS NULL;
REVOKE ALL ON shop_compensation_private.reservations FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION shop_compensation_private.guard_sav_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('closed','cancelled')
     AND EXISTS (SELECT FROM shop_compensation_private.reservations WHERE sav_id = OLD.id AND status = 'reserved') THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_PENDING';
  END IF;
  IF (OLD.invoice_source, OLD.member_id, OLD.invoice_ref) IS DISTINCT FROM
     (NEW.invoice_source, NEW.member_id, NEW.invoice_ref)
     AND EXISTS (SELECT FROM shop_compensation_private.reservations WHERE sav_id = OLD.id AND refused_at IS NULL) THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_IDENTITY_LOCKED';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_reserved_shop_identity
AFTER UPDATE ON public.sav FOR EACH ROW
WHEN ((OLD.invoice_source, OLD.member_id, OLD.invoice_ref)
      IS DISTINCT FROM (NEW.invoice_source, NEW.member_id, NEW.invoice_ref)
      OR (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('closed','cancelled')))
EXECUTE FUNCTION shop_compensation_private.guard_sav_identity();

CREATE FUNCTION shop_compensation_private.guard_lines()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  dossier bigint := COALESCE(NEW.sav_id, OLD.sav_id);
  source text;
BEGIN
  SELECT invoice_source INTO source FROM public.sav WHERE id = dossier FOR UPDATE;
  IF source = 'prestashop' THEN
    IF EXISTS (SELECT FROM shop_compensation_private.reservations WHERE sav_id = dossier AND refused_at IS NULL) THEN
      RAISE EXCEPTION 'SHOP_COMPENSATION_LINES_LOCKED';
    END IF;
    -- Même si le HT est inchangé, la TVA ou l’arbitrage ont pu changer.
    -- Une nouvelle version physique empêche une réservation sur un snapshot périmé.
    UPDATE public.sav SET updated_at = clock_timestamp() WHERE id = dossier;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER guard_shop_line_membership
AFTER INSERT OR DELETE ON public.sav_lines FOR EACH ROW
EXECUTE FUNCTION shop_compensation_private.guard_lines();

CREATE TRIGGER guard_shop_line_arbitration
AFTER UPDATE ON public.sav_lines FOR EACH ROW
WHEN ((OLD.qty_requested, OLD.unit_requested, OLD.qty_invoiced, OLD.unit_invoiced,
       OLD.qty_arbitrated, OLD.unit_arbitrated, OLD.unit_price_ttc_cents,
       OLD.unit_price_ttc_arbitrated_cents, OLD.vat_rate_bp_snapshot, OLD.credit_coefficient,
       OLD.piece_to_kg_weight_g, OLD.validation_status, OLD.credit_amount_cents)
      IS DISTINCT FROM
      (NEW.qty_requested, NEW.unit_requested, NEW.qty_invoiced, NEW.unit_invoiced,
       NEW.qty_arbitrated, NEW.unit_arbitrated, NEW.unit_price_ttc_cents,
       NEW.unit_price_ttc_arbitrated_cents, NEW.vat_rate_bp_snapshot, NEW.credit_coefficient,
       NEW.piece_to_kg_weight_g, NEW.validation_status, NEW.credit_amount_cents))
EXECUTE FUNCTION shop_compensation_private.guard_lines();

CREATE FUNCTION public.get_shop_compensation(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT to_jsonb(r) - 'invoice_ref' - 'beneficiary_email' FROM shop_compensation_private.reservations r
    WHERE r.sav_id = p_sav_id ORDER BY (r.refused_at IS NULL) DESC, r.refused_at DESC, r.reserved_at DESC LIMIT 1;
$$;

CREATE FUNCTION public.reserve_shop_compensation(p_sav_id bigint, p_mode text, p_amount_cents bigint,
                                                p_actor_operator_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  dossier public.sav%ROWTYPE;
  reservation shop_compensation_private.reservations%ROWTYPE;
  recipient text;
  retained_cents numeric;
  all_lines_valid boolean;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('shop_code', 'stripe_refund')
     OR p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_SHOP_COMPENSATION_REQUEST';
  END IF;
  SELECT * INTO dossier FROM public.sav WHERE id = p_sav_id FOR UPDATE;
  IF NOT FOUND OR dossier.invoice_source IS DISTINCT FROM 'prestashop' THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_SOURCE';
  END IF;
  -- L’affectation est verrouillée avec le dossier. FOR SHARE empêche la
  -- désactivation ou le changement de rôle de l’acteur avant le commit.
  PERFORM 1 FROM public.operators WHERE id = p_actor_operator_id AND is_active
    AND (role = 'admin' OR (role = 'sav-operator' AND id = dossier.assigned_to)) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_FORBIDDEN';
  END IF;
  SELECT * INTO reservation FROM shop_compensation_private.reservations WHERE sav_id = p_sav_id AND refused_at IS NULL FOR UPDATE;
  IF FOUND THEN
    IF reservation.mode <> p_mode OR reservation.amount_cents <> p_amount_cents THEN
      RAISE EXCEPTION 'SHOP_COMPENSATION_CONFLICT';
    END IF;
    RETURN to_jsonb(reservation);
  END IF;
  IF dossier.status NOT IN ('in_progress', 'validated')
     OR EXISTS (SELECT FROM public.credit_notes WHERE sav_id = p_sav_id) THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE';
  END IF;

  -- Les mutations de lignes et la réservation partagent le verrou du dossier.
  SELECT bool_and(validation_status IS NOT DISTINCT FROM 'ok' AND qty_arbitrated IS NOT NULL
                  AND credit_amount_cents IS NOT NULL AND credit_amount_cents >= 0
                  AND vat_rate_bp_snapshot IS NOT NULL AND vat_rate_bp_snapshot BETWEEN 0 AND 10000),
         sum(credit_amount_cents + round(credit_amount_cents::numeric * vat_rate_bp_snapshot / 10000))
    INTO all_lines_valid, retained_cents
    FROM public.sav_lines WHERE sav_id = p_sav_id;
  IF all_lines_valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_LINES_INVALID';
  END IF;
  IF retained_cents IS DISTINCT FROM p_amount_cents THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_AMOUNT_MISMATCH';
  END IF;

  SELECT email INTO recipient FROM public.members WHERE id = dossier.member_id FOR SHARE;
  IF nullif(btrim(recipient), '') IS NULL OR nullif(btrim(dossier.invoice_ref), '') IS NULL THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_INELIGIBLE';
  END IF;
  UPDATE public.sav SET version = version + 1 WHERE id = p_sav_id;
  INSERT INTO shop_compensation_private.reservations (sav_id, mode, amount_cents, reserved_by_operator_id,
                                                     invoice_ref, beneficiary_email)
    VALUES (p_sav_id, p_mode, p_amount_cents, p_actor_operator_id, dossier.invoice_ref, recipient) RETURNING * INTO reservation;
  RETURN to_jsonb(reservation);
END;
$$;

CREATE FUNCTION public.confirm_shop_compensation(p_reservation_id uuid, p_external_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  reservation shop_compensation_private.reservations%ROWTYPE;
BEGIN
  p_external_reference := regexp_replace(p_external_reference, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF p_external_reference IS NULL OR p_external_reference = '' THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_REFERENCE_MISSING';
  END IF;
  SELECT * INTO reservation FROM shop_compensation_private.reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_NOT_FOUND';
  END IF;
  IF reservation.refused_at IS NOT NULL THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_ALREADY_REFUSED';
  END IF;
  IF reservation.external_reference IS NULL THEN
    UPDATE shop_compensation_private.reservations SET external_reference = p_external_reference, confirmed_at = clock_timestamp()
      WHERE id = p_reservation_id RETURNING * INTO reservation;
  ELSIF reservation.external_reference <> p_external_reference THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_REFERENCE_CONFLICT';
  END IF;
  RETURN to_jsonb(reservation) - 'invoice_ref' - 'beneficiary_email';
END;
$$;

-- Appel réservé au serveur après preuve définitive de non-émission pour cet UUID.
CREATE FUNCTION public.refuse_shop_compensation(p_reservation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  reservation shop_compensation_private.reservations%ROWTYPE;
BEGIN
  SELECT * INTO reservation FROM shop_compensation_private.reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_NOT_FOUND';
  END IF;
  IF reservation.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'SHOP_COMPENSATION_ALREADY_CONFIRMED';
  END IF;
  IF reservation.refused_at IS NULL THEN
    UPDATE shop_compensation_private.reservations SET refused_at = clock_timestamp()
      WHERE id = p_reservation_id RETURNING * INTO reservation;
  END IF;
  RETURN to_jsonb(reservation) - 'invoice_ref' - 'beneficiary_email';
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_compensation(bigint),
  public.reserve_shop_compensation(bigint, text, bigint, bigint),
  public.confirm_shop_compensation(uuid, text), public.refuse_shop_compensation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_shop_compensation(bigint),
  public.reserve_shop_compensation(bigint, text, bigint, bigint),
  public.confirm_shop_compensation(uuid, text), public.refuse_shop_compensation(uuid) TO service_role;
