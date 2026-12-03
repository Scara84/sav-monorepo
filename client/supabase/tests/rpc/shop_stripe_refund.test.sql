BEGIN;
\ir _shop_compensation_fixture.sql

CREATE FUNCTION pg_temp.expect_stripe_error(command text, expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE command;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = expected THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Refus attendu : %', expected;
END;
$$;

DO $$
DECLARE
  dossier bigint := pg_temp.shop_fixture();
  another bigint := pg_temp.shop_fixture();
  actor bigint;
  operation uuid;
  another_op uuid;
  previous_id uuid;
  observed jsonb;
  started jsonb;
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.reserve_shop_compensation(bigint,text,bigint,bigint,uuid)','public.start_shop_stripe_refund(uuid,text)',
    'public.refuse_unattempted_shop_stripe_refund(uuid)','public.refuse_attempted_shop_stripe_refund(uuid,text)','public.observe_shop_stripe_refund(uuid,text,text,text)'] LOOP
    ASSERT has_function_privilege('service_role', f, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE');
  END LOOP;
  SELECT assigned_to INTO actor FROM public.sav WHERE id = dossier;
  SET LOCAL ROLE service_role;
  operation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id')::uuid;
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',operation,'ch_A','re_A','confirmed'),
    'SHOP_STRIPE_NOT_ATTEMPTED');
  PERFORM pg_temp.expect_stripe_error(format('SELECT confirm_shop_compensation(%L,%L)',operation,'re_A'),
    'SHOP_STRIPE_OBSERVATION_REQUIRED');
  observed := public.refuse_unattempted_shop_stripe_refund(operation);
  ASSERT observed->>'status' = 'refused' AND observed->>'external_reference' IS NULL;
  ASSERT public.refuse_unattempted_shop_stripe_refund(operation) = observed;
  PERFORM pg_temp.expect_stripe_error(format('SELECT start_shop_stripe_refund(%L,%L)',operation,'ch_A'),'SHOP_STRIPE_TERMINAL');

  ASSERT public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id' = operation::text;
  PERFORM pg_temp.expect_stripe_error(format('SELECT reserve_shop_compensation(%s,%L,19,%s,%L)',dossier,'stripe_refund',actor,gen_random_uuid()),
    'SHOP_COMPENSATION_CONFLICT');
  previous_id := operation;
  operation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor,previous_id)->>'id')::uuid;
  ASSERT operation <> previous_id;
  ASSERT public.reserve_shop_compensation(dossier,'stripe_refund',19,actor,previous_id)->>'id' = operation::text;
  PERFORM pg_temp.expect_stripe_error(format('SELECT refuse_attempted_shop_stripe_refund(%L,%L)',operation,'ch_A'),
    'SHOP_STRIPE_NOT_ATTEMPTED');
  PERFORM public.start_shop_stripe_refund(operation,'ch_A');
  PERFORM pg_temp.expect_stripe_error(format('SELECT refuse_attempted_shop_stripe_refund(%L,%L)',operation,'ch_B'),
    'SHOP_STRIPE_CHARGE_CONFLICT');
  observed := public.refuse_attempted_shop_stripe_refund(operation,'ch_A');
  ASSERT observed->>'status' = 'refused' AND observed->>'external_reference' IS NULL
    AND observed->>'refused_at' IS NOT NULL AND observed->>'stripe_attempted_at' IS NOT NULL;
  ASSERT NOT observed ?| ARRAY['beneficiary_email','invoice_ref','stripe_charge_id'];
  ASSERT public.refuse_attempted_shop_stripe_refund(operation,'ch_A') = observed;
  ASSERT public.get_shop_compensation(dossier)->>'status' = 'refused';
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',operation,'ch_A','re_A','confirmed'),
    'SHOP_STRIPE_TERMINAL');
  ASSERT public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id' = operation::text;
  ASSERT public.reserve_shop_compensation(dossier,'stripe_refund',19,actor,previous_id)->>'id' = operation::text;
  operation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor,operation)->>'id')::uuid;
  ASSERT operation <> (observed->>'id')::uuid;
  started := public.start_shop_stripe_refund(operation,'ch_A');
  ASSERT started->>'dispatch_started' = 'true' AND started->>'stripe_charge_id' = 'ch_A'
    AND started->>'stripe_attempted_at' IS NOT NULL AND started->>'status' = 'reserved';
  ASSERT public.start_shop_stripe_refund(operation,'ch_A') = started || '{"dispatch_started":false}'::jsonb;
  ASSERT public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'stripe_charge_id' = 'ch_A';
  PERFORM pg_temp.expect_stripe_error(format('SELECT start_shop_stripe_refund(%L,%L)',operation,'ch_B'),'SHOP_STRIPE_CHARGE_CONFLICT');
  PERFORM pg_temp.expect_stripe_error(format('SELECT refuse_unattempted_shop_stripe_refund(%L)',operation),'SHOP_STRIPE_ALREADY_ATTEMPTED');
  PERFORM pg_temp.expect_stripe_error(format('SELECT refuse_shop_compensation(%L)',operation),'SHOP_STRIPE_ALREADY_ATTEMPTED');
  PERFORM pg_temp.expect_stripe_error(format('SELECT confirm_shop_compensation(%L,%L)',operation,'re_A'),'SHOP_STRIPE_OBSERVATION_REQUIRED');
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',operation,'ch_B','re_A','pending'),
    'SHOP_STRIPE_CHARGE_CONFLICT');
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',operation,'ch_A','re_A','unexpected'),
    'SHOP_STRIPE_INVALID_OBSERVATION');
  observed := public.observe_shop_stripe_refund(operation,'ch_A','re_A','pending');
  PERFORM pg_temp.expect_stripe_error(format('SELECT refuse_attempted_shop_stripe_refund(%L,%L)',operation,'ch_A'),
    'SHOP_STRIPE_REFUND_ALREADY_OBSERVED');
  ASSERT observed->>'status' = 'pending' AND observed->>'external_reference' = 're_A';
  ASSERT public.observe_shop_stripe_refund(operation,'ch_A','re_A','pending') = observed;
  ASSERT public.get_shop_compensation(dossier)->>'stripe_charge_id' IS NULL
    AND NOT public.get_shop_compensation(dossier) ?| ARRAY['beneficiary_email','invoice_ref'];
  PERFORM pg_temp.expect_stripe_error(format('SELECT reserve_shop_compensation(%s,%L,19,%s)',dossier,'shop_code',actor),
    'SHOP_COMPENSATION_CONFLICT');
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',operation,'ch_A','re_B','confirmed'),
    'SHOP_COMPENSATION_REFERENCE_CONFLICT');
  RESET ROLE;
  PERFORM pg_temp.expect_stripe_error(format('UPDATE sav SET status=%L WHERE id=%s','closed',dossier),'SHOP_COMPENSATION_PENDING');

  observed := public.observe_shop_stripe_refund(operation,'ch_A','re_A','needs_action');
  ASSERT observed->>'status' = 'needs_action' AND public.get_shop_compensation(dossier)->>'status' = 'needs_action';
  PERFORM pg_temp.expect_stripe_error(format('UPDATE sav SET status=%L WHERE id=%s','cancelled',dossier),'SHOP_COMPENSATION_PENDING');
  ASSERT public.observe_shop_stripe_refund(operation,'ch_A','re_A','pending')->>'status' = 'pending';
  PERFORM public.observe_shop_stripe_refund(operation,'ch_A','re_A','needs_action');

  -- Une autre réservation ne peut s’approprier la même référence prestataire.
  SELECT assigned_to INTO actor FROM public.sav WHERE id = another;
  another_op := (public.reserve_shop_compensation(another,'stripe_refund',19,actor)->>'id')::uuid;
  PERFORM public.start_shop_stripe_refund(another_op,'ch_B');
  BEGIN
    PERFORM public.observe_shop_stripe_refund(another_op,'ch_B','re_A','pending');
    RAISE EXCEPTION 'Référence dupliquée acceptée';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  PERFORM public.observe_shop_stripe_refund(another_op,'ch_B','re_B','pending');
  observed := public.observe_shop_stripe_refund(another_op,'ch_B','re_B','failed');
  ASSERT observed->>'status' = 'failed' AND observed->>'external_reference' = 're_B' AND observed->>'refused_at' IS NOT NULL;
  ASSERT public.observe_shop_stripe_refund(another_op,'ch_B','re_B','failed') = observed;
  ASSERT public.get_shop_compensation(another)->>'status' = 'failed';
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',another_op,'ch_B','re_B','confirmed'),
    'SHOP_STRIPE_TERMINAL');
  ASSERT public.reserve_shop_compensation(another,'stripe_refund',19,actor)->>'id' = another_op::text;
  ASSERT public.reserve_shop_compensation(another,'stripe_refund',19,actor)->>'status' = 'failed';
  another_op := (public.reserve_shop_compensation(another,'shop_code',19,actor,another_op)->>'id')::uuid;
  PERFORM pg_temp.expect_stripe_error(format('SELECT start_shop_stripe_refund(%L,%L)',another_op,'ch_B'),'SHOP_STRIPE_MODE_CONFLICT');
  observed := public.observe_shop_stripe_refund(operation,'ch_A','re_A','confirmed');
  PERFORM pg_temp.expect_stripe_error(format('SELECT refuse_attempted_shop_stripe_refund(%L,%L)',operation,'ch_A'),
    'SHOP_STRIPE_REFUND_ALREADY_OBSERVED');
  ASSERT observed->>'status' = 'confirmed' AND observed->>'confirmed_at' IS NOT NULL;
  ASSERT public.observe_shop_stripe_refund(operation,'ch_A','re_A','confirmed') = observed;
  PERFORM pg_temp.expect_stripe_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',operation,'ch_A','re_A','pending'),
    'SHOP_STRIPE_TERMINAL');
END;
$$;
ROLLBACK;
