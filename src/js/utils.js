/**
 * RESCUE MAP — Shared Utilities
 * Safe HTML escaping, formatting, validation, toasts, and emergency links.
 */
import { CONFIG } from "./config.js";

export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const TRACKING_ID_REGEX = /^RM-\d{4}-[A-Z0-9]{6}$/;

export function normalizeTrackingId(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase();
}

export function isValidTrackingId(raw) {
  return TRACKING_ID_REGEX.test(normalizeTrackingId(raw));
}

export const CATEGORY_LABELS = Object.freeze({
  road_accident: "Road Accident",
  medical: "Medical Emergency",
  fire: "Fire",
  flood: "Flood",
  landslide: "Landslide",
  rescue: "Rescue",
  earthquake: "Earthquake",
  missing_person: "Missing Person",
  sos_unknown: "SOS / Emergency",
  other: "Other",
});

export function formatCategory(cat) {
  if (!cat) return "Emergency";
  return CATEGORY_LABELS[cat] ?? cat.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatStatus(status) {
  const map = {
    submitted: "Submitted",
    verified: "Verified",
    assigned: "Assigned",
    responding: "Responding",
    arrived: "Arrived at Location",
    resolved: "Resolved",
    completed: "Assistance Completed",
    accepted: "Accepted",
    rejected: "Rejected",
    cancelled: "Cancelled",
  };
  return map[status] ?? (status ? status.replace(/_/g, " ") : "Unknown");
}

export function severityBadgeClass(severity) {
  switch ((severity || "").toLowerCase()) {
    case "critical": return "badge-critical";
    case "high": return "badge-high";
    case "medium": return "badge-medium";
    case "low": return "badge-low";
    default: return "badge-neutral";
  }
}

export function statusBadgeClass(status) {
  switch ((status || "").toLowerCase()) {
    case "resolved":
    case "completed":
    case "approved":
      return "badge-ok";
    case "assigned":
    case "responding":
    case "arrived":
    case "verified":
      return "badge-blue";
    case "submitted":
    case "pending":
      return "badge-medium";
    case "rejected":
    case "suspended":
    case "cancelled":
      return "badge-critical";
    default:
      return "badge-neutral";
  }
}

export function formatTimestamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRelativeTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function renderHotlinesHtml() {
  return `
    <div class="hotline-grid" aria-label="Nepal emergency phone numbers">
      ${CONFIG.EMERGENCY_NUMBERS.map(
        (h) => `
        <a class="hotline-pill" href="${escapeHtml(h.tel)}">
          <span>${escapeHtml(h.label)}</span>
          <span class="hotline-num">${escapeHtml(h.number)}</span>
        </a>`
      ).join("")}
    </div>
  `;
}

export function ensureToastContainer() {
  let el = document.getElementById("rm-toast-container");
  if (!el) {
    el = document.createElement("div");
    el.id = "rm-toast-container";
    el.className = "toast-container";
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  return el;
}

export function showToast(title, message, variant = "info", durationMs = 6000) {
  const container = ensureToastContainer();
  const toast = document.createElement("div");
  toast.className = `toast toast-${variant}`;
  toast.setAttribute("role", variant === "sos" || variant === "error" ? "alert" : "status");
  toast.innerHTML = `
    <span class="toast-title">${escapeHtml(title)}</span>
    <div>${escapeHtml(message)}</div>
  `;
  container.appendChild(toast);
  window.setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(14px)";
    toast.style.transition = "all 220ms ease";
    window.setTimeout(() => toast.remove(), 240);
  }, durationMs);
}

export function setButtonLoading(btn, loading, loadingLabel = "Working...") {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(loadingLabel)}</span>`;
  } else {
    btn.disabled = false;
    if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
  }
}

export function renderConfigBannerIfNeeded(targetId = "config-warning-slot") {
  const slot = document.getElementById(targetId);
  if (!slot) return;
  if (
    CONFIG.SUPABASE_URL.includes("YOUR_SUPABASE_URL") ||
    CONFIG.SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY")
  ) {
    slot.innerHTML = `
      <div class="alert alert-warning" role="alert">
        <div>
          <strong>Supabase configuration required:</strong> Add your project URL and publishable/anon key in
          <code>js/config.js</code> (or gitignored <code>js/config.local.js</code>) to connect live authentication,
          database, SOS, and Realtime notifications.
        </div>
      </div>
    `;
  }
}

/** Resolve relative path from root or /pages/* cleanly for GitHub Pages */
export function resolvePagePath(pageFile) {
  const inPages = window.location.pathname.includes("/pages/");
  if (pageFile === "index.html") {
    return inPages ? "../index.html" : "./index.html";
  }
  return inPages ? `./${pageFile}` : `./pages/${pageFile}`;
}
// AI used: GitHub Copilot
