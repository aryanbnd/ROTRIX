import { getSupabase } from "./supabase-client.js";
import { escapeHtml, formatTimestamp, showToast } from "./utils.js";

export async function initAdminChat({ incidents = [] }) {
  const sb = getSupabase();
  if (!sb) return;
  if (incidents.length === 0) {
    const { data } = await sb
      .from("incidents")
      .select("id, tracking_code")
      .order("created_at", { ascending: false })
      .limit(100);
    incidents = data || [];
  }

  const roomType = document.getElementById("admin-chat-room-type");
  const incidentWrap = document.getElementById("admin-chat-incident-room-wrap");
  const incidentSelect = document.getElementById("admin-chat-incident-select");
  const messageList = document.getElementById("admin-chat-messages");
  const form = document.getElementById("admin-chat-form");
  const input = document.getElementById("admin-chat-input");
  const status = document.getElementById("admin-chat-realtime-status");
  let channel = null;
  let acctUserId = null;
  const acct = await sb.auth.getUser();
  acctUserId = acct.data.user?.id || null;

  incidentSelect.innerHTML = `<option value="">Select an incident</option>` + incidents
    .map((inc) => `<option value="${escapeHtml(inc.id)}">${escapeHtml(inc.tracking_id || inc.tracking_code || inc.id)}</option>`)
    .join("");

  const currentIncidentId = () => roomType.value === "incident" ? incidentSelect.value : null;

  async function loadMessages() {
    const incidentId = currentIncidentId();
    let query = sb
      .from("volunteer_chat_messages")
      .select("id, incident_id, sender_id, body, created_at, profiles(full_name, role)")
      .order("created_at", { ascending: true })
      .limit(300);
    query = incidentId ? query.eq("incident_id", incidentId) : query.is("incident_id", null);
    const { data, error } = await query;
    if (error) {
      messageList.innerHTML = `<div class="alert alert-danger">${escapeHtml(error.message)}</div>`;
      return;
    }
    renderMessages(data || []);
  }

  function renderMessages(messages) {
    if (messages.length === 0) {
      messageList.innerHTML = `<div class="empty-state">No volunteer chat messages here.</div>`;
      return;
    }
    messageList.innerHTML = messages.map((message) => {
      const profile = message.profiles || {};
      const mine = message.sender_id === acctUserId;
      return `
        <div class="chat-message ${mine ? "mine" : ""} ${profile.role === "admin" ? "admin" : ""}">
          <div class="flex-between">
            <strong>${escapeHtml(profile.full_name || "Volunteer")}</strong>
            <span class="text-sm text-muted">${escapeHtml(formatTimestamp(message.created_at))}</span>
          </div>
          <div class="chat-message-body mt-1">${escapeHtml(message.body)}</div>
          <button type="button" class="btn btn-danger btn-sm mt-1" data-delete-chat="${escapeHtml(message.id)}">Delete</button>
        </div>`;
    }).join("");

    messageList.querySelectorAll("[data-delete-chat]").forEach((button) => {
      button.addEventListener("click", async () => {
        const { error } = await sb.from("volunteer_chat_messages").delete().eq("id", button.dataset.deleteChat);
        if (error) showToast("Could not delete message", error.message, "error");
        else loadMessages();
      });
    });
    messageList.scrollTop = messageList.scrollHeight;
  }

  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel(`admin-chat-${currentIncidentId() || "general"}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "volunteer_chat_messages" }, () => loadMessages())
      .subscribe((state) => {
        if (status) status.textContent = state === "SUBSCRIBED" ? "Realtime Connected" : "Reconnecting…";
      });
  }

  roomType.addEventListener("change", () => {
    incidentWrap.classList.toggle("hidden", roomType.value !== "incident");
    loadMessages();
    subscribe();
  });
  incidentSelect.addEventListener("change", () => {
    loadMessages();
    subscribe();
  });

  form.onsubmit = async (event) => {
    event.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    const incidentId = currentIncidentId();
    if (roomType.value === "incident" && !incidentId) {
      showToast("Select an incident", "Choose an incident chat room first.", "warn");
      return;
    }
    const { error } = await sb.from("volunteer_chat_messages").insert({
      incident_id: incidentId,
      sender_id: acctUserId,
      body,
    });
    if (error) {
      showToast("Chat message failed", error.message, "error");
      return;
    }
    input.value = "";
    await loadMessages();
  };

  incidentWrap.classList.toggle("hidden", roomType.value !== "incident");
  await loadMessages();
  subscribe();
}
