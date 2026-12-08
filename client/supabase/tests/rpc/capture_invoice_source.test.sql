-- Exécuter avec psql -v ON_ERROR_STOP=1 sur une base de test migrée.
BEGIN;
DO $$
DECLARE
  test_email text;
  shop jsonb;
  grouped jsonb;
  group_key bigint;
  shop_sav bigint;
  grouped_sav bigint;
  shop_first boolean;
  operator_id bigint;
  line_key bigint;
  rev bigint;
BEGIN
  INSERT INTO groups(code, name) VALUES ('TEST-SOURCE', 'Test circuits') RETURNING id INTO group_key;
  INSERT INTO members(email, last_name, pennylane_customer_id)
    VALUES ('collision-source@example.test', 'Collision', 'collision-test-id');

  INSERT INTO products(code, name_fr, vat_rate_bp, default_unit)
    VALUES ('47', 'Collision avec identifiant de ligne', 550, 'piece') ON CONFLICT(code) DO NOTHING;
  FOREACH shop_first IN ARRAY ARRAY[true, false] LOOP
    test_email := 'source-' || shop_first::text || '@example.test';
    shop := jsonb_build_object(
      'customer', jsonb_build_object('email', test_email, 'pennylaneCustomerId', 'collision-test-id', 'externalCustomerId', 'collision-test-id'),
      'invoice', jsonb_build_object('ref', '#IN000735'),
      'items', '[{"productName":"Papaye","productCode":"","qtyRequested":0.25,"unit":"kg","qtyInvoiced":2,"unitInvoiced":"piece","invoiceLineId":"47","unitPriceTtcCents":3890}]'::jsonb);
    grouped := jsonb_set(shop, '{customer}', jsonb_build_object('email', test_email, 'pennylaneCustomerId', 'pl-' || test_email))
      || '{"invoice":{"ref":"F-2026-735"},"items":[{"productName":"Poires","productCode":"POI","qtyRequested":1,"unit":"piece","qtyInvoiced":3,"unitInvoiced":"piece","invoiceLineId":"pl-19"}]}'::jsonb;

    IF shop_first THEN
      SELECT sav_id INTO shop_sav FROM capture_sav_from_webhook(shop);
    END IF;
    INSERT INTO members(email, last_name, group_id) VALUES (test_email, 'Ancien', group_key);
    SELECT sav_id INTO grouped_sav FROM capture_sav_from_webhook(grouped);
    IF NOT shop_first THEN
      SELECT sav_id INTO shop_sav FROM capture_sav_from_webhook(shop);
    END IF;

    ASSERT (SELECT count(*) = 2 FROM members WHERE email = test_email);
    ASSERT EXISTS (SELECT FROM sav s JOIN members m ON m.id = s.member_id
      WHERE s.id = shop_sav AND s.invoice_source = 'prestashop' AND s.invoice_ref = '#IN000735'
      AND m.identity_source = 'prestashop' AND m.group_id IS NULL AND s.group_id IS NULL
      AND m.pennylane_customer_id IS NULL AND m.external_customer_id IS NULL);
    ASSERT EXISTS (SELECT FROM sav s JOIN members m ON m.id = s.member_id
      WHERE s.id = grouped_sav AND s.invoice_source = 'pennylane' AND s.group_id = group_key
      AND m.group_id = group_key AND m.pennylane_customer_id = 'pl-' || test_email);
    ASSERT EXISTS (SELECT FROM sav_lines WHERE sav_id = shop_sav AND invoice_line_id = '47'
      AND product_id IS NULL AND product_name_snapshot = 'Papaye' AND product_code_snapshot = ''
      AND unit_price_ttc_cents = 3890 AND qty_invoiced = 2 AND unit_invoiced = 'piece' AND qty_requested = 0.25 AND unit_requested = 'kg');
    ASSERT (SELECT count(*) = 2 FROM search_sav_list(p_q => test_email));
    ASSERT EXISTS (SELECT FROM search_sav_list(p_q => test_email) r JOIN sav_lines l ON l.sav_id = r.id
      WHERE r.id = shop_sav AND r.invoice_source = 'prestashop' AND r.invoice_ref = '#IN000735'
      AND l.invoice_line_id = '47' AND l.product_name_snapshot = 'Papaye');
    ASSERT EXISTS (SELECT FROM search_sav_list(p_q => test_email) r JOIN sav_lines l ON l.sav_id = r.id
      WHERE r.id = grouped_sav AND r.invoice_source = 'pennylane' AND r.invoice_ref = 'F-2026-735'
      AND l.invoice_line_id = 'pl-19' AND l.product_name_snapshot = 'Poires'
      AND l.qty_requested = 1 AND l.qty_invoiced = 3);
    shop := jsonb_set(shop, '{customer}', jsonb_build_object('email', test_email,
      'firstName', 'Camille', 'lastName', 'Recette'));
    PERFORM capture_sav_from_webhook(shop);
    PERFORM capture_sav_from_webhook(jsonb_set(shop, '{customer,lastName}', '"Autre"'));
    ASSERT EXISTS (SELECT FROM search_sav_list(p_q => test_email)
      WHERE id = shop_sav AND member_first_name = 'Camille' AND member_last_name = 'Recette');
    ASSERT EXISTS (SELECT FROM members WHERE email = test_email AND identity_source = 'pennylane'
      AND last_name = 'Ancien');
  END LOOP;
  BEGIN
    PERFORM capture_sav_from_webhook(jsonb_set(shop, '{invoice,ref}', '" #fa000735 "'));
    RAISE EXCEPTION 'Une référence boutique mal formée a été acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  INSERT INTO operators(azure_oid, email, display_name, role)
    VALUES (gen_random_uuid(), 'vat-recipe@example.test', 'TVA boutique', 'sav-operator')
    RETURNING id INTO operator_id;
  SELECT version INTO rev FROM sav WHERE id = shop_sav;
  PERFORM transition_sav_status(shop_sav, 'in_progress', rev::int, operator_id);
  SELECT version INTO rev FROM sav WHERE id = shop_sav;
  SELECT id INTO STRICT line_key FROM sav_lines WHERE sav_id = shop_sav;
  PERFORM update_sav_line(shop_sav, line_key,
    '{"vatRateBpSnapshot":550,"qtyArbitrated":1,"unitArbitrated":"piece"}', rev, operator_id);
  ASSERT EXISTS (SELECT FROM sav_lines WHERE id = line_key AND validation_status = 'ok'
    AND vat_rate_bp_snapshot = 550 AND credit_amount_cents IS NOT NULL);
  SELECT version INTO rev FROM sav WHERE id = shop_sav;
  BEGIN
    PERFORM update_sav_line(shop_sav, line_key, '{"vatRateBpSnapshot":2000}', rev, operator_id);
    RAISE EXCEPTION 'Une TVA déjà renseignée a été modifiée';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'SNAPSHOT_IMMUTABLE%' THEN RAISE; END IF;
  END;
  ASSERT EXISTS (SELECT FROM members WHERE email = 'collision-source@example.test'
    AND pennylane_customer_id = 'collision-test-id');
END $$;
ROLLBACK;
