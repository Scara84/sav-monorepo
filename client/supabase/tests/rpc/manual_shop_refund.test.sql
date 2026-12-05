BEGIN;
\ir _shop_compensation_fixture.sql
DO $$
DECLARE
  d bigint := pg_temp.shop_fixture();
  other bigint := pg_temp.shop_fixture();
  actor bigint;
  copied bigint;
  amount bigint := 19;
  order_email text;
  queued public.email_outbox;
  result jsonb;
BEGIN
  ASSERT NOT has_function_privilege('authenticated','public.confirm_manual_shop_refund(bigint,bigint,bigint,text,boolean,uuid)','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','public.start_shop_stripe_refund(uuid,text)','EXECUTE');
  UPDATE public.sav SET status='in_progress' WHERE id IN (d,other);
  SELECT s.assigned_to,m.email INTO actor,order_email FROM public.sav s JOIN public.members m ON m.id=s.member_id WHERE s.id=d;
  UPDATE public.members SET email='changed@example.test' WHERE id=(SELECT member_id FROM public.sav WHERE id=d);
  UPDATE public.sav SET member_id=member_id, invoice_ref=invoice_ref WHERE id=d;
  ASSERT (SELECT email=order_email FROM shop_compensation_private.order_recipients WHERE sav_id=d);
  SELECT new_sav_id INTO copied FROM public.duplicate_sav(d,actor);
  ASSERT public.get_shop_compensation_detail(copied)->'order_email_known'='false'::jsonb;
  BEGIN
    PERFORM public.reserve_shop_compensation(d,'stripe_refund',amount,actor);
    RAISE EXCEPTION 'automatique accepté';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_MANUAL_REFUND_REQUIRED' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.confirm_manual_shop_refund(d,(SELECT assigned_to FROM public.sav WHERE id=other),amount,'re_valid',false);
    RAISE EXCEPTION 'acteur accepté';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_COMPENSATION_FORBIDDEN' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.confirm_manual_shop_refund(d,actor,amount-1,'re_valid',false);
    RAISE EXCEPTION 'montant accepté';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_COMPENSATION_AMOUNT_MISMATCH' THEN RAISE; END IF; END;
  BEGIN
    UPDATE public.sav_lines SET qty_arbitrated=NULL WHERE sav_id=d;
    PERFORM public.confirm_manual_shop_refund(d,actor,amount,'re_valid',false);
    RAISE EXCEPTION 'lignes acceptées';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_COMPENSATION_LINES_INVALID' THEN RAISE; END IF; END;
  BEGIN
    UPDATE public.sav_lines SET qty_arbitrated=qty_invoiced*2 WHERE sav_id=d;
    PERFORM public.confirm_manual_shop_refund(d,actor,amount*2,'re_valid',false);
    RAISE EXCEPTION 'plafond dépassé';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_COMPENSATION_AMOUNT_MISMATCH' THEN RAISE; END IF; END;
  ASSERT NOT EXISTS (SELECT FROM shop_compensation_private.reservations WHERE sav_id=d);
  result := public.confirm_manual_shop_refund(d,actor,amount,'re_valid',false);
  ASSERT result = public.confirm_manual_shop_refund(d,actor,amount,'re_valid',false);
  ASSERT (SELECT status='validated' FROM public.sav WHERE id=d);
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE sav_id=d;
  ASSERT queued.recipient_email=order_email AND queued.kind='sav_shop_refund'
    AND queued.template_data->'testMode'='false'::jsonb AND queued.template_data->'manual'='true'::jsonb;
  ASSERT queued.template_data->>'invoiceReference' = '#FA000735';
  ASSERT jsonb_array_length(queued.template_data->'lines') = 3;
  ASSERT queued.template_data->'lines'->0 @> '{"code":"A","quantity":1,"netCents":3,"taxCents":1,"rateBp":2000}';
  ASSERT queued.template_data->'lines'->2 @> '{"code":"C","netCents":10,"taxCents":1,"rateBp":550}';
  ASSERT public.shop_refund_notification_ready(queued.id,queued.template_data);
  ASSERT public.get_shop_compensation(d)->>'manual_delivery_status'='pending';
  BEGIN
    PERFORM public.transition_sav_status(d,'closed',(SELECT version::int FROM public.sav WHERE id=d),actor);
    RAISE EXCEPTION 'clôture avant envoi';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_REFUND_DELIVERY_PENDING' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.confirm_manual_shop_refund(other,(SELECT assigned_to FROM public.sav WHERE id=other),amount,'re_valid',true);
    RAISE EXCEPTION 'doublon';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_COMPENSATION_CONFLICT' THEN RAISE; END IF; END;
  ASSERT NOT EXISTS (SELECT FROM shop_compensation_private.reservations WHERE sav_id=other);
  ASSERT NOT EXISTS (SELECT FROM public.email_outbox WHERE sav_id=other);
  UPDATE public.email_outbox SET status='failed' WHERE id=queued.id;
  BEGIN
    PERFORM public.transition_sav_status(d,'closed',(SELECT version::int FROM public.sav WHERE id=d),actor);
    RAISE EXCEPTION 'clôture après échec de remise';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_REFUND_DELIVERY_PENDING' THEN RAISE; END IF; END;
  PERFORM public.mark_outbox_sent(queued.id,'fixture');
  PERFORM public.transition_sav_status(d,'closed',(SELECT version::int FROM public.sav WHERE id=d),actor);
  ASSERT (SELECT count(*)=1 FROM public.email_outbox WHERE sav_id=d);
  ASSERT public.get_shop_compensation(d)->>'manual_delivery_status'='sent';
END;
$$;
-- Une ancienne réservation, même sans tentative de paiement visible, peut être incertaine.
DO $$
DECLARE
  d bigint := pg_temp.shop_fixture();
  actor bigint;
  reserved uuid;
  queued public.email_outbox;
BEGIN
  UPDATE public.sav SET status='in_progress' WHERE id=d RETURNING assigned_to INTO actor;
  reserved := (shop_compensation_private.reserve_shop_compensation(d,'stripe_refund',19,actor)->>'id')::uuid;
  BEGIN
    PERFORM public.confirm_manual_shop_refund(d,actor,19,'re_manual',true);
    RAISE EXCEPTION 'ancienne réservation écrasée';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'SHOP_COMPENSATION_CONFLICT' THEN RAISE; END IF; END;
  -- Simuler la persistance d’un suivi automatique antérieur à la migration.
  PERFORM public.start_shop_stripe_refund(reserved,'ch_historical');
  PERFORM public.observe_shop_stripe_refund(reserved,'ch_historical','re_historical','confirmed');
  PERFORM public.transition_sav_status(d,'validated',(SELECT version::int FROM public.sav WHERE id=d),actor);
  SELECT * INTO STRICT queued FROM public.email_outbox WHERE sav_id=d;
  ASSERT NOT (queued.template_data ? 'manual') AND queued.template_data->'testMode'='true'::jsonb;
  ASSERT public.shop_refund_notification_ready(queued.id,queued.template_data);
  PERFORM public.transition_sav_status(d,'closed',(SELECT version::int FROM public.sav WHERE id=d),actor);
END;
$$;
ROLLBACK;
