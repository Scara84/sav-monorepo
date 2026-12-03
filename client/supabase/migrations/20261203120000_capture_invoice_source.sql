BEGIN;

ALTER TABLE public.members
  ADD COLUMN identity_source text NOT NULL DEFAULT 'pennylane'
    CHECK (identity_source IN ('pennylane', 'prestashop')),
  ADD CONSTRAINT members_shop_identity_check CHECK (
    identity_source <> 'prestashop' OR
    (group_id IS NULL AND NOT is_group_manager AND pennylane_customer_id IS NULL AND external_customer_id IS NULL)
  ),
  DROP CONSTRAINT members_email_key,
  ADD UNIQUE (email, identity_source);

ALTER TABLE public.sav ADD COLUMN invoice_source text
  CHECK (invoice_source IN ('pennylane', 'prestashop'));

CREATE OR REPLACE FUNCTION public.capture_sav_from_webhook(p_payload jsonb)
RETURNS TABLE(sav_id bigint, reference text, line_count int, file_count int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_customer                jsonb := p_payload -> 'customer';
  v_email                   text  := lower(trim(v_customer ->> 'email'));
  v_member_id               bigint;
  v_group_id                bigint;
  v_sav_id                  bigint;
  v_sav_ref                 text;
  v_items                   jsonb := COALESCE(p_payload -> 'items', '[]'::jsonb);
  v_files                   jsonb := COALESCE(p_payload -> 'files', '[]'::jsonb);
  v_metadata                jsonb := COALESCE(p_payload -> 'metadata', '{}'::jsonb);
  v_invoice                 jsonb := p_payload -> 'invoice';
  v_invoice_ref             text  := COALESCE(NULLIF(v_invoice ->> 'ref', ''), '');
  v_invoice_special_mention text  := NULLIF(v_invoice ->> 'specialMention', '');
  v_invoice_label           text  := NULLIF(v_invoice ->> 'label', '');
  v_invoice_source          text := v_invoice ->> 'source';
  v_member_source           text;
  v_item                    jsonb;
  v_file                    jsonb;
  v_position                int := 0;
  v_product_id              bigint;
  v_line_count              int := 0;
  v_file_count              int := 0;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'customer.email requis' USING ERRCODE = '22023';
  END IF;

  IF v_invoice_ref ~ '^#(FA|IN)[0-9]{6}$' THEN
    IF v_invoice_source IS NOT NULL AND v_invoice_source <> 'prestashop' THEN
      RAISE EXCEPTION 'Source de facture contradictoire' USING ERRCODE = '22023';
    END IF;
    v_invoice_source := 'prestashop';
  ELSIF v_invoice_source = 'prestashop' OR v_invoice_ref ~* '^[[:space:]]*(#[[:space:]]*(FA|IN)|(FA|IN)[[:space:]]*[0-9])' THEN
    RAISE EXCEPTION 'Référence boutique incorrecte' USING ERRCODE = '22023';
  ELSIF v_invoice_ref ~ '^F-[0-9]{4}-[0-9]{1,8}$' THEN
    IF v_invoice_source IS NOT NULL AND v_invoice_source <> 'pennylane' THEN
      RAISE EXCEPTION 'Source de facture contradictoire' USING ERRCODE = '22023';
    END IF;
    v_invoice_source := 'pennylane';
  ELSIF v_invoice_source IS NOT NULL THEN
    RAISE EXCEPTION 'Source de facture contradictoire' USING ERRCODE = '22023';
  END IF;
  v_member_source := COALESCE(v_invoice_source, 'pennylane');
  IF v_member_source = 'prestashop' THEN
    v_customer := v_customer - 'pennylaneCustomerId' - 'externalCustomerId';
    v_invoice_special_mention := NULL;
    v_invoice_label := NULL;
  END IF;

  INSERT INTO members (
    email, identity_source, first_name, last_name, phone, pennylane_customer_id, external_customer_id, notification_prefs
  ) VALUES (
    v_email, v_member_source,
    NULLIF(v_customer ->> 'firstName', ''),
    COALESCE(NULLIF(v_customer ->> 'lastName', ''), '(Inconnu)'),
    NULLIF(v_customer ->> 'phone', ''),
    NULLIF(v_customer ->> 'pennylaneCustomerId', ''),
    NULLIF(v_customer ->> 'externalCustomerId', ''),
    '{"status_updates":true,"weekly_recap":false}'::jsonb
  )
  ON CONFLICT (email, identity_source) DO UPDATE
    SET pennylane_customer_id = COALESCE(members.pennylane_customer_id, EXCLUDED.pennylane_customer_id),
        external_customer_id = COALESCE(members.external_customer_id, EXCLUDED.external_customer_id)
  RETURNING id, group_id INTO v_member_id, v_group_id;

  INSERT INTO sav (
    member_id,
    group_id,
    status,
    invoice_ref, invoice_source,
    received_at,
    metadata
  ) VALUES (
    v_member_id,
    v_group_id,
    'received',
    v_invoice_ref, v_invoice_source,
    now(),
    v_metadata
      || COALESCE(jsonb_build_object('invoice_ref', v_invoice_ref), '{}'::jsonb)
      || COALESCE(jsonb_build_object('invoice_date', v_invoice ->> 'date'), '{}'::jsonb)
      || COALESCE(jsonb_build_object('invoice_special_mention', v_invoice_special_mention), '{}'::jsonb)
      || COALESCE(jsonb_build_object('invoice_label', v_invoice_label), '{}'::jsonb)
  )
  RETURNING id, sav.reference INTO v_sav_id, v_sav_ref;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_position := v_position + 1;
    SELECT id INTO v_product_id FROM products
      WHERE code = NULLIF(v_item ->> 'productCode', '') AND deleted_at IS NULL LIMIT 1;
    INSERT INTO sav_lines (
      sav_id, product_id, product_code_snapshot, product_name_snapshot,
      qty_requested, unit_requested, validation_messages, position,
      request_reason,
      unit_price_ttc_cents, vat_rate_bp_snapshot, qty_invoiced, invoice_line_id,
      unit_invoiced
    ) VALUES (
      v_sav_id, v_product_id,
      v_item ->> 'productCode', v_item ->> 'productName',
      (v_item ->> 'qtyRequested')::numeric, v_item ->> 'unit',
      CASE
        WHEN v_item ? 'cause' AND NULLIF(v_item ->> 'cause', '') IS NOT NULL
          THEN jsonb_build_array(jsonb_build_object('kind', 'cause', 'text', v_item ->> 'cause'))
        ELSE '[]'::jsonb
      END,
      v_position,
      NULLIF(v_item ->> 'cause', ''),
      CASE WHEN v_item ? 'unitPriceTtcCents' THEN (v_item ->> 'unitPriceTtcCents')::bigint ELSE NULL END,
      CASE WHEN v_item ? 'vatRateBp' THEN (v_item ->> 'vatRateBp')::integer ELSE NULL END,
      CASE WHEN v_item ? 'qtyInvoiced' THEN (v_item ->> 'qtyInvoiced')::numeric ELSE NULL END,
      CASE WHEN v_item ? 'invoiceLineId' THEN v_item ->> 'invoiceLineId' ELSE NULL END,
      CASE
        WHEN v_item ? 'unitInvoiced' THEN (v_item ->> 'unitInvoiced')::text
        WHEN v_item ? 'unitPriceTtcCents' THEN (v_item ->> 'unit')::text
        ELSE NULL
      END
    );
    v_line_count := v_line_count + 1;
  END LOOP;

  FOR v_file IN SELECT * FROM jsonb_array_elements(v_files) LOOP
    INSERT INTO sav_files (
      sav_id, original_filename, sanitized_filename, onedrive_item_id,
      web_url, size_bytes, mime_type, uploaded_by_member_id, source
    ) VALUES (
      v_sav_id,
      v_file ->> 'originalFilename',
      v_file ->> 'sanitizedFilename',
      v_file ->> 'onedriveItemId',
      v_file ->> 'webUrl',
      (v_file ->> 'sizeBytes')::bigint,
      v_file ->> 'mimeType',
      v_member_id,
      'capture'
    );
    v_file_count := v_file_count + 1;
  END LOOP;

  sav_id     := v_sav_id;
  reference  := v_sav_ref;
  line_count := v_line_count;
  file_count := v_file_count;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_sav_from_webhook(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.capture_sav_from_webhook(jsonb) TO service_role;

COMMENT ON FUNCTION public.capture_sav_from_webhook(jsonb) IS
  '[H-16] Capture atomique du dossier SAV et de son identité par circuit.';

-- Le type de retour de la liste comprend maintenant la source de facture.
DROP FUNCTION public.search_sav_list(text[], timestamptz, timestamptz, text, bigint, bigint,
  bigint, boolean, text, text, timestamptz, bigint, integer);

CREATE OR REPLACE FUNCTION public.search_sav_list(
  p_status              text[]      DEFAULT NULL,
  p_from                timestamptz DEFAULT NULL,
  p_to                  timestamptz DEFAULT NULL,
  p_invoice_ref         text        DEFAULT NULL,
  p_member_id           bigint      DEFAULT NULL,
  p_group_id            bigint      DEFAULT NULL,
  p_assigned_to         bigint      DEFAULT NULL,
  p_unassigned          boolean     DEFAULT false,
  p_tag                 text        DEFAULT NULL,
  p_q                   text        DEFAULT NULL,
  p_cursor_received_at  timestamptz DEFAULT NULL,
  p_cursor_id           bigint      DEFAULT NULL,
  p_limit               integer     DEFAULT 50
)
RETURNS TABLE (
  id                       bigint,
  reference                text,
  status                   text,
  member_id                bigint,
  group_id                 bigint,
  invoice_ref              text,
  invoice_source           text,
  invoice_special_mention  text,
  total_amount_cents       bigint,
  tags                     text[],
  assigned_to              bigint,
  received_at              timestamptz,
  taken_at                 timestamptz,
  validated_at             timestamptz,
  closed_at                timestamptz,
  cancelled_at             timestamptz,
  version                  bigint,
  member_first_name        text,
  member_last_name         text,
  member_email             text,
  group_name               text,
  assignee_display_name    text,
  exact_count              bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH search_args AS (
    SELECT
      NULLIF(pg_catalog.btrim(p_q), '') AS q_term,
      CASE WHEN NULLIF(pg_catalog.btrim(p_q), '') IS NULL THEN NULL ELSE
        '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.btrim(p_q), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%'
      END AS q_like,
      CASE WHEN p_invoice_ref IS NULL THEN NULL ELSE
        '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(p_invoice_ref, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%'
      END AS invoice_like
  ),
  filtered AS (
    SELECT
      s.id,
      s.reference,
      s.status,
      s.member_id,
      s.group_id,
      s.invoice_ref,
      s.invoice_source,
      NULLIF(pg_catalog.btrim(s.metadata ->> 'invoice_special_mention'), '') AS invoice_special_mention,
      s.total_amount_cents,
      s.tags,
      s.assigned_to,
      s.received_at,
      s.taken_at,
      s.validated_at,
      s.closed_at,
      s.cancelled_at,
      s.version,
      m.first_name AS member_first_name,
      m.last_name AS member_last_name,
      m.email::pg_catalog.text AS member_email,
      g.name AS group_name,
      o.display_name AS assignee_display_name
    FROM public.sav s
    JOIN public.members m ON m.id = s.member_id
    LEFT JOIN public.groups g ON g.id = s.group_id
    LEFT JOIN public.operators o ON o.id = s.assigned_to
    CROSS JOIN search_args a
    WHERE (p_status IS NULL OR s.status = ANY(p_status))
      AND (p_from IS NULL OR s.received_at >= p_from)
      AND (p_to IS NULL OR s.received_at <= p_to)
      AND (a.invoice_like IS NULL OR s.invoice_ref ILIKE a.invoice_like ESCAPE E'\\')
      AND (p_member_id IS NULL OR s.member_id = p_member_id)
      AND (p_group_id IS NULL OR s.group_id = p_group_id)
      AND (p_assigned_to IS NULL OR s.assigned_to = p_assigned_to)
      AND (NOT COALESCE(p_unassigned, false) OR s.assigned_to IS NULL)
      AND (p_tag IS NULL OR s.tags @> ARRAY[p_tag]::pg_catalog.text[])
      AND (
        a.q_term IS NULL
        OR s.search @@ pg_catalog.websearch_to_tsquery('french'::pg_catalog.regconfig, a.q_term)
        OR s.reference ILIKE a.q_like ESCAPE E'\\'
        OR s.invoice_ref ILIKE a.q_like ESCAPE E'\\'
        OR m.email::text ILIKE a.q_like ESCAPE E'\\'
        OR m.first_name ILIKE a.q_like ESCAPE E'\\'
        OR m.last_name ILIKE a.q_like ESCAPE E'\\'
        OR pg_catalog.concat_ws(' ', m.first_name, m.last_name) ILIKE a.q_like ESCAPE E'\\'
        OR (s.metadata ->> 'invoice_special_mention') ILIKE a.q_like ESCAPE E'\\'
      )
  ),
  counted AS (
    SELECT f.*, pg_catalog.count(*) OVER ()::pg_catalog.int8 AS exact_count
    FROM filtered f
  )
  SELECT c.*
  FROM counted c
  WHERE (
    (p_cursor_received_at IS NULL AND p_cursor_id IS NULL)
    OR (c.received_at, c.id) < (p_cursor_received_at, p_cursor_id)
  )
  ORDER BY c.received_at DESC, c.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100) + 1;
$function$;

COMMENT ON FUNCTION public.search_sav_list(
  text[], timestamptz, timestamptz, text, bigint, bigint, bigint, boolean,
  text, text, timestamptz, bigint, integer
) IS 'Liste SAV back-office : recherche adhérent/commande groupe, filtres AND, count exact et pagination cursor.';

REVOKE ALL ON FUNCTION public.search_sav_list(
  text[], timestamptz, timestamptz, text, bigint, bigint, bigint, boolean,
  text, text, timestamptz, bigint, integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_sav_list(
  text[], timestamptz, timestamptz, text, bigint, bigint, bigint, boolean,
  text, text, timestamptz, bigint, integer
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_sav_list(
  text[], timestamptz, timestamptz, text, bigint, bigint, bigint, boolean,
  text, text, timestamptz, bigint, integer
) TO service_role;

CREATE OR REPLACE FUNCTION public.duplicate_sav(p_source_sav_id bigint, p_actor_operator_id bigint)
 RETURNS TABLE(new_sav_id bigint, new_reference text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "app.actor_operator_id" TO ''
AS $function$
DECLARE
  v_source_row    sav%ROWTYPE;
  v_new_sav_id    bigint;
  v_new_reference text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM operators WHERE id = p_actor_operator_id) THEN
    RAISE EXCEPTION 'ACTOR_NOT_FOUND|id=%', p_actor_operator_id USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.actor_operator_id', p_actor_operator_id::text, true);

  SELECT * INTO v_source_row FROM sav WHERE id = p_source_sav_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO sav (
    member_id, group_id, status, invoice_ref, invoice_source, invoice_fdp_cents,
    total_amount_cents, tags, assigned_to, received_at, notes_internal
  ) VALUES (
    v_source_row.member_id,
    v_source_row.group_id,
    'draft',
    v_source_row.invoice_ref || ' (copie)',
    v_source_row.invoice_source,
    COALESCE(v_source_row.invoice_fdp_cents, 0),
    0,
    ARRAY['dupliqué'],
    p_actor_operator_id,
    now(),
    'Dupliqué de ' || v_source_row.reference
  )
  RETURNING id, reference INTO v_new_sav_id, v_new_reference;

  INSERT INTO sav_lines (
    sav_id, product_id, product_code_snapshot, product_name_snapshot,
    qty_requested, unit_requested, qty_invoiced, unit_invoiced,
    unit_price_ttc_cents, vat_rate_bp_snapshot,
    credit_coefficient, credit_coefficient_label, piece_to_kg_weight_g,
    validation_status, validation_message,
    position, line_number
  )
  SELECT
    v_new_sav_id, product_id, product_code_snapshot, product_name_snapshot,
    qty_requested, unit_requested, qty_invoiced, unit_invoiced,
    unit_price_ttc_cents, vat_rate_bp_snapshot,
    credit_coefficient, credit_coefficient_label, piece_to_kg_weight_g,
    'ok', NULL,
    position, line_number
  FROM sav_lines
  WHERE sav_id = p_source_sav_id;

  new_sav_id    := v_new_sav_id;
  new_reference := v_new_reference;

  -- W13 (replacement H-01) — reset session-wide du GUC actor_operator_id
  -- en fin de RPC. Defense-in-depth pgBouncer transaction pooling.
  PERFORM set_config('app.actor_operator_id', '', false);

  RETURN NEXT;
END;
$function$;

COMMIT;
