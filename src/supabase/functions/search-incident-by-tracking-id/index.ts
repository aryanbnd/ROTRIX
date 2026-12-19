// RESCUE MAP — Edge Function: search-incident-by-tracking-id (POST)
// Strictly authenticates volunteer, verifies approval, rate-limits lookups,
// and returns ONLY authorized fields without allowing private incident enumeration.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import {
  authenticateRequest,
  getApprovedVolunteer,
  enforceRateLimit,
  normalizeTrackingId,
  TRACKING_ID_REGEX,
  haversineKm,
  isValidCoordinatePair,
} from "../_shared/auth.ts";

const GENERIC_NOT_FOUND =
  "Incident not found or you do not have permission to view it.";

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  const methodErr = requirePost(req);
  if (methodErr) return methodErr;

  try {
    const auth = await authenticateRequest(req);
    if (!auth.ctx) {
      return errorResponse(auth.error ?? "Authentication required.", auth.status ?? 401, "UNAUTHORIZED");
    }

    const { user, role, adminClient } = auth.ctx;

    // Only approved volunteers or admins can use volunteer tracking ID search
    let volunteerLat: number | null = null;
    let volunteerLng: number | null = null;
    if (role !== "admin") {
      const volCheck = await getApprovedVolunteer(adminClient, user.id);
      if (!volCheck.volunteer) {
        return errorResponse(
          "Only approved volunteers can search incidents by tracking ID.",
          403,
          "NOT_APPROVED"
        );
      }
      if (
        volCheck.volunteer.location_sharing &&
        isValidCoordinatePair(volCheck.volunteer.current_lat, volCheck.volunteer.current_lng)
      ) {
        volunteerLat = volCheck.volunteer.current_lat;
        volunteerLng = volCheck.volunteer.current_lng;
      }
    }

    // Rate limit: max 20 tracking ID lookups per 5 minutes per user
    const allowed = await enforceRateLimit(adminClient, `search:${user.id}`, 20, 300);
    if (!allowed) {
      return errorResponse(
        "Too many search requests. Please wait a moment before trying again.",
        429,
        "RATE_LIMITED"
      );
    }

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return errorResponse("Invalid JSON request body.", 400, "INVALID_JSON");
    }

    const trackingId = normalizeTrackingId(payload.tracking_id);
    if (!TRACKING_ID_REGEX.test(trackingId)) {
      return errorResponse(
        "Invalid tracking ID format. Expected format: RM-YYYY-XXXXXX (e.g. RM-2026-123456).",
        400,
        "INVALID_TRACKING_ID"
      );
    }

    const { data: incident, error: incErr } = await adminClient
      .from("incidents")
      .select(
        "id, tracking_id, category, severity, status, source, is_sos, sos_priority, title, description, latitude, longitude, gps_accuracy_meters, location_captured_at, approximate_location, address_details, people_affected, contact_phone, is_private, assigned_volunteer_id, created_at, updated_at"
      )
      .eq("tracking_id", trackingId)
      .maybeSingle();

    if (incErr || !incident) {
      return errorResponse(GENERIC_NOT_FOUND, 404, "NOT_FOUND");
    }

    const isAdmin = role === "admin";
    const isAssignedToMe = incident.assigned_volunteer_id === user.id;
    const isOpenAndEligible =
      !incident.is_private &&
      ["submitted", "verified"].includes(incident.status) &&
      !incident.assigned_volunteer_id;

    if (!isAdmin && !isAssignedToMe && !isOpenAndEligible) {
      // Do NOT disclose whether a private or other-volunteer incident exists
      return errorResponse(GENERIC_NOT_FOUND, 404, "NOT_FOUND");
    }

    // Fetch assignment record if assigned to me or admin
    let assignment: Record<string, unknown> | null = null;
    if (isAdmin || isAssignedToMe) {
      const { data: assignRow } = await adminClient
        .from("assignments")
        .select("id, volunteer_id, response_status, notes, accepted_at, responded_at, arrived_at, completed_at")
        .eq("incident_id", incident.id)
        .neq("response_status", "cancelled")
        .maybeSingle();
      assignment = assignRow ?? null;
    }

    const distanceKm =
      volunteerLat !== null &&
      volunteerLng !== null &&
      isValidCoordinatePair(incident.latitude, incident.longitude)
        ? haversineKm(volunteerLat, volunteerLng, incident.latitude, incident.longitude)
        : null;

    // Return private contact phone & exact address ONLY to assigned volunteer or admin
    const authorizedResponse: Record<string, unknown> = {
      id: incident.id,
      tracking_id: incident.tracking_id,
      category: incident.category,
      severity: incident.severity,
      status: incident.status,
      source: incident.source,
      is_sos: incident.is_sos,
      sos_priority: incident.sos_priority,
      title: incident.title,
      description: incident.description,
      latitude: incident.latitude,
      longitude: incident.longitude,
      gps_accuracy_meters: incident.gps_accuracy_meters,
      location_captured_at: incident.location_captured_at,
      approximate_location: incident.approximate_location,
      people_affected: incident.people_affected,
      created_at: incident.created_at,
      updated_at: incident.updated_at,
      approx_distance_km: distanceKm,
      can_accept: isOpenAndEligible && !isAdmin,
      is_assigned_to_me: isAssignedToMe,
      assignment,
    };

    if (isAdmin || isAssignedToMe) {
      authorizedResponse.address_details = incident.address_details;
      authorizedResponse.contact_phone = incident.contact_phone;
    }

    // Audit lookup
    await adminClient.from("audit_logs").insert({
      actor_id: user.id,
      actor_role: role,
      action: "tracking_id_lookup",
      entity_type: "incident",
      entity_id: incident.id,
      details: { tracking_id: trackingId, assigned_to_actor: isAssignedToMe },
    });

    return jsonResponse({ ok: true, incident: authorizedResponse });
  } catch (err) {
    console.error("search-incident-by-tracking-id error:", err);
    return errorResponse("Unexpected server error while searching incident.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
