// Shared authentication, authorization, validation & geo helpers
// NEVER trusts frontend role values — always verifies against public.profiles & volunteer_profiles.

import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2.49.1";

export function getAdminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.");
  }
  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export interface AuthContext {
  user: User;
  role: "citizen" | "volunteer" | "admin";
  fullName: string;
  adminClient: SupabaseClient;
}

export async function authenticateRequest(
  req: Request
): Promise<{ ctx?: AuthContext; error?: string; status?: number }> {
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return { error: "Authentication required.", status: 401 };
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return { error: "Invalid authorization token.", status: 401 };
  }

  const adminClient = getAdminClient();
  const { data: userData, error: userError } = await adminClient.auth.getUser(token);
  if (userError || !userData?.user) {
    return { error: "Invalid or expired session.", status: 401 };
  }

  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select("role, full_name")
    .eq("id", userData.user.id)
    .single();

  if (profileError || !profile) {
    return { error: "User profile not found.", status: 403 };
  }

  return {
    ctx: {
      user: userData.user,
      role: profile.role as AuthContext["role"],
      fullName: profile.full_name || "Rescue Map User",
      adminClient,
    },
  };
}

export interface VolunteerRecord {
  id: string;
  user_id: string;
  approval_status: "pending" | "approved" | "rejected" | "suspended";
  availability_status: "offline" | "available" | "busy";
  location_sharing: boolean;
  current_lat: number | null;
  current_lng: number | null;
  last_location_at: string | null;
  response_radius_km: number | null;
  service_categories: string[];
  notification_enabled: boolean;
}

export async function getApprovedVolunteer(
  adminClient: SupabaseClient,
  userId: string
): Promise<{ volunteer?: VolunteerRecord; error?: string; status?: number }> {
  const { data, error } = await adminClient
    .from("volunteer_profiles")
    .select(
      "id, user_id, approval_status, availability_status, location_sharing, current_lat, current_lng, last_location_at, response_radius_km, service_categories, notification_enabled"
    )
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data) {
    return { error: "Volunteer profile not found.", status: 403 };
  }

  if (data.approval_status !== "approved") {
    return {
      error: "Your volunteer account is not approved to perform this action.",
      status: 403,
    };
  }

  return { volunteer: data as VolunteerRecord };
}

export async function enforceRateLimit(
  adminClient: SupabaseClient,
  key: string,
  maxRequests: number,
  windowSeconds: number
): Promise<boolean> {
  const { data, error } = await adminClient.rpc("check_rate_limit", {
    p_key: key,
    p_max_requests: maxRequests,
    p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error("Rate limit check error:", error.message);
    return true; // Fail open only if rate limit table itself is temporarily unreachable
  }
  return Boolean(data);
}

export function isValidCoordinatePair(
  lat: unknown,
  lng: unknown
): lat is number {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export const TRACKING_ID_REGEX = /^RM-\d{4}-\d{6}$/;

export function normalizeTrackingId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase();
}

export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.asin(Math.min(1, Math.sqrt(a)));
  return Math.round(R * c * 10) / 10;
}

export function sanitizeText(raw: unknown, maxLen = 500): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}
// AI used: GitHub Copilot
