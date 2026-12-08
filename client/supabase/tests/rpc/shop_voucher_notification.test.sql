BEGIN;
\ir _shop_compensation_fixture.sql

DO $$
DECLARE
  dossier bigint := pg_temp.shop_fixture();
  old_dossier bigint := pg_temp.shop_fixture();
  actor_id bigint;
  member_key bigint;
  original_email text;
  reservation uuid;
  voucher text := 'SAV-1234567890ABCDEF12345678';
  notification bigint;
  queued public.email_outbox;
  step text;
BEGIN
  UPDATE public.sav SET status = 'in_progress' WHERE id = dossier
    RETURNING assigned_to, member_id INTO actor_id, member_key;
  SELECT email INTO original_email FROM public.members WHERE id = member_key;
  reservation := (public.reserve_shop_compensation(dossier,'shop_code',19,actor_id)->>'id')::uuid;
  FOREACH step IN ARRAY ARRAY['reserved','refused'] LOOP
    BEGIN
      PERFORM public.transition_sav_status(dossier,'validated',
        (SELECT version::int FROM public.sav WHERE id = dossier),actor_id);
      RAISE EXCEPTION 'Une réservation % ne permet pas de valider', step;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'SHOP_CODE_REQUIRED' THEN RAISE; END IF;
    END;
    IF step = 'reserved' THEN PERFORM public.refuse_shop_compensation(reservation); END IF;
  END LOOP;
  reservation := (public.reserve_shop_compensation(dossier,'shop_code',19,actor_id,reservation)->>'id')::uuid;
  UPDATE public.members SET email = 'nouvelle-adresse@example.test' WHERE id = member_key;
  PERFORM public.confirm_shop_compensation(reservation, voucher);
  ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id = dossier);
  SELECT email_outbox_id INTO notification FROM public.transition_sav_status(dossier,'validated',
    (SELECT version::int FROM public.sav WHERE id = dossier),actor_id);
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE id = notification;
  ASSERT queued.kind = 'sav_shop_voucher' AND queued.recipient_email = original_email
    AND queued.recipient_member_id = member_key AND queued.recipient_operator_id IS NULL;
  ASSERT queued.template_data->>'beneficiaryEmail' = original_email
    AND queued.template_data->>'code' = voucher AND queued.template_data->>'totalAmountCents' = '19';
  UPDATE public.email_outbox SET status = 'sent' WHERE id = notification;
  PERFORM public.confirm_shop_compensation(reservation, voucher);
  PERFORM public.transition_sav_status(dossier,'closed',(SELECT version::int FROM public.sav WHERE id = dossier),actor_id);
  ASSERT (SELECT count(*) FROM public.email_outbox WHERE sav_id = dossier) = 1;

  SELECT assigned_to INTO actor_id FROM public.sav WHERE id = old_dossier;
  reservation := (public.reserve_shop_compensation(old_dossier,'shop_code',19,actor_id)->>'id')::uuid;
  PERFORM public.confirm_shop_compensation(reservation,'SAV-000000000000000000000001');
  PERFORM public.confirm_shop_compensation(reservation,'SAV-000000000000000000000001');
  ASSERT (SELECT count(*) FROM public.email_outbox WHERE sav_id = old_dossier AND kind = 'sav_shop_voucher') = 1;
END;
$$;
SET LOCAL app.rgpd_anonymize_salt = 'fixture-local';
DO $$
DECLARE
  dossier bigint;
  actor_id bigint;
  member_key bigint;
  reservation uuid;
  voucher text;
  previous_status text;
BEGIN
  FOREACH previous_status IN ARRAY ARRAY['reserved','pending','sent','failed','cancelled'] LOOP
    dossier := pg_temp.shop_fixture();
    SELECT assigned_to, member_id INTO actor_id, member_key FROM public.sav WHERE id = dossier;
    voucher := 'SAV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''),1,24));
    reservation := (public.reserve_shop_compensation(dossier,'shop_code',19,actor_id)->>'id')::uuid;
    IF previous_status <> 'reserved' THEN
      PERFORM public.confirm_shop_compensation(reservation, voucher);
      UPDATE public.email_outbox SET status = previous_status WHERE sav_id = dossier;
    END IF;
    PERFORM public.admin_anonymize_member(member_key, actor_id);
    PERFORM public.confirm_shop_compensation(reservation, voucher);
    IF previous_status IN ('reserved','pending') THEN
      ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id = dossier);
    ELSE
      ASSERT (SELECT recipient_email LIKE 'anon+%@fruitstock.invalid'
               AND NOT template_data ?| ARRAY['beneficiaryEmail','code']
              FROM public.email_outbox WHERE sav_id = dossier);
    END IF;
  END LOOP;
END;
$$;
ROLLBACK;
