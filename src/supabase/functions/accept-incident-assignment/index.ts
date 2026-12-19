// RESCUE MAP — Edge Function: accept-incident-assignment (POST)
// Verifies approved volunteer & availability, executes atomic row-locked DB transaction
// so two volunteers can NEVER accept the same incident simultaneously.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import { authenticateRequest, getApprovedVolunteer, enforceRateLimit } from "../_shared/auth.ts";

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

    const allowed = await enforceRateLimit(adminClient, `accept:${user.id}`, 15, 60);
    if (!allowed) {
      return errorResponse("Too many requests. Please slow down.", 429, "RATE_LIMITED");
    }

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

    const { data: txResult, error: txError } = await adminClient.rpc(
      "accept_incident_assignment_tx",
      {
        p_incident_id: incidentId,
        p_volunteer_id: user.id,
      }
    );

    if (txError || !txResult) {
      console.error("accept_incident_assignment_tx error:", txError?.message);
      return errorResponse("Failed to accept assignment.", 500, "DB_ERROR");
    }

    if (!txResult.ok) {
      const status =
        txResult.code === "ALREADY_ASSIGNED" || txResult.code === "ALREADY_HANDLED"
          ? 409
          : txResult.code === "NOT_APPROVED" || txResult.code === "FORBIDDEN"
          ? 403
          : txResult.code === "NOT_FOUND"
          ? 404
          : 400;
      return errorResponse(txResult.error ?? "Could not accept assignment.", status, txResult.code);
    }

    return jsonResponse({ ok: true, assignment: txResult }, 201);
  } catch (err) {
    console.error("accept-incident-assignment error:", err);
    return errorResponse("Unexpected error while accepting assignment.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
