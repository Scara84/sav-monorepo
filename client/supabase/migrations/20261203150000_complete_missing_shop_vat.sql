-- Une ligne boutique déjà capturée peut recevoir son taux manquant une seule fois.
CREATE OR REPLACE FUNCTION public.sav_lines_prevent_snapshot_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.unit_price_ttc_cents IS DISTINCT FROM OLD.unit_price_ttc_cents THEN
    RAISE EXCEPTION 'SNAPSHOT_IMMUTABLE|column=unit_price_ttc_cents|sav_line_id=%', OLD.id;
  END IF;
  IF NEW.vat_rate_bp_snapshot IS DISTINCT FROM OLD.vat_rate_bp_snapshot THEN
    IF OLD.vat_rate_bp_snapshot IS NULL AND NEW.vat_rate_bp_snapshot BETWEEN 0 AND 10000
       AND OLD.invoice_line_id IS NOT NULL AND NEW.sav_id = OLD.sav_id
       AND EXISTS (
         SELECT 1 FROM public.sav s, public.operators o
         WHERE s.id = OLD.sav_id AND s.invoice_source = 'prestashop' AND s.status = 'in_progress'
           AND o.id::text = current_setting('app.actor_operator_id', true) AND o.is_active
       ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'SNAPSHOT_IMMUTABLE|column=vat_rate_bp_snapshot|sav_line_id=%', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
