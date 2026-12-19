/**
 * RESCUE MAP — Authentication & Role-Based Route Guards
 * Uses one shared Supabase Authentication system.
 * Role and volunteer approval are ALWAYS verified in the Supabase database.
 */
import { getSupabase, getAuthorizedAccount } from "./supabase-client.js";
import { CONFIG } from "./config.js";
import { resolvePagePath } from "./utils.js";

function getAuthRedirectUrl(pageFile) {
  if (CONFIG.PUBLIC_APP_URL) {
    const baseUrl = new URL(CONFIG.PUBLIC_APP_URL);
    const pageUrl = baseUrl.pathname.endsWith("/pages/")
      ? new URL(pageFile, baseUrl)
      : new URL(`pages/${pageFile}`, baseUrl);
    return pageUrl.href;
  }
  return new URL(resolvePagePath(pageFile), window.location.href).href;
}

export async function signInWithEmail(email, password) {
  const sb = getSupabase();
  if (!sb) throw new Error("Supabase is not configured yet.");
  const { data, error } = await sb.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return data;
}

export async function signUpCitizen({ fullName, email, password, phone }) {
  const sb = getSupabase();
  if (!sb) throw new Error("Supabase is not configured yet.");
  const { data, error } = await sb.auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: {
        full_name: fullName.trim(),
      },
      emailRedirectTo: getAuthRedirectUrl("login.html"),
    },
  });
  if (error) throw error;

  // Save phone if session is immediately available (no email confirmation wait)
  if (data.session && phone?.trim()) {
    await sb
      .from("profiles")
      .update({ phone: phone.trim(), full_name: fullName.trim() })
      .eq("id", data.user.id);
  }
  return data;
}

export async function registerVolunteerAccount({
  fullName,
  email,
  password,
  phone,
  organization,
  skillsSummary,
  serviceCategories,
  serviceAreaLabel,
  responseRadiusKm,
}) {
  const sb = getSupabase();
  if (!sb) throw new Error("Supabase is not configured yet.");

  // Sign up uses the SAME Supabase auth system; trigger always assigns role = 'citizen'.
  // The volunteer application stays strictly 'pending' until an admin approves it!
  const { data, error } = await sb.auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: { full_name: fullName.trim() },
      emailRedirectTo: getAuthRedirectUrl("volunteer-login.html"),
    },
  });
  if (error) throw error;

  if (data.session) {
    const { error: rpcErr } = await sb.rpc("apply_for_volunteer", {
      p_full_name: fullName.trim(),
      p_phone: phone.trim(),
      p_organization: organization?.trim() || null,
      p_skills_summary: skillsSummary?.trim() || null,
      p_service_categories: serviceCategories,
      p_service_area_label: serviceAreaLabel?.trim() || "Pokhara, Nepal",
      p_response_radius_km: Number(responseRadiusKm) || 15,
    });
    if (rpcErr) {
      throw new Error(rpcErr.message || "Volunteer application could not be submitted.");
    }
  }

  return data;
}

export async function requestPasswordReset(email, redirectPage = "login.html") {
  const sb = getSupabase();
  if (!sb) throw new Error("Supabase is not configured yet.");
  const { error } = await sb.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: getAuthRedirectUrl("reset-password.html"),
  });
  if (error) throw error;
}

export async function updatePassword(newPassword) {
  const sb = getSupabase();
  if (!sb) throw new Error("Supabase is not configured yet.");
  const { error } = await sb.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function signOutAndRedirect(targetPage = "index.html") {
  const sb = getSupabase();
  if (sb) {
    await sb.auth.signOut();
  }
  window.location.href = resolvePagePath(targetPage);
}

/**
 * Guard for Citizen-only/authenticated pages (dashboard, report, track, sos).
 */
export async function requireAuthenticatedUser(redirectOnFail = "login.html") {
  const acct = await getAuthorizedAccount();
  if (!acct.configured) return acct;
  if (!acct.user || !acct.profile) {
    const next = encodeURIComponent(window.location.pathname.split("/").pop() || "dashboard.html");
    window.location.replace(`${resolvePagePath(redirectOnFail)}?next=${next}`);
    return null;
  }
  return acct;
}

/**
 * Strict Guard for Volunteer Dashboard (pages/volunteer.html).
 * A citizen or unverified volunteer CANNOT access volunteer tools by changing URL or JS.
 */
export async function requireApprovedVolunteer() {
  const acct = await getAuthorizedAccount();
  if (!acct.configured) return acct;
  if (!acct.user || !acct.profile) {
    window.location.replace(resolvePagePath("volunteer-login.html"));
    return null;
  }
  if (acct.profile.role === "admin") {
    // Admins may inspect volunteer view if they also have an approved profile, else send to admin console
    if (!acct.volunteerProfile || acct.volunteerProfile.approval_status !== "approved") {
      window.location.replace(resolvePagePath("admin.html"));
      return null;
    }
    return acct;
  }
  if (!acct.volunteerProfile) {
    // Authenticated citizen trying to open volunteer.html directly -> denied!
    window.location.replace(`${resolvePagePath("volunteer-login.html")}?error=not_volunteer`);
    return null;
  }
  if (acct.volunteerProfile.approval_status !== "approved") {
    window.location.replace(resolvePagePath("volunteer-pending.html"));
    return null;
  }
  if (acct.profile.role !== "volunteer") {
    window.location.replace(resolvePagePath("volunteer-pending.html"));
    return null;
  }
  return acct;
}

/**
 * Strict Guard for Administrator Console (pages/admin.html).
 * Neither citizens nor volunteers can access admin tools.
 */
export async function requireAdmin() {
  const acct = await getAuthorizedAccount();
  if (!acct.configured) return acct;
  if (!acct.user || !acct.profile) {
    window.location.replace(resolvePagePath("admin-login.html"));
    return null;
  }
  if (acct.profile.role !== "admin") {
    window.location.replace(`${resolvePagePath("admin-login.html")}?error=forbidden`);
    return null;
  }
  return acct;
}

/** Updates top-bar nav controls to show signed-in user or Sign In link. */
export async function hydrateNavAuth() {
  const slot = document.getElementById("nav-auth-slot");
  if (!slot) return;
  const acct = await getAuthorizedAccount();
  if (!acct.configured || !acct.user) {
    slot.innerHTML = `
      <a href="${resolvePagePath("login.html")}" class="btn btn-secondary btn-sm">Sign In</a>
    `;
    return;
  }
  const role = acct.profile?.role || "citizen";
  const dashHref =
    role === "admin"
      ? resolvePagePath("admin.html")
      : role === "volunteer" && acct.volunteerProfile?.approval_status === "approved"
      ? resolvePagePath("volunteer.html")
      : resolvePagePath("dashboard.html");
  const dashLabel =
    role === "admin" ? "Admin" : role === "volunteer" ? "Volunteer" : "Dashboard";

  slot.innerHTML = `
    <a href="${dashHref}" class="btn btn-ghost btn-sm">${dashLabel}</a>
    <button type="button" class="btn btn-secondary btn-sm" id="btn-nav-signout">Sign Out</button>
  `;
  document.getElementById("btn-nav-signout")?.addEventListener("click", () => signOutAndRedirect("index.html"));
}
