BEGIN;
\ir _shop_compensation_fixture.sql
CREATE FUNCTION pg_temp.expect_refusal(command text, expected text) RETURNS void LANGUAGE plpgsql AS $$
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
  operation jsonb;
  confirmed jsonb;
  refused jsonb;
  next_operation jsonb;
  role_name text;
  rpc text;
  other_dossier bigint := pg_temp.shop_fixture();
  historical_operator bigint;
  actor_key bigint;
  other_actor bigint;
  admin_key bigint;
BEGIN
  SELECT assigned_to INTO actor_key FROM public.sav WHERE id = dossier;
  SELECT assigned_to INTO other_actor FROM public.sav WHERE id = other_dossier;
  INSERT INTO public.operators(azure_oid,email,display_name,role) VALUES
    (gen_random_uuid(),'fixture-admin@example.test','Admin','admin') RETURNING id INTO admin_key;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    ASSERT NOT has_schema_privilege(role_name, 'shop_compensation_private', 'USAGE');
    FOREACH rpc IN ARRAY ARRAY['public.get_shop_compensation(bigint)',
      'public.reserve_shop_compensation(bigint,text,bigint,bigint)', 'public.confirm_shop_compensation(uuid,text)', 'public.refuse_shop_compensation(uuid)'] LOOP
      ASSERT has_function_privilege(role_name, rpc, 'EXECUTE') = (role_name = 'service_role');
    END LOOP;
  END LOOP;
  ASSERT public.get_shop_compensation(dossier) IS NULL;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,18,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_AMOUNT_MISMATCH');
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,NULL,19,%s)', dossier, actor_key),
    'INVALID_SHOP_COMPENSATION_REQUEST');
  UPDATE public.sav SET invoice_source = NULL WHERE id = dossier;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_SOURCE');
  UPDATE public.sav SET invoice_source = 'pennylane' WHERE id = dossier;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_SOURCE');
  UPDATE public.sav SET invoice_source = 'prestashop', status = 'received' WHERE id = dossier;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_INELIGIBLE');
  UPDATE public.sav SET status = 'in_progress' WHERE id = dossier;
  UPDATE public.sav_lines SET qty_arbitrated = NULL WHERE sav_id = dossier AND position = 1;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_LINES_INVALID');
  UPDATE public.sav_lines SET qty_arbitrated = 1 WHERE sav_id = dossier AND position = 1;
  ASSERT public.get_shop_compensation(dossier) IS NULL;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',other_actor),
    'SHOP_COMPENSATION_FORBIDDEN');
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,NULL)', dossier,'shop_code'),
    'SHOP_COMPENSATION_FORBIDDEN');
  UPDATE public.operators SET is_active = false WHERE id IN (actor_key, admin_key);
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_FORBIDDEN');
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',admin_key),
    'SHOP_COMPENSATION_FORBIDDEN');
  ASSERT public.get_shop_compensation(dossier) IS NULL;
  UPDATE public.operators SET is_active = true WHERE id IN (actor_key, admin_key);
  SET LOCAL ROLE service_role;
  operation := public.reserve_shop_compensation(dossier, 'shop_code', 19, actor_key);
  ASSERT operation->>'status' = 'reserved' AND operation->>'external_reference' IS NULL
    AND operation->>'id' IS NOT NULL AND operation->>'amount_cents' = '19';
  ASSERT public.reserve_shop_compensation(dossier, 'shop_code', 19, actor_key) = operation;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'stripe_refund',actor_key),
    'SHOP_COMPENSATION_CONFLICT');
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,20,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_CONFLICT');
  ASSERT operation->>'reserved_at' IS NOT NULL AND operation->>'confirmed_at' IS NULL;
  ASSERT (operation->>'reserved_by_operator_id')::bigint = actor_key;
  RESET ROLE;
  ASSERT operation->>'invoice_ref' = '#FA000735';
  ASSERT operation->>'beneficiary_email' = (SELECT email::text FROM public.members
    WHERE id = (SELECT member_id FROM public.sav WHERE id = dossier));
  UPDATE public.members SET email = 'changed-fixture@example.test' WHERE id = (SELECT member_id FROM public.sav WHERE id = dossier);
  PERFORM pg_temp.expect_refusal(format('UPDATE sav SET status=%L WHERE id=%s','closed',dossier),'SHOP_COMPENSATION_PENDING');
  PERFORM pg_temp.expect_refusal(format('UPDATE sav SET status=%L WHERE id=%s','cancelled',dossier),'SHOP_COMPENSATION_PENDING');
  UPDATE public.sav SET assigned_to = other_actor WHERE id = dossier;
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_FORBIDDEN');
  ASSERT public.reserve_shop_compensation(dossier, 'shop_code', 19, other_actor) = operation;
  confirmed := public.confirm_shop_compensation((operation->>'id')::uuid, E' \tTEST-CODE\n');
  ASSERT confirmed->>'confirmed_at' IS NOT NULL AND confirmed->>'reserved_at' = operation->>'reserved_at';
  ASSERT confirmed->>'external_reference' = 'TEST-CODE' AND confirmed->>'status' = 'confirmed';
  ASSERT public.confirm_shop_compensation((operation->>'id')::uuid, 'TEST-CODE') = confirmed;
  PERFORM pg_temp.expect_refusal(format('SELECT confirm_shop_compensation(%L,%L)', operation->>'id','DIFFERENT'),
    'SHOP_COMPENSATION_REFERENCE_CONFLICT');
  ASSERT public.get_shop_compensation(dossier) = confirmed;
  ASSERT public.reserve_shop_compensation(dossier, 'shop_code', 19, admin_key)
    - 'beneficiary_email' - 'invoice_ref' = confirmed;
  ASSERT NOT confirmed ?| ARRAY['beneficiary_email','invoice_ref'];
  RESET ROLE;
  PERFORM pg_temp.expect_refusal(format('UPDATE sav SET invoice_source = %L WHERE id = %s', 'pennylane', dossier),
    'SHOP_COMPENSATION_IDENTITY_LOCKED');
  PERFORM pg_temp.expect_refusal(format('UPDATE sav SET invoice_ref = %L WHERE id = %s', '#FA1234', dossier),
    'SHOP_COMPENSATION_IDENTITY_LOCKED');
  PERFORM pg_temp.expect_refusal(format('UPDATE sav SET member_id = (SELECT member_id FROM sav WHERE id = %s)
    WHERE id = %s', other_dossier, dossier), 'SHOP_COMPENSATION_IDENTITY_LOCKED');
  PERFORM pg_temp.expect_refusal(format('UPDATE sav_lines SET qty_arbitrated = 2 WHERE sav_id = %s', dossier),
    'SHOP_COMPENSATION_LINES_LOCKED');
  PERFORM pg_temp.expect_refusal(format('DELETE FROM sav_lines WHERE sav_id = %s', dossier),
    'SHOP_COMPENSATION_LINES_LOCKED');
  PERFORM pg_temp.expect_refusal(format('INSERT INTO sav_lines(sav_id, product_name_snapshot, product_code_snapshot,
    position, qty_requested, unit_requested) VALUES (%s,%L,%L,4,1,%L)', dossier,'D','D','piece'),
    'SHOP_COMPENSATION_LINES_LOCKED');
  PERFORM pg_temp.expect_refusal(format('SELECT refuse_shop_compensation(%L)',operation->>'id'),
    'SHOP_COMPENSATION_ALREADY_CONFIRMED');
  UPDATE public.sav SET notes_internal = 'Suivi', status = 'closed' WHERE id = dossier;
  UPDATE public.sav_lines SET request_reason = 'Précision' WHERE sav_id = dossier;
  ASSERT public.get_shop_compensation(dossier) = confirmed;

  operation := public.reserve_shop_compensation(other_dossier, 'shop_code', 19, admin_key);
  ASSERT (operation->>'reserved_by_operator_id')::bigint = admin_key;
  BEGIN
    PERFORM public.confirm_shop_compensation((operation->>'id')::uuid, E'TEST-CODE\r');
    RAISE EXCEPTION 'Duplicate normalized reference accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  ASSERT public.get_shop_compensation(other_dossier) = operation - 'beneficiary_email' - 'invoice_ref';
  SET LOCAL ROLE service_role;
  refused := public.refuse_shop_compensation((operation->>'id')::uuid);
  ASSERT refused->>'status' = 'refused' AND refused->>'refused_at' IS NOT NULL;
  ASSERT NOT refused ?| ARRAY['beneficiary_email','invoice_ref'];
  ASSERT public.get_shop_compensation(other_dossier) = refused;
  ASSERT public.refuse_shop_compensation((operation->>'id')::uuid) = refused;
  PERFORM pg_temp.expect_refusal(format('SELECT confirm_shop_compensation(%L,%L)',operation->>'id','LATE'),
    'SHOP_COMPENSATION_ALREADY_REFUSED');
  RESET ROLE;
  UPDATE public.sav_lines SET qty_arbitrated = 2 WHERE sav_id = other_dossier AND position = 1;
  UPDATE public.sav SET invoice_ref='#FA000736' WHERE id = other_dossier;
  next_operation := public.reserve_shop_compensation(other_dossier,'shop_code',22,admin_key);
  ASSERT next_operation->>'id' <> operation->>'id' AND next_operation->>'invoice_ref' = '#FA000736';
  ASSERT public.get_shop_compensation(other_dossier)->>'id' = next_operation->>'id';
  refused := public.refuse_shop_compensation((next_operation->>'id')::uuid);
  ASSERT public.get_shop_compensation(other_dossier) = refused;
  next_operation := public.reserve_shop_compensation(other_dossier,'stripe_refund',22,admin_key);
  ASSERT next_operation->>'mode' = 'stripe_refund' AND next_operation->>'id' <> refused->>'id';
  ASSERT (SELECT count(*) FROM shop_compensation_private.reservations WHERE sav_id = other_dossier) = 3;

  dossier := pg_temp.shop_fixture();
  SELECT assigned_to INTO actor_key FROM public.sav WHERE id = dossier;
  INSERT INTO operators (azure_oid,email,display_name,role)
    VALUES (gen_random_uuid(),'fixture-credit@example.test','Test','sav-operator') RETURNING id INTO historical_operator;
  INSERT INTO credit_notes(number,sav_id,member_id,total_ht_cents,discount_cents,vat_cents,total_ttc_cents,
    bon_type,issued_by_operator_id)
    SELECT 99887766,id,member_id,16,0,3,19,'AVOIR',historical_operator FROM public.sav WHERE id = dossier;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_INELIGIBLE');
  ASSERT public.get_shop_compensation(dossier) IS NULL;
  dossier := pg_temp.shop_fixture();
  SELECT assigned_to INTO actor_key FROM public.sav WHERE id = dossier;
  DELETE FROM public.sav_lines WHERE sav_id = dossier;
  PERFORM pg_temp.expect_refusal(format('SELECT reserve_shop_compensation(%s,%L,19,%s)', dossier,'shop_code',actor_key),
    'SHOP_COMPENSATION_LINES_INVALID');
END;
$$;
ROLLBACK;
