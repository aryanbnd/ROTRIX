-- =============================================================================
-- RESCUE MAP — Migration 001: Core Schema
-- Foundational tables for emergency reporting, volunteer coordination,
-- assignments, notifications, audit logging, and rate limiting.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Reusable updated_at trigger function
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := timezone('utc', now());
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. User Profiles (role is strictly DB-managed, never trusted from JWT user_metadata)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'citizen'
    CHECK (role IN ('citizen', 'volunteer', 'admin')),
  avatar_url TEXT,
  preferred_language TEXT NOT NULL DEFAULT 'en'
    CHECK (preferred_language IN ('en', 'ne')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Volunteer Profiles (approval gated by admin only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.volunteer_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected', 'suspended')),
  skills_summary TEXT,
  organization TEXT,
  service_categories TEXT[] NOT NULL DEFAULT ARRAY[
    'road_accident', 'medical', 'fire', 'flood', 'landslide', 'rescue', 'sos_unknown'
  ]::TEXT[],
  service_area_label TEXT DEFAULT 'Pokhara, Nepal',
  current_lat DOUBLE PRECISION CHECK (current_lat IS NULL OR (current_lat BETWEEN -90 AND 90)),
  current_lng DOUBLE PRECISION CHECK (current_lng IS NULL OR (current_lng BETWEEN -180 AND 180)),
  current_accuracy_meters DOUBLE PRECISION CHECK (current_accuracy_meters IS NULL OR current_accuracy_meters >= 0),
  verification_notes TEXT,
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TRIGGER trg_volunteer_profiles_updated_at
  BEFORE UPDATE ON public.volunteer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Emergency Incidents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_id TEXT NOT NULL UNIQUE,
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  category TEXT NOT NULL
    CHECK (category IN (
      'road_accident', 'medical', 'fire', 'flood', 'landslide',
      'rescue', 'earthquake', 'missing_person', 'sos_unknown', 'other'
    )),
  severity TEXT NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN (
      'submitted', 'verified', 'assigned', 'responding',
      'arrived', 'resolved', 'rejected', 'cancelled'
    )),
  title TEXT NOT NULL,
  description TEXT,
  latitude DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude BETWEEN -90 AND 90)),
  longitude DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude BETWEEN -180 AND 180)),
  approximate_location TEXT NOT NULL DEFAULT 'Location pending confirmation',
  address_details TEXT,
  people_affected INTEGER CHECK (people_affected IS NULL OR people_affected >= 0),
  contact_phone TEXT,
  is_private BOOLEAN NOT NULL DEFAULT FALSE,
  media_urls TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  assigned_volunteer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ai_triage_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TRIGGER trg_incidents_updated_at
  BEFORE UPDATE ON public.incidents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Anonymized Public Incident Summary (safe for landing map without leaking PII)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.incidents_public (
  incident_id UUID PRIMARY KEY REFERENCES public.incidents(id) ON DELETE CASCADE,
  tracking_code_masked TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  is_sos BOOLEAN NOT NULL DEFAULT FALSE,
  approx_lat DOUBLE PRECISION,
  approx_lng DOUBLE PRECISION,
  approximate_area TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 5. Incident Timeline Updates
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.incident_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status_from TEXT,
  status_to TEXT,
  message TEXT NOT NULL,
  is_public_to_reporter BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 6. Volunteer Assignments
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  volunteer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  response_status TEXT NOT NULL DEFAULT 'accepted'
    CHECK (response_status IN ('accepted', 'responding', 'arrived', 'completed', 'cancelled')),
  notes TEXT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  responded_at TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Ensure at most one active (non-cancelled) assignment per incident at DB level
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignments_one_active_per_incident
  ON public.assignments (incident_id)
  WHERE response_status <> 'cancelled';

CREATE TRIGGER trg_assignments_updated_at
  BEFORE UPDATE ON public.assignments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 7. Notifications
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'system'
    CHECK (type IN ('emergency_alert', 'sos_alert', 'assignment_update', 'status_update', 'verification', 'system')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 8. Audit Logs (immutable append-only trail for sensitive actions)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  details JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 9. Rate Limits (used by Edge Functions for SOS, search, and triage)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rate_limits (
  key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);
-- AI used: GitHub Copilot
