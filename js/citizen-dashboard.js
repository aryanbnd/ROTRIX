/**
 * RESCUE MAP — Citizen Dashboard Controller (pages/dashboard.html)
 * Shows citizen's own reports, live Realtime status notifications, and quick SOS CTA.
 */
import { requireAuthenticatedUser, signOutAndRedirect } from "./auth.js";
import { getSupabase } from "./supabase-client.js";
import {
  getCurrentGpsPosition,
  startVolunteerLocationWatcher,
  isValidCoordinates,
} from "./location.js";
import {
  escapeHtml,
  formatCategory,
  formatStatus,
  formatTimestamp,
  formatRelativeTime,
  severityBadgeClass,
  statusBadgeClass,
  renderHotlinesHtml,
  renderConfigBannerIfNeeded,
  showToast,
} from "./utils.js";

let _channel = null;
let citizenLocationWatcher = null;
let liveLocationIncidentId = null;

async function setCitizenLiveLocation(enabled) {
  const sb = getSupabase();
  const status = document.getElementById("citizen-live-location-status");
  const toggle = document.getElementById("toggle-citizen-live-location");
  if (!sb) return;

  if (!enabled) {
    citizenLocationWatcher?.();
    citizenLocationWatcher = null;
    if (liveLocationIncidentId) {
      await sb.rpc("set_citizen_live_location", {
        p_incident_id: liveLocationIncidentId,
        p_latitude: 0,
        p_longitude: 0,
        p_accuracy_meters: null,
        p_enabled: false,
      });
    }
    if (status) status.textContent = "Location sharing is OFF.";
    return;
  }

  const { data: incidents } = await sb
    .from("incidents")
    .select("id")
    .eq("reporter_id", (await sb.auth.getUser()).data.user?.id)
    .in("status", ["reported", "verified", "assigned", "responding", "arrived"])
    .order("created_at", { ascending: false })
    .limit(1);
  liveLocationIncidentId = incidents?.[0]?.id || null;
  if (!liveLocationIncidentId) {
    if (toggle) toggle.checked = false;
    if (status) status.textContent = "Submit or have an active SOS/report before sharing live location.";
    showToast("Active incident required", "Share location after you submit an SOS or report.", "warn");
    return;
  }

  try {
    if (status) status.textContent = "Requesting GPS permission…";
    const position = await getCurrentGpsPosition({ timeout: 15000 });
    await sb.rpc("set_citizen_live_location", {
      p_incident_id: liveLocationIncidentId,
      p_latitude: position.latitude,
      p_longitude: position.longitude,
      p_accuracy_meters: position.accuracy_meters,
      p_enabled: true,
    });
    if (status) status.textContent = `Sharing active (${position.latitude.toFixed(4)}, ${position.longitude.toFixed(4)}).`;

    citizenLocationWatcher?.();
    citizenLocationWatcher = startVolunteerLocationWatcher(
      async (nextPosition) => {
        await sb.rpc("set_citizen_live_location", {
          p_incident_id: liveLocationIncidentId,
          p_latitude: nextPosition.latitude,
          p_longitude: nextPosition.longitude,
          p_accuracy_meters: nextPosition.accuracy_meters,
          p_enabled: true,
        });
        if (status) status.textContent = `Sharing active • updated ${new Date().toLocaleTimeString()}`;
      },
      () => {
        if (status) status.textContent = "Location sharing paused — GPS signal or permission lost.";
      },
      15000
    );
  } catch (err) {
    if (toggle) toggle.checked = false;
    if (status) status.textContent = "Location sharing is OFF.";
    showToast("Location sharing unavailable", err.message, "warn");
  }
}

async function loadCitizenData(userId) {
  const sb = getSupabase();
  if (!sb) return;

  const { data: snapshot, error: snapshotError } = await sb.rpc("get_citizen_incident_details");
  let incidents = [];
  let notifications = [];

  if (!snapshotError && snapshot) {
    incidents = snapshot.incidents || [];
    notifications = (snapshot.notifications || []).map((notification) => ({
      ...notification,
      body: notification.body || notification.message,
      priority: notification.type === "critical" ? "critical" : "normal",
    }));
  } else {
    const [incRes, notifRes] = await Promise.all([
      sb
        .from("incidents")
        .select("id, tracking_code, category, severity, status, title, description, latitude, longitude, address, public_area, contact_phone, created_at, updated_at")
        .eq("reporter_id", userId)
        .order("created_at", { ascending: false })
        .limit(30),
      sb
        .from("notifications")
        .select("id, title, message, type, is_read, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(15),
    ]);
    incidents = (incRes.data || []).map((incident) => ({
    ...incident,
    tracking_id: incident.tracking_code,
    is_sos: incident.severity === "critical",
    approximate_location: incident.address || incident.public_area || "Pokhara Valley",
    }));
    notifications = (notifRes.data || []).map((notification) => ({
      ...notification,
      body: notification.message,
      priority: notification.type === "critical" ? "critical" : "normal",
    }));
  }

  const incidentIds = incidents.map((incident) => incident.id);
  let photoByIncident = new Map();
  if (incidentIds.length > 0) {
    const { data: mediaRows } = await sb
      .from("incident_media")
      .select("incident_id, public_url")
      .in("incident_id", incidentIds)
      .order("created_at", { ascending: false });
    photoByIncident = new Map(
      (mediaRows || []).map((media) => [media.incident_id, media.public_url])
    );
  }

  document.getElementById("cit-stat-total").textContent = String(incidents.length);
  document.getElementById("cit-stat-open").textContent = String(
    incidents.filter((i) => !["resolved", "rejected", "cancelled"].includes(i.status)).length
  );
  document.getElementById("cit-stat-sos").textContent = String(incidents.filter((i) => i.is_sos).length);
  document.getElementById("cit-stat-unread").textContent = String(
    notifications.filter((n) => !n.is_read).length
  );

  const listEl = document.getElementById("citizen-incidents-list");
  if (listEl) {
    if (incidents.length === 0) {
      listEl.innerHTML = `<div class="empty-state">You have not submitted any emergency reports yet. Use <strong>SOS</strong> for urgent danger or <strong>Report Emergency</strong> for detailed requests.</div>`;
    } else {
      listEl.innerHTML = incidents
        .map(
          (inc) => `
          <article class="incident-card is-${escapeHtml(inc.severity)}">
            <div class="flex-between">
              <div class="flex-wrap">
                <span class="mono" style="font-weight:700">${escapeHtml(inc.tracking_id)}</span>
                ${inc.is_sos ? `<span class="badge badge-sos">SOS</span>` : ""}
                <span class="badge ${severityBadgeClass(inc.severity)}">${escapeHtml(inc.severity)}</span>
                <span class="badge ${statusBadgeClass(inc.status)}">${escapeHtml(formatStatus(inc.status))}</span>
              </div>
              <span class="text-sm text-muted">${escapeHtml(formatRelativeTime(inc.created_at))}</span>
            </div>
            <h3 class="mt-1">${escapeHtml(formatCategory(inc.category))}</h3>
            ${inc.title ? `<p class="text-sm mb-1"><strong>Title:</strong> ${escapeHtml(inc.title)}</p>` : ""}
            <p class="text-sm mb-1">${escapeHtml(inc.approximate_location)}</p>
            ${inc.description ? `<p class="text-sm mb-1">${escapeHtml(inc.description)}</p>` : ""}
            ${inc.latitude && inc.longitude ? `<p class="text-sm mb-1"><strong>Coordinates:</strong> ${Number(inc.latitude).toFixed(5)}, ${Number(inc.longitude).toFixed(5)}</p>` : ""}
            ${inc.contact_phone ? `<p class="text-sm mb-1"><strong>Phone:</strong> <a href="tel:${escapeHtml(inc.contact_phone)}">${escapeHtml(inc.contact_phone)}</a></p>` : ""}
            ${photoByIncident.get(inc.id) ? `<img src="${escapeHtml(photoByIncident.get(inc.id))}" alt="Report photo" style="width:100%;max-height:260px;object-fit:cover;border-radius:10px;margin-bottom:0.75rem">` : ""}
            <div class="flex-between">
              <span class="text-sm text-muted">Reported ${escapeHtml(formatTimestamp(inc.created_at))}</span>
              <a class="btn btn-secondary btn-sm" href="./track.html?id=${encodeURIComponent(inc.tracking_id)}">Track Incident</a>
            </div>
          </article>`
        )
        .join("");
    }
  }

  const notifEl = document.getElementById("citizen-notifications-list");
  if (notifEl) {
    if (notifications.length === 0) {
      notifEl.innerHTML = `<div class="empty-state">No notifications yet.</div>`;
    } else {
      notifEl.innerHTML = notifications
        .map(
          (n) => `
          <div class="notif-item ${n.is_read ? "" : "unread"}">
            <div class="flex-between">
              <strong class="text-sm">${escapeHtml(n.title)}</strong>
              <span class="text-sm text-muted">${escapeHtml(formatRelativeTime(n.created_at))}</span>
            </div>
            <p class="text-sm mt-1 mb-0">${escapeHtml(n.body)}</p>
          </div>`
        )
        .join("");
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  document.querySelectorAll("[data-hotlines-slot]").forEach((el) => {
    el.innerHTML = renderHotlinesHtml();
  });

  const acct = await requireAuthenticatedUser("login.html");
  if (!acct || !acct.configured) return;

  document.getElementById("cit-greeting").textContent = acct.profile.full_name || "Citizen";
  document.getElementById("btn-cit-signout")?.addEventListener("click", () => {
    citizenLocationWatcher?.();
    citizenLocationWatcher = null;
    signOutAndRedirect("index.html");
  });
  document.getElementById("toggle-citizen-live-location")?.addEventListener("change", (event) => {
    setCitizenLiveLocation(event.target.checked);
  });
  document.getElementById("btn-cit-mark-read")?.addEventListener("click", async () => {
    const sb = getSupabase();
    await sb
      .from("notifications")
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq("user_id", acct.user.id)
      .eq("is_read", false);
    loadCitizenData(acct.user.id);
  });

  await loadCitizenData(acct.user.id);

  // Realtime updates for citizen's notifications and own incidents
  const sb = getSupabase();
  if (sb) {
    _channel = sb
      .channel(`citizen-updates-${acct.user.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${acct.user.id}` },
        (payload) => {
          showToast(payload.new.title || "Status Update", payload.new.body || "", "info");
          loadCitizenData(acct.user.id);
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "incidents", filter: `reporter_id=eq.${acct.user.id}` },
        () => loadCitizenData(acct.user.id)
      )
      .subscribe();

    window.addEventListener("beforeunload", () => {
      if (_channel) sb.removeChannel(_channel);
    });
  }
});
// AI used: GitHub Copilot
