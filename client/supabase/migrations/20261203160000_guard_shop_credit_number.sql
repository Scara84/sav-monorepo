CREATE OR REPLACE FUNCTION public.issue_credit_number(
  p_sav_id             bigint,
  p_bon_type           text,
  p_total_ht_cents     bigint,
  p_discount_cents     bigint,
  p_vat_cents          bigint,
  p_total_ttc_cents    bigint,
  p_actor_operator_id  bigint
)
RETURNS credit_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET app.actor_operator_id = ''
AS $$
#variable_conflict use_column
DECLARE
  v_member_id   bigint;
  v_invoice_source text;
  v_number      bigint;
  v_row         credit_notes;
  v_bon_type    text;
BEGIN
  -- F50 : actor existence check.
  IF NOT EXISTS (SELECT 1 FROM operators WHERE id = p_actor_operator_id) THEN
    RAISE EXCEPTION 'ACTOR_NOT_FOUND|id=%', p_actor_operator_id
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.actor_operator_id', p_actor_operator_id::text, true);

  -- P3 : normalisation bon_type — upper + trim + fallback NULL propre.
  v_bon_type := upper(trim(COALESCE(p_bon_type, '')));
  IF v_bon_type = '' OR v_bon_type NOT IN ('VIREMENT BANCAIRE','PAYPAL','AVOIR') THEN
    RAISE EXCEPTION 'INVALID_BON_TYPE|value=%', COALESCE(p_bon_type, '<null>')
      USING ERRCODE = 'P0001';
  END IF;

  -- SELECT + lock SAV.
  SELECT member_id, invoice_source INTO v_member_id, v_invoice_source
    FROM sav
    WHERE id = p_sav_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SAV_NOT_FOUND|id=%', p_sav_id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_invoice_source = 'prestashop' THEN
    RAISE EXCEPTION 'SHOP_CREDIT_NOTE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;

  -- Acquisition atomique du numéro.
  UPDATE credit_number_sequence
     SET last_number = last_number + 1
   WHERE id = 1
   RETURNING last_number INTO v_number;

  IF v_number IS NULL THEN
    RAISE EXCEPTION 'CREDIT_NUMBER_SEQUENCE_MISSING'
      USING ERRCODE = 'P0001';
  END IF;

  -- Insertion atomique.
  INSERT INTO credit_notes (
    number, sav_id, member_id,
    total_ht_cents, discount_cents, vat_cents, total_ttc_cents,
    bon_type, issued_by_operator_id
  ) VALUES (
    v_number, p_sav_id, v_member_id,
    p_total_ht_cents, p_discount_cents, p_vat_cents, p_total_ttc_cents,
    v_bon_type, p_actor_operator_id
  )
  RETURNING * INTO v_row;

  -- W13 (replacement H-01) — reset session-wide du GUC actor_operator_id
  -- en fin de RPC. Defense-in-depth pgBouncer transaction pooling.
  PERFORM set_config('app.actor_operator_id', '', false);

  RETURN v_row;
END;
$$;
