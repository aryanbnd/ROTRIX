-- =============================================================================
-- RESCUE MAP — Migration 003: Row Level Security (RLS) & Explicit Grants
-- Every table in public has RLS enabled. Uses TO authenticated / TO anon
-- (never deprecated auth.role()). Every UPDATE pairs USING + WITH CHECK.
-- =============================================================================

-- Enable RLS on all tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents_public ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

-- Data API grants (scoped strictly; RLS enforces row-level authorization)
REVOKE ALL ON public.rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.audit_logs FROM PUBLIC, anon;

GRANT SELECT ON public.incidents_public TO anon, authenticated;
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.volunteer_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.incidents TO authenticated;
GRANT SELECT, INSERT ON public.incident_updates TO authenticated;
GRANT SELECT ON public.assignments TO authenticated;
GRANT SELECT, UPDATE ON public.notifications TO authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;

-- ---------------------------------------------------------------------------
-- 1. profiles policies
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS profiles_select_own_or_admin ON public.profiles;
CREATE POLICY profiles_select_own_or_admin ON public.profiles
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) = id
    OR app_private.is_admin()
  );

-- Users can update their own non-privilege fields only.
-- Role changes are blocked via WITH CHECK against existing role.
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = id OR app_private.is_admin())
  WITH CHECK (
    app_private.is_admin()
    OR (
      (SELECT auth.uid()) = id
      AND role = (SELECT p.role FROM public.profiles p WHERE p.id = (SELECT auth.uid()))
    )
  );

-- ---------------------------------------------------------------------------
-- 2. volunteer_profiles policies
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS volunteer_profiles_select ON public.volunteer_profiles;
CREATE POLICY volunteer_profiles_select ON public.volunteer_profiles
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR app_private.is_admin()
  );

-- Volunteer can submit their own application strictly as 'pending'.
DROP POLICY IF EXISTS volunteer_profiles_insert_pending ON public.volunteer_profiles;
CREATE POLICY volunteer_profiles_insert_pending ON public.volunteer_profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND approval_status = 'pending'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
  );

-- Volunteer can update own preferences/availability, NEVER approval_status or reviewer fields.
DROP POLICY IF EXISTS volunteer_profiles_update_own_or_admin ON public.volunteer_profiles;
CREATE POLICY volunteer_profiles_update_own_or_admin ON public.volunteer_profiles
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()) OR app_private.is_admin())
  WITH CHECK (
    app_private.is_admin()
    OR (
      user_id = (SELECT auth.uid())
      AND approval_status = (
        SELECT vp.approval_status
        FROM public.volunteer_profiles vp
        WHERE vp.user_id = (SELECT auth.uid())
      )
      AND reviewed_by IS NOT DISTINCT FROM (
        SELECT vp.reviewed_by
        FROM public.volunteer_profiles vp
        WHERE vp.user_id = (SELECT auth.uid())
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. incidents_public policies (anonymized landing map only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS incidents_public_read ON public.incidents_public;
CREATE POLICY incidents_public_read ON public.incidents_public
  FOR SELECT TO anon, authenticated
  USING (status NOT IN ('rejected', 'cancelled'));

-- ---------------------------------------------------------------------------
-- 4. incidents policies
-- ---------------------------------------------------------------------------
-- Reporter sees own; admin sees all; approved volunteer sees eligible open
-- non-private incidents OR incidents assigned to them.
DROP POLICY IF EXISTS incidents_select ON public.incidents;
CREATE POLICY incidents_select ON public.incidents
  FOR SELECT TO authenticated
  USING (
    reporter_id = (SELECT auth.uid())
    OR app_private.is_admin()
    OR (
      app_private.is_approved_volunteer()
      AND (
        app_private.is_assigned_to_incident(id)
        OR (
          is_private = FALSE
          AND status IN ('submitted', 'verified')
          AND assigned_volunteer_id IS NULL
        )
      )
    )
  );

-- Citizens create their own incidents; cannot self-assign or forge 'verified' status.
DROP POLICY IF EXISTS incidents_insert_own ON public.incidents;
CREATE POLICY incidents_insert_own ON public.incidents
  FOR INSERT TO authenticated
  WITH CHECK (
    reporter_id = (SELECT auth.uid())
    AND status = 'submitted'
    AND assigned_volunteer_id IS NULL
  );

-- Reporter can cancel their own uncompleted incident; admin can update any incident.
-- Assignments and volunteer status transitions go through transactional Edge Functions/RPCs.
DROP POLICY IF EXISTS incidents_update_owner_or_admin ON public.incidents;
CREATE POLICY incidents_update_owner_or_admin ON public.incidents
  FOR UPDATE TO authenticated
  USING (
    app_private.is_admin()
    OR (reporter_id = (SELECT auth.uid()) AND status IN ('submitted', 'verified'))
  )
  WITH CHECK (
    app_private.is_admin()
    OR (
      reporter_id = (SELECT auth.uid())
      AND status IN ('submitted', 'cancelled')
      AND assigned_volunteer_id IS NULL
    )
  );

-- ---------------------------------------------------------------------------
-- 5. incident_updates policies
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS incident_updates_select ON public.incident_updates;
CREATE POLICY incident_updates_select ON public.incident_updates
  FOR SELECT TO authenticated
  USING (
    app_private.is_admin()
    OR (
      is_public_to_reporter = TRUE
      AND EXISTS (
        SELECT 1 FROM public.incidents i
        WHERE i.id = incident_updates.incident_id
          AND i.reporter_id = (SELECT auth.uid())
      )
    )
    OR (
      app_private.is_approved_volunteer()
      AND app_private.is_assigned_to_incident(incident_updates.incident_id)
    )
  );

DROP POLICY IF EXISTS incident_updates_insert ON public.incident_updates;
CREATE POLICY incident_updates_insert ON public.incident_updates
  FOR INSERT TO authenticated
  WITH CHECK (
    author_id = (SELECT auth.uid())
    AND (
      app_private.is_admin()
      OR EXISTS (
        SELECT 1 FROM public.incidents i
        WHERE i.id = incident_updates.incident_id
          AND i.reporter_id = (SELECT auth.uid())
      )
      OR (
        app_private.is_approved_volunteer()
        AND app_private.is_assigned_to_incident(incident_updates.incident_id)
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 6. assignments policies (mutations strictly via transactional RPC / Edge Functions)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS assignments_select ON public.assignments;
CREATE POLICY assignments_select ON public.assignments
  FOR SELECT TO authenticated
  USING (
    volunteer_id = (SELECT auth.uid())
    OR app_private.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.incidents i
      WHERE i.id = assignments.incident_id
        AND i.reporter_id = (SELECT auth.uid())
    )
  );

-- ---------------------------------------------------------------------------
-- 7. notifications policies
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR app_private.is_admin());

DROP POLICY IF EXISTS notifications_update_own ON public.notifications;
CREATE POLICY notifications_update_own ON public.notifications
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- ---------------------------------------------------------------------------
-- 8. audit_logs policies (admin read-only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS audit_logs_select_admin ON public.audit_logs;
CREATE POLICY audit_logs_select_admin ON public.audit_logs
  FOR SELECT TO authenticated
  USING (app_private.is_admin());
-- AI used: GitHub Copilot
