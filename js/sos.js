/**
 * RESCUE MAP — Emergency SOS 5-Step Workflow Controller (pages/sos.html)
 *
 *  Step 1: Request browser geolocation (high accuracy)
 *  Step 2: Display location preview, honest GPS accuracy, manual adjustment/fallback
 *  Step 3: Fast minimal confirmation ("ARE YOU IN AN EMERGENCY?" / SEND SOS / CANCEL)
 *  Step 4: Call secure `create-sos` Edge Function (real coords, atomic DB transaction)
 *  Step 5: Display "SOS RECEIVED" with tracking ID, disclaimer & emergency phone links
 *
 * NEVER inserts default Pokhara coordinates as a fake current location!
 */
import { CONFIG } from "./config.js";
import { requireAuthenticatedUser } from "./auth.js";
import { callEdgeFunction } from "./supabase-client.js";
import {
  getCurrentGpsPosition,
  describeAccuracy,
  isValidCoordinates,
} from "./location.js";
import { createInteractiveMap, reverseGeocode, buildGoogleMapsPlaceUrl } from "./google-maps.js";
import {
  escapeHtml,
  formatTimestamp,
  renderHotlinesHtml,
  renderConfigBannerIfNeeded,
  showToast,
  setButtonLoading,
} from "./utils.js";

const state = {
  location: null, // { latitude, longitude, accuracy_meters, captured_at, source: 'gps'|'manual', address }
  mapController: null,
  isSubmitting: false,
};

function setProgress(stepIndex) {
  document.querySelectorAll("[data-sos-step-dot]").forEach((el, idx) => {
    el.classList.toggle("done", idx < stepIndex);
    el.classList.toggle("active", idx === stepIndex);
  });
}

function showPanel(panelId) {
  ["sos-panel-gps", "sos-panel-confirm", "sos-panel-success"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", id !== panelId);
  });
}

function renderLocationReadout() {
  const readout = document.getElementById("sos-coords-readout");
  const accSlot = document.getElementById("sos-accuracy-slot");
  const addressSlot = document.getElementById("sos-address-slot");
  const continueBtn = document.getElementById("btn-sos-continue");
  const manualHint = document.getElementById("sos-manual-hint");

  if (!state.location || !isValidCoordinates(state.location.latitude, state.location.longitude)) {
    if (readout) {
      readout.innerHTML = `
        <div><span class="coords-label">Latitude</span>Not captured yet</div>
        <div><span class="coords-label">Longitude</span>Not captured yet</div>
        <div><span class="coords-label">Source</span>None</div>
      `;
    }
    if (accSlot) accSlot.innerHTML = "";
    if (continueBtn) continueBtn.disabled = true;
    return;
  }

  const { latitude, longitude, accuracy_meters, captured_at, source, address } = state.location;
  const acc =
    source === "manual"
      ? { level: "fair", label: "Manually selected pin", advice: "Confirm this pin marks the emergency location." }
      : describeAccuracy(accuracy_meters);

  if (readout) {
    readout.innerHTML = `
      <div><span class="coords-label">Latitude</span>${latitude.toFixed(6)}</div>
      <div><span class="coords-label">Longitude</span>${longitude.toFixed(6)}</div>
      <div><span class="coords-label">Captured</span>${escapeHtml(formatTimestamp(captured_at))}</div>
      <div><span class="coords-label">Source</span>${source === "manual" ? "Manual Selection" : "Device GPS"}</div>
    `;
  }

  if (accSlot) {
    accSlot.innerHTML = `
      <span class="accuracy-meter accuracy-${acc.level}">${escapeHtml(acc.label)}</span>
      <span class="text-sm text-muted" style="margin-left:0.5rem">${escapeHtml(acc.advice)}</span>
    `;
  }

  if (addressSlot) {
    const placeUrl = buildGoogleMapsPlaceUrl(latitude, longitude);
    addressSlot.innerHTML = address
      ? `<strong>Approximate address:</strong> ${escapeHtml(address)} ${placeUrl ? `<a href="${escapeHtml(placeUrl)}" target="_blank" rel="noopener noreferrer" class="text-sm">(Verify on Google Maps)</a>` : ""}`
      : `<span class="text-muted text-sm">Coordinates captured directly. ${placeUrl ? `<a href="${escapeHtml(placeUrl)}" target="_blank" rel="noopener noreferrer">View pin on Google Maps</a>` : ""}</span>`;
  }

  if (manualHint) {
    manualHint.textContent = "Not quite right? Click or drag the marker on the map, or enter coordinates manually below.";
  }

  if (continueBtn) continueBtn.disabled = false;
}

async function initSosMap() {
  const mapEl = document.getElementById("sos-map");
  if (!mapEl) return;

  const initialCenter = state.location
    ? { lat: state.location.latitude, lng: state.location.longitude }
    : CONFIG.DEFAULT_CENTER;

  state.mapController = await createInteractiveMap(mapEl, {
    center: initialCenter,
    zoom: state.location ? 16 : 13,
    fallbackTitle: "Emergency Location Coordinates",
    fallbackMessage:
      "Google Maps interactive view is optional. Your real GPS coordinates are shown above, or you can enter/adjust coordinates manually below.",
  });

  if (state.mapController && state.location) {
    state.mapController.setSelectableMarker(state.location.latitude, state.location.longitude, {
      draggable: true,
      isSos: true,
      onMove: async (lat, lng) => {
        state.location = {
          latitude: lat,
          longitude: lng,
          accuracy_meters: null,
          captured_at: new Date().toISOString(),
          source: "manual",
          address: null,
        };
        const addr = await reverseGeocode(lat, lng);
        if (addr) state.location.address = addr;
        syncManualInputs();
        renderLocationReadout();
      },
    });
  } else if (state.mapController) {
    // Allow clicking anywhere on the map to place manual pin when GPS is unavailable
    state.mapController.map.addListener("click", async (ev) => {
      const lat = ev.latLng.lat();
      const lng = ev.latLng.lng();
      state.location = {
        latitude: lat,
        longitude: lng,
        accuracy_meters: null,
        captured_at: new Date().toISOString(),
        source: "manual",
        address: null,
      };
      state.mapController.setSelectableMarker(lat, lng, {
        draggable: true,
        isSos: true,
        onMove: async (nLat, nLng) => {
          state.location.latitude = nLat;
          state.location.longitude = nLng;
          state.location.source = "manual";
          state.location.accuracy_meters = null;
          state.location.captured_at = new Date().toISOString();
          state.location.address = await reverseGeocode(nLat, nLng);
          syncManualInputs();
          renderLocationReadout();
        },
      });
      state.location.address = await reverseGeocode(lat, lng);
      syncManualInputs();
      renderLocationReadout();
      document.getElementById("sos-gps-warning")?.classList.add("hidden");
    });
  }
}

function syncManualInputs() {
  const latInput = document.getElementById("sos-manual-lat");
  const lngInput = document.getElementById("sos-manual-lng");
  if (latInput && state.location) latInput.value = state.location.latitude.toFixed(6);
  if (lngInput && state.location) lngInput.value = state.location.longitude.toFixed(6);
}

async function captureGps() {
  const statusEl = document.getElementById("sos-gps-status");
  const warnEl = document.getElementById("sos-gps-warning");
  const retryBtn = document.getElementById("btn-sos-retry-gps");

  if (statusEl) {
    statusEl.innerHTML = `<span class="spinner" aria-hidden="true"></span> Requesting high-accuracy GPS location from your device…`;
  }
  warnEl?.classList.add("hidden");
  if (retryBtn) retryBtn.disabled = true;

  try {
    const pos = await getCurrentGpsPosition({ timeout: 15000 });
    state.location = { ...pos, address: null };
    if (statusEl) {
      statusEl.textContent = "GPS location captured. Please confirm it below.";
    }
    syncManualInputs();
    renderLocationReadout();

    if (!state.mapController) {
      await initSosMap();
    } else {
      state.mapController.setSelectableMarker(pos.latitude, pos.longitude, {
        draggable: true,
        isSos: true,
        onMove: async (lat, lng) => {
          state.location = {
            latitude: lat,
            longitude: lng,
            accuracy_meters: null,
            captured_at: new Date().toISOString(),
            source: "manual",
            address: null,
          };
          state.location.address = await reverseGeocode(lat, lng);
          syncManualInputs();
          renderLocationReadout();
        },
      });
    }

    const addr = await reverseGeocode(pos.latitude, pos.longitude);
    if (addr && state.location) {
      state.location.address = addr;
      renderLocationReadout();
    }
    setProgress(1);
  } catch (err) {
    if (statusEl) statusEl.textContent = "GPS location could not be captured.";
    if (warnEl) {
      warnEl.classList.remove("hidden");
      warnEl.innerHTML = `
        <div>
          <strong>Location unavailable:</strong> ${escapeHtml(err.message)}<br>
          <span class="text-sm">We did <strong>not</strong> substitute fake coordinates. Select your location manually on the map below, enter coordinates, or call emergency services directly.</span>
        </div>
      `;
    }
    // Open map centered on Pokhara strictly for manual selection (NOT saved as GPS!)
    document.getElementById("sos-manual-section")?.open || (document.getElementById("sos-manual-section").open = true);
    if (!state.mapController) {
      await initSosMap();
    }
    renderLocationReadout();
  } finally {
    if (retryBtn) retryBtn.disabled = false;
  }
}

async function submitSos() {
  if (state.isSubmitting) return;
  if (!state.location || !isValidCoordinates(state.location.latitude, state.location.longitude)) {
    showToast("Location required", "Capture GPS or choose a manual location before sending SOS.", "error");
    showPanel("sos-panel-gps");
    return;
  }

  state.isSubmitting = true;
  const sendBtn = document.getElementById("btn-sos-send");
  setButtonLoading(sendBtn, true, "Sending SOS…");

  try {
    const noteInput = document.getElementById("sos-note-input")?.value?.trim() || null;
    const isVolunteerSos =
      new URLSearchParams(window.location.search).get("role") === "volunteer";
    const note = isVolunteerSos
      ? `Volunteer emergency SOS${noteInput ? ` — ${noteInput}` : ""}`
      : noteInput;
    const approxLocation =
      document.getElementById("sos-landmark-input")?.value?.trim() ||
      state.location.address ||
      `${state.location.latitude.toFixed(5)}, ${state.location.longitude.toFixed(5)}`;

    const res = await callEdgeFunction("create-sos", {
      latitude: state.location.latitude,
      longitude: state.location.longitude,
      accuracy_meters: state.location.accuracy_meters,
      captured_at: state.location.captured_at,
      location_source: state.location.source,
      approximate_location: approxLocation,
      note,
    });

    // Populate Step 5 — SOS RECEIVED
    setProgress(4);
    showPanel("sos-panel-success");
    document.getElementById("sos-success-tracking").textContent = res.tracking_id;
    document.getElementById("sos-success-location").textContent =
      `${res.approximate_location} (${Number(res.latitude).toFixed(5)}, ${Number(res.longitude).toFixed(5)})`;
    document.getElementById("sos-success-time").textContent = formatTimestamp(res.created_at);
    document.getElementById("sos-success-status").textContent = (res.status || "submitted").toUpperCase();
    document.getElementById("sos-success-disclaimer").textContent = res.disclaimer || CONFIG.SOS_DISCLAIMER;

    const trackLink = document.getElementById("sos-track-link");
    if (trackLink) {
      trackLink.href = `./track.html?id=${encodeURIComponent(res.tracking_id)}`;
    }
    const notifiedSlot = document.getElementById("sos-volunteers-notified");
    if (notifiedSlot) {
      notifiedSlot.textContent =
        res.volunteers_notified > 0
          ? `${res.volunteers_notified} eligible approved volunteer(s) received an alert.`
          : "Administrators have been alerted. Available volunteers will see your SOS as soon as they come online.";
    }
  } catch (err) {
    showToast("SOS submission failed", err.message || "Could not send SOS. Call 100 / 102 / 101 directly.", "error", 9000);
  } finally {
    state.isSubmitting = false;
    setButtonLoading(sendBtn, false);
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  const hotlineSlots = document.querySelectorAll("[data-hotlines-slot]");
  hotlineSlots.forEach((slot) => {
    slot.innerHTML = renderHotlinesHtml();
  });

  const acct = await requireAuthenticatedUser("login.html");
  if (!acct) return;

  const isVolunteerSos =
    new URLSearchParams(window.location.search).get("role") === "volunteer" ||
    acct.profile?.role === "volunteer";
  if (isVolunteerSos) {
    const dashboardLinks = [
      document.getElementById("sos-dashboard-link"),
      document.getElementById("sos-success-dashboard-link"),
      document.getElementById("sos-mobile-dashboard-link"),
    ];
    dashboardLinks.forEach((link) => {
      if (link) link.href = "./volunteer.html";
    });
  }

  setProgress(0);
  renderLocationReadout();

  // Start Step 1 automatically when page opens so every second counts
  if (acct.configured) {
    captureGps();
  }

  document.getElementById("btn-sos-retry-gps")?.addEventListener("click", captureGps);

  document.getElementById("btn-apply-manual-coords")?.addEventListener("click", () => {
    const lat = Number.parseFloat(document.getElementById("sos-manual-lat")?.value || "");
    const lng = Number.parseFloat(document.getElementById("sos-manual-lng")?.value || "");
    if (!isValidCoordinates(lat, lng)) {
      showToast("Invalid coordinates", "Enter valid latitude (-90 to 90) and longitude (-180 to 180).", "error");
      return;
    }
    state.location = {
      latitude: lat,
      longitude: lng,
      accuracy_meters: null,
      captured_at: new Date().toISOString(),
      source: "manual",
      address: document.getElementById("sos-landmark-input")?.value?.trim() || null,
    };
    document.getElementById("sos-gps-warning")?.classList.add("hidden");
    renderLocationReadout();
    state.mapController?.setSelectableMarker(lat, lng, { draggable: true, isSos: true });
    showToast("Manual location set", "Please review and continue to SOS confirmation.", "success");
  });

  document.getElementById("btn-sos-continue")?.addEventListener("click", () => {
    if (!state.location || !isValidCoordinates(state.location.latitude, state.location.longitude)) return;
    const summaryEl = document.getElementById("sos-confirm-location-summary");
    if (summaryEl) {
      const label = state.location.address || `${state.location.latitude.toFixed(5)}, ${state.location.longitude.toFixed(5)}`;
      summaryEl.textContent = `${label} (${state.location.source === "manual" ? "Manual pin" : "GPS"})`;
    }
    setProgress(2);
    showPanel("sos-panel-confirm");
  });

  document.getElementById("btn-sos-cancel")?.addEventListener("click", () => {
    setProgress(1);
    showPanel("sos-panel-gps");
  });

  document.getElementById("btn-sos-send")?.addEventListener("click", submitSos);
});
// AI used: GitHub Copilot
