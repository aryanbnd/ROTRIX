/**
 * RESCUE MAP — Emergency Reporting Page Controller (pages/report.html)
 * Automatic GPS location marker + manual map adjustment + optional Gemini AI triage
 * + photo upload + direct Supabase incident creation + volunteer alert dispatch.
 */
import { CONFIG } from "./config.js";
import { requireAuthenticatedUser } from "./auth.js";
import { getSupabase, callEdgeFunction } from "./supabase-client.js";
import { getCurrentGpsPosition, describeAccuracy, isValidCoordinates } from "./location.js";
import { createInteractiveMap, reverseGeocode } from "./google-maps.js";
import {
  escapeHtml,
  renderHotlinesHtml,
  renderConfigBannerIfNeeded,
  showToast,
  setButtonLoading,
} from "./utils.js";

const state = {
  acct: null,
  location: null,
  mapCtrl: null,
  aiSummary: null,
};

function updateLocationUI() {
  const status = document.getElementById("rep-gps-status");
  const latInput = document.getElementById("rep-lat");
  const lngInput = document.getElementById("rep-lng");
  if (!state.location) {
    if (status) status.textContent = "No location selected yet. Click 'Use My GPS' or place a marker on the map.";
    return;
  }
  const { latitude, longitude, accuracy_meters, source, address } = state.location;
  if (latInput) latInput.value = latitude.toFixed(6);
  if (lngInput) lngInput.value = longitude.toFixed(6);
  const acc =
    source === "manual"
      ? { level: "fair", label: "Manual map pin" }
      : describeAccuracy(accuracy_meters);
  if (status) {
    status.innerHTML = `
      <span class="accuracy-meter accuracy-${acc.level}">${escapeHtml(acc.label)}</span>
      <span class="mono text-sm" style="margin-left:0.5rem">${latitude.toFixed(5)}, ${longitude.toFixed(5)}</span>
      ${address ? `<div class="text-sm text-muted mt-1">${escapeHtml(address)}</div>` : ""}
    `;
  }
  const locText = document.getElementById("rep-approx-location");
  if (locText && address && !locText.value.trim()) locText.value = address;
}

async function captureReportGps() {
  const btn = document.getElementById("btn-rep-gps");
  setButtonLoading(btn, true, "Locating…");
  try {
    const pos = await getCurrentGpsPosition({ timeout: 15000 });
    state.location = { ...pos, address: null };
    if (state.mapCtrl) {
      state.mapCtrl.setSelectableMarker(pos.latitude, pos.longitude, {
        draggable: true,
        onMove: async (nLat, nLng) => {
          state.location = {
            latitude: nLat,
            longitude: nLng,
            accuracy_meters: null,
            captured_at: new Date().toISOString(),
            source: "manual",
            address: await reverseGeocode(nLat, nLng),
          };
          updateLocationUI();
        },
      });
    }
    state.location.address = await reverseGeocode(pos.latitude, pos.longitude);
    updateLocationUI();
    showToast("GPS captured", "Marker placed automatically. Drag to adjust if accuracy is low.", "success");
  } catch (err) {
    showToast("GPS unavailable", err.message, "warn", 7000);
  } finally {
    setButtonLoading(btn, false);
  }
}

async function runAiTriage() {
  const desc = document.getElementById("rep-description")?.value?.trim() || "";
  const out = document.getElementById("ai-triage-output");
  const btn = document.getElementById("btn-ai-triage");
  if (desc.length < 10) {
    showToast("More detail needed", "Describe the emergency in at least 10 characters first.", "warn");
    return;
  }
  setButtonLoading(btn, true, "Analyzing…");
  try {
    const res = await callEdgeFunction("triage-incident", { description: desc });
    if (!res.configured) {
      out.innerHTML = `<div class="alert alert-info mt-1">${escapeHtml(res.message)}</div>`;
      return;
    }
    const s = res.suggestion;
    state.aiSummary = s.summary;
    document.getElementById("rep-category").value = s.category;
    document.getElementById("rep-severity").value = s.severity;
    out.innerHTML = `
      <div class="alert alert-success mt-1">
        <div>
          <strong>AI Triage Suggestion Applied:</strong> ${escapeHtml(s.summary)}<br>
          <span class="text-sm">Safety reminder: ${escapeHtml(s.safety_tip)}</span>
        </div>
      </div>
    `;
  } catch (err) {
    out.innerHTML = `<div class="alert alert-warning mt-1">${escapeHtml(err.message)}</div>`;
  } finally {
    setButtonLoading(btn, false);
  }
}

async function submitReport(e) {
  e.preventDefault();
  const sb = getSupabase();
  if (!sb) return;

  const latVal = Number.parseFloat(document.getElementById("rep-lat").value);
  const lngVal = Number.parseFloat(document.getElementById("rep-lng").value);
  const hasCoords = isValidCoordinates(latVal, lngVal);

  const btn = document.getElementById("btn-submit-report");
  setButtonLoading(btn, true, "Submitting…");
  try {
    const title = document.getElementById("rep-title").value.trim();
    const category = document.getElementById("rep-category").value;
    const severity = document.getElementById("rep-severity").value;
    const description = document.getElementById("rep-description").value.trim();
    const approxLocation =
      document.getElementById("rep-approx-location").value.trim() ||
      (hasCoords ? `${latVal.toFixed(5)}, ${lngVal.toFixed(5)}` : "Pokhara region");
    const addressDetails = document.getElementById("rep-address-details").value.trim() || null;
    const peopleRaw = document.getElementById("rep-people").value;
    const peopleAffected = peopleRaw ? Number.parseInt(peopleRaw, 10) : null;
    const contactPhone = document.getElementById("rep-phone").value.trim() || null;
    if (!hasCoords) {
      throw new Error("Please capture GPS or enter valid location coordinates.");
    }

    const { data: submitted, error: submitError } = await sb.rpc(
      "submit_citizen_incident",
      {
        p_title: title,
        p_category: category,
        p_severity: severity,
        p_description: description,
        p_latitude: latVal,
        p_longitude: lngVal,
        p_address: addressDetails || approxLocation,
        p_contact_phone: contactPhone,
      }
    );

    if (submitError) throw submitError;
    const result = Array.isArray(submitted) ? submitted[0] : submitted;
    const trackingId = result?.tracking_id;
    if (!trackingId) throw new Error("Report was submitted but no tracking ID was returned.");

    const fileInput = document.getElementById("rep-photo");
    const file = fileInput?.files?.[0];
    if (file) {
      const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
      if (!allowedTypes.has(file.type)) {
        throw new Error("The report was submitted, but the photo format is not supported.");
      }
      if (file.size > 5 * 1024 * 1024) {
        throw new Error("The report was submitted, but the photo exceeds 5 MB.");
      }
      const extension = file.name.split(".").pop()?.toLowerCase() || "jpg";
      const storagePath = `${state.acct.user.id}/${trackingId}-${Date.now()}.${extension}`;
      const { error: uploadError } = await sb.storage
        .from("incident-media")
        .upload(storagePath, file, {
          cacheControl: "3600",
          upsert: false,
          contentType: file.type,
        });
      if (uploadError) {
        showToast("Photo upload skipped", uploadError.message || "The report was still submitted.", "warn", 8000);
      } else {
        const publicUrl = sb.storage.from("incident-media").getPublicUrl(storagePath).data.publicUrl;
        const { error: mediaError } = await sb.rpc("attach_incident_media", {
          p_incident_id: result.incident_id,
          p_storage_path: storagePath,
          p_public_url: publicUrl,
          p_mime_type: file.type,
          p_original_name: file.name,
        });
        if (mediaError) {
          showToast("Photo uploaded", "The photo was uploaded but could not be linked to the report.", "warn", 8000);
        }
      }
    }

    document.getElementById("report-form")?.classList.add("hidden");
    const success = document.getElementById("report-success");
    if (success) success.classList.remove("hidden");
    const trackingSlot = document.getElementById("report-success-tracking");
    if (trackingSlot) trackingSlot.textContent = trackingId;
    success?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showToast("Submission failed", err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  document.querySelectorAll("[data-hotlines-slot]").forEach((el) => {
    el.innerHTML = renderHotlinesHtml();
  });

  const acct = await requireAuthenticatedUser("login.html");
  if (!acct || !acct.configured) return;
  state.acct = acct;

  const mapEl = document.getElementById("report-map");
  if (mapEl) {
    state.mapCtrl = await createInteractiveMap(mapEl, {
      center: CONFIG.DEFAULT_CENTER,
      zoom: 13,
      fallbackTitle: "Emergency Location Picker",
      fallbackMessage:
        "Click 'Use My GPS' to capture real coordinates automatically, or enter latitude/longitude manually below.",
    });
    state.mapCtrl?.map.addListener("click", async (ev) => {
      const lat = ev.latLng.lat();
      const lng = ev.latLng.lng();
      state.location = {
        latitude: lat,
        longitude: lng,
        accuracy_meters: null,
        captured_at: new Date().toISOString(),
        source: "manual",
        address: await reverseGeocode(lat, lng),
      };
      state.mapCtrl.setSelectableMarker(lat, lng, { draggable: true });
      updateLocationUI();
    });
  }

  document.getElementById("btn-rep-gps")?.addEventListener("click", captureReportGps);
  document.getElementById("btn-ai-triage")?.addEventListener("click", runAiTriage);
  document.getElementById("report-form")?.addEventListener("submit", submitReport);
  document.getElementById("btn-submit-another-report")?.addEventListener("click", () => {
    const form = document.getElementById("report-form");
    const success = document.getElementById("report-success");
    form?.reset();
    success?.classList.add("hidden");
    form?.classList.remove("hidden");
    form?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // Sync manual lat/lng edits
  ["rep-lat", "rep-lng"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => {
      const lat = Number.parseFloat(document.getElementById("rep-lat").value);
      const lng = Number.parseFloat(document.getElementById("rep-lng").value);
      if (isValidCoordinates(lat, lng)) {
        state.location = {
          latitude: lat,
          longitude: lng,
          accuracy_meters: null,
          captured_at: new Date().toISOString(),
          source: "manual",
          address: state.location?.address || null,
        };
        state.mapCtrl?.setSelectableMarker(lat, lng, { draggable: true });
        updateLocationUI();
      }
    });
  });

  // Attempt automatic GPS capture on page load
  captureReportGps();
});
// AI used: GitHub Copilot
