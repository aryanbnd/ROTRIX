-- =============================================================================
-- RESCUE MAP — Migration 006: AI Triage Logs & Secure Analytics Helpers
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ai_triage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  incident_id UUID REFERENCES public.incidents(id) ON DELETE SET NULL,
  suggested_category TEXT,
  suggested_severity TEXT,
  summary TEXT,
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

ALTER TABLE public.ai_triage_logs ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.ai_triage_logs TO authenticated;

DROP POLICY IF EXISTS ai_triage_logs_select_own_or_admin ON public.ai_triage_logs;
CREATE POLICY ai_triage_logs_select_own_or_admin ON public.ai_triage_logs
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR app_private.is_admin());

-- Public anonymized statistics view (uses security_invoker = true!)
CREATE OR REPLACE VIEW public.public_incident_stats
WITH (security_invoker = true) AS
SELECT
  count(*) FILTER (WHERE status IN ('submitted', 'verified', 'assigned', 'responding', 'arrived')) AS active_count,
  count(*) FILTER (WHERE severity = 'critical' AND status IN ('submitted', 'verified', 'assigned', 'responding', 'arrived')) AS critical_active_count,
  count(*) FILTER (WHERE is_sos = TRUE AND status IN ('submitted', 'verified', 'assigned', 'responding', 'arrived')) AS sos_active_count,
  count(*) FILTER (WHERE status = 'resolved') AS resolved_count
FROM public.incidents_public;

GRANT SELECT ON public.public_incident_stats TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Secure helper for submitting a volunteer registration application.
-- Always sets approval_status = 'pending' regardless of client input.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_for_volunteer(
  p_full_name TEXT,
  p_phone TEXT,
  p_organization TEXT DEFAULT NULL,
  p_skills_summary TEXT DEFAULT NULL,
  p_service_categories TEXT[] DEFAULT NULL,
  p_service_area_label TEXT DEFAULT 'Pokhara, Nepal',
  p_response_radius_km NUMERIC DEFAULT 15
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := (SELECT auth.uid());
  v_vp public.volunteer_profiles;
  v_cats TEXT[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_cats := COALESCE(
    NULLIF(p_service_categories, ARRAY[]::TEXT[]),
    ARRAY['road_accident', 'medical', 'fire', 'flood', 'landslide', 'rescue', 'sos_unknown']::TEXT[]
  );

  UPDATE public.profiles
  SET
    full_name = COALESCE(NULLIF(trim(p_full_name), ''), full_name),
    phone = COALESCE(NULLIF(trim(p_phone), ''), phone)
  WHERE id = v_uid;

  INSERT INTO public.volunteer_profiles (
    user_id,
    approval_status,
    organization,
    skills_summary,
    service_categories,
    service_area_label
  )
  VALUES (
    v_uid,
    'pending',
    NULLIF(trim(p_organization), ''),
    NULLIF(trim(p_skills_summary), ''),
    v_cats,
    COALESCE(NULLIF(trim(p_service_area_label), ''), 'Pokhara, Nepal')
  )
  ON CONFLICT (user_id) DO UPDATE SET
    organization = COALESCE(EXCLUDED.organization, public.volunteer_profiles.organization),
    skills_summary = COALESCE(EXCLUDED.skills_summary, public.volunteer_profiles.skills_summary),
    service_categories = EXCLUDED.service_categories,
    service_area_label = EXCLUDED.service_area_label
    -- NOTE: approval_status intentionally untouched on conflict so a rejected/suspended user cannot self-reset to pending!
  RETURNING * INTO v_vp;

  INSERT INTO public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  VALUES (
    v_uid,
    'citizen',
    'volunteer_application_submitted',
    'volunteer_profile',
    v_vp.id,
    jsonb_build_object('service_area_label', v_vp.service_area_label, 'status', v_vp.approval_status)
  );

  -- Notify admins of pending volunteer review
  INSERT INTO public.notifications (user_id, type, title, body, metadata)
  SELECT
    p.id,
    'verification',
    'New Volunteer Application',
    COALESCE(NULLIF(trim(p_full_name), ''), 'An applicant') || ' requested volunteer verification.',
    jsonb_build_object('volunteer_profile_id', v_vp.id, 'applicant_user_id', v_uid)
  FROM public.profiles p
  WHERE p.role = 'admin';

  RETURN jsonb_build_object(
    'volunteer_profile_id', v_vp.id,
    'approval_status', v_vp.approval_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_for_volunteer(TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_for_volunteer(TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, NUMERIC) TO authenticated;
-- AI used: GitHub Copilot
