// RESCUE MAP — Edge Function: create-sos (POST)
// Authenticates citizen, validates REAL GPS/manual coordinates (never fakes Pokhara coords),
// creates the SOS incident atomically, notifies admins & eligible approved volunteers.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import {
  authenticateRequest,
  enforceRateLimit,
  isValidCoordinatePair,
  sanitizeText,
} from "../_shared/auth.ts";
import { dispatchVolunteerNotifications } from "../_shared/notify.ts";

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

    // Rate limit: max 5 SOS requests per 10 minutes per user to prevent abuse
    const allowed = await enforceRateLimit(adminClient, `sos:${user.id}`, 5, 600);
    if (!allowed) {
      return errorResponse(
        "Too many SOS submissions in a short period. If you are in immediate danger, call 100 (Police), 102 (Ambulance), or 101 (Fire) directly.",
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

    const latitude = payload.latitude;
    const longitude = payload.longitude;

    if (!isValidCoordinatePair(latitude, longitude)) {
      return errorResponse(
        "Valid latitude and longitude coordinates are required to submit an SOS. Please enable GPS or select your location manually on the map.",
        400,
        "INVALID_COORDINATES"
      );
    }

    const accuracyRaw = payload.accuracy_meters;
    const accuracyMeters =
      typeof accuracyRaw === "number" && Number.isFinite(accuracyRaw) && accuracyRaw >= 0
        ? Math.min(accuracyRaw, 100000)
        : null;

    const capturedAtRaw = payload.captured_at;
    let capturedAtIso: string | null = null;
    if (typeof capturedAtRaw === "string" || typeof capturedAtRaw === "number") {
      const parsed = new Date(capturedAtRaw);
      if (!Number.isNaN(parsed.getTime())) {
        capturedAtIso = parsed.toISOString();
      }
    }

    const locationSource = payload.location_source === "manual" ? "manual" : "gps";
    const approximateLocation =
      sanitizeText(payload.approximate_location, 180) ??
      `${(latitude as number).toFixed(5)}, ${(longitude as number).toFixed(5)}`;
    const note = sanitizeText(payload.note, 500);

    // SOS priority policy: default 'critical', allow configured 'high' if explicitly specified by policy
    const policyPriority = Deno.env.get("SOS_DEFAULT_PRIORITY") === "high" ? "high" : "critical";

    const { data: txResult, error: txError } = await adminClient.rpc("create_sos_incident_tx", {
      p_reporter_id: user.id,
      p_latitude: latitude,
      p_longitude: longitude,
      p_gps_accuracy_meters: accuracyMeters,
      p_location_captured_at: capturedAtIso,
      p_approximate_location: approximateLocation,
      p_note: note,
      p_sos_priority: policyPriority,
      p_location_source: locationSource,
    });

    if (txError || !txResult) {
      console.error("create_sos_incident_tx failed:", txError?.message);
      return errorResponse("Failed to save your SOS report. Please try again or call emergency services directly.", 500, "DB_ERROR");
    }

    // Notify eligible approved volunteers (non-blocking if none available yet)
    let volunteerNotifySummary = { notified_count: 0, skipped_duplicate_or_ineligible: 0 };
    try {
      volunteerNotifySummary = await dispatchVolunteerNotifications(
        adminClient,
        txResult.incident_id
      );
    } catch (notifyErr) {
      console.error("Volunteer notification dispatch error:", notifyErr);
    }

    return jsonResponse(
      {
        ok: true,
        ...txResult,
        volunteers_notified: volunteerNotifySummary.notified_count,
        disclaimer:
          "Your SOS has been submitted to RESCUE MAP. This does not mean emergency services have been dispatched. If you are in immediate danger, call the relevant emergency service directly.",
      },
      201
    );
  } catch (err) {
    console.error("create-sos unexpected error:", err);
    return errorResponse("Unexpected server error while creating SOS.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
