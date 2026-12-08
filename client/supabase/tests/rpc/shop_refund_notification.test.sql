BEGIN;
\ir _shop_compensation_fixture.sql
SET LOCAL app.rgpd_anonymize_salt = 'fixture-local';
DO $$
DECLARE
  dossier bigint := pg_temp.shop_fixture();
  actor bigint;
  member_key bigint;
  original_email text;
  reservation uuid;
  queued public.email_outbox;
  step text;
  state jsonb;
BEGIN
  ASSERT NOT has_function_privilege('authenticated','public.shop_refund_notification_ready(bigint,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.shop_refund_notification_ready(bigint,jsonb)','EXECUTE');
  ASSERT has_function_privilege('service_role','public.shop_refund_notification_ready(bigint,jsonb)','EXECUTE');
  UPDATE public.sav SET status = 'in_progress' WHERE id = dossier RETURNING assigned_to, member_id INTO actor, member_key;
  SELECT email INTO original_email FROM public.members WHERE id = member_key;
  reservation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id')::uuid;
  PERFORM public.start_shop_stripe_refund(reservation,'ch_doc');
  UPDATE public.members SET email = 'changed@example.test' WHERE id = member_key;
  FOREACH step IN ARRAY ARRAY['pending','needs_action','failed'] LOOP
    PERFORM public.observe_shop_stripe_refund(reservation,'ch_doc','re_first',step);
    BEGIN
      PERFORM public.transition_sav_status(dossier,'validated',(SELECT version::int FROM public.sav WHERE id=dossier),actor);
      RAISE EXCEPTION 'Validation autorisée pour %',step;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'SHOP_REFUND_REQUIRED' THEN RAISE; END IF;
    END;
    ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id=dossier);
  END LOOP;
  UPDATE public.members SET email = original_email WHERE id = member_key;
  reservation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor,reservation)->>'id')::uuid;
  PERFORM public.start_shop_stripe_refund(reservation,'ch_doc');
  UPDATE public.members SET email = 'changed@example.test' WHERE id = member_key;
  PERFORM public.observe_shop_stripe_refund(reservation,'ch_doc','re_second','confirmed');
  ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id=dossier);
  PERFORM public.transition_sav_status(dossier,'validated',(SELECT version::int FROM public.sav WHERE id=dossier),actor);
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE sav_id=dossier;
  ASSERT queued.recipient_email = original_email AND queued.kind = 'sav_shop_refund'
    AND queued.template_data->>'totalAmountCents' = '19' AND queued.template_data->>'refundReference' = 're_second'
    AND queued.template_data->'testMode' = 'true'::jsonb AND queued.template_data->>'confirmedAt' IS NOT NULL;
  ASSERT public.shop_refund_notification_ready(queued.id,queued.template_data);
  PERFORM public.observe_shop_stripe_refund(reservation,'ch_doc','re_second','confirmed');
  state := public.read_shop_stripe_refund(dossier,actor,reservation);
  FOREACH step IN ARRAY ARRAY['pending','needs_action'] LOOP
    state := public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_second',step,(state->>'observation_version')::bigint);
    BEGIN
      PERFORM public.transition_sav_status(dossier,'closed',(SELECT version::int FROM public.sav WHERE id=dossier),actor);
      RAISE EXCEPTION 'Clôture après retour %', step;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'SHOP_REFUND_CLOSURE_BLOCKED' THEN RAISE; END IF;
    END;
  END LOOP;
  PERFORM public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_second','failed',(state->>'observation_version')::bigint);
  ASSERT NOT public.shop_refund_notification_ready(queued.id,queued.template_data);
  ASSERT (SELECT status='cancelled' FROM public.email_outbox WHERE id=queued.id);
  ASSERT (public.get_shop_compensation(dossier)->>'refund_blocks_closure')::boolean;
  BEGIN
    PERFORM public.transition_sav_status(dossier,'closed',(SELECT version::int FROM public.sav WHERE id=dossier),actor);
    RAISE EXCEPTION 'Clôture après retour bancaire';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'SHOP_REFUND_CLOSURE_BLOCKED' THEN RAISE; END IF;
  END;
  reservation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor,reservation)->>'id')::uuid;
  PERFORM public.start_shop_stripe_refund(reservation,'ch_doc');
  PERFORM public.observe_shop_stripe_refund(reservation,'ch_doc','re_third','pending');
  state := public.read_shop_stripe_refund(dossier,actor,reservation);
  PERFORM public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_third','confirmed',(state->>'observation_version')::bigint);
  PERFORM public.observe_shop_stripe_refund(reservation,'ch_doc','re_third','confirmed');
  PERFORM public.transition_sav_status(dossier,'closed',(SELECT version::int FROM public.sav WHERE id=dossier),actor);
  ASSERT (SELECT count(*) FROM public.email_outbox WHERE sav_id=dossier)=2;
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE sav_id=dossier AND status='pending';
  ASSERT public.shop_refund_notification_ready(queued.id,queued.template_data);
  ASSERT queued.template_data->>'refundReference' = 're_third';
  -- Le rapprochement peut suspendre puis rétablir une remise déjà en file avant la clôture.
  state := public.read_shop_stripe_refund(dossier,actor,reservation);
  state := public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_third','needs_action',(state->>'observation_version')::bigint);
  ASSERT NOT public.shop_refund_notification_ready(queued.id,queued.template_data);
  PERFORM public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_third','confirmed',(state->>'observation_version')::bigint);
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE refund_reservation_id=reservation;
  ASSERT public.shop_refund_notification_ready(queued.id,queued.template_data);
  ASSERT (SELECT count(*) FROM public.email_outbox WHERE sav_id=dossier)=2;
  state := public.read_shop_stripe_refund(dossier,actor,reservation);
  state := public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_third','pending',(state->>'observation_version')::bigint);
  PERFORM public.mark_outbox_failed(queued.id,'mark_sent_failed_unverified',NULL,true);
  PERFORM public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_doc','re_third','confirmed',(state->>'observation_version')::bigint);
  ASSERT (SELECT status='failed' AND attempts >= 5 AND last_error='mark_sent_failed_unverified' FROM public.email_outbox WHERE id=queued.id);
  ASSERT NOT public.shop_refund_notification_ready(queued.id,queued.template_data);
  PERFORM public.admin_anonymize_member(member_key,actor);
  ASSERT NOT public.shop_refund_notification_ready(queued.id,queued.template_data);
  ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id=dossier
    AND (template_data ?| ARRAY['refundReference','beneficiaryEmail'] OR recipient_email = original_email));
END;
$$;
-- SMTP a déjà accepté la notification quand le rapprochement suspend la remise.
DO $$
DECLARE
  dossier bigint := pg_temp.shop_fixture();
  actor bigint;
  reservation uuid;
  queued public.email_outbox;
  state jsonb;
BEGIN
  SELECT assigned_to INTO actor FROM public.sav WHERE id=dossier;
  reservation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id')::uuid;
  PERFORM public.start_shop_stripe_refund(reservation,'ch_race');
  PERFORM public.observe_shop_stripe_refund(reservation,'ch_race','re_race','confirmed');
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE sav_id=dossier;
  ASSERT public.shop_refund_notification_ready(queued.id,queued.template_data);
  state := public.read_shop_stripe_refund(dossier,actor,reservation);
  state := public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_race','re_race','pending',(state->>'observation_version')::bigint);
  ASSERT (SELECT updated FROM public.mark_outbox_sent(queued.id,'message-fixture'));
  ASSERT NOT (SELECT updated FROM public.mark_outbox_sent(queued.id,'autre-accuse'));
  PERFORM public.reconcile_shop_stripe_refund(dossier,actor,reservation,'ch_race','re_race','confirmed',(state->>'observation_version')::bigint);
  ASSERT (SELECT status='sent' AND smtp_message_id='message-fixture' FROM public.email_outbox WHERE id=queued.id);
  ASSERT NOT public.shop_refund_notification_ready(queued.id,queued.template_data);
END;
$$;
-- Confirmation antérieure au relais Stripe, même avec une référence plausible.
DO $$
DECLARE
  dossier bigint := pg_temp.shop_fixture();
  actor bigint;
  reservation uuid;
BEGIN
  UPDATE public.sav SET status='in_progress' WHERE id=dossier RETURNING assigned_to INTO actor;
  reservation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id')::uuid;
  UPDATE shop_compensation_private.reservations SET confirmed_at=now(), external_reference='re_oldmanual' WHERE id=reservation;
  BEGIN
    PERFORM public.transition_sav_status(dossier,'validated',(SELECT version::int FROM public.sav WHERE id=dossier),actor);
    RAISE EXCEPTION 'Validation historique sans preuve';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'SHOP_REFUND_REQUIRED' THEN RAISE; END IF;
  END;
  UPDATE public.sav SET status='validated' WHERE id=dossier;
  ASSERT shop_compensation_private.enqueue_refund(reservation) IS NULL;
  ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id=dossier);
END;
$$;
ROLLBACK;
