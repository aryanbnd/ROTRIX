/**
 * RESCUE MAP — Protected Administrator Console (pages/admin.html)
 * Volunteer approvals/suspensions, incident oversight, live SOS map & audit logs.
 */
import { CONFIG } from "./config.js";
import { requireAdmin, signOutAndRedirect } from "./auth.js";
import { getSupabase } from "./supabase-client.js";
import { createInteractiveMap, buildGoogleMapsDirectionsUrl } from "./google-maps.js";
import { initAdminChat } from "./admin-chat.js";
import { isValidCoordinates } from "./location.js";
import {
  escapeHtml,
  formatCategory,
  formatStatus,
  formatTimestamp,
  severityBadgeClass,
  statusBadgeClass,
  renderConfigBannerIfNeeded,
  showToast,
} from "./utils.js";

let _mapCtrl = null;

async function loadAdminDashboard() {
  const sb = getSupabase();
  if (!sb) return;

  const { data, error } = await sb.rpc("admin_dashboard_snapshot");
  let snapshot = error ? null : (Array.isArray(data) ? data[0] : data);

  if (error || !snapshot) {
    const [volResult, profileResult, incidentResult, logResult, citizenLocationResult] = await Promise.all([
      sb
        .from("volunteer_profiles")
        .select("user_id, skills, experience_summary, availability, availability_status, notification_enabled, service_area, verification_status, verified, created_at")
        .order("created_at", { ascending: false }),
      sb
        .from("profiles")
        .select("id, full_name, email, phone"),
      sb
        .from("incidents")
        .select("id, tracking_code, title, description, category, severity, latitude, longitude, address, public_area, status, created_at")
        .order("created_at", { ascending: false })
        .limit(80),
      sb
        .from("audit_logs")
        .select("id, action, target_type, details, created_at")
        .order("created_at", { ascending: false })
        .limit(40),
      sb
        .from("citizen_live_locations")
        .select("user_id, incident_id, latitude, longitude, accuracy_meters, updated_at")
        .eq("sharing_enabled", true)
        .order("updated_at", { ascending: false }),
    ]);
    const profileById = new Map((profileResult.data || []).map((profile) => [profile.id, profile]));
    snapshot = {
      volunteers: (volResult.data || []).map((volunteer) => ({
        ...volunteer,
        id: volunteer.user_id,
        user_id: volunteer.user_id,
        full_name: profileById.get(volunteer.user_id)?.full_name || "Applicant",
        email: profileById.get(volunteer.user_id)?.email || "",
        phone: profileById.get(volunteer.user_id)?.phone || null,
      })),
      citizen_locations: (citizenLocationResult.data || []).map((location) => ({
        ...location,
        full_name: profileById.get(location.user_id)?.full_name || "Citizen",
      })),
      incidents: (incidentResult.data || []).map((incident) => ({
        ...incident,
        tracking_id: incident.tracking_code,
        is_sos: incident.severity === "critical",
        approximate_location: incident.address || incident.public_area || "Pokhara Valley",
      })),
      logs: logResult.data || [],
    };
  }

  const volunteers = (snapshot.volunteers ?? []).map((v) => ({
    id: v.user_id,
    profiles: {
      full_name: v.full_name,
      email: v.email,
      phone: v.phone,
    },
    approval_status: v.verified
      ? "approved"
      : v.verification_status === "rejected"
      ? "rejected"
      : v.verification_status === "suspended"
      ? "suspended"
      : "pending",
    availability_status:
      v.availability_status ||
      (v.availability ? "available" : "offline"),
    notification_enabled: v.notification_enabled !== false,
    organization: "—",
    skills_summary: (v.skills || []).join(", ") || v.experience_summary || "",
    service_area_label: v.service_area || "Pokhara",
    response_radius_km: 15,
  }));
  const incidents = (snapshot.incidents ?? []).map((i) => ({
    ...i,
    tracking_id: i.tracking_code || i.tracking_id,
    is_sos: i.is_sos || i.severity === "critical",
    approximate_location: i.address || i.public_area || "Pokhara Valley",
  }));
  const logs = (snapshot.logs ?? []).map((l) => ({
    ...l,
    actor_role: "admin",
    entity_type: l.target_type,
  }));

  const liveList = document.getElementById("admin-live-tracking-list");
  if (liveList) {
    const citizenLocations = snapshot.citizen_locations || [];
    const volunteerLocations = volunteers.filter((volunteer) =>
      isValidCoordinates(Number(volunteer.latitude), Number(volunteer.longitude))
    );
    const rows = [];
    citizenLocations.forEach((location) => {
      rows.push(`<strong>Citizen:</strong> ${escapeHtml(location.full_name || "Citizen")} — ${location.tracking_code ? escapeHtml(location.tracking_code) : "Active report"} — ${Number(location.latitude).toFixed(5)}, ${Number(location.longitude).toFixed(5)}`);
    });
    volunteerLocations.forEach((volunteer) => {
      rows.push(`<strong>Volunteer:</strong> ${escapeHtml(volunteer.full_name || volunteer.profiles?.full_name || "Volunteer")} — ${escapeHtml(volunteer.availability_status.toUpperCase())} — ${Number(volunteer.latitude).toFixed(5)}, ${Number(volunteer.longitude).toFixed(5)}`);
    });
    liveList.innerHTML = rows.length > 0
      ? rows.join("<br>")
      : "No live locations are currently shared.";
  }

  document.getElementById("adm-stat-pending").textContent = String(
    volunteers.filter((v) => v.approval_status === "pending").length
  );
  document.getElementById("adm-stat-approved").textContent = String(
    volunteers.filter((v) => v.approval_status === "approved").length
  );
  document.getElementById("adm-stat-open").textContent = String(
    incidents.filter((i) => !["resolved", "rejected", "cancelled"].includes(i.status)).length
  );
  document.getElementById("adm-stat-sos").textContent = String(
    incidents.filter((i) => i.is_sos && !["resolved", "rejected", "cancelled"].includes(i.status)).length
  );

  // Volunteer approval table
  const volTbody = document.getElementById("admin-volunteers-tbody");
  if (volTbody) {
    volTbody.innerHTML =
      volunteers.length === 0
        ? `<tr><td colspan="5" class="text-muted">No volunteer applications yet.</td></tr>`
        : volunteers
            .map((v) => {
              const p = v.profiles || {};
              return `
                <tr>
                  <td>
                    <strong>${escapeHtml(p.full_name || "Applicant")}</strong><br>
                    <span class="text-sm text-muted">${escapeHtml(p.email || "")} ${p.phone ? `• ${escapeHtml(p.phone)}` : ""}</span>
                  </td>
                  <td>${escapeHtml(v.organization || "—")}<br><span class="text-sm text-muted">${escapeHtml(v.skills_summary || "")}</span></td>
                  <td>${escapeHtml(v.service_area_label || "Pokhara")}<br><span class="text-sm text-muted">${v.response_radius_km ? `${v.response_radius_km} km radius` : ""}</span></td>
                  <td>
                    <span class="badge ${statusBadgeClass(v.approval_status)}">${escapeHtml(v.approval_status)}</span><br>
                    <span class="badge ${v.availability_status === "available" ? "badge-ok" : v.availability_status === "busy" ? "badge-medium" : "badge-neutral"} mt-1">${escapeHtml(v.availability_status.toUpperCase())}</span><br>
                    <span class="text-sm text-muted">Notifications: ${v.notification_enabled ? "ON" : "OFF"}</span>
                  </td>
                  <td>
                    <div class="flex-wrap">
                      ${v.approval_status !== "approved" ? `<button type="button" class="btn btn-primary btn-sm" data-review-id="${escapeHtml(v.id)}" data-decision="approved">Approve</button>` : ""}
                      ${v.approval_status === "pending" ? `<button type="button" class="btn btn-danger btn-sm" data-review-id="${escapeHtml(v.id)}" data-decision="rejected">Reject</button>` : ""}
                      ${v.approval_status === "approved" ? `<button type="button" class="btn btn-danger btn-sm" data-review-id="${escapeHtml(v.id)}" data-decision="suspended">Suspend</button>` : ""}
                    </div>
                  </td>
                </tr>`;
            })
            .join("");

    volTbody.querySelectorAll("[data-review-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const { error } = await sb.rpc("admin_review_volunteer", {
          p_volunteer_profile_id: btn.dataset.reviewId,
          p_decision: btn.dataset.decision,
          p_notes: null,
        });
        if (error) showToast("Action failed", error.message, "error");
        else {
          showToast("Volunteer updated", `Status set to ${btn.dataset.decision}.`, "success");
          loadAdminDashboard();
        }
      });
    });
  }

  // Incidents table & map
  const incTbody = document.getElementById("admin-incidents-tbody");
  if (incTbody) {
    incTbody.innerHTML =
      incidents.length === 0
        ? `<tr><td colspan="6" class="text-muted">No incidents recorded yet.</td></tr>`
        : incidents
            .map((inc) => {
              const dirUrl = isValidCoordinates(Number(inc.latitude), Number(inc.longitude))
                ? buildGoogleMapsDirectionsUrl(inc.latitude, inc.longitude, "driving")
                : null;
              return `
                <tr>
                  <td class="mono">${escapeHtml(inc.tracking_id)} ${inc.is_sos ? `<span class="badge badge-sos">SOS</span>` : ""}</td>
                  <td>${escapeHtml(formatCategory(inc.category))}</td>
                  <td><span class="badge ${severityBadgeClass(inc.severity)}">${escapeHtml(inc.severity)}</span></td>
                  <td><span class="badge ${statusBadgeClass(inc.status)}">${escapeHtml(formatStatus(inc.status))}</span></td>
                  <td>
                    ${escapeHtml(inc.approximate_location)}<br>
                    ${inc.accepted ? `<strong>Accepted by:</strong> ${escapeHtml(inc.primary_name || "Volunteer")}<br>` : ""}
                    ${(inc.helpers || []).length > 0 ? `<strong>Backup helpers:</strong> ${escapeHtml(inc.helpers.map((helper) => helper.name).join(", "))}<br>` : ""}
                    ${dirUrl ? `<a class="text-sm" href="${escapeHtml(dirUrl)}" target="_blank" rel="noopener noreferrer">Google Maps</a>` : ""}
                  </td>
                  <td>
                    <button type="button" class="btn btn-danger btn-sm" data-delete-incident="${escapeHtml(inc.id)}" data-tracking="${escapeHtml(inc.tracking_id)}">Delete</button>
                  </td>
                </tr>`;
            })
            .join("");

    incTbody.querySelectorAll("[data-delete-incident]").forEach((button) => {
      button.addEventListener("click", async () => {
        const tracking = button.dataset.tracking || "this incident";
        if (!window.confirm(`Delete ${tracking}? This permanently removes the incident and its assignments, notifications, chat, and helpers.`)) {
          return;
        }
        button.disabled = true;
        const { error } = await sb.rpc("admin_delete_incident", {
          p_incident_id: button.dataset.deleteIncident,
        });
        if (error) {
          showToast("Could not delete incident", error.message, "error", 8000);
          button.disabled = false;
          return;
        }
        showToast("Incident deleted", `${tracking} was removed.`, "success");
        await loadAdminDashboard();
      });
    });
  }

  if (_mapCtrl) {
    _mapCtrl.clearMarkers();
    incidents.forEach((inc) => _mapCtrl.addIncidentMarker({ ...inc, allowDirections: true }));
    (snapshot.citizen_locations || []).forEach((location) => {
      if (isValidCoordinates(Number(location.latitude), Number(location.longitude))) {
        _mapCtrl.addIncidentMarker({
          id: location.incident_id,
          tracking_id: location.tracking_code,
          latitude: location.latitude,
          longitude: location.longitude,
          category: "citizen live location",
          severity: "critical",
          status: "live",
          approximate_location: location.full_name,
          is_sos: false,
          allowDirections: true,
        });
      }
    });
    (snapshot.volunteers || []).forEach((volunteer) => {
      if (isValidCoordinates(Number(volunteer.latitude), Number(volunteer.longitude))) {
        _mapCtrl.addIncidentMarker({
          id: volunteer.user_id,
          tracking_id: volunteer.full_name,
          latitude: volunteer.latitude,
          longitude: volunteer.longitude,
          category: "volunteer live location",
          severity: "high",
          status: volunteer.availability_status,
          approximate_location: volunteer.full_name,
          is_sos: false,
          allowDirections: true,
        });
      }
    });
  }

  // Audit logs
  const logTbody = document.getElementById("admin-audit-tbody");
  if (logTbody) {
    logTbody.innerHTML =
      logs.length === 0
        ? `<tr><td colspan="4" class="text-muted">No audit entries yet.</td></tr>`
        : logs
            .map(
              (l) => `
              <tr>
                <td class="mono text-sm">${escapeHtml(formatTimestamp(l.created_at))}</td>
                <td>${escapeHtml(l.actor_role || "system")}</td>
                <td class="mono text-sm">${escapeHtml(l.action)}</td>
                <td class="text-sm text-muted">${escapeHtml(l.entity_type)}</td>
              </tr>`
            )
            .join("");
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  const acct = await requireAdmin();
  if (!acct || !acct.configured) return;

  document.getElementById("admin-name").textContent = acct.profile.full_name || "Administrator";
  document.getElementById("btn-admin-signout")?.addEventListener("click", () => signOutAndRedirect("admin-login.html"));
  document.getElementById("btn-admin-refresh")?.addEventListener("click", loadAdminDashboard);

  const mapEl = document.getElementById("admin-map");
  if (mapEl) {
    _mapCtrl = await createInteractiveMap(mapEl, {
      center: CONFIG.DEFAULT_CENTER,
      zoom: 12,
      fallbackTitle: "All Active Incidents Map",
    });
  }

  await loadAdminDashboard();
  void initAdminChat();
});
// AI used: GitHub Copilot
