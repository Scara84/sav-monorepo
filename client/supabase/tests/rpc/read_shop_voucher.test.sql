BEGIN;
\ir _shop_compensation_fixture.sql

DO $$
DECLARE
  dossier bigint := pg_temp.shop_fixture();
  actor_id bigint;
  member_key bigint;
  beneficiary text;
  reservation uuid;
  document jsonb;
  snapshot jsonb;
  mismatch jsonb;
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.read_shop_voucher(bigint)', 'EXECUTE');
  ASSERT NOT has_function_privilege('authenticated', 'public.read_shop_voucher(bigint)', 'EXECUTE');
  ASSERT has_function_privilege('service_role', 'public.read_shop_voucher(bigint)', 'EXECUTE');

  UPDATE public.sav SET status = 'in_progress' WHERE id = dossier
    RETURNING assigned_to, member_id INTO actor_id, member_key;
  SELECT email INTO beneficiary FROM public.members WHERE id = member_key;
  ASSERT public.read_shop_voucher(dossier) IS NULL;
  reservation := (public.reserve_shop_compensation(dossier,'shop_code',19,actor_id)->>'id')::uuid;
  ASSERT public.read_shop_voucher(dossier) IS NULL;
  PERFORM public.confirm_shop_compensation(reservation, 'SAV-1234567890ABCDEF12345678');
  UPDATE public.members SET email = 'apres@example.test' WHERE id = member_key;
  document := public.read_shop_voucher(dossier);
  ASSERT document = jsonb_build_object('savReference', (SELECT reference FROM public.sav WHERE id = dossier),
    'beneficiaryEmail', beneficiary, 'totalAmountCents', 19, 'code', 'SAV-1234567890ABCDEF12345678');
  ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id = dossier);

  PERFORM public.transition_sav_status(dossier, 'validated', (SELECT version::int FROM public.sav WHERE id = dossier), actor_id);
  ASSERT public.read_shop_voucher(dossier) = document;
  ASSERT (SELECT count(*) FROM public.email_outbox WHERE sav_id = dossier AND status = 'pending') = 1;
  SELECT template_data INTO STRICT snapshot FROM public.email_outbox WHERE sav_id = dossier AND kind = 'sav_shop_voucher';
  FOREACH mismatch IN ARRAY ARRAY[
    jsonb_build_object('savId', dossier + 1), jsonb_build_object('savId', dossier::text),
    jsonb_build_object('memberId', member_key + 1), jsonb_build_object('beneficiaryEmail', upper(beneficiary))
  ] LOOP
    UPDATE public.email_outbox SET template_data = snapshot || mismatch WHERE sav_id = dossier AND kind = 'sav_shop_voucher';
    ASSERT public.read_shop_voucher(dossier) IS NULL;
  END LOOP;
  UPDATE public.email_outbox SET template_data = snapshot, recipient_operator_id = actor_id
    WHERE sav_id = dossier AND kind = 'sav_shop_voucher';
  ASSERT public.read_shop_voucher(dossier) IS NULL;
  UPDATE public.email_outbox SET recipient_operator_id = NULL WHERE sav_id = dossier AND kind = 'sav_shop_voucher';

  UPDATE public.sav SET reference = 'SAV-2099-99999' WHERE id = dossier;
  ASSERT public.read_shop_voucher(dossier) = document;
  PERFORM set_config('app.rgpd_anonymize_salt', 'local-fixture', true);
  PERFORM public.admin_anonymize_member(member_key, actor_id);
  ASSERT public.read_shop_voucher(dossier) IS NULL;

  dossier := pg_temp.shop_fixture();
  UPDATE public.sav SET status = 'in_progress' WHERE id = dossier RETURNING assigned_to INTO actor_id;
  PERFORM public.confirm_manual_shop_refund(dossier, actor_id, 19, 're_voucher_test', true);
  ASSERT public.read_shop_voucher(dossier) IS NULL;
END;
$$;
ROLLBACK;
