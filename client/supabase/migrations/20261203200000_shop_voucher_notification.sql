BEGIN;

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN (
  'sav_in_progress', 'sav_validated', 'sav_closed', 'sav_cancelled', 'sav_received',
  'sav_received_operator', 'sav_comment_added', 'sav_comment_from_operator',
  'threshold_alert', 'weekly_recap', 'sav_shop_voucher'
));
-- Un code confirmé par dossier, une notification, même après envoi ou échec.
CREATE UNIQUE INDEX email_outbox_one_shop_voucher ON public.email_outbox (sav_id)
  WHERE kind = 'sav_shop_voucher';

CREATE FUNCTION shop_compensation_private.enqueue_voucher(p_sav_id bigint)
RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  notification_id bigint;
BEGIN
  -- Sérialiser la remise avec l’anonymisation, même si la réservation est antérieure.
  PERFORM m.id FROM public.members m JOIN public.sav s ON s.member_id = m.id
    WHERE s.id = p_sav_id AND m.anonymized_at IS NULL FOR SHARE OF m;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.email_outbox (sav_id, kind, recipient_email, recipient_member_id,
    subject, html_body, template_data, account)
  SELECT s.id, 'sav_shop_voucher', r.beneficiary_email, s.member_id,
    'Bon de réduction boutique — ' || s.reference, '',
    jsonb_build_object('savReference', s.reference, 'savId', s.id, 'memberId', s.member_id,
      'totalAmountCents', r.amount_cents, 'beneficiaryEmail', r.beneficiary_email,
      'code', r.external_reference), 'sav'
  FROM public.sav s JOIN shop_compensation_private.reservations r ON r.sav_id = s.id
  WHERE s.id = p_sav_id AND s.status = 'validated' AND s.invoice_source = 'prestashop'
    AND r.mode = 'shop_code' AND r.status = 'confirmed'
  ON CONFLICT (sav_id) WHERE kind = 'sav_shop_voucher' DO NOTHING
  RETURNING id INTO notification_id;
  RETURN notification_id;
END;
$$;

REVOKE ALL ON FUNCTION shop_compensation_private.enqueue_voucher(bigint)
  FROM PUBLIC, anon, authenticated, service_role;

-- La RPC RGPD supprime les lignes pending. Retirer également les données du
-- bon dans l’historique, y compris les messages annulés avant l’anonymisation.
CREATE FUNCTION shop_compensation_private.erase_voucher_notifications()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.email_outbox
     SET recipient_email = NEW.email,
         template_data = template_data - ARRAY['beneficiaryEmail', 'code']
   WHERE recipient_member_id = NEW.id AND kind = 'sav_shop_voucher';
  RETURN NULL;
END;
$$;
CREATE TRIGGER erase_anonymized_voucher_notifications
AFTER UPDATE OF anonymized_at ON public.members FOR EACH ROW
WHEN (OLD.anonymized_at IS NULL AND NEW.anonymized_at IS NOT NULL)
EXECUTE FUNCTION shop_compensation_private.erase_voucher_notifications();

-- Prendre le verrou du dossier avant celui de la réservation, comme à la réservation.
CREATE OR REPLACE FUNCTION public.confirm_shop_compensation(p_reservation_id uuid, p_external_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  dossier bigint;
  result jsonb;
BEGIN
  SELECT s.id INTO dossier FROM public.sav s
    JOIN shop_compensation_private.reservations r ON r.sav_id = s.id
    WHERE r.id = p_reservation_id FOR UPDATE OF s;
  IF EXISTS (SELECT FROM shop_compensation_private.reservations
             WHERE id = p_reservation_id AND mode = 'stripe_refund') THEN
    RAISE EXCEPTION 'SHOP_STRIPE_OBSERVATION_REQUIRED';
  END IF;
  result := shop_compensation_private.confirm_shop_compensation(p_reservation_id, p_external_reference);
  PERFORM shop_compensation_private.enqueue_voucher(dossier);
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_sav_status(
  p_sav_id            bigint,
  p_new_status        text,
  p_expected_version  int,
  p_actor_operator_id bigint,
  p_note              text DEFAULT NULL
)
RETURNS TABLE (
  sav_id          bigint,
  previous_status text,
  new_status      text,
  new_version     bigint,
  assigned_to     bigint,
  email_outbox_id bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET app.actor_operator_id = ''
AS $$
#variable_conflict use_column
DECLARE
  v_current_status   text;
  v_current_version  bigint;
  v_member_email     text;
  v_member_id        bigint;
  v_member_first     text;
  v_member_last      text;
  v_sav_reference    text;
  v_sav_total        bigint;
  v_blocked_ids      bigint[];
  v_email_id         bigint := NULL;
  v_updated_version  bigint;
  v_updated_status   text;
  v_updated_assigned bigint;
  v_rows_affected    int;
  v_template_data    jsonb;
  v_has_credit_pdf   boolean;
  v_invoice_source text;
  v_shop_code boolean := false;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM operators WHERE id = p_actor_operator_id) THEN
    RAISE EXCEPTION 'ACTOR_NOT_FOUND|id=%', p_actor_operator_id USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.actor_operator_id', p_actor_operator_id::text, true);

  SELECT s.status, s.version, m.email, m.id, m.first_name, m.last_name,
         s.reference, s.total_amount_cents, s.invoice_source
    INTO v_current_status, v_current_version, v_member_email, v_member_id,
         v_member_first, v_member_last, v_sav_reference, v_sav_total, v_invoice_source
    FROM sav s
    LEFT JOIN members m ON m.id = s.member_id
    WHERE s.id = p_sav_id
    FOR UPDATE OF s;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF v_current_version <> p_expected_version THEN
    RAISE EXCEPTION 'VERSION_CONFLICT|current=%', v_current_version USING ERRCODE = 'P0001';
  END IF;

  IF NOT (
    (v_current_status = 'draft'       AND p_new_status IN ('received','cancelled'))
    OR (v_current_status = 'received'    AND p_new_status IN ('in_progress','cancelled'))
    OR (v_current_status = 'in_progress' AND p_new_status IN ('validated','cancelled','received'))
    OR (v_current_status = 'validated'   AND p_new_status IN ('closed','cancelled'))
  ) THEN
    RAISE EXCEPTION 'INVALID_TRANSITION|from=%|to=%', v_current_status, p_new_status USING ERRCODE = 'P0001';
  END IF;

  IF p_new_status = 'validated' THEN
    SELECT array_agg(id) INTO v_blocked_ids
      FROM sav_lines
      WHERE sav_id = p_sav_id
        AND validation_status != 'ok';
    IF v_blocked_ids IS NOT NULL AND array_length(v_blocked_ids, 1) > 0 THEN
      RAISE EXCEPTION 'LINES_BLOCKED|ids=%', array_to_string(v_blocked_ids, ',')
        USING ERRCODE = 'P0001';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM credit_notes
       WHERE sav_id = p_sav_id
         AND pdf_web_url IS NOT NULL
    ) INTO v_has_credit_pdf;
    IF v_invoice_source = 'prestashop' THEN
      SELECT EXISTS (
        SELECT FROM shop_compensation_private.reservations r
        WHERE r.sav_id = p_sav_id AND r.mode = 'shop_code' AND r.status = 'confirmed'
      ) INTO v_shop_code;
    END IF;
    IF NOT v_has_credit_pdf AND NOT v_shop_code THEN
      IF v_invoice_source = 'prestashop'
         AND NOT EXISTS (SELECT FROM credit_notes WHERE sav_id = p_sav_id)
         AND NOT EXISTS (SELECT FROM shop_compensation_private.reservations r
                         WHERE r.sav_id = p_sav_id AND r.mode = 'stripe_refund' AND r.refused_at IS NULL) THEN
        RAISE EXCEPTION 'SHOP_CODE_REQUIRED' USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'CREDIT_NOTE_PDF_REQUIRED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE sav
     SET status       = p_new_status,
         version      = sav.version + 1,
         taken_at     = CASE WHEN p_new_status = 'in_progress' AND sav.taken_at IS NULL THEN now() ELSE sav.taken_at END,
         validated_at = CASE WHEN p_new_status = 'validated' THEN now() ELSE sav.validated_at END,
         closed_at    = CASE WHEN p_new_status = 'closed' THEN now() ELSE sav.closed_at END,
         cancelled_at = CASE WHEN p_new_status = 'cancelled' THEN now() ELSE sav.cancelled_at END,
         assigned_to  = CASE WHEN p_new_status = 'in_progress' AND sav.assigned_to IS NULL THEN p_actor_operator_id ELSE sav.assigned_to END
     WHERE sav.id = p_sav_id AND sav.version = p_expected_version
   RETURNING sav.version, sav.status, sav.assigned_to
     INTO v_updated_version, v_updated_status, v_updated_assigned;

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
  IF v_rows_affected = 0 THEN
    RAISE EXCEPTION 'VERSION_CONFLICT|current=unknown' USING ERRCODE = 'P0001';
  END IF;

  IF v_shop_code THEN
    v_email_id := shop_compensation_private.enqueue_voucher(p_sav_id);
  ELSIF p_new_status IN ('validated','cancelled')
     AND v_member_email IS NOT NULL
     AND length(trim(v_member_email)) > 0 THEN
    v_template_data := jsonb_build_object(
      'savReference',     v_sav_reference,
      'savId',            p_sav_id,
      'memberId',         v_member_id,
      'memberFirstName',  COALESCE(v_member_first, ''),
      'memberLastName',   COALESCE(v_member_last, ''),
      'newStatus',        p_new_status,
      'previousStatus',   v_current_status,
      'totalAmountCents', COALESCE(v_sav_total, 0)
    );

    INSERT INTO email_outbox (
      sav_id, kind, recipient_email, recipient_member_id,
      subject, html_body, template_data, account
    )
    VALUES (
      p_sav_id,
      'sav_' || p_new_status,
      v_member_email,
      v_member_id,
      'SAV ' || v_sav_reference || ' : ' || p_new_status,
      '',
      v_template_data,
      'sav'
    )
    ON CONFLICT (sav_id, kind) WHERE (status = 'pending' AND recipient_operator_id IS NULL) DO NOTHING
    RETURNING email_outbox.id INTO v_email_id;
  END IF;

  IF p_note IS NOT NULL AND length(trim(p_note)) > 0 THEN
    INSERT INTO sav_comments (sav_id, author_operator_id, visibility, body)
    VALUES (p_sav_id, p_actor_operator_id, 'internal',
            'Transition ' || v_current_status || ' → ' || p_new_status || E'\n' || p_note);
  END IF;

  PERFORM set_config('app.actor_operator_id', '', false);

  RETURN QUERY SELECT
    p_sav_id::bigint,
    v_current_status::text,
    v_updated_status::text,
    v_updated_version::bigint,
    v_updated_assigned::bigint,
    v_email_id::bigint;
END;
$$;

COMMENT ON FUNCTION public.transition_sav_status(bigint, text, int, bigint, text) IS
  '[H-16] Valide sur avoir avec PDF ou sur code boutique confirmé. La validation met la notification correspondante en file. La clôture est silencieuse.';

COMMIT;
