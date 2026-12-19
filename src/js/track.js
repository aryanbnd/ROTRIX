/**
 * RESCUE MAP — Incident Tracking Page Controller (pages/track.html)
 * Lets citizens track their own submitted incidents & see realtime timeline updates.
 */
import { requireAuthenticatedUser } from "./auth.js";
import { getSupabase } from "./supabase-client.js";
import { createInteractiveMap, buildGoogleMapsPlaceUrl } from "./google-maps.js";
import { isValidCoordinates } from "./location.js";
import {
  escapeHtml,
  normalizeTrackingId,
  formatCategory,
  formatStatus,
  formatTimestamp,
  severityBadgeClass,
  statusBadgeClass,
  renderHotlinesHtml,
  renderConfigBannerIfNeeded,
} from "./utils.js";

let _channel = null;

async function loadIncidentByTrackingId(rawId) {
  const resultEl = document.getElementById("track-result");
  const sb = getSupabase();
  if (!sb || !resultEl) return;

  const tid = normalizeTrackingId(rawId);
  if (!tid) return;

  const { data: tracked, error } = await sb.rpc("track_citizen_incident", {
    p_tracking_code: tid,
  });
  let incident = null;
  let updates = [];

  if (error || !tracked?.incident) {
    const { data: incidentRows, error: directError } = await sb
      .from("incidents")
      .select("id, tracking_code, reporter_id, category, severity, status, title, description, latitude, longitude, address, public_area, contact_phone, created_at, updated_at")
      .eq("tracking_code", tid)
      .maybeSingle();
    if (directError || !incidentRows) {
      resultEl.innerHTML = `<div class="alert alert-warning">Incident not found or you do not have permission to view it.</div>`;
      return;
    }
    const directIncident = incidentRows;
    const updatesResult = await sb
      .from("incident_updates")
      .select("id, status, message, created_at")
      .eq("incident_id", directIncident.id)
      .order("created_at", { ascending: false });
    const { data: user } = await sb.auth.getUser();
    if (directIncident.reporter_id && directIncident.reporter_id !== user?.user?.id) {
      resultEl.innerHTML = `<div class="alert alert-warning">Incident not found or you do not have permission to view it.</div>`;
      return;
    }
    incident = {
      ...directIncident,
      tracking_id: directIncident.tracking_code,
      is_sos: directIncident.severity === "critical",
      approximate_location: directIncident.address || directIncident.public_area || "Pokhara Valley",
    };
    updates = (updatesResult.data || []).map((update) => ({
      ...update,
      status_to: update.status,
    }));
    const mediaResult = await sb
      .from("incident_media")
      .select("public_url")
      .eq("incident_id", directIncident.id)
      .order("created_at", { ascending: false })
      .limit(1);
    incident.photo_url = mediaResult.data?.[0]?.public_url || null;
  } else {
    incident = tracked.incident;
    updates = tracked.updates || [];
  }
  let photoUrl = null;
  photoUrl = incident.photo_url || null;

  const hasCoords = isValidCoordinates(Number(incident.latitude), Number(incident.longitude));
  const placeUrl = hasCoords ? buildGoogleMapsPlaceUrl(incident.latitude, incident.longitude) : null;

  resultEl.innerHTML = `
    <div class="card">
      <div class="flex-between">
        <div class="flex-wrap">
          <span class="mono" style="font-size:1.15rem;font-weight:700">${escapeHtml(incident.tracking_id)}</span>
          ${incident.is_sos ? `<span class="badge badge-sos">SOS</span>` : ""}
          <span class="badge ${severityBadgeClass(incident.severity)}">${escapeHtml(incident.severity)}</span>
          <span class="badge ${statusBadgeClass(incident.status)}">${escapeHtml(formatStatus(incident.status))}</span>
        </div>
        <span class="text-sm text-muted">Updated ${escapeHtml(formatTimestamp(incident.updated_at))}</span>
      </div>
      <h2 class="mt-2">${escapeHtml(formatCategory(incident.category))}</h2>
      <p>${escapeHtml(incident.description || "")}</p>
      ${photoUrl ? `<img src="${escapeHtml(photoUrl)}" alt="Emergency report photo" style="width:100%;max-height:360px;object-fit:contain;border-radius:12px;border:1px solid rgba(148,163,184,0.18);margin-bottom:1rem">` : ""}
      <div class="incident-meta">
        ${incident.title ? `<span><strong>Title:</strong> ${escapeHtml(incident.title)}</span>` : ""}
        <span><strong>Location:</strong> ${escapeHtml(incident.approximate_location)}</span>
        ${incident.latitude && incident.longitude ? `<span><strong>Coordinates:</strong> ${Number(incident.latitude).toFixed(5)}, ${Number(incident.longitude).toFixed(5)}</span>` : ""}
        ${incident.contact_phone ? `<span><strong>Phone:</strong> <a href="tel:${escapeHtml(incident.contact_phone)}">${escapeHtml(incident.contact_phone)}</a></span>` : ""}
        ${incident.gps_accuracy_meters ? `<span><strong>GPS accuracy:</strong> ±${Math.round(incident.gps_accuracy_meters)} m</span>` : ""}
        ${placeUrl ? `<a href="${escapeHtml(placeUrl)}" target="_blank" rel="noopener noreferrer">View Pin in Google Maps</a>` : ""}
      </div>
      <div id="track-map" class="map-frame map-frame-sm mt-2 mb-3"></div>
      <h3>Status Timeline</h3>
      <ul class="timeline mt-1">
        ${updates
          .map(
            (u) => `
          <li class="timeline-item">
            <span class="timeline-dot"></span>
            <div class="timeline-time">${escapeHtml(formatTimestamp(u.created_at))} ${u.status_to ? `• ${escapeHtml(formatStatus(u.status_to))}` : ""}</div>
            <div>${escapeHtml(u.message)}</div>
          </li>`
          )
          .join("")}
      </ul>
    </div>
  `;

  if (hasCoords) {
    const mc = await createInteractiveMap(document.getElementById("track-map"), {
      center: { lat: Number(incident.latitude), lng: Number(incident.longitude) },
      zoom: 15,
      fallbackTitle: incident.tracking_id,
    });
    mc?.addIncidentMarker(incident);
  } else {
    document.getElementById("track-map").innerHTML = `<div class="map-fallback"><p>No GPS coordinates attached to this incident.</p></div>`;
  }

  // Subscribe to realtime updates on this incident
  if (_channel) sb.removeChannel(_channel);
  _channel = sb
    .channel(`track-${incident.id}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "incident_updates", filter: `incident_id=eq.${incident.id}` },
      () => loadIncidentByTrackingId(tid)
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "incidents", filter: `id=eq.${incident.id}` },
      () => loadIncidentByTrackingId(tid)
    )
    .subscribe();
}

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  document.querySelectorAll("[data-hotlines-slot]").forEach((el) => {
    el.innerHTML = renderHotlinesHtml();
  });

  const acct = await requireAuthenticatedUser("login.html");
  if (!acct || !acct.configured) return;

  const form = document.getElementById("track-search-form");
  const input = document.getElementById("track-id-input");
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    loadIncidentByTrackingId(input.value);
  });

  const params = new URLSearchParams(window.location.search);
  const initialId = params.get("id");
  if (initialId) {
    input.value = normalizeTrackingId(initialId);
    loadIncidentByTrackingId(initialId);
  }

  window.addEventListener("beforeunload", () => {
    const sb = getSupabase();
    if (sb && _channel) sb.removeChannel(_channel);
  });
});
// AI used: GitHub Copilot
