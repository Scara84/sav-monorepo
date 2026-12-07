BEGIN;

ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN (
  'sav_in_progress', 'sav_validated', 'sav_closed', 'sav_cancelled', 'sav_received',
  'sav_received_operator', 'sav_comment_added', 'sav_comment_from_operator',
  'threshold_alert', 'weekly_recap', 'sav_shop_voucher', 'sav_shop_refund'
));
-- La référence Stripe est unique dans les réservations. Un identifiant opaque
-- conserve la déduplication même après effacement des données du destinataire.
ALTER TABLE public.email_outbox ADD COLUMN refund_reservation_id uuid;
-- Le motif de validation reste connu après la suppression RGPD d’un mail en attente.
ALTER TABLE public.sav ADD COLUMN validated_with_shop_refund boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX email_outbox_one_shop_refund ON public.email_outbox (refund_reservation_id);

CREATE VIEW shop_compensation_private.confirmed_stripe_refunds AS
  SELECT * FROM shop_compensation_private.reservations
   WHERE mode = 'stripe_refund' AND status = 'confirmed' AND stripe_attempted_at IS NOT NULL
     AND stripe_charge_id ~ '^ch_[A-Za-z0-9_]+$' AND external_reference ~ '^re_[A-Za-z0-9_]+$';
REVOKE ALL ON shop_compensation_private.confirmed_stripe_refunds FROM PUBLIC, anon, authenticated, service_role;

-- Le transport a accepté le mail mais l'accusé n'a pas pu être enregistré.
-- Cette ligne ne doit plus être réclamée, même après un nouveau rapprochement.
CREATE FUNCTION shop_compensation_private.stop_ambiguous_refund_retry()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.attempts := greatest(NEW.attempts, 5);
  RETURN NEW;
END;
$$;
CREATE TRIGGER stop_ambiguous_refund_retry BEFORE UPDATE OF last_error ON public.email_outbox
FOR EACH ROW WHEN (NEW.kind = 'sav_shop_refund' AND NEW.last_error = 'mark_sent_failed_unverified')
EXECUTE FUNCTION shop_compensation_private.stop_ambiguous_refund_retry();

-- Le retour bancaire peut arriver pendant que le transport accepte le mail.
-- Mémoriser l'acceptation pour l'opération, même si sa notification a été
-- suspendue depuis le contrôle du worker. Les autres motifs restent terminaux.
CREATE OR REPLACE FUNCTION public.mark_outbox_sent(p_id bigint, p_message_id text)
RETURNS TABLE (updated boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.email_outbox
     SET status = 'sent', smtp_message_id = nullif(left(coalesce(p_message_id, ''), 200), ''),
         sent_at = now(), last_error = NULL, next_attempt_at = NULL
   WHERE id = p_id AND (status IN ('pending','failed') OR
     (kind = 'sav_shop_refund' AND status = 'cancelled' AND last_error = 'refund_no_longer_confirmed'));
  RETURN QUERY SELECT FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_outbox_failed(
  p_id bigint, p_error text, p_next_attempt_at timestamptz, p_definitive boolean
)
RETURNS TABLE (updated boolean, attempts integer, status_now text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.email_outbox e SET attempts = e.attempts + 1,
    last_error = nullif(left(coalesce(p_error, ''), 500), ''), next_attempt_at = p_next_attempt_at,
    status = CASE WHEN p_definitive THEN 'failed' ELSE e.status END
   WHERE e.id = p_id AND (e.status IN ('pending','failed') OR (
      e.kind = 'sav_shop_refund' AND e.status = 'cancelled' AND e.last_error = 'refund_no_longer_confirmed'
      AND p_definitive AND p_error = 'mark_sent_failed_unverified'))
  RETURNING e.attempts, e.status INTO attempts, status_now;
  updated := FOUND;
  attempts := coalesce(attempts, 0);
  RETURN NEXT;
END;
$$;

CREATE FUNCTION shop_compensation_private.refund_blocks_closure(p_sav_id bigint)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (EXISTS (SELECT FROM public.sav WHERE id = p_sav_id AND validated_with_shop_refund)
          OR EXISTS (SELECT FROM public.email_outbox e
                   JOIN shop_compensation_private.reservations r ON r.id = e.refund_reservation_id
                  WHERE e.sav_id = p_sav_id AND r.sav_id = p_sav_id AND r.status <> 'confirmed'))
     AND NOT EXISTS (SELECT FROM shop_compensation_private.confirmed_stripe_refunds WHERE sav_id = p_sav_id)
     AND NOT EXISTS (SELECT FROM shop_compensation_private.reservations
                      WHERE sav_id = p_sav_id AND mode = 'shop_code' AND status = 'confirmed')
     AND NOT EXISTS (SELECT FROM public.credit_notes WHERE sav_id = p_sav_id AND pdf_web_url IS NOT NULL);
$$;
REVOKE ALL ON FUNCTION shop_compensation_private.refund_blocks_closure(bigint)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_shop_compensation(p_sav_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (to_jsonb(r) - 'invoice_ref' - 'beneficiary_email') ||
    jsonb_build_object('stripe_charge_id', NULL) ||
    CASE WHEN shop_compensation_private.refund_blocks_closure(p_sav_id)
      THEN '{"refund_blocks_closure":true}'::jsonb ELSE '{}'::jsonb END
    FROM shop_compensation_private.reservations r WHERE r.sav_id = p_sav_id
    ORDER BY (r.refused_at IS NULL) DESC, r.refused_at DESC, r.reserved_at DESC LIMIT 1;
$$;

CREATE FUNCTION shop_compensation_private.enqueue_refund(p_id uuid)
RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  notification_id bigint;
BEGIN
  PERFORM m.id FROM public.members m JOIN public.sav s ON s.member_id = m.id
    JOIN shop_compensation_private.reservations r ON r.sav_id = s.id
    WHERE r.id = p_id AND m.anonymized_at IS NULL FOR SHARE OF m;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.email_outbox AS e (sav_id, kind, recipient_email, recipient_member_id,
    subject, html_body, template_data, account, refund_reservation_id)
  SELECT s.id, 'sav_shop_refund', r.beneficiary_email, s.member_id,
    'Simulation de remboursement Stripe — ' || s.reference, '',
    jsonb_build_object('savReference', s.reference, 'savId', s.id, 'memberId', s.member_id,
      'totalAmountCents', r.amount_cents, 'beneficiaryEmail', r.beneficiary_email,
      'refundReference', r.external_reference, 'confirmedAt', r.confirmed_at, 'testMode', true), 'sav', r.id
    FROM shop_compensation_private.confirmed_stripe_refunds r JOIN public.sav s ON s.id = r.sav_id
    WHERE r.id = p_id
      AND s.invoice_source = 'prestashop' AND (
        s.status = 'validated' OR (s.status = 'closed' AND EXISTS (
          SELECT FROM public.email_outbox previous WHERE previous.refund_reservation_id = r.id
            AND previous.status = 'cancelled' AND previous.last_error = 'refund_no_longer_confirmed'
        ))
      )
  ON CONFLICT (refund_reservation_id) DO UPDATE SET status = 'pending', attempts = 0,
    next_attempt_at = NULL, last_error = NULL, template_data = EXCLUDED.template_data
    WHERE e.status = 'cancelled' AND e.last_error = 'refund_no_longer_confirmed'
  RETURNING id INTO notification_id;
  RETURN notification_id;
END;
$$;

CREATE FUNCTION shop_compensation_private.sync_refund_notification()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'confirmed' THEN
    PERFORM shop_compensation_private.enqueue_refund(NEW.id);
  ELSE
    UPDATE public.email_outbox SET status = 'cancelled', last_error = 'refund_no_longer_confirmed'
      WHERE refund_reservation_id = NEW.id AND status IN ('pending','failed')
        AND last_error IS DISTINCT FROM 'mark_sent_failed_unverified';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sync_refund_notification AFTER UPDATE ON shop_compensation_private.reservations
  FOR EACH ROW WHEN (NEW.mode = 'stripe_refund' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION shop_compensation_private.sync_refund_notification();

-- Comme le rapprochement, verrouiller le dossier avant la réservation pour
-- sérialiser la confirmation et la validation concurrentes.
CREATE OR REPLACE FUNCTION public.observe_shop_stripe_refund(p_reservation_id uuid, p_charge_id text, p_external_reference text, p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r shop_compensation_private.reservations;
BEGIN
  PERFORM s.id FROM public.sav s JOIN shop_compensation_private.reservations op ON op.sav_id = s.id
    WHERE op.id = p_reservation_id FOR SHARE OF s;
  r := shop_compensation_private.lock_stripe_refund(p_reservation_id);
  IF r.stripe_reconciled_at IS NOT NULL AND r.status IS DISTINCT FROM p_status THEN
    RAISE EXCEPTION 'SHOP_STRIPE_STALE_OBSERVATION';
  END IF;
  RETURN shop_compensation_private.observe_shop_stripe_refund(p_reservation_id,p_charge_id,p_external_reference,p_status);
END;
$$;

CREATE OR REPLACE FUNCTION shop_compensation_private.erase_voucher_notifications()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.email_outbox
     SET recipient_email = NEW.email,
         template_data = template_data - ARRAY['beneficiaryEmail', 'code', 'refundReference']
   WHERE recipient_member_id = NEW.id AND kind IN ('sav_shop_voucher','sav_shop_refund');
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.shop_refund_notification_ready(p_id bigint, p_snapshot jsonb)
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
  );
$$;
REVOKE ALL ON FUNCTION public.shop_refund_notification_ready(bigint,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_refund_notification_ready(bigint,jsonb) TO service_role;
REVOKE ALL ON FUNCTION shop_compensation_private.enqueue_refund(uuid),
  shop_compensation_private.sync_refund_notification(), shop_compensation_private.stop_ambiguous_refund_retry() FROM PUBLIC, anon, authenticated, service_role;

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
  v_refund_id uuid;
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
      SELECT id INTO v_refund_id FROM shop_compensation_private.confirmed_stripe_refunds WHERE sav_id = p_sav_id;
    END IF;
    IF NOT v_has_credit_pdf AND NOT v_shop_code AND v_refund_id IS NULL THEN
      IF v_invoice_source = 'prestashop' AND (
        SELECT r.mode FROM shop_compensation_private.reservations r WHERE r.sav_id = p_sav_id
        ORDER BY (r.refused_at IS NULL) DESC, r.refused_at DESC, r.reserved_at DESC LIMIT 1
      ) = 'stripe_refund' THEN
        RAISE EXCEPTION 'SHOP_REFUND_REQUIRED';
      END IF;
      IF v_invoice_source = 'prestashop'
         AND NOT EXISTS (SELECT FROM credit_notes WHERE sav_id = p_sav_id)
         AND NOT EXISTS (SELECT FROM shop_compensation_private.reservations r
                         WHERE r.sav_id = p_sav_id AND r.mode = 'stripe_refund' AND r.refused_at IS NULL) THEN
        RAISE EXCEPTION 'SHOP_CODE_REQUIRED' USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'CREDIT_NOTE_PDF_REQUIRED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_new_status = 'closed' AND v_invoice_source = 'prestashop'
     AND shop_compensation_private.refund_blocks_closure(p_sav_id) THEN
    RAISE EXCEPTION 'SHOP_REFUND_CLOSURE_BLOCKED';
  END IF;

  UPDATE sav
     SET status       = p_new_status,
         version      = sav.version + 1,
         validated_with_shop_refund = sav.validated_with_shop_refund OR v_refund_id IS NOT NULL,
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

  IF v_refund_id IS NOT NULL THEN
    v_email_id := shop_compensation_private.enqueue_refund(v_refund_id);
  ELSIF v_shop_code THEN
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
  '[H-16] Valide sur avoir avec PDF, code boutique ou remboursement Stripe confirmé. La clôture est silencieuse.';

COMMIT;
