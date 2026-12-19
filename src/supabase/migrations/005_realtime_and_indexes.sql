-- =============================================================================
-- RESCUE MAP — Migration 005: Realtime Publication & Performance Indexes
-- =============================================================================

-- Core lookup indexes
CREATE INDEX IF NOT EXISTS idx_incidents_reporter_created
  ON public.incidents (reporter_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_incidents_status_severity_created
  ON public.incidents (status, severity, created_at DESC)
  WHERE is_private = FALSE;

CREATE INDEX IF NOT EXISTS idx_incidents_category_status
  ON public.incidents (category, status)
  WHERE is_private = FALSE;

CREATE INDEX IF NOT EXISTS idx_incidents_assigned_volunteer
  ON public.incidents (assigned_volunteer_id)
  WHERE assigned_volunteer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_incident_updates_incident_created
  ON public.incident_updates (incident_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_assignments_volunteer_status
  ON public.assignments (volunteer_id, response_status, accepted_at DESC);

CREATE INDEX IF NOT EXISTS idx_volunteer_profiles_approval
  ON public.volunteer_profiles (approval_status);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity_created
  ON public.audit_logs (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_incidents_public_active
  ON public.incidents_public (status, severity, created_at DESC);

-- Enable Supabase Realtime for authorized live feeds
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.incidents;
    EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.incident_updates;
    EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.assignments;
    EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END;
$$;
-- AI used: GitHub Copilot
