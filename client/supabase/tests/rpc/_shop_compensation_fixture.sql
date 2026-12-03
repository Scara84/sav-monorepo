CREATE FUNCTION pg_temp.shop_fixture() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  member_key bigint;
  actor_key bigint;
  sav_key bigint;
BEGIN
  INSERT INTO public.members(email, last_name, identity_source)
    VALUES (gen_random_uuid()::text || '@example.test', 'Fixture', 'prestashop') RETURNING id INTO member_key;
  INSERT INTO public.operators(azure_oid,email,display_name,role)
    VALUES (gen_random_uuid(),gen_random_uuid()::text || '@example.test','Assigné','sav-operator')
    RETURNING id INTO actor_key;
  INSERT INTO public.sav(member_id, invoice_source, status, assigned_to, invoice_ref)
    VALUES (member_key, 'prestashop', 'validated', actor_key, '#FA000735')
    RETURNING id INTO sav_key;
  -- 2 × (3 HT + 1 TVA arrondie à 20 %) + (10 HT + 1 TVA à 5,5 %) = 19.
  INSERT INTO public.sav_lines(sav_id, product_name_snapshot, product_code_snapshot, position,
    qty_requested, unit_requested, qty_invoiced, unit_invoiced, qty_arbitrated,
    unit_price_ttc_cents, vat_rate_bp_snapshot)
    VALUES (sav_key, 'A', 'A', 1, 1, 'piece', 1, 'piece', 1, 4, 2000),
           (sav_key, 'B', 'B', 2, 1, 'piece', 1, 'piece', 1, 4, 2000),
           (sav_key, 'C', 'C', 3, 1, 'piece', 1, 'piece', 1, 11, 550);
  RETURN sav_key;
END;
$$;
