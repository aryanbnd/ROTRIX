-- =============================================================================
-- RESCUE MAP — Migration 007: Advanced SOS, Volunteer Coordination & Navigation
-- Extends incidents, volunteer_profiles, and notifications with SOS telemetry,
-- location sharing, availability, response radius, delivery tracking,
-- transactional assignment locking, and rate limiting.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Extend incidents table
-- ---------------------------------------------------------------------------
ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS is_sos BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS gps_accuracy_meters DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS location_captured_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sos_priority TEXT;

ALTER TABLE public.incidents
  DROP CONSTRAINT IF EXISTS incidents_source_check,
  ADD CONSTRAINT incidents_source_check
    CHECK (source IN ('manual', 'sos', 'admin', 'api'));

ALTER TABLE public.incidents
  DROP CONSTRAINT IF EXISTS incidents_gps_accuracy_check,
  ADD CONSTRAINT incidents_gps_accuracy_check
    CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters >= 0);

ALTER TABLE public.incidents
  DROP CONSTRAINT IF EXISTS incidents_sos_priority_check,
  ADD CONSTRAINT incidents_sos_priority_check
    CHECK (sos_priority IS NULL OR sos_priority IN ('high', 'critical'));

-- ---------------------------------------------------------------------------
-- 2. Extend volunteer_profiles table
-- ---------------------------------------------------------------------------
ALTER TABLE public.volunteer_profiles
  ADD COLUMN IF NOT EXISTS availability_status TEXT NOT NULL DEFAULT 'offline',
  ADD COLUMN IF NOT EXISTS location_sharing BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_location_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS response_radius_km NUMERIC,
  ADD COLUMN IF NOT EXISTS notification_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE public.volunteer_profiles
  DROP CONSTRAINT IF EXISTS volunteer_profiles_availability_check,
  ADD CONSTRAINT volunteer_profiles_availability_check
    CHECK (availability_status IN ('offline', 'available', 'busy'));

ALTER TABLE public.volunteer_profiles
  DROP CONSTRAINT IF EXISTS volunteer_profiles_radius_check,
  ADD CONSTRAINT volunteer_profiles_radius_check
    CHECK (response_radius_km IS NULL OR (response_radius_km > 0 AND response_radius_km <= 500));

-- ---------------------------------------------------------------------------
-- 3. Extend notifications table
-- ---------------------------------------------------------------------------
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS incident_id UUID,
  ADD COLUMN IF NOT EXISTS assignment_id UUID,
  ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT 'delivered',
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_incident_id_fkey,
  ADD CONSTRAINT notifications_incident_id_fkey
    FOREIGN KEY (incident_id) REFERENCES public.incidents(id) ON DELETE CASCADE;

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_assignment_id_fkey,
  ADD CONSTRAINT notifications_assignment_id_fkey
    FOREIGN KEY (assignment_id) REFERENCES public.assignments(id) ON DELETE SET NULL;

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_priority_check,
  ADD CONSTRAINT notifications_priority_check
    CHECK (priority IN ('low', 'normal', 'high', 'critical'));

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_delivery_status_check,
  ADD CONSTRAINT notifications_delivery_status_check
    CHECK (delivery_status IN ('pending', 'delivered', 'failed', 'suppressed'));

-- Deduplication partial unique index for incident alerts per volunteer
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_incident_user_alert
  ON public.notifications (user_id, incident_id, type)
  WHERE incident_id IS NOT NULL AND type IN ('emergency_alert', 'sos_alert');

-- ---------------------------------------------------------------------------
-- 4. Performance indexes for SOS, eligible volunteers & unread notifications
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_incidents_sos_active
  ON public.incidents (is_sos, sos_priority, created_at DESC)
  WHERE is_sos = TRUE AND status NOT IN ('resolved', 'rejected', 'cancelled');

CREATE INDEX IF NOT EXISTS idx_incidents_coords
  ON public.incidents (latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_volunteer_profiles_eligible
  ON public.volunteer_profiles (approval_status, availability_status, notification_enabled)
  WHERE approval_status = 'approved' AND availability_status = 'available' AND notification_enabled = TRUE;

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON public.notifications (user_id, created_at DESC)
  WHERE is_read = FALSE;

-- ---------------------------------------------------------------------------
-- 5. Update apply_for_volunteer to persist response_radius_km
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
  v_radius NUMERIC;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_cats := COALESCE(
    NULLIF(p_service_categories, ARRAY[]::TEXT[]),
    ARRAY['road_accident', 'medical', 'fire', 'flood', 'landslide', 'rescue', 'sos_unknown']::TEXT[]
  );
  v_radius := CASE
    WHEN p_response_radius_km IS NULL THEN 15
    ELSE greatest(1, least(500, p_response_radius_km))
  END;

  UPDATE public.profiles
  SET
    full_name = COALESCE(NULLIF(trim(p_full_name), ''), full_name),
    phone = COALESCE(NULLIF(trim(p_phone), ''), phone)
  WHERE id = v_uid;

  INSERT INTO public.volunteer_profiles (
    user_id,
    approval_status,
    availability_status,
    organization,
    skills_summary,
    service_categories,
    service_area_label,
    response_radius_km,
    notification_enabled
  )
  VALUES (
    v_uid,
    'pending',
    'offline',
    NULLIF(trim(p_organization), ''),
    NULLIF(trim(p_skills_summary), ''),
    v_cats,
    COALESCE(NULLIF(trim(p_service_area_label), ''), 'Pokhara, Nepal'),
    v_radius,
    TRUE
  )
  ON CONFLICT (user_id) DO UPDATE SET
    organization = COALESCE(EXCLUDED.organization, public.volunteer_profiles.organization),
    skills_summary = COALESCE(EXCLUDED.skills_summary, public.volunteer_profiles.skills_summary),
    service_categories = EXCLUDED.service_categories,
    service_area_label = EXCLUDED.service_area_label,
    response_radius_km = EXCLUDED.response_radius_km
  RETURNING * INTO v_vp;

  INSERT INTO public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  VALUES (
    v_uid,
    'citizen',
    'volunteer_application_submitted',
    'volunteer_profile',
    v_vp.id,
    jsonb_build_object(
      'service_area_label', v_vp.service_area_label,
      'response_radius_km', v_vp.response_radius_km,
      'status', v_vp.approval_status
    )
  );

  INSERT INTO public.notifications (user_id, type, title, body, priority, delivery_status, metadata)
  SELECT
    p.id,
    'verification',
    'New Volunteer Application',
    COALESCE(NULLIF(trim(p_full_name), ''), 'An applicant') || ' requested volunteer verification.',
    'normal',
    'delivered',
    jsonb_build_object('volunteer_profile_id', v_vp.id, 'applicant_user_id', v_uid)
  FROM public.profiles p
  WHERE p.role = 'admin';

  RETURN jsonb_build_object(
    'volunteer_profile_id', v_vp.id,
    'approval_status', v_vp.approval_status
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Admin-only volunteer review RPC (keeps profiles.role synced with approval)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_review_volunteer(
  p_volunteer_profile_id UUID,
  p_decision TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id UUID := (SELECT auth.uid());
  v_vp public.volunteer_profiles;
BEGIN
  IF v_admin_id IS NULL OR NOT app_private.is_admin() THEN
    RAISE EXCEPTION 'Administrator authorization required';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid review decision: %', p_decision;
  END IF;

  UPDATE public.volunteer_profiles
  SET
    approval_status = p_decision,
    verification_notes = NULLIF(trim(p_notes), ''),
    reviewed_by = v_admin_id,
    reviewed_at = timezone('utc', now()),
    availability_status = CASE WHEN p_decision <> 'approved' THEN 'offline' ELSE availability_status END,
    location_sharing = CASE WHEN p_decision <> 'approved' THEN FALSE ELSE location_sharing END
  WHERE id = p_volunteer_profile_id
  RETURNING * INTO v_vp;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Volunteer profile not found';
  END IF;

  -- Sync profiles.role only when approving (never demote an admin)
  IF p_decision = 'approved' THEN
    UPDATE public.profiles
    SET role = 'volunteer'
    WHERE id = v_vp.user_id AND role <> 'admin';
  ELSIF p_decision IN ('rejected', 'suspended') THEN
    UPDATE public.profiles
    SET role = 'citizen'
    WHERE id = v_vp.user_id AND role = 'volunteer';
  END IF;

  INSERT INTO public.notifications (user_id, type, title, body, priority, delivery_status, metadata)
  VALUES (
    v_vp.user_id,
    'verification',
    CASE p_decision
      WHEN 'approved' THEN 'Volunteer Account Approved'
      WHEN 'rejected' THEN 'Volunteer Application Update'
      ELSE 'Volunteer Account Suspended'
    END,
    CASE p_decision
      WHEN 'approved' THEN 'Your volunteer account has been approved by an administrator. You can now access emergency alerts and accept assignments.'
      WHEN 'rejected' THEN 'Your volunteer application was not approved at this time.' || COALESCE(' Note: ' || NULLIF(trim(p_notes), ''), '')
      ELSE 'Your volunteer access has been suspended.' || COALESCE(' Note: ' || NULLIF(trim(p_notes), ''), '')
    END,
    CASE p_decision WHEN 'approved' THEN 'high' ELSE 'normal' END,
    'delivered',
    jsonb_build_object('decision', p_decision, 'volunteer_profile_id', v_vp.id)
  );

  INSERT INTO public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  VALUES (
    v_admin_id,
    'admin',
    'volunteer_' || p_decision,
    'volunteer_profile',
    v_vp.id,
    jsonb_build_object('target_user_id', v_vp.user_id, 'notes', p_notes)
  );

  RETURN jsonb_build_object(
    'volunteer_profile_id', v_vp.id,
    'approval_status', v_vp.approval_status,
    'user_id', v_vp.user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_volunteer(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_volunteer(UUID, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Rate limit helper (service_role only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_key TEXT,
  p_max_requests INTEGER,
  p_window_seconds INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bucket TIMESTAMPTZ;
  v_count INTEGER;
BEGIN
  v_bucket := to_timestamp(
    floor(extract(epoch FROM timezone('utc', now())) / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.rate_limits (key, window_start, request_count)
  VALUES (p_key, v_bucket, 1)
  ON CONFLICT (key, window_start)
  DO UPDATE SET request_count = public.rate_limits.request_count + 1
  RETURNING request_count INTO v_count;

  -- Light opportunistic cleanup of stale buckets older than 2 hours
  DELETE FROM public.rate_limits
  WHERE window_start < timezone('utc', now()) - INTERVAL '2 hours';

  RETURN v_count <= p_max_requests;
END;
$$;

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. Atomic SOS Incident Creation Transaction (service_role via Edge Function)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_sos_incident_tx(
  p_reporter_id UUID,
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_gps_accuracy_meters DOUBLE PRECISION,
  p_location_captured_at TIMESTAMPTZ,
  p_approximate_location TEXT,
  p_note TEXT DEFAULT NULL,
  p_sos_priority TEXT DEFAULT 'critical',
  p_location_source TEXT DEFAULT 'gps'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tracking_id TEXT;
  v_incident public.incidents;
  v_priority TEXT;
BEGIN
  IF p_reporter_id IS NULL THEN
    RAISE EXCEPTION 'Reporter ID required';
  END IF;

  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Valid latitude and longitude are required';
  END IF;

  v_priority := CASE WHEN p_sos_priority = 'high' THEN 'high' ELSE 'critical' END;
  v_tracking_id := public.generate_tracking_id();

  INSERT INTO public.incidents (
    tracking_id,
    reporter_id,
    category,
    severity,
    status,
    source,
    is_sos,
    sos_priority,
    title,
    description,
    latitude,
    longitude,
    gps_accuracy_meters,
    location_captured_at,
    location_updated_at,
    approximate_location,
    is_private
  )
  VALUES (
    v_tracking_id,
    p_reporter_id,
    'sos_unknown',
    v_priority,
    'submitted',
    'sos',
    TRUE,
    v_priority,
    'Emergency SOS Alert',
    COALESCE(
      NULLIF(trim(p_note), ''),
      'Emergency SOS triggered by citizen (' || COALESCE(p_location_source, 'gps') || ' location provided). Verify details and respond carefully.'
    ),
    p_latitude,
    p_longitude,
    p_gps_accuracy_meters,
    COALESCE(p_location_captured_at, timezone('utc', now())),
    timezone('utc', now()),
    COALESCE(NULLIF(trim(p_approximate_location), ''), 'Coordinates shared via SOS'),
    FALSE
  )
  RETURNING * INTO v_incident;

  INSERT INTO public.incident_updates (
    incident_id,
    author_id,
    status_from,
    status_to,
    message,
    is_public_to_reporter
  )
  VALUES (
    v_incident.id,
    p_reporter_id,
    NULL,
    'submitted',
    'SOS received by RESCUE MAP. Reminder: this does not mean emergency services have been dispatched.',
    TRUE
  );

  -- Notify all administrators immediately
  INSERT INTO public.notifications (
    user_id,
    incident_id,
    type,
    title,
    body,
    priority,
    delivery_status,
    metadata
  )
  SELECT
    p.id,
    v_incident.id,
    'sos_alert',
    'NEW SOS ALERT — ' || upper(v_priority),
    'Tracking ID: ' || v_incident.tracking_id || ' • ' || v_incident.approximate_location,
    v_priority,
    'delivered',
    jsonb_build_object(
      'tracking_id', v_incident.tracking_id,
      'category', v_incident.category,
      'severity', v_incident.severity,
      'is_sos', TRUE,
      'approximate_location', v_incident.approximate_location
    )
  FROM public.profiles p
  WHERE p.role = 'admin'
  ON CONFLICT DO NOTHING;

  -- Confirm submission to reporter
  INSERT INTO public.notifications (
    user_id,
    incident_id,
    type,
    title,
    body,
    priority,
    delivery_status,
    metadata
  )
  VALUES (
    p_reporter_id,
    v_incident.id,
    'status_update',
    'SOS Received — ' || v_incident.tracking_id,
    'Your SOS has been logged on RESCUE MAP. If you are in immediate danger, contact emergency services directly (100 / 102 / 101).',
    v_priority,
    'delivered',
    jsonb_build_object('tracking_id', v_incident.tracking_id, 'status', 'submitted')
  );

  INSERT INTO public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  VALUES (
    p_reporter_id,
    'citizen',
    'sos_created',
    'incident',
    v_incident.id,
    jsonb_build_object(
      'tracking_id', v_incident.tracking_id,
      'sos_priority', v_priority,
      'location_source', p_location_source,
      'has_accuracy', p_gps_accuracy_meters IS NOT NULL
    )
  );

  RETURN jsonb_build_object(
    'incident_id', v_incident.id,
    'tracking_id', v_incident.tracking_id,
    'status', v_incident.status,
    'severity', v_incident.severity,
    'sos_priority', v_incident.sos_priority,
    'latitude', v_incident.latitude,
    'longitude', v_incident.longitude,
    'gps_accuracy_meters', v_incident.gps_accuracy_meters,
    'approximate_location', v_incident.approximate_location,
    'created_at', v_incident.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_sos_incident_tx(UUID, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sos_incident_tx(UUID, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- ---------------------------------------------------------------------------
-- 9. Atomic Assignment Acceptance Transaction (PREVENTS RACE CONDITIONS!)
-- Uses SELECT ... FOR UPDATE on the incidents row + partial unique index.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_incident_assignment_tx(
  p_incident_id UUID,
  p_volunteer_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_incident public.incidents;
  v_vp public.volunteer_profiles;
  v_assignment public.assignments;
  v_volunteer_name TEXT;
BEGIN
  -- 1. Verify volunteer approval & availability
  SELECT * INTO v_vp
  FROM public.volunteer_profiles
  WHERE user_id = p_volunteer_id;

  IF NOT FOUND OR v_vp.approval_status <> 'approved' THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_APPROVED', 'error', 'Only approved volunteers may accept assignments.');
  END IF;

  IF v_vp.availability_status = 'offline' THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'UNAVAILABLE', 'error', 'Set your availability status to Available before accepting an incident.');
  END IF;

  -- 2. Acquire exclusive row lock on the incident (short critical section!)
  SELECT * INTO v_incident
  FROM public.incidents
  WHERE id = p_incident_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'error', 'Incident not found or not available.');
  END IF;

  IF v_incident.is_private THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'FORBIDDEN', 'error', 'Incident not found or not available.');
  END IF;

  IF v_incident.status NOT IN ('submitted', 'verified') THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'ALREADY_HANDLED', 'error', 'This incident is no longer available for assignment.');
  END IF;

  IF v_incident.assigned_volunteer_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'ALREADY_ASSIGNED', 'error', 'Another volunteer has already accepted this incident.');
  END IF;

  -- 3. Create assignment (also protected by uq_assignments_one_active_per_incident)
  BEGIN
    INSERT INTO public.assignments (incident_id, volunteer_id, response_status, accepted_at)
    VALUES (p_incident_id, p_volunteer_id, 'accepted', timezone('utc', now()))
    RETURNING * INTO v_assignment;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'ALREADY_ASSIGNED', 'error', 'Another volunteer has already accepted this incident.');
  END;

  -- 4. Update incident status & assigned volunteer
  UPDATE public.incidents
  SET
    status = 'assigned',
    assigned_volunteer_id = p_volunteer_id
  WHERE id = p_incident_id
  RETURNING * INTO v_incident;

  SELECT full_name INTO v_volunteer_name FROM public.profiles WHERE id = p_volunteer_id;

  -- 5. Add incident timeline update
  INSERT INTO public.incident_updates (
    incident_id,
    author_id,
    status_from,
    status_to,
    message,
    is_public_to_reporter
  )
  VALUES (
    p_incident_id,
    p_volunteer_id,
    'submitted',
    'assigned',
    'A verified volunteer has accepted your request and is preparing to respond.',
    TRUE
  );

  -- 6. Notify citizen (without exposing volunteer's private info)
  INSERT INTO public.notifications (
    user_id,
    incident_id,
    assignment_id,
    type,
    title,
    body,
    priority,
    delivery_status,
    metadata
  )
  VALUES (
    v_incident.reporter_id,
    p_incident_id,
    v_assignment.id,
    'assignment_update',
    'Volunteer Accepted — ' || v_incident.tracking_id,
    'An approved volunteer has accepted your incident. They have not confirmed arrival yet.',
    CASE WHEN v_incident.severity IN ('critical', 'high') THEN v_incident.severity ELSE 'normal' END,
    'delivered',
    jsonb_build_object('tracking_id', v_incident.tracking_id, 'status', 'assigned')
  );

  -- 7. Notify administrators
  INSERT INTO public.notifications (
    user_id,
    incident_id,
    assignment_id,
    type,
    title,
    body,
    priority,
    delivery_status,
    metadata
  )
  SELECT
    p.id,
    p_incident_id,
    v_assignment.id,
    'assignment_update',
    'Assignment Accepted — ' || v_incident.tracking_id,
    COALESCE(v_volunteer_name, 'Approved volunteer') || ' accepted incident ' || v_incident.tracking_id || '.',
    CASE WHEN v_incident.severity = 'critical' THEN 'high' ELSE 'normal' END,
    'delivered',
    jsonb_build_object('tracking_id', v_incident.tracking_id, 'volunteer_id', p_volunteer_id)
  FROM public.profiles p
  WHERE p.role = 'admin';

  -- 8. Write audit log
  INSERT INTO public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  VALUES (
    p_volunteer_id,
    'volunteer',
    'assignment_accepted',
    'assignment',
    v_assignment.id,
    jsonb_build_object('incident_id', p_incident_id, 'tracking_id', v_incident.tracking_id)
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'assignment_id', v_assignment.id,
    'incident_id', v_incident.id,
    'tracking_id', v_incident.tracking_id,
    'status', v_incident.status,
    'response_status', v_assignment.response_status,
    'accepted_at', v_assignment.accepted_at,
    'latitude', v_incident.latitude,
    'longitude', v_incident.longitude,
    'approximate_location', v_incident.approximate_location,
    'category', v_incident.category,
    'severity', v_incident.severity
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_incident_assignment_tx(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_incident_assignment_tx(UUID, UUID) TO service_role;

-- ---------------------------------------------------------------------------
-- 10. Atomic Response Status Update Transaction (enforces valid transitions)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_assignment_status_tx(
  p_assignment_id UUID,
  p_actor_id UUID,
  p_new_status TEXT,
  p_notes TEXT DEFAULT NULL,
  p_is_admin BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_assignment public.assignments;
  v_incident public.incidents;
  v_old_status TEXT;
  v_incident_new_status TEXT;
  v_valid BOOLEAN := FALSE;
  v_citizen_msg TEXT;
BEGIN
  IF p_new_status NOT IN ('responding', 'arrived', 'completed', 'cancelled') THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'INVALID_STATUS', 'error', 'Invalid response status.');
  END IF;

  SELECT * INTO v_assignment
  FROM public.assignments
  WHERE id = p_assignment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'error', 'Assignment not found.');
  END IF;

  IF NOT p_is_admin AND v_assignment.volunteer_id <> p_actor_id THEN
    RETURN jsonb_build_object('ok', FALSE, 'code', 'FORBIDDEN', 'error', 'You are not authorized to update this assignment.');
  END IF;

  v_old_status := v_assignment.response_status;

  -- Strict transition graph
  v_valid := CASE v_old_status
    WHEN 'accepted'   THEN p_new_status IN ('responding', 'cancelled')
    WHEN 'responding' THEN p_new_status IN ('arrived', 'completed', 'cancelled')
    WHEN 'arrived'    THEN p_new_status IN ('completed')
    ELSE FALSE
  END;

  IF NOT v_valid THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'code', 'INVALID_TRANSITION',
      'error', 'Cannot change status from "' || v_old_status || '" to "' || p_new_status || '".'
    );
  END IF;

  UPDATE public.assignments
  SET
    response_status = p_new_status,
    notes = COALESCE(NULLIF(trim(p_notes), ''), notes),
    responded_at = CASE WHEN p_new_status = 'responding' THEN COALESCE(responded_at, timezone('utc', now())) ELSE responded_at END,
    arrived_at   = CASE WHEN p_new_status = 'arrived'    THEN COALESCE(arrived_at, timezone('utc', now()))   ELSE arrived_at END,
    completed_at = CASE WHEN p_new_status = 'completed'  THEN COALESCE(completed_at, timezone('utc', now())) ELSE completed_at END,
    cancelled_at = CASE WHEN p_new_status = 'cancelled'  THEN COALESCE(cancelled_at, timezone('utc', now())) ELSE cancelled_at END
  WHERE id = p_assignment_id
  RETURNING * INTO v_assignment;

  v_incident_new_status := CASE p_new_status
    WHEN 'responding' THEN 'responding'
    WHEN 'arrived'    THEN 'arrived'
    WHEN 'completed'  THEN 'resolved'
    WHEN 'cancelled'  THEN 'submitted'
  END;

  UPDATE public.incidents
  SET
    status = v_incident_new_status,
    assigned_volunteer_id = CASE WHEN p_new_status = 'cancelled' THEN NULL ELSE assigned_volunteer_id END
  WHERE id = v_assignment.incident_id
  RETURNING * INTO v_incident;

  v_citizen_msg := CASE p_new_status
    WHEN 'responding' THEN 'Your assigned volunteer has confirmed they are now responding.'
    WHEN 'arrived'    THEN 'Your assigned volunteer has explicitly confirmed arrival at the location.'
    WHEN 'completed'  THEN 'Assistance has been marked completed by the responder.'
    WHEN 'cancelled'  THEN 'The assigned volunteer could not continue; your incident is open for reassignment.'
  END;

  INSERT INTO public.incident_updates (
    incident_id,
    author_id,
    status_from,
    status_to,
    message,
    is_public_to_reporter
  )
  VALUES (
    v_incident.id,
    p_actor_id,
    v_old_status,
    v_incident_new_status,
    v_citizen_msg || COALESCE(' Note: ' || NULLIF(trim(p_notes), ''), ''),
    TRUE
  );

  INSERT INTO public.notifications (
    user_id,
    incident_id,
    assignment_id,
    type,
    title,
    body,
    priority,
    delivery_status,
    metadata
  )
  VALUES (
    v_incident.reporter_id,
    v_incident.id,
    v_assignment.id,
    'status_update',
    'Incident Update — ' || v_incident.tracking_id,
    v_citizen_msg,
    CASE WHEN p_new_status = 'cancelled' THEN 'high' ELSE 'normal' END,
    'delivered',
    jsonb_build_object('tracking_id', v_incident.tracking_id, 'status', v_incident_new_status, 'response_status', p_new_status)
  );

  INSERT INTO public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  VALUES (
    p_actor_id,
    CASE WHEN p_is_admin THEN 'admin' ELSE 'volunteer' END,
    'assignment_status_' || p_new_status,
    'assignment',
    v_assignment.id,
    jsonb_build_object('incident_id', v_incident.id, 'from', v_old_status, 'to', p_new_status)
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'assignment_id', v_assignment.id,
    'incident_id', v_incident.id,
    'tracking_id', v_incident.tracking_id,
    'response_status', v_assignment.response_status,
    'incident_status', v_incident.status,
    'responded_at', v_assignment.responded_at,
    'arrived_at', v_assignment.arrived_at,
    'completed_at', v_assignment.completed_at,
    'cancelled_at', v_assignment.cancelled_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_assignment_status_tx(UUID, UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_assignment_status_tx(UUID, UUID, TEXT, TEXT, BOOLEAN) TO service_role;
-- AI used: GitHub Copilot
