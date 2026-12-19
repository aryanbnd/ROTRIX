-- =============================================================================
-- RESCUE MAP — Migration 002: Auth Sync & Role Helper Functions
-- Never uses user_metadata for authorization! All role checks query the DB.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS app_private;
REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Trigger: auto-create public.profiles row on new auth.users signup.
-- Always assigns 'citizen' role on signup regardless of user_metadata!
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, role)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''), 'Rescue Map User'),
    NEW.email,
    'citizen'
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION app_private.handle_new_user();

-- ---------------------------------------------------------------------------
-- Authorization helpers (placed in non-exposed schema app_private)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT role FROM public.profiles WHERE id = (SELECT auth.uid());
$$;

CREATE OR REPLACE FUNCTION app_private.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION app_private.is_approved_volunteer()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.volunteer_profiles vp ON vp.user_id = p.id
    WHERE p.id = (SELECT auth.uid())
      AND p.role IN ('volunteer', 'admin')
      AND vp.approval_status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION app_private.is_assigned_to_incident(p_incident_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.incident_id = p_incident_id
      AND a.volunteer_id = (SELECT auth.uid())
      AND a.response_status <> 'cancelled'
  );
$$;

-- Restrict execute permissions explicitly
REVOKE ALL ON FUNCTION app_private.current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_private.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_private.is_approved_volunteer() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_private.is_assigned_to_incident(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION app_private.current_user_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_private.is_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_private.is_approved_volunteer() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app_private.is_assigned_to_incident(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Sync anonymized public summary table (rounds coordinates to ~1.1 km grid so
-- exact private addresses/coordinates are never leaked to unauthenticated users)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.sync_incident_public()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_sos BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.incidents_public WHERE incident_id = OLD.id;
    RETURN OLD;
  END IF;

  -- Check if column exists dynamically to stay safe before migration 007
  BEGIN
    SELECT COALESCE((to_jsonb(NEW) ->> 'is_sos')::BOOLEAN, FALSE) INTO v_is_sos;
  EXCEPTION WHEN OTHERS THEN
    v_is_sos := FALSE;
  END;

  IF NEW.is_private OR NEW.status = 'rejected' THEN
    DELETE FROM public.incidents_public WHERE incident_id = NEW.id;
    RETURN NEW;
  END IF;

  INSERT INTO public.incidents_public (
    incident_id,
    tracking_code_masked,
    category,
    severity,
    status,
    is_sos,
    approx_lat,
    approx_lng,
    approximate_area,
    created_at,
    updated_at
  )
  VALUES (
    NEW.id,
    CASE
      WHEN length(NEW.tracking_id) >= 4
        THEN left(NEW.tracking_id, length(NEW.tracking_id) - 3) || '***'
      ELSE 'RM-***'
    END,
    NEW.category,
    NEW.severity,
    NEW.status,
    v_is_sos,
    CASE WHEN NEW.latitude IS NOT NULL THEN round(NEW.latitude::NUMERIC, 2)::DOUBLE PRECISION ELSE NULL END,
    CASE WHEN NEW.longitude IS NOT NULL THEN round(NEW.longitude::NUMERIC, 2)::DOUBLE PRECISION ELSE NULL END,
    COALESCE(NULLIF(trim(NEW.approximate_location), ''), 'Pokhara region'),
    NEW.created_at,
    NEW.updated_at
  )
  ON CONFLICT (incident_id) DO UPDATE SET
    category = EXCLUDED.category,
    severity = EXCLUDED.severity,
    status = EXCLUDED.status,
    is_sos = EXCLUDED.is_sos,
    approx_lat = EXCLUDED.approx_lat,
    approx_lng = EXCLUDED.approx_lng,
    approximate_area = EXCLUDED.approximate_area,
    updated_at = EXCLUDED.updated_at;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_incident_public ON public.incidents;
CREATE TRIGGER trg_sync_incident_public
  AFTER INSERT OR UPDATE OR DELETE ON public.incidents
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_incident_public();
-- AI used: GitHub Copilot
