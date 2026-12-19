// RESCUE MAP — Edge Function: update-response-status (POST)
// Enforces valid assignment status transitions (accepted -> responding -> arrived -> completed)
// with atomic timestamps, timeline update, citizen notification, and audit logging.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import { authenticateRequest, getApprovedVolunteer, sanitizeText } from "../_shared/auth.ts";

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
    const isAdmin = role === "admin";

    if (!isAdmin) {
      const volCheck = await getApprovedVolunteer(adminClient, user.id);
      if (!volCheck.volunteer) {
        return errorResponse(volCheck.error ?? "Approved volunteer status required.", 403, "NOT_APPROVED");
      }
    }

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return errorResponse("Invalid JSON request body.", 400, "INVALID_JSON");
    }

    const assignmentId = typeof payload.assignment_id === "string" ? payload.assignment_id.trim() : "";
    const newStatus = typeof payload.response_status === "string" ? payload.response_status.trim() : "";
    const notes = sanitizeText(payload.notes, 400);

    if (!assignmentId || !newStatus) {
      return errorResponse("assignment_id and response_status are required.", 400, "MISSING_FIELDS");
    }

    const { data: txResult, error: txError } = await adminClient.rpc(
      "update_assignment_status_tx",
      {
        p_assignment_id: assignmentId,
        p_actor_id: user.id,
        p_new_status: newStatus,
        p_notes: notes,
        p_is_admin: isAdmin,
      }
    );

    if (txError || !txResult) {
      console.error("update_assignment_status_tx error:", txError?.message);
      return errorResponse("Failed to update response status.", 500, "DB_ERROR");
    }

    if (!txResult.ok) {
      const status =
        txResult.code === "FORBIDDEN"
          ? 403
          : txResult.code === "NOT_FOUND"
          ? 404
          : txResult.code === "INVALID_TRANSITION"
          ? 409
          : 400;
      return errorResponse(txResult.error ?? "Could not update status.", status, txResult.code);
    }

    return jsonResponse({ ok: true, assignment: txResult });
  } catch (err) {
    console.error("update-response-status error:", err);
    return errorResponse("Unexpected error updating response status.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
