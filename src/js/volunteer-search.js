/**
 * RESCUE MAP — Volunteer Tracking ID Search Controller
 * Calls the secure `search-incident-by-tracking-id` Edge Function.
 * Never reveals whether unauthorized private incidents exist.
 */
import { getSupabase } from "./supabase-client.js";
import { buildGoogleMapsDirectionsUrl, createInteractiveMap } from "./google-maps.js";
import { isValidCoordinates, formatApproxDistance } from "./location.js";
import {
  escapeHtml,
  normalizeTrackingId,
  isValidTrackingId,
  formatCategory,
  formatStatus,
  formatTimestamp,
  severityBadgeClass,
  statusBadgeClass,
  setButtonLoading,
} from "./utils.js";

export function initVolunteerTrackingSearch({ getTravelMode, onAcceptIncident, onJoinHelper, onUpdateStatus }) {
  const form = document.getElementById("tracking-search-form");
  const input = document.getElementById("tracking-search-input");
  const btn = document.getElementById("btn-tracking-search");
  const resultSlot = document.getElementById("tracking-search-result");

  if (!form || !input || !resultSlot) return { lookup: () => {} };

  async function lookup(rawId) {
    const trackingId = normalizeTrackingId(rawId);
    input.value = trackingId;

    if (!isValidTrackingId(trackingId)) {
      resultSlot.innerHTML = `
        <div class="alert alert-warning" role="alert">
          Please enter a valid tracking ID format, e.g. <span class="mono">RM-2026-123456</span>.
        </div>
      `;
      return;
    }

    setButtonLoading(btn, true, "Searching…");
    resultSlot.innerHTML = "";

    try {
      const sb = getSupabase();
      const { data, error } = await sb.rpc("search_incident_by_tracking_id", {
        p_tracking_id: trackingId,
      });
      if (error) throw error;
      const inc = data.incident;
      const responseResult = await sb.rpc("get_emergency_response_state", {
        p_incident_id: inc.id,
      });
      const responseState = responseResult.data || {};
      const mode = getTravelMode?.() || "driving";
      const hasCoords = isValidCoordinates(Number(inc.latitude), Number(inc.longitude));
      const dirUrl = hasCoords
        ? buildGoogleMapsDirectionsUrl(inc.latitude, inc.longitude, mode)
        : null;
      const distLabel = formatApproxDistance(inc.approx_distance_km);
      let photoUrl = null;
      const { data: mediaRows } = await sb
        .from("incident_media")
        .select("public_url")
        .eq("incident_id", inc.id)
        .order("created_at", { ascending: false })
        .limit(1);
      if (mediaRows?.[0]?.public_url) photoUrl = mediaRows[0].public_url;
      const acceptedBy = responseState.accepted
        ? responseState.primary_name || "A volunteer"
        : null;
      const alreadyPrimary = responseState.primary_volunteer_id === (await sb.auth.getUser()).data.user?.id;
      const joinedAsHelper = Boolean(responseState.joined_as_helper);
      const helperCount = Number(responseState.helper_count || 0);

      resultSlot.innerHTML = `
        <div class="incident-card is-${escapeHtml(inc.severity)} mt-2">
          <div class="flex-between">
            <div class="flex-wrap">
              <span class="mono" style="font-weight:700">${escapeHtml(inc.tracking_id)}</span>
              ${inc.is_sos ? `<span class="badge badge-sos">SOS</span>` : ""}
              <span class="badge ${severityBadgeClass(inc.severity)}">${escapeHtml(inc.severity)}</span>
              <span class="badge ${statusBadgeClass(inc.status)}">${escapeHtml(formatStatus(inc.status))}</span>
              ${acceptedBy ? `<span class="badge badge-ok">ACCEPTED</span>` : ""}
            </div>
            <span class="text-sm text-muted">${escapeHtml(formatTimestamp(inc.created_at))}</span>
          </div>
          <h3 class="mt-2">${escapeHtml(formatCategory(inc.category))}</h3>
          <p class="text-sm">${escapeHtml(inc.description || "No additional description provided.")}</p>
          ${photoUrl ? `<img src="${escapeHtml(photoUrl)}" alt="Citizen incident photo" style="width:100%;max-height:300px;object-fit:contain;border-radius:10px;margin-bottom:0.75rem">` : ""}
          <div class="incident-meta">
            <span><strong>Location:</strong> ${escapeHtml(inc.approximate_location)}</span>
            ${acceptedBy ? `<span><strong>Accepted by:</strong> ${escapeHtml(acceptedBy)}</span>` : ""}
            ${helperCount > 0 ? `<span><strong>Backup helpers:</strong> ${helperCount}</span>` : ""}
            ${distLabel ? `<span><strong>Distance:</strong> ${escapeHtml(distLabel)}</span>` : ""}
            ${inc.people_affected ? `<span><strong>People affected:</strong> ${escapeHtml(inc.people_affected)}</span>` : ""}
            ${inc.gps_accuracy_meters ? `<span><strong>GPS accuracy:</strong> ±${Math.round(inc.gps_accuracy_meters)} m</span>` : ""}
          </div>
          ${
            inc.is_assigned_to_me && (inc.address_details || inc.contact_phone)
              ? `<div class="card-subtle mb-2 text-sm">
                   <strong>Authorized Assigned Responder Details:</strong><br>
                   ${inc.address_details ? `Address notes: ${escapeHtml(inc.address_details)}<br>` : ""}
                   ${inc.contact_phone ? `Reporter phone: <a href="tel:${escapeHtml(inc.contact_phone)}">${escapeHtml(inc.contact_phone)}</a>` : ""}
                 </div>`
              : ""
          }
          <div id="search-result-map" class="map-frame map-frame-sm mb-2"></div>
          <div class="flex-wrap">
            ${dirUrl ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(dirUrl)}" target="_blank" rel="noopener noreferrer">GET DIRECTIONS (${escapeHtml(mode)})</a>` : ""}
            ${acceptedBy
              ? joinedAsHelper
                ? `<button type="button" class="btn btn-ghost btn-sm" disabled>Joined as Helper</button>`
                : alreadyPrimary
                  ? `<button type="button" class="btn btn-primary btn-sm" disabled>Accepted by You</button>`
                  : `<button type="button" class="btn btn-sos btn-sm" id="btn-search-helper">HELP — JOIN AS BACKUP</button>`
              : inc.can_accept
                ? `<button type="button" class="btn btn-sos btn-sm" id="btn-search-accept">Accept Assignment</button>`
                : ""
            }
            ${inc.is_assigned_to_me && inc.assignment ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-search-update">Manage Assignment</button>` : ""}
          </div>
        </div>
      `;

      const mapEl = document.getElementById("search-result-map");
      if (hasCoords && mapEl) {
        const mc = await createInteractiveMap(mapEl, {
          center: { lat: Number(inc.latitude), lng: Number(inc.longitude) },
          zoom: 15,
          fallbackTitle: inc.tracking_id,
        });
        mc?.addIncidentMarker({ ...inc, allowDirections: true });
      } else if (mapEl) {
        mapEl.innerHTML = `<div class="map-fallback"><p>No coordinates attached to this incident.</p></div>`;
      }

      document.getElementById("btn-search-accept")?.addEventListener("click", () => {
        onAcceptIncident?.(inc.id, () => lookup(trackingId));
      });
      document.getElementById("btn-search-helper")?.addEventListener("click", () => {
        onJoinHelper?.(inc.id, null);
      });
      document.getElementById("btn-search-update")?.addEventListener("click", () => {
        onUpdateStatus?.(inc.assignment);
      });
    } catch (err) {
      resultSlot.innerHTML = `
        <div class="alert alert-danger mt-2" role="alert">
          ${escapeHtml(err.message || "Incident not found or you do not have permission to view it.")}
        </div>
      `;
    } finally {
      setButtonLoading(btn, false);
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    lookup(input.value);
  });

  return { lookup };
}
