// RESCUE MAP — Edge Function: notify-eligible-volunteers (POST)
// Dispatches deduplicated, privacy-safe notifications to approved, available volunteers
// respecting category filters, notification preferences, and optional response radius.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import { authenticateRequest } from "../_shared/auth.ts";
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

    const { user, role, adminClient } = auth.ctx;

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return errorResponse("Invalid JSON request body.", 400, "INVALID_JSON");
    }

    const incidentId = typeof payload.incident_id === "string" ? payload.incident_id.trim() : "";
    if (!incidentId) {
      return errorResponse("incident_id is required.", 400, "MISSING_INCIDENT_ID");
    }

    // Only admin OR the reporter who just created their own incident can trigger dispatch
    if (role !== "admin") {
      const { data: incident } = await adminClient
        .from("incidents")
        .select("id, reporter_id")
        .eq("id", incidentId)
        .maybeSingle();

      if (!incident || incident.reporter_id !== user.id) {
        return errorResponse("You are not authorized to dispatch alerts for this incident.", 403, "FORBIDDEN");
      }
    }

    const result = await dispatchVolunteerNotifications(adminClient, incidentId);
    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    console.error("notify-eligible-volunteers error:", err);
    return errorResponse("Failed to dispatch volunteer notifications.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
