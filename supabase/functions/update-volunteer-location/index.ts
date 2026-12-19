// RESCUE MAP — Edge Function: update-volunteer-location (POST)
// Explicit opt-in volunteer location sharing. Disabling immediately clears coordinates.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import {
  authenticateRequest,
  getApprovedVolunteer,
  isValidCoordinatePair,
  enforceRateLimit,
} from "../_shared/auth.ts";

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

    const { user, adminClient } = auth.ctx;

    const volCheck = await getApprovedVolunteer(adminClient, user.id);
    if (!volCheck.volunteer) {
      return errorResponse(volCheck.error ?? "Approved volunteer status required.", 403, "NOT_APPROVED");
    }

    const allowed = await enforceRateLimit(adminClient, `loc:${user.id}`, 30, 60);
    if (!allowed) {
      return errorResponse("Location updates are throttled. Please wait a few seconds.", 429, "RATE_LIMITED");
    }

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return errorResponse("Invalid JSON request body.", 400, "INVALID_JSON");
    }

    // Opt-out immediately clears stored coordinates for privacy
    if (payload.enabled === false) {
      const { error: clearErr } = await adminClient
        .from("volunteer_profiles")
        .update({
          location_sharing: false,
          current_lat: null,
          current_lng: null,
          current_accuracy_meters: null,
          last_location_at: null,
        })
        .eq("user_id", user.id);

      if (clearErr) {
        return errorResponse("Failed to stop location sharing.", 500, "DB_ERROR");
      }

      return jsonResponse({
        ok: true,
        location_sharing: false,
        cleared: true,
      });
    }

    // Must explicitly confirm sharing permission or already have it enabled
    if (payload.enabled !== true && !volCheck.volunteer.location_sharing) {
      return errorResponse(
        "Location sharing is currently disabled. Enable 'Share My Response Location' explicitly first.",
        403,
        "SHARING_DISABLED"
      );
    }

    const { latitude, longitude, accuracy_meters } = payload;
    if (!isValidCoordinatePair(latitude, longitude)) {
      return errorResponse("Valid latitude and longitude are required.", 400, "INVALID_COORDINATES");
    }

    const accuracy =
      typeof accuracy_meters === "number" && Number.isFinite(accuracy_meters) && accuracy_meters >= 0
        ? Math.min(accuracy_meters, 100000)
        : null;

    const nowIso = new Date().toISOString();
    const { error: updErr } = await adminClient
      .from("volunteer_profiles")
      .update({
        location_sharing: true,
        current_lat: latitude,
        current_lng: longitude,
        current_accuracy_meters: accuracy,
        last_location_at: nowIso,
      })
      .eq("user_id", user.id);

    if (updErr) {
      console.error("update-volunteer-location DB error:", updErr.message);
      return errorResponse("Failed to save response location.", 500, "DB_ERROR");
    }

    return jsonResponse({
      ok: true,
      location_sharing: true,
      latitude,
      longitude,
      accuracy_meters: accuracy,
      last_location_at: nowIso,
    });
  } catch (err) {
    console.error("update-volunteer-location error:", err);
    return errorResponse("Unexpected server error updating location.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
