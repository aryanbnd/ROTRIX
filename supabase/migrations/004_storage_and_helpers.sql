-- =============================================================================
-- RESCUE MAP — Migration 004: Storage Bucket & Helper Functions
-- Tracking ID generator (RM-YYYY-XXXXXX), Haversine distance, incident media.
-- =============================================================================

-- Storage bucket for incident photos (private by default)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'incident-media',
  'incident-media',
  FALSE,
  5242880, -- 5 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- Storage RLS (upsert requires INSERT + SELECT + UPDATE)
DROP POLICY IF EXISTS incident_media_insert ON storage.objects;
CREATE POLICY incident_media_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'incident-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::TEXT
  );

DROP POLICY IF EXISTS incident_media_select ON storage.objects;
CREATE POLICY incident_media_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'incident-media'
    AND (
      (storage.foldername(name))[1] = (SELECT auth.uid())::TEXT
      OR app_private.is_admin()
    )
  );

DROP POLICY IF EXISTS incident_media_update ON storage.objects;
CREATE POLICY incident_media_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'incident-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::TEXT
  )
  WITH CHECK (
    bucket_id = 'incident-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::TEXT
  );

-- ---------------------------------------------------------------------------
-- Tracking ID generator: RM-YYYY-XXXXXX (6 digits from CSPRNG)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_tracking_id()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_year TEXT := to_char(timezone('utc', now()), 'YYYY');
  v_bytes BYTEA;
  v_num INTEGER;
  v_candidate TEXT;
  v_tries INTEGER := 0;
BEGIN
  LOOP
    v_tries := v_tries + 1;
    v_bytes := extensions.gen_random_bytes(4);
    v_num := (get_byte(v_bytes, 0) * 16777216
            + get_byte(v_bytes, 1) * 65536
            + get_byte(v_bytes, 2) * 256
            + get_byte(v_bytes, 3)) & 2147483647;
    v_num := 100000 + (v_num % 900000);
    v_candidate := 'RM-' || v_year || '-' || lpad(v_num::TEXT, 6, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.incidents WHERE tracking_id = v_candidate
    );
    IF v_tries > 25 THEN
      RAISE EXCEPTION 'Could not generate unique tracking ID';
    END IF;
  END LOOP;
  RETURN v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_tracking_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_tracking_id() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Haversine straight-line distance in kilometers (never labeled driving dist)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.haversine_km(
  lat1 DOUBLE PRECISION,
  lon1 DOUBLE PRECISION,
  lat2 DOUBLE PRECISION,
  lon2 DOUBLE PRECISION
)
RETURNS DOUBLE PRECISION
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN lat1 IS NULL OR lon1 IS NULL OR lat2 IS NULL OR lon2 IS NULL THEN NULL
    ELSE 6371.0 * 2.0 * asin(
      sqrt(
        least(1.0,
          power(sin(radians((lat2 - lat1) / 2.0)), 2)
          + cos(radians(lat1)) * cos(radians(lat2))
          * power(sin(radians((lon2 - lon1) / 2.0)), 2)
        )
      )
    )
  END;
$$;

GRANT EXECUTE ON FUNCTION public.haversine_km(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO anon, authenticated, service_role;
-- AI used: GitHub Copilot
