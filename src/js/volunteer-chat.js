import { getSupabase } from "./supabase-client.js";
import { escapeHtml, formatTimestamp, showToast } from "./utils.js";

export async function initVolunteerChat({ userId, incidents = [] }) {
  const sb = getSupabase();
  if (!sb) return;

  if (incidents.length === 0) {
    const { data } = await sb
      .from("incidents")
      .select("id, tracking_code")
      .in("status", ["reported", "triaged", "assigned", "verified"])
      .order("created_at", { ascending: false })
      .limit(100);
    incidents = data || [];
  }

  const roomType = document.getElementById("chat-room-type");
  const incidentWrap = document.getElementById("chat-incident-room-wrap");
  const incidentSelect = document.getElementById("chat-incident-select");
  const messageList = document.getElementById("volunteer-chat-messages");
  const form = document.getElementById("volunteer-chat-form");
  const input = document.getElementById("volunteer-chat-input");
  const status = document.getElementById("chat-realtime-status");
  let channel = null;

  incidentSelect.innerHTML = `<option value="">Select an incident</option>` + incidents
    .map((inc) => `<option value="${escapeHtml(inc.id)}">${escapeHtml(inc.tracking_code || inc.tracking_id || inc.id)}</option>`)
    .join("");

  const currentIncidentId = () => roomType.value === "incident" ? incidentSelect.value : null;

  async function loadMessages() {
    const incidentId = currentIncidentId();
    let query = sb
      .from("volunteer_chat_messages")
      .select("id, incident_id, sender_id, body, created_at, profiles(full_name, role)")
      .order("created_at", { ascending: true })
      .limit(200);

    query = incidentId
      ? query.eq("incident_id", incidentId)
      : query.is("incident_id", null);

    const { data, error } = await query;
    if (error) {
      messageList.innerHTML = `<div class="alert alert-danger">${escapeHtml(error.message)}</div>`;
      return;
    }
    renderMessages(data || []);
  }

  function renderMessages(messages) {
    if (messages.length === 0) {
      messageList.innerHTML = `<div class="empty-state">No messages in this room yet.</div>`;
      return;
    }
    messageList.innerHTML = messages.map((message) => {
      const profile = message.profiles || {};
      const mine = message.sender_id === userId;
      const admin = profile.role === "admin";
      return `
        <div class="chat-message ${mine ? "mine" : ""} ${admin ? "admin" : ""}">
          <div class="flex-between">
            <strong>${escapeHtml(profile.full_name || "Volunteer")}</strong>
            <span class="text-sm text-muted">${escapeHtml(formatTimestamp(message.created_at))}</span>
          </div>
          <div class="chat-message-body mt-1">${escapeHtml(message.body)}</div>
        </div>`;
    }).join("");
    messageList.scrollTop = messageList.scrollHeight;
  }

  function subscribe() {
    if (channel) sb.removeChannel(channel);
    const incidentId = currentIncidentId();
    channel = sb.channel(`volunteer-chat-${incidentId || "general"}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "volunteer_chat_messages",
      }, () => loadMessages())
      .subscribe((state) => {
        if (status) {
          status.textContent = state === "SUBSCRIBED" ? "Realtime Connected" : "Reconnecting…";
        }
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
      sender_id: userId,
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

  return () => {
    if (channel) sb.removeChannel(channel);
  };
}
