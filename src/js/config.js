/**
 * RESCUE MAP — Central Configuration
 * Override values locally by creating js/config.local.js (gitignored) that sets
 * window.RESCUE_MAP_CONFIG = { ... }. This static app cannot hide browser-visible
 * configuration from GitHub Pages; only put the public Supabase publishable key here.
 *
 * SECURITY:
 *  - Only use the public Supabase publishable/anon key here.
 *  - NEVER put SUPABASE_SERVICE_ROLE_KEY or GEMINI_API_KEY in frontend code.
 *  - Restrict GOOGLE_MAPS_API_KEY in Google Cloud Console by HTTP referrer,
 *    required Maps APIs, and daily quotas.
 */

const overrides = (typeof window !== "undefined" && window.RESCUE_MAP_CONFIG) || {};

export const CONFIG = Object.freeze({
  APP_NAME: "RESCUE MAP",
  TAGLINE: "When Every Second Matters.",
  REGION_LABEL: "Pokhara, Nepal",
  PUBLIC_APP_URL: overrides.PUBLIC_APP_URL ?? "https://aryanbnd.github.io/ROTRIX/",

  // Set these through js/config.local.js. Never commit a live value.
  SUPABASE_URL: overrides.SUPABASE_URL ?? "https://YOUR_SUPABASE_PROJECT.supabase.co",
  SUPABASE_ANON_KEY:
    overrides.SUPABASE_ANON_KEY ??
    "YOUR_SUPABASE_ANON_KEY",

  // Optional browser-restricted Google Maps JavaScript API key:
  // If unset, external Google Maps Directions URLs STILL work seamlessly!
  GOOGLE_MAPS_API_KEY: overrides.GOOGLE_MAPS_API_KEY ?? "GOOGLE_MAPS_API_KEY",

  // Initial map center ONLY (Pokhara, Nepal).
  // NEVER used as a fake GPS location for an emergency or SOS report!
  DEFAULT_CENTER: Object.freeze({
    lat: 28.2096,
    lng: 83.9856,
  }),
  DEFAULT_ZOOM: 13,

  // SOS policy: 'critical' (default) or 'high'
  SOS_DEFAULT_PRIORITY: overrides.SOS_DEFAULT_PRIORITY === "high" ? "high" : "critical",

  // Volunteer location sharing privacy controls
  LOCATION_UPDATE_INTERVAL_MS: 30_000,
  LOCATION_STALE_AFTER_MS: 2 * 60 * 60 * 1000, // 2 hours

  // Nepal Official Emergency Hotlines
  EMERGENCY_NUMBERS: Object.freeze([
    { label: "Nepal Police", number: "100", tel: "tel:100" },
    { label: "Ambulance", number: "102", tel: "tel:102" },
    { label: "Fire Brigade", number: "101", tel: "tel:101" },
    { label: "Traffic Police", number: "103", tel: "tel:103" },
    { label: "Tourist Police", number: "1144", tel: "tel:1144" },
  ]),

  SOS_DISCLAIMER:
    "Your SOS has been submitted to RESCUE MAP. This does not mean emergency services have been dispatched. If you are in immediate danger, call the relevant emergency service directly.",
});

export function isSupabaseConfigured() {
  return (
    typeof CONFIG.SUPABASE_URL === "string" &&
    CONFIG.SUPABASE_URL.startsWith("https://") &&
    !CONFIG.SUPABASE_URL.includes("YOUR_SUPABASE_URL") &&
    typeof CONFIG.SUPABASE_ANON_KEY === "string" &&
    CONFIG.SUPABASE_ANON_KEY.length > 20 &&
    !CONFIG.SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY")
  );
}

export function isGoogleMapsKeyConfigured() {
  return (
    typeof CONFIG.GOOGLE_MAPS_API_KEY === "string" &&
    CONFIG.GOOGLE_MAPS_API_KEY.length > 15 &&
    CONFIG.GOOGLE_MAPS_API_KEY !== "GOOGLE_MAPS_API_KEY" &&
    !CONFIG.GOOGLE_MAPS_API_KEY.includes("YOUR_GOOGLE_MAPS_API_KEY")
  );
}
