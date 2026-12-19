/**
 * RESCUE MAP — Volunteer Dashboard Controller (pages/volunteer.html)
 * Coordinates:
 *  - Role & approval verification gate
 *  - Availability status & opt-in location sharing
 *  - Realtime notifications & browser notification opt-in
 *  - Tracking ID search
 *  - Paginated & filterable Available Emergency Responses discovery
 *  - Interactive Pokhara Google Map with severity & SOS markers
 *  - Atomic Accept Assignment & Response Status Stepper
 *  - Official Google Maps Directions with Driving / Walking / Bicycling mode selector
 */
import { CONFIG } from "./config.js";
import { requireApprovedVolunteer, signOutAndRedirect } from "./auth.js";
import { getSupabase, callEdgeFunction } from "./supabase-client.js";
import {
  getCurrentGpsPosition,
  startVolunteerLocationWatcher,
  calculateHaversineKm,
  formatApproxDistance,
  isValidCoordinates,
} from "./location.js";
import { createInteractiveMap, buildGoogleMapsDirectionsUrl } from "./google-maps.js";
import { VolunteerNotificationCenter } from "./volunteer-notifications.js";
import { initVolunteerChat } from "./volunteer-chat.js";
import { initVolunteerTrackingSearch } from "./volunteer-search.js";
import {
  escapeHtml,
  formatCategory,
  formatStatus,
  formatTimestamp,
  formatRelativeTime,
  severityBadgeClass,
  statusBadgeClass,
  renderConfigBannerIfNeeded,
  showToast,
  setButtonLoading,
} from "./utils.js";

const PAGE_SIZE = 6;

const state = {
  acct: null,
  travelMode: "driving",
  filter: "all",
  page: 0,
  incidents: [],
  assignments: [],
  volunteerLat: null,
  volunteerLng: null,
  stopLocationWatcher: null,
  mapController: null,
  notifier: null,
  searchCtrl: null,
};

function updateDirectionsButtons() {
  document.querySelectorAll("[data-dir-lat][data-dir-lng]").forEach((el) => {
    const url = buildGoogleMapsDirectionsUrl(el.dataset.dirLat, el.dataset.dirLng, state.travelMode);
    if (url) {
      el.href = url;
      el.textContent = `GET DIRECTIONS (${state.travelMode.toUpperCase()})`;
    }
  });
}

function renderStats() {
  const openEl = document.getElementById("vol-stat-open");
  const critEl = document.getElementById("vol-stat-critical");
  const activeAssignEl = document.getElementById("vol-stat-assignments");
  if (openEl) openEl.textContent = String(state.incidents.length);
  if (critEl) {
    critEl.textContent = String(state.incidents.filter((i) => i.severity === "critical" || i.is_sos).length);
  }
  if (activeAssignEl) {
    activeAssignEl.textContent = String(
      state.assignments.filter((a) => ["accepted", "responding", "arrived"].includes(a.response_status)).length
    );
  }
}

function getFilteredIncidents() {
  let list = state.incidents.map((inc) => {
    const km =
      isValidCoordinates(state.volunteerLat, state.volunteerLng) &&
      isValidCoordinates(Number(inc.latitude), Number(inc.longitude))
        ? calculateHaversineKm(state.volunteerLat, state.volunteerLng, Number(inc.latitude), Number(inc.longitude))
        : null;
    return { ...inc, _approxKm: km };
  });

  switch (state.filter) {
    case "critical":
    case "high":
    case "medium":
      list = list.filter((i) => i.severity === state.filter);
      break;
    case "road_accident":
    case "medical":
    case "fire":
    case "flood":
    case "landslide":
    case "rescue":
      list = list.filter((i) => i.category === state.filter);
      break;
    case "nearby":
      if (isValidCoordinates(state.volunteerLat, state.volunteerLng)) {
        list = list
          .filter((i) => i._approxKm !== null)
          .sort((a, b) => a._approxKm - b._approxKm);
      }
      break;
    default:
      // Priority sort: SOS & Critical first, then newest
      const rank = { critical: 0, high: 1, medium: 2, low: 3 };
      list.sort((a, b) => {
        const sosDiff = (b.is_sos ? 1 : 0) - (a.is_sos ? 1 : 0);
        if (sosDiff !== 0) return sosDiff;
        const rDiff = (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9);
        if (rDiff !== 0) return rDiff;
        return new Date(b.created_at) - new Date(a.created_at);
      });
  }

  return list;
}

function renderAvailableIncidents() {
  const container = document.getElementById("available-incidents-list");
  const pager = document.getElementById("incidents-pagination");
  if (!container) return;

  if (state.filter === "nearby" && !isValidCoordinates(state.volunteerLat, state.volunteerLng)) {
    container.innerHTML = `
      <div class="alert alert-info">
        Enable <strong>Share My Response Location</strong> above to sort available emergencies by straight-line proximity.
        We never access your location without explicit permission.
      </div>
    `;
    if (pager) pager.innerHTML = "";
    return;
  }

  const filtered = getFilteredIncidents();
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  if (state.page >= totalPages) state.page = totalPages - 1;
  const slice = filtered.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);

  // Sync interactive map markers
  if (state.mapController) {
    state.mapController.clearMarkers();
    filtered.forEach((inc) => state.mapController.addIncidentMarker({ ...inc, allowDirections: true }));
    if (filtered.length > 0) state.mapController.fitToMarkers();
  }

  if (slice.length === 0) {
    container.innerHTML = `<div class="empty-state">No open emergency incidents match this filter right now.</div>`;
    if (pager) pager.innerHTML = "";
    return;
  }

  container.innerHTML = slice
    .map((inc) => {
      const hasCoords = isValidCoordinates(Number(inc.latitude), Number(inc.longitude));
      const dirUrl = hasCoords
        ? buildGoogleMapsDirectionsUrl(inc.latitude, inc.longitude, state.travelMode)
        : null;
      const distLabel = formatApproxDistance(inc._approxKm);
      const responseState = inc.response_state || {};
      const acceptedBy = responseState.accepted
        ? responseState.primary_name || "A volunteer"
        : null;
      const alreadyPrimary = responseState.primary_volunteer_id === state.acct.user.id;
      const joinedAsHelper = Boolean(responseState.joined_as_helper);
      const helperCount = Number(responseState.helper_count || 0);

      return `
        <article class="incident-card is-${escapeHtml(inc.severity)}">
          <div class="flex-between">
            <div class="flex-wrap">
              <span class="mono" style="font-weight:700">${escapeHtml(inc.tracking_id)}</span>
              ${inc.is_sos ? `<span class="badge badge-sos">SOS</span>` : ""}
              <span class="badge ${severityBadgeClass(inc.severity)}">${escapeHtml(inc.severity)}</span>
              <span class="badge ${statusBadgeClass(inc.status)}">${escapeHtml(formatStatus(inc.status))}</span>
              ${acceptedBy ? `<span class="badge badge-ok">ACCEPTED</span>` : ""}
            </div>
            <span class="text-sm text-muted">${escapeHtml(formatRelativeTime(inc.created_at))}</span>
          </div>
          <h3 class="mt-1">${escapeHtml(formatCategory(inc.category))}</h3>
          <p class="text-sm mb-1">${escapeHtml(inc.description || "Emergency assistance requested.")}</p>
          ${inc.photo_url ? `<img src="${escapeHtml(inc.photo_url)}" alt="Citizen incident photo" style="width:100%;max-height:260px;object-fit:cover;border-radius:10px;margin-bottom:0.75rem">` : ""}
          <div class="incident-meta">
            <span><strong>Location:</strong> ${escapeHtml(inc.approximate_location)}</span>
            ${acceptedBy ? `<span><strong>Accepted by:</strong> ${escapeHtml(acceptedBy)}</span>` : ""}
            ${helperCount > 0 ? `<span><strong>Backup helpers:</strong> ${helperCount}</span>` : ""}
            ${distLabel ? `<span><strong>Distance:</strong> ${escapeHtml(distLabel)}</span>` : ""}
            ${inc.people_affected ? `<span><strong>Affected:</strong> ${escapeHtml(inc.people_affected)}</span>` : ""}
          </div>
          <div class="flex-wrap">
            ${acceptedBy
              ? joinedAsHelper
                ? `<button type="button" class="btn btn-ghost btn-sm" disabled>Joined as Helper</button>`
                : alreadyPrimary
                  ? `<button type="button" class="btn btn-primary btn-sm" disabled>Accepted by You</button>`
                  : `<button type="button" class="btn btn-sos btn-sm" data-helper-id="${escapeHtml(inc.id)}">HELP — JOIN AS BACKUP</button>`
              : `<button type="button" class="btn btn-sos btn-sm" data-accept-id="${escapeHtml(inc.id)}">Accept Assignment</button>`
            }
            <button type="button" class="btn btn-secondary btn-sm" data-view-tid="${escapeHtml(inc.tracking_id)}">View Details</button>
            ${
              dirUrl
                ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(dirUrl)}" target="_blank" rel="noopener noreferrer" data-dir-lat="${escapeHtml(inc.latitude)}" data-dir-lng="${escapeHtml(inc.longitude)}">GET DIRECTIONS (${escapeHtml(state.travelMode.toUpperCase())})</a>`
                : ""
            }
          </div>
        </article>
      `;
    })
    .join("");

  container.querySelectorAll("[data-accept-id]").forEach((btn) => {
    btn.addEventListener("click", () => acceptAssignment(btn.dataset.acceptId, btn));
  });
  container.querySelectorAll("[data-helper-id]").forEach((btn) => {
    btn.addEventListener("click", () => joinAsHelper(btn.dataset.helperId, btn));
  });
  container.querySelectorAll("[data-view-tid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("tracking-search-section")?.scrollIntoView({ behavior: "smooth" });
      state.searchCtrl?.lookup(btn.dataset.viewTid);
    });
  });

  if (pager) {
    pager.innerHTML =
      totalPages > 1
        ? `
        <div class="flex-between mt-2">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-prev-page" ${state.page === 0 ? "disabled" : ""}>Previous</button>
          <span class="text-sm text-muted">Page ${state.page + 1} of ${totalPages} (${filtered.length} total)</span>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-next-page" ${state.page >= totalPages - 1 ? "disabled" : ""}>Next</button>
        </div>`
        : "";
    pager.querySelector("#btn-prev-page")?.addEventListener("click", () => {
      state.page--;
      renderAvailableIncidents();
    });
    pager.querySelector("#btn-next-page")?.addEventListener("click", () => {
      state.page++;
      renderAvailableIncidents();
    });
  }
}

function renderAssignments() {
  const container = document.getElementById("my-assignments-list");
  if (!container) return;

  if (state.assignments.length === 0) {
    container.innerHTML = `<div class="empty-state">You have no accepted assignments yet.</div>`;
    return;
  }

  const steps = ["accepted", "responding", "arrived", "completed"];
  const stepLabels = {
    accepted: "Accepted",
    responding: "Responding",
    arrived: "Arrived",
    completed: "Completed",
  };

  container.innerHTML = state.assignments
    .map((a) => {
      const inc = a.incidents || {};
      const currIdx = steps.indexOf(a.response_status);
      const hasCoords = isValidCoordinates(Number(inc.latitude), Number(inc.longitude));
      const dirUrl = hasCoords
        ? buildGoogleMapsDirectionsUrl(inc.latitude, inc.longitude, state.travelMode)
        : null;
      const responseStatusLabel =
        a.response_status === "helper" ? "Joined as Helper" : formatStatus(a.response_status);

      return `
        <article class="incident-card is-${escapeHtml(inc.severity || "high")}">
          <div class="flex-between">
            <div class="flex-wrap">
              <span class="mono" style="font-weight:700">${escapeHtml(inc.tracking_id || "—")}</span>
              ${inc.is_sos ? `<span class="badge badge-sos">SOS</span>` : ""}
              <span class="badge ${a.response_status === "helper" ? "badge-teal" : statusBadgeClass(a.response_status)}">${escapeHtml(responseStatusLabel)}</span>
            </div>
            <span class="text-sm text-muted">Accepted ${escapeHtml(formatTimestamp(a.accepted_at))}</span>
          </div>
          <h3 class="mt-1">${escapeHtml(formatCategory(inc.category))}</h3>
          <p class="text-sm mb-1">${escapeHtml(inc.approximate_location || "")}</p>
          ${inc.address_details ? `<p class="text-sm"><strong>Address notes:</strong> ${escapeHtml(inc.address_details)}</p>` : ""}
          ${inc.contact_phone ? `<p class="text-sm"><strong>Reporter phone:</strong> <a href="tel:${escapeHtml(inc.contact_phone)}">${escapeHtml(inc.contact_phone)}</a></p>` : ""}

          <div class="response-stepper" aria-label="Response progress">
            ${steps
              .map(
                (st, idx) =>
                  `<div class="stepper-node ${idx < currIdx ? "done" : idx === currIdx ? "current" : ""}">${stepLabels[st]}</div>`
              )
              .join("")}
          </div>

          <div class="flex-wrap">
            ${
              dirUrl
                ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(dirUrl)}" target="_blank" rel="noopener noreferrer" data-dir-lat="${escapeHtml(inc.latitude)}" data-dir-lng="${escapeHtml(inc.longitude)}">GET DIRECTIONS (${escapeHtml(state.travelMode.toUpperCase())})</a>`
                : ""
            }
            ${a.response_status === "accepted" ? `<button type="button" class="btn btn-secondary btn-sm" data-status-update="${escapeHtml(a.id)}" data-next-status="responding">Mark Responding</button>` : ""}
            ${a.response_status === "responding" ? `<button type="button" class="btn btn-secondary btn-sm" data-status-update="${escapeHtml(a.id)}" data-next-status="arrived">Confirm Arrived at Location</button>` : ""}
            ${["responding", "arrived"].includes(a.response_status) ? `<button type="button" class="btn btn-primary btn-sm" data-status-update="${escapeHtml(a.id)}" data-next-status="completed">Mark Assistance Completed</button>` : ""}
            ${["accepted", "responding"].includes(a.response_status) ? `<button type="button" class="btn btn-danger btn-sm" data-status-update="${escapeHtml(a.id)}" data-next-status="cancelled">Release Assignment</button>` : ""}
            ${a.response_status === "helper" ? `<button type="button" class="btn btn-danger btn-sm" data-leave-helper="${escapeHtml(a.incident_id)}">Leave as Helper</button>` : ""}
          </div>
        </article>
      `;
    })
    .join("");

  container.querySelectorAll("[data-status-update]").forEach((btn) => {
    btn.addEventListener("click", () => updateAssignmentStatus(btn.dataset.statusUpdate, btn.dataset.nextStatus, btn));
  });
  container.querySelectorAll("[data-leave-helper]").forEach((btn) => {
    btn.addEventListener("click", () => leaveAsHelper(btn.dataset.leaveHelper, btn));
  });
}

async function loadData() {
  const sb = getSupabase();
  if (!sb) return;

  const [incRes, assignRes, helperRes] = await Promise.all([
    sb
      .from("incidents")
      .select(
        "id, tracking_code, category, severity, status, title, description, latitude, longitude, address, public_area, created_at"
      )
      .in("status", ["reported", "triaged", "verified", "assigned"])
      .order("created_at", { ascending: false })
      .limit(100),
    sb
      .from("assignments")
      .select(
        "id, incident_id, status, notes, accepted_at, completed_at, incidents(id, tracking_code, reporter_id, category, severity, status, latitude, longitude, address, public_area, contact_phone)"
      )
      .eq("volunteer_id", state.acct.user.id)
      .neq("status", "cancelled")
      .order("accepted_at", { ascending: false }),
    sb
      .from("incident_helpers")
      .select(
        "id, incident_id, status, joined_at, updated_at, incidents(id, tracking_code, category, severity, status, latitude, longitude, address, public_area)"
      )
      .eq("volunteer_id", state.acct.user.id)
      .eq("status", "joined")
      .order("joined_at", { ascending: false }),
  ]);

  if (!incRes.error) {
    const incidents = incRes.data ?? [];
    const [assignmentStates, mediaResult] = await Promise.all([
      Promise.all(
        incidents.map((incident) =>
          sb.rpc("get_emergency_response_state", { p_incident_id: incident.id })
            .then(({ data }) => [incident.id, data])
        )
      ),
      sb
        .from("incident_media")
        .select("incident_id, public_url")
        .in("incident_id", incidents.map((incident) => incident.id)),
    ]);
    const stateByIncident = new Map(assignmentStates);
    const photoByIncident = new Map(
      (mediaResult.data || []).map((media) => [media.incident_id, media.public_url])
    );
    state.incidents = incidents.map((inc) => {
      const responseState = stateByIncident.get(inc.id) || {};
      return {
        ...inc,
        tracking_id: inc.tracking_code,
        is_sos: inc.severity === "critical",
        approximate_location: inc.address || inc.public_area || "Pokhara Valley",
        description: inc.description || inc.title,
        response_state: responseState,
        photo_url: photoByIncident.get(inc.id) || null,
      };
    });
  }
  if (!assignRes.error) {
    const assignments = assignRes.data ?? [];
    const reporterIds = assignments
      .map((assignment) => assignment.incidents?.reporter_id)
      .filter(Boolean);
    let phoneByReporter = new Map();
    if (reporterIds.length > 0) {
      const { data: reporterProfiles } = await sb
        .from("profiles")
        .select("id, phone")
        .in("id", [...new Set(reporterIds)]);
      phoneByReporter = new Map((reporterProfiles || []).map((profile) => [profile.id, profile.phone]));
    }
    state.assignments = assignments.map((assignment) => {
      const inc = assignment.incidents;
      return {
        ...assignment,
        response_status: assignment.status === "available" ? "accepted" : assignment.status,
        accepted_at: assignment.accepted_at,
        incidents: inc ? {
          ...inc,
          tracking_id: inc.tracking_code,
          is_sos: inc.severity === "critical",
          approximate_location: inc.address || inc.public_area || "Pokhara Valley",
          contact_phone: inc.contact_phone || phoneByReporter.get(inc.reporter_id) || null,
        } : {},
      };
    });

    const helperAssignments = (helperRes.data || []).map((helper) => {
      const inc = helper.incidents;
      return {
        id: `helper-${helper.id}`,
        helper_id: helper.id,
        incident_id: helper.incident_id,
        response_status: "helper",
        accepted_at: helper.joined_at,
        is_helper: true,
        incidents: inc ? {
          ...inc,
          tracking_id: inc.tracking_code,
          is_sos: inc.severity === "critical",
          approximate_location: inc.address || inc.public_area || "Pokhara Valley",
        } : {},
      };
    });
    state.assignments = [...state.assignments, ...helperAssignments];
  }

  renderStats();
  renderAvailableIncidents();
  renderAssignments();

  const { data: citizenLocations } = await sb.rpc("get_assigned_citizen_locations");
  if (state.mapController && Array.isArray(citizenLocations)) {
    citizenLocations.forEach((location) => {
      if (isValidCoordinates(Number(location.latitude), Number(location.longitude))) {
        state.mapController.addIncidentMarker({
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
  }
}

async function leaveAsHelper(incidentId, btn) {
  setButtonLoading(btn, true, "Leaving…");
  try {
    const sb = getSupabase();
    const { error } = await sb.rpc("leave_emergency_helper", {
      p_incident_id: incidentId,
    });
    if (error) throw error;
    showToast("Helper status released", "You are no longer joined as backup.", "success");
    await loadData();
  } catch (err) {
    showToast("Could not leave backup", err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
}

async function joinAsHelper(incidentId, btn) {
  setButtonLoading(btn, true, "Joining…");
  try {
    const sb = getSupabase();
    const { data, error } = await sb.rpc("join_emergency_helper", {
      p_incident_id: incidentId,
    });
    if (error) throw error;
    showToast(
      "Joined as backup",
      `${data?.helper_name || "Volunteer"} joined this emergency as a helper.`,
      "success"
    );
    await loadData();
  } catch (err) {
    showToast("Could not join as backup", err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
}

async function acceptAssignment(incidentId, btn, onDone) {
  setButtonLoading(btn, true, "Accepting…");
  try {
    const sb = getSupabase();
    const { data: rpcData, error } = await sb.rpc("accept_incident_assignment", {
      p_incident_id: incidentId,
    });
    if (error) throw error;
    const a = rpcData.assignment;
    const dirUrl =
      isValidCoordinates(Number(a.latitude), Number(a.longitude))
        ? buildGoogleMapsDirectionsUrl(a.latitude, a.longitude, state.travelMode)
        : null;

    showAssignmentAcceptedModal(a, dirUrl);
    await loadData();
    onDone?.();
  } catch (err) {
    showToast("Could not accept assignment", err.message, err.status === 409 ? "warn" : "error", 8000);
    await loadData();
  } finally {
    setButtonLoading(btn, false);
  }
}

function showAssignmentAcceptedModal(assignment, dirUrl) {
  const modal = document.getElementById("assignment-modal");
  if (!modal) return;
  document.getElementById("assign-modal-tid").textContent = assignment.tracking_id;
  document.getElementById("assign-modal-loc").textContent = assignment.approximate_location || "";
  const dirLink = document.getElementById("assign-modal-directions");
  if (dirLink) {
    if (dirUrl) {
      dirLink.href = dirUrl;
      dirLink.classList.remove("hidden");
    } else {
      dirLink.classList.add("hidden");
    }
  }
  modal.classList.remove("hidden");
}

async function updateAssignmentStatus(assignmentId, nextStatus, btn) {
  setButtonLoading(btn, true, "Updating…");
  try {
    const sb = getSupabase();
    const update = {
      status: nextStatus,
      ...(nextStatus === "completed" ? { completed_at: new Date().toISOString() } : {}),
    };
    const { error } = await sb
      .from("assignments")
      .update(update)
      .eq("id", assignmentId)
      .eq("volunteer_id", state.acct.user.id);
    if (error) throw error;
    showToast("Response status updated", `Assignment marked as "${formatStatus(nextStatus)}".`, "success");
    await loadData();
  } catch (err) {
    showToast("Update failed", err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
}

async function updateAvailability(newStatus) {
  const sb = getSupabase();
  if (!sb) return;
  const { error } = await sb.rpc("set_my_volunteer_availability", {
    p_status: newStatus,
  });
  if (error) {
    showToast("Failed to update availability", error.message, "error");
    return;
  }
  state.acct.volunteerProfile.availability_status = newStatus;
  const dot = document.getElementById("vol-availability-dot");
  if (dot) dot.className = `status-dot ${newStatus}`;
  showToast("Availability updated", `You are now set to ${newStatus.toUpperCase()}.`, "success");
}

async function toggleLocationSharing(enabled) {
  const statusText = document.getElementById("vol-location-status");
  const sb = getSupabase();
  if (!enabled) {
    state.stopLocationWatcher?.();
    state.stopLocationWatcher = null;
    state.volunteerLat = null;
    state.volunteerLng = null;
    try {
      await sb.rpc("set_volunteer_live_location", {
        p_latitude: 0,
        p_longitude: 0,
        p_accuracy_meters: null,
        p_enabled: false,
      });
      if (statusText) statusText.textContent = "Location sharing is OFF (saved coordinates cleared).";
      showToast("Location sharing stopped", "Your stored location has been cleared.", "info");
    } catch (err) {
      showToast("Could not stop sharing", err.message, "error");
    }
    renderAvailableIncidents();
    return;
  }

  try {
    if (statusText) statusText.textContent = "Requesting GPS permission…";
    const pos = await getCurrentGpsPosition({ timeout: 15000 });
    await sb.rpc("set_volunteer_live_location", {
      p_latitude: pos.latitude,
      p_longitude: pos.longitude,
      p_accuracy_meters: pos.accuracy_meters,
      p_enabled: true,
    });
    state.volunteerLat = pos.latitude;
    state.volunteerLng = pos.longitude;
    if (statusText) {
      statusText.textContent = `Sharing active (${pos.latitude.toFixed(4)}, ${pos.longitude.toFixed(4)})`;
    }
    showToast("Response location shared", "Straight-line distances will now display honestly.", "success");

    state.stopLocationWatcher?.();
    state.stopLocationWatcher = startVolunteerLocationWatcher(
      async (nextPos) => {
        state.volunteerLat = nextPos.latitude;
        state.volunteerLng = nextPos.longitude;
        try {
          await sb.rpc("set_volunteer_live_location", {
            p_latitude: nextPos.latitude,
            p_longitude: nextPos.longitude,
            p_accuracy_meters: nextPos.accuracy_meters,
            p_enabled: true,
          });
          if (statusText) {
            statusText.textContent = `Sharing active • updated ${new Date().toLocaleTimeString()}`;
          }
        } catch {
          // Non-fatal background update error
        }
      },
      () => {
        if (statusText) statusText.textContent = "GPS update paused — permission or signal lost.";
      },
      CONFIG.LOCATION_UPDATE_INTERVAL_MS
    );
    renderAvailableIncidents();
  } catch (err) {
    const toggle = document.getElementById("toggle-location-sharing");
    if (toggle) toggle.checked = false;
    if (statusText) statusText.textContent = "Location sharing is OFF.";
    showToast("Location permission required", err.message, "warn");
  }
}

async function savePreferences(e) {
  e.preventDefault();
  const sb = getSupabase();
  if (!sb) return;
  const notifEnabled = document.getElementById("pref-notif-enabled").checked;
  const areaLabel = document.getElementById("pref-area-label").value.trim() || "Pokhara, Nepal";
  const cats = Array.from(document.querySelectorAll("input[name='pref-cat']:checked")).map((c) => c.value);

  const { error } = await sb
    .from("volunteer_profiles")
    .update({
      notification_enabled: notifEnabled,
      service_area: areaLabel,
      skills: cats,
    })
    .eq("user_id", state.acct.user.id);

  if (error) {
    showToast("Could not save preferences", error.message, "error");
  } else {
    showToast("Preferences saved", "Emergency alert routing will respect your updated preferences.", "success");
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  const acct = await requireApprovedVolunteer();
  if (!acct || !acct.configured) return;
  state.acct = acct;

  const vp = acct.volunteerProfile;
  document.getElementById("vol-greeting").textContent = acct.profile.full_name || "Approved Volunteer";

  // Availability selector
  const availSelect = document.getElementById("vol-availability-select");
  if (availSelect && vp) {
    availSelect.value = vp.availability_status || "offline";
    document.getElementById("vol-availability-dot").className = `status-dot ${availSelect.value}`;
    availSelect.addEventListener("change", (e) => updateAvailability(e.target.value));
  }

  // Location sharing toggle (checks freshness before treating saved location as active)
  const locToggle = document.getElementById("toggle-location-sharing");
  const isFresh =
    vp?.location_sharing &&
    isValidCoordinates(vp.current_lat, vp.current_lng) &&
    vp.last_location_at &&
    Date.now() - new Date(vp.last_location_at).getTime() < CONFIG.LOCATION_STALE_AFTER_MS;

  if (isFresh) {
    state.volunteerLat = vp.current_lat;
    state.volunteerLng = vp.current_lng;
    if (locToggle) locToggle.checked = true;
    document.getElementById("vol-location-status").textContent = `Sharing active (${vp.current_lat.toFixed(4)}, ${vp.current_lng.toFixed(4)})`;
  }
  locToggle?.addEventListener("change", (e) => toggleLocationSharing(e.target.checked));

  // Populate preferences form
  document.getElementById("pref-notif-enabled").checked = vp?.notification_enabled !== false;
  document.getElementById("pref-radius-km").value = 15;
  document.getElementById("pref-area-label").value = vp?.service_area_label || vp?.service_area || "Pokhara, Nepal";
  const selectedCats = new Set(vp?.service_categories || vp?.skills || []);
  document.querySelectorAll("input[name='pref-cat']").forEach((cb) => {
    cb.checked = selectedCats.size === 0 || selectedCats.has(cb.value);
  });
  document.getElementById("volunteer-prefs-form")?.addEventListener("submit", savePreferences);

  // Travel mode selector
  document.querySelectorAll("[data-travel-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.travelMode = btn.dataset.travelMode;
      document.querySelectorAll("[data-travel-mode]").forEach((b) =>
        b.classList.toggle("active", b === btn)
      );
      updateDirectionsButtons();
    });
  });

  // Filter chips
  document.querySelectorAll("[data-filter]").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.filter = chip.dataset.filter;
      state.page = 0;
      document.querySelectorAll("[data-filter]").forEach((c) => c.classList.toggle("active", c === chip));
      renderAvailableIncidents();
    });
  });

  // Map initialization
  const mapEl = document.getElementById("volunteer-map");
  if (mapEl) {
    state.mapController = await createInteractiveMap(mapEl, {
      center: CONFIG.DEFAULT_CENTER,
      zoom: 13,
      fallbackTitle: "Pokhara Emergency Map",
    });
  }

  // Tracking ID search
  state.searchCtrl = initVolunteerTrackingSearch({
    getTravelMode: () => state.travelMode,
    onAcceptIncident: (id, cb) => acceptAssignment(id, null, cb),
    onJoinHelper: (id) => joinAsHelper(id, null),
    onUpdateStatus: () => {
      document.getElementById("my-assignments-section")?.scrollIntoView({ behavior: "smooth" });
    },
  });

  // Realtime notification manager
  state.notifier = new VolunteerNotificationCenter({
    userId: acct.user.id,
    onAcceptClick: (incidentId) => acceptAssignment(incidentId, null),
    onViewIncidentClick: (trackingId) => {
      document.getElementById("tracking-search-section")?.scrollIntoView({ behavior: "smooth" });
      state.searchCtrl?.lookup(trackingId);
    },
    onRefreshIncidents: () => loadData(),
  });
  await state.notifier.init();

  document.getElementById("btn-mark-all-read")?.addEventListener("click", () => state.notifier.markAllRead());
  document.getElementById("btn-enable-browser-notif")?.addEventListener("click", () =>
    state.notifier.enableBrowserNotifications()
  );
  document.getElementById("btn-refresh-incidents")?.addEventListener("click", loadData);
  document.getElementById("btn-close-assign-modal")?.addEventListener("click", () => {
    document.getElementById("assignment-modal")?.classList.add("hidden");
  });
  document.getElementById("btn-assign-modal-status")?.addEventListener("click", () => {
    document.getElementById("assignment-modal")?.classList.add("hidden");
    document.getElementById("my-assignments-section")?.scrollIntoView({ behavior: "smooth" });
  });
  document.getElementById("btn-vol-signout")?.addEventListener("click", () => {
    state.stopLocationWatcher?.();
    state.notifier?.unsubscribe();
    signOutAndRedirect("volunteer-login.html");
  });

  window.addEventListener("beforeunload", () => state.stopLocationWatcher?.());

  await loadData();
  await initVolunteerChat({
    userId: acct.user.id,
    fullName: acct.profile.full_name || "Volunteer",
    incidents: state.incidents,
  });
});
// AI used: GitHub Copilot
