/**
 * RESCUE MAP — Landing Page Controller (index.html)
 * Loads ONLY anonymized public incident summaries (never private citizen data).
 */
import { CONFIG } from "./config.js";
import { getSupabase } from "./supabase-client.js";
import { hydrateNavAuth } from "./auth.js";
import { createInteractiveMap } from "./google-maps.js";
import { renderHotlinesHtml, renderConfigBannerIfNeeded } from "./utils.js";

document.addEventListener("DOMContentLoaded", async () => {
  renderConfigBannerIfNeeded();
  hydrateNavAuth();

  document.querySelectorAll("[data-hotlines-slot]").forEach((el) => {
    el.innerHTML = renderHotlinesHtml();
  });

  const mapEl = document.getElementById("landing-map");
  const mc = mapEl
    ? await createInteractiveMap(mapEl, {
        center: CONFIG.DEFAULT_CENTER,
        zoom: 12,
        fallbackTitle: "Pokhara Emergency Awareness Map",
        fallbackMessage:
          "Connect Supabase and optionally add GOOGLE_MAPS_API_KEY in js/config.js to render live anonymized emergency markers centered on Pokhara (28.2096, 83.9856).",
      })
    : null;

  const sb = getSupabase();
  if (!sb) return;

  try {
    let pubRes = await sb
      .from("incidents_public")
      .select("incident_id, tracking_code_masked, category, severity, status, is_sos, approx_lat, approx_lng, approximate_area, created_at")
      .in("status", ["submitted", "verified", "assigned", "responding", "arrived"])
      .order("created_at", { ascending: false })
      .limit(50);

    if (pubRes.error) {
      pubRes = await sb
        .from("public_incident_feed")
        .select("id, tracking_code, title, category, severity, latitude, longitude, public_area, status, created_at")
        .in("status", ["reported", "verified", "assigned", "responding", "arrived"])
        .order("created_at", { ascending: false })
        .limit(50);
    }

    const statsRes = await sb.from("public_incident_stats").select("*").maybeSingle();

    if (statsRes.data) {
      document.getElementById("stat-active").textContent = String(statsRes.data.active_count ?? 0);
      document.getElementById("stat-sos").textContent = String(statsRes.data.sos_active_count ?? 0);
      document.getElementById("stat-resolved").textContent = String(statsRes.data.resolved_count ?? 0);
    } else if (Array.isArray(pubRes.data)) {
      document.getElementById("stat-active").textContent = String(pubRes.data.length);
      document.getElementById("stat-sos").textContent = "0";
      document.getElementById("stat-resolved").textContent = "0";
    }

    if (mc && Array.isArray(pubRes.data) && pubRes.data.length > 0) {
      pubRes.data.forEach((inc) => mc.addIncidentMarker({
        ...inc,
        tracking_code_masked: inc.tracking_code_masked || inc.tracking_code,
        approx_lat: inc.approx_lat ?? inc.latitude,
        approx_lng: inc.approx_lng ?? inc.longitude,
        approximate_area: inc.approximate_area || inc.public_area,
        allowDirections: false,
      }));
    }
  } catch (err) {
    console.warn("Landing stats load skipped:", err.message);
  }
});
// AI used: GitHub Copilot
