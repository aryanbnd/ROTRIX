/**
 * RESCUE MAP — Single Shared Supabase Client
 * Do NOT create duplicate Supabase clients anywhere else in the app.
 */
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/+esm";
import { CONFIG, isSupabaseConfigured } from "./config.js";

let _client = null;

export function getSupabase() {
  if (!isSupabaseConfigured()) {
    return null;
  }
  if (!_client) {
    _client = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: "rescue-map-auth-token",
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
  }
  return _client;
}

export async function getSession() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.auth.getSession();
  if (error) {
    console.warn("Session lookup failed:", error.message);
    return null;
  }
  return data?.session ?? null;
}

export async function getCurrentUser() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.auth.getUser();
  if (error || !data?.user) return null;
  return data.user;
}

/**
 * Fetches the authoritative profile (role!) and volunteer_profile (approval_status!)
 * directly from the Supabase database — never trusts frontend state or user_metadata.
 */
export async function getAuthorizedAccount() {
  const sb = getSupabase();
  if (!sb) return { configured: false, user: null, profile: null, volunteerProfile: null };

  const user = await getCurrentUser();
  if (!user) return { configured: true, user: null, profile: null, volunteerProfile: null };

  const { data: profile, error: profErr } = await sb
    .from("profiles")
    .select("id, full_name, email, phone, role, created_at")
    .eq("id", user.id)
    .maybeSingle();

  if (profErr) {
    console.error("Failed to fetch profile:", profErr.message);
  }

  let volunteerProfile = null;
  const modernResult = await sb
    .from("volunteer_profiles")
    .select(
      "id, user_id, approval_status, availability_status, location_sharing, current_lat, current_lng, current_accuracy_meters, last_location_at, response_radius_km, service_categories, service_area_label, notification_enabled, organization, skills_summary, verification_notes, reviewed_at"
    )
    .eq("user_id", user.id)
    .maybeSingle();

  if (!modernResult.error && modernResult.data) {
    volunteerProfile = modernResult.data;
  } else {
    const legacyResult = await sb
      .from("volunteer_profiles")
      .select(
        "user_id, skills, experience_summary, availability, availability_status, notification_enabled, latitude, longitude, service_area, verification_status, verified"
      )
      .eq("user_id", user.id)
      .maybeSingle();

    if (!legacyResult.error && legacyResult.data) {
      const status = legacyResult.data.verified
        ? "approved"
        : legacyResult.data.verification_status || "pending";
      volunteerProfile = {
        ...legacyResult.data,
        id: legacyResult.data.user_id,
        approval_status: status,
        availability_status:
          legacyResult.data.availability_status ||
          (legacyResult.data.availability ? "available" : "offline"),
        location_sharing: false,
        current_lat: legacyResult.data.latitude,
        current_lng: legacyResult.data.longitude,
        response_radius_km: 15,
        service_categories: legacyResult.data.skills || [],
        service_area_label: legacyResult.data.service_area || "Pokhara",
        notification_enabled: true,
        organization: null,
        skills_summary: legacyResult.data.experience_summary,
      };
    }
  }

  return {
    configured: true,
    user,
    profile: profile ?? null,
    volunteerProfile,
  };
}

/**
 * Invoke a Supabase Edge Function with the current user's JWT and consistent error handling.
 */
export async function callEdgeFunction(functionName, body = {}) {
  const sb = getSupabase();
  if (!sb) {
    throw new Error("Supabase is not configured. Update js/config.js with your project URL and anon key.");
  }

  const session = await getSession();
  if (!session?.access_token) {
    throw new Error("Please sign in to continue.");
  }

  const url = `${CONFIG.SUPABASE_URL.replace(/\/+$/, "")}/functions/v1/${encodeURIComponent(functionName)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: CONFIG.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body),
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok || (data && data.ok === false)) {
    const err = new Error(data?.error || `Request failed (${res.status}).`);
    err.status = res.status;
    err.code = data?.code || "FUNCTION_ERROR";
    err.payload = data;
    throw err;
  }

  return data ?? { ok: true };
}
// AI used: GitHub Copilot
