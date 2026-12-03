BEGIN;
\ir _shop_compensation_fixture.sql

CREATE FUNCTION pg_temp.expect_reconciliation_error(command text, expected text) RETURNS void LANGUAGE plpgsql AS $$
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
  other_actor bigint;
  admin_actor bigint;
  operation uuid;
  state jsonb;
  version bigint;
  f text;
  refresh_command text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.read_shop_stripe_refund(bigint,bigint,uuid)',
    'public.reconcile_shop_stripe_refund(bigint,bigint,uuid,text,text,text,bigint)'] LOOP
    ASSERT has_function_privilege('service_role',f,'EXECUTE');
    ASSERT NOT has_function_privilege('anon',f,'EXECUTE') AND NOT has_function_privilege('authenticated',f,'EXECUTE');
  END LOOP;
  SELECT assigned_to INTO actor FROM public.sav WHERE id = dossier;
  SELECT assigned_to INTO other_actor FROM public.sav WHERE id = another;
  INSERT INTO public.operators(azure_oid,email,display_name,role)
    VALUES(gen_random_uuid(),'fixture-recon@example.test','Admin','admin') RETURNING id INTO admin_actor;
  SET LOCAL ROLE service_role;
  operation := (public.reserve_shop_compensation(dossier,'stripe_refund',19,actor)->>'id')::uuid;
  PERFORM public.start_shop_stripe_refund(operation,'ch_recon');
  PERFORM pg_temp.expect_reconciliation_error(format('SELECT read_shop_stripe_refund(%s,%s,%L)',dossier,actor,operation),
    'SHOP_STRIPE_NOT_TRACKABLE');
  PERFORM public.observe_shop_stripe_refund(operation,'ch_recon','re_recon','pending');
  state := public.read_shop_stripe_refund(dossier,actor,operation);
  ASSERT state->>'stripe_charge_id' = 'ch_recon' AND state->>'amount_cents' = '19'
    AND NOT state ?| ARRAY['beneficiary_email','invoice_ref'];
  PERFORM pg_temp.expect_reconciliation_error(format('SELECT read_shop_stripe_refund(%s,%s,%L)',dossier,other_actor,operation),
    'SHOP_COMPENSATION_FORBIDDEN');
  PERFORM pg_temp.expect_reconciliation_error(format('SELECT read_shop_stripe_refund(%s,%s,%L)',another,admin_actor,operation),
    'SHOP_STRIPE_NOT_TRACKABLE');

  version := (state->>'observation_version')::bigint;
  refresh_command := format('SELECT reconcile_shop_stripe_refund(%s,%s,%L,',dossier,admin_actor,operation);
  PERFORM pg_temp.expect_reconciliation_error(refresh_command || format('%L,%L,%L,%s)','ch_wrong','re_recon','confirmed',version),
    'SHOP_STRIPE_CHARGE_CONFLICT');
  PERFORM pg_temp.expect_reconciliation_error(refresh_command || format('%L,%L,%L,%s)','ch_recon','re_wrong','confirmed',version),
    'SHOP_COMPENSATION_REFERENCE_CONFLICT');
  -- Le résultat de création arrive pendant le GET fournisseur : son commit change la version.
  PERFORM public.observe_shop_stripe_refund(operation,'ch_recon','re_recon','confirmed');
  PERFORM pg_temp.expect_reconciliation_error(refresh_command || format('%L,%L,%L,%s)','ch_recon','re_recon','pending',version),
    'SHOP_STRIPE_STALE_OBSERVATION');
  state := public.read_shop_stripe_refund(dossier,actor,operation);
  version := (state->>'observation_version')::bigint;

  RESET ROLE;
  UPDATE public.operators SET is_active = false WHERE id = actor;
  PERFORM pg_temp.expect_reconciliation_error(format('SELECT reconcile_shop_stripe_refund(%s,%s,%L,%L,%L,%L,%s)',
    dossier,actor,operation,'ch_recon','re_recon','needs_action',version),'SHOP_COMPENSATION_FORBIDDEN');
  SET LOCAL ROLE service_role;
  state := public.reconcile_shop_stripe_refund(dossier,admin_actor,operation,'ch_recon','re_recon','needs_action',version);
  ASSERT state->>'status' = 'needs_action' AND NOT state ?| ARRAY['beneficiary_email','invoice_ref','stripe_charge_id'];
  ASSERT (state->>'observation_version')::bigint = version + 1;
  PERFORM pg_temp.expect_reconciliation_error(format('SELECT observe_shop_stripe_refund(%L,%L,%L,%L)',
    operation,'ch_recon','re_recon','confirmed'),'SHOP_STRIPE_STALE_OBSERVATION');
  PERFORM pg_temp.expect_reconciliation_error(format('SELECT reserve_shop_compensation(%s,%L,19,%s)',dossier,'shop_code',admin_actor),
    'SHOP_COMPENSATION_CONFLICT');

  version := (state->>'observation_version')::bigint;
  state := public.reconcile_shop_stripe_refund(dossier,admin_actor,operation,'ch_recon','re_recon','needs_action',version);
  ASSERT (state->>'observation_version')::bigint = version + 1;
  state := public.reconcile_shop_stripe_refund(dossier,admin_actor,operation,'ch_recon','re_recon','confirmed',version+1);
  ASSERT state->>'status' = 'confirmed';
  state := public.reconcile_shop_stripe_refund(dossier,admin_actor,operation,'ch_recon','re_recon','failed',version+2);
  ASSERT state->>'status' = 'failed' AND state->>'external_reference' = 're_recon';
  PERFORM public.reserve_shop_compensation(dossier,'shop_code',19,admin_actor,operation);
  PERFORM pg_temp.expect_reconciliation_error(refresh_command || format('%L,%L,%L,%s)','ch_recon','re_recon','confirmed',version+3),
    'SHOP_STRIPE_TERMINAL');
  ASSERT public.read_shop_stripe_refund(dossier,admin_actor,operation)->>'status' = 'failed';
  ASSERT public.get_shop_compensation(dossier)->>'mode' = 'shop_code';
END;
$$;
ROLLBACK;
