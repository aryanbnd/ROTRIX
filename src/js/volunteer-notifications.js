/**
 * RESCUE MAP — Volunteer Realtime Emergency Notification Manager
 *
 * Uses Supabase Realtime subscribed strictly to the authenticated volunteer's
 * notifications rows (RLS-protected) with:
 *  - Deduplication by notification ID
 *  - Unread badge updates
 *  - In-app alert banner + toast
 *  - Optional Browser Notifications API (NEVER requested on page load!)
 *  - Clean unsubscribe on page unload & reconnect handling
 */
import { getSupabase } from "./supabase-client.js";
import {
  escapeHtml,
  formatRelativeTime,
  severityBadgeClass,
  showToast,
} from "./utils.js";

export class VolunteerNotificationCenter {
  constructor({ userId, onAcceptClick, onViewIncidentClick, onRefreshIncidents }) {
    this.userId = userId;
    this.onAcceptClick = onAcceptClick;
    this.onViewIncidentClick = onViewIncidentClick;
    this.onRefreshIncidents = onRefreshIncidents;
    this.channel = null;
    this.seenIds = new Set();
    this.notifications = [];
    this.browserNotifyEnabled = false;
    this._cleanupBound = () => this.unsubscribe();
  }

  async init() {
    await this.loadInitial();
    this.subscribe();
    window.addEventListener("beforeunload", this._cleanupBound);
    window.addEventListener("pagehide", this._cleanupBound);
  }

  async loadInitial() {
    const sb = getSupabase();
    if (!sb) return;
    const { data, error } = await sb
      .from("notifications")
      .select("id, incident_id, type, title, message, is_read, created_at")
      .eq("user_id", this.userId)
      .order("created_at", { ascending: false })
      .limit(30);

    if (error) {
      console.warn("Failed to load notifications:", error.message);
      return;
    }

    this.notifications = (data ?? []).map((n) => ({
      ...n,
      body: n.message,
      priority: n.type === "critical" ? "critical" : n.type === "warning" ? "high" : "normal",
      metadata: {},
    }));
    this.notifications.forEach((n) => this.seenIds.add(n.id));
    this.render();
  }

  subscribe() {
    const sb = getSupabase();
    if (!sb || this.channel) return;

    this.channel = sb
      .channel(`volunteer-alerts-${this.userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${this.userId}`,
        },
        (payload) => this.handleIncomingNotification(payload.new)
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "incidents",
        },
        () => {
          // Refresh available incident discovery list when a new incident lands
          this.onRefreshIncidents?.();
        }
      )
      .subscribe((status) => {
        const pill = document.getElementById("realtime-status-pill");
        if (!pill) return;
        if (status === "SUBSCRIBED") {
          pill.className = "badge badge-ok";
          pill.textContent = "Realtime Connected";
        } else if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          pill.className = "badge badge-medium";
          pill.textContent = "Reconnecting…";
        }
      });
  }

  handleIncomingNotification(notif) {
    if (!notif || !notif.id || this.seenIds.has(notif.id)) return;
    this.seenIds.add(notif.id);
    this.notifications.unshift({
      ...notif,
      body: notif.message || notif.body,
      priority: notif.type === "critical" ? "critical" : notif.type === "warning" ? "high" : "normal",
      metadata: notif.metadata || {},
    });
    this.notifications = this.notifications.slice(0, 40);
    this.render();

    const isSos = notif.type === "sos_alert" || notif.type === "critical" || notif.metadata?.is_sos;
    const isEmergency = isSos || notif.type === "emergency_alert" || notif.type === "warning";

    showToast(
      notif.title || "New Alert",
      notif.body || "Check your volunteer dashboard.",
      isSos || notif.priority === "critical" ? "sos" : "warn",
      9000
    );

    if (isEmergency) {
      this.showBanner(notif);
      this.onRefreshIncidents?.();
      this.maybeShowBrowserNotification(notif);
    }
  }

  showBanner(notif) {
    const slot = document.getElementById("realtime-banner-slot");
    if (!slot) return;
    const trackingId = notif.metadata?.tracking_id || "";
    const incidentId = notif.incident_id || "";
    slot.innerHTML = `
      <div class="realtime-banner" role="alert">
        <div>
          <span class="badge ${notif.type === "sos_alert" ? "badge-sos" : severityBadgeClass(notif.priority)}">${escapeHtml(notif.title)}</span>
          <div class="text-sm mt-1">${escapeHtml(notif.body)}</div>
        </div>
        <div class="flex-wrap">
          ${trackingId ? `<button type="button" class="btn btn-secondary btn-sm" data-banner-view="${escapeHtml(trackingId)}">View Incident</button>` : ""}
          ${incidentId ? `<button type="button" class="btn btn-sos btn-sm" data-banner-accept="${escapeHtml(incidentId)}">Accept Assignment</button>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" id="btn-dismiss-banner">Dismiss</button>
        </div>
      </div>
    `;

    slot.querySelector("[data-banner-view]")?.addEventListener("click", () => {
      this.onViewIncidentClick?.(trackingId);
    });
    slot.querySelector("[data-banner-accept]")?.addEventListener("click", () => {
      this.onAcceptClick?.(incidentId);
    });
    slot.querySelector("#btn-dismiss-banner")?.addEventListener("click", () => {
      slot.innerHTML = "";
    });
  }

  async markAsRead(notificationId) {
    const sb = getSupabase();
    if (!sb) return;
    const { error } = await sb
      .from("notifications")
      .update({ is_read: true })
      .eq("id", notificationId)
      .eq("user_id", this.userId);
    if (!error) {
      const target = this.notifications.find((n) => n.id === notificationId);
      if (target) {
        target.is_read = true;
      }
      this.render();
    }
  }

  async markAllRead() {
    const sb = getSupabase();
    if (!sb) return;
    await sb
      .from("notifications")
      .update({ is_read: true })
      .eq("user_id", this.userId)
      .eq("is_read", false);
    this.notifications.forEach((n) => {
      n.is_read = true;
    });
    this.render();
  }

  /**
   * Requests browser Notifications API permission ONLY when user clicks the opt-in button.
   * Honestly explains that browser notifications require the page to stay open.
   */
  async enableBrowserNotifications() {
    if (!("Notification" in window)) {
      showToast("Not supported", "This browser does not support desktop notifications.", "warn");
      return false;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      this.browserNotifyEnabled = true;
      showToast(
        "Browser alerts enabled",
        "Alerts appear while RESCUE MAP is open. Background push requires a configured push service.",
        "success"
      );
      return true;
    }
    showToast("Permission not granted", "In-app Realtime alerts will continue working inside the dashboard.", "info");
    return false;
  }

  maybeShowBrowserNotification(notif) {
    if (!this.browserNotifyEnabled || !("Notification" in window) || Notification.permission !== "granted") {
      return;
    }
    try {
      new Notification(notif.title || "RESCUE MAP Emergency Alert", {
        body: notif.body || "Open RESCUE MAP to review this emergency.",
        tag: notif.id,
      });
    } catch {
      // Silently skip if browser blocks background Notification constructor
    }
  }

  render() {
    const unreadCount = this.notifications.filter((n) => !n.is_read).length;
    const badgeEl = document.getElementById("notif-unread-badge");
    const statEl = document.getElementById("vol-stat-unread");
    if (badgeEl) {
      badgeEl.textContent = String(unreadCount);
      badgeEl.classList.toggle("hidden", unreadCount === 0);
    }
    if (statEl) statEl.textContent = String(unreadCount);

    const listEl = document.getElementById("volunteer-notifications-list");
    if (!listEl) return;

    if (this.notifications.length === 0) {
      listEl.innerHTML = `<div class="empty-state">No emergency notifications yet. Set your status to <strong>Available</strong> to receive alerts.</div>`;
      return;
    }

    listEl.innerHTML = this.notifications
      .map((n) => {
        const trackingId = n.metadata?.tracking_id || "";
        const isAlert = ["emergency_alert", "sos_alert", "critical", "warning"].includes(n.type);
        return `
          <div class="notif-item ${n.is_read ? "" : "unread"}" data-notif-id="${escapeHtml(n.id)}">
            <div class="flex-between">
              <span class="badge ${n.type === "sos_alert" ? "badge-sos" : severityBadgeClass(n.priority)}">${escapeHtml(n.title)}</span>
              <span class="text-sm text-muted">${escapeHtml(formatRelativeTime(n.created_at))}</span>
            </div>
            <p class="text-sm mt-1 mb-1">${escapeHtml(n.body)}</p>
            <div class="notif-item-actions">
              ${isAlert && trackingId ? `<button type="button" class="btn btn-secondary btn-sm" data-notif-view="${escapeHtml(trackingId)}">View Incident</button>` : ""}
              ${isAlert && n.incident_id ? `<button type="button" class="btn btn-primary btn-sm" data-notif-accept="${escapeHtml(n.incident_id)}">Accept Assignment</button>` : ""}
              ${!n.is_read ? `<button type="button" class="btn btn-ghost btn-sm" data-notif-read="${escapeHtml(n.id)}">Mark Read</button>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-notif-view]").forEach((btn) => {
      btn.addEventListener("click", () => this.onViewIncidentClick?.(btn.dataset.notifView));
    });
    listEl.querySelectorAll("[data-notif-accept]").forEach((btn) => {
      btn.addEventListener("click", () => this.onAcceptClick?.(btn.dataset.notifAccept));
    });
    listEl.querySelectorAll("[data-notif-read]").forEach((btn) => {
      btn.addEventListener("click", () => this.markAsRead(btn.dataset.notifRead));
    });
  }

  unsubscribe() {
    window.removeEventListener("beforeunload", this._cleanupBound);
    window.removeEventListener("pagehide", this._cleanupBound);
    const sb = getSupabase();
    if (sb && this.channel) {
      sb.removeChannel(this.channel);
      this.channel = null;
    }
  }
}
// AI used: GitHub Copilot
