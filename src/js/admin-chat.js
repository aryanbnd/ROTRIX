import { getSupabase } from "./supabase-client.js";
import { escapeHtml, formatTimestamp, showToast } from "./utils.js";

export async function initAdminChat({ incidents = [] } = {}) {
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
  if (status) status.textContent = "Loading chat history…";
  let channel = null;
  let acctUserId = null;
  let profileName = "Administrator";
  let messagesCache = [];
  let pollTimer = null;
  const acct = await sb.auth.getUser();
  acctUserId = acct.data.user?.id || null;
  if (acctUserId) {
    const { data: profile } = await sb
      .from("profiles")
      .select("full_name")
      .eq("id", acctUserId)
      .maybeSingle();
    profileName = profile?.full_name || "Administrator";
  }

  incidentSelect.innerHTML = `<option value="">Select an incident</option>` + incidents
    .map((inc) => `<option value="${escapeHtml(inc.id)}">${escapeHtml(inc.tracking_id || inc.tracking_code || inc.id)}</option>`)
    .join("");

  const currentIncidentId = () => roomType.value === "incident" ? incidentSelect.value : null;

  async function loadMessages() {
    const incidentId = currentIncidentId();
    const { data, error } = await sb.rpc("admin_get_chat_history", {
      p_incident_id: incidentId,
    });
    if (error) {
      let query = sb
        .from("volunteer_chat_messages")
        .select("id, incident_id, sender_id, body, created_at")
        .order("created_at", { ascending: true })
        .limit(500);
      query = incidentId ? query.eq("incident_id", incidentId) : query.is("incident_id", null);
      const fallback = await query;
      if (fallback.error) {
        messageList.innerHTML = `<div class="alert alert-danger">${escapeHtml(fallback.error.message)}</div>`;
        if (status) status.textContent = "Chat sync error";
        return;
      }
      const messages = fallback.data || [];
      const senderIds = [...new Set(messages.map((message) => message.sender_id).filter(Boolean))];
      const { data: profiles } = await sb
        .from("profiles")
        .select("id, full_name, role")
        .in("id", senderIds);
      const profileById = new Map((profiles || []).map((profile) => [profile.id, profile]));
      if (status) status.textContent = "Live • 3s database sync";
      renderMessages(messages.map((message) => ({
        ...message,
        sender_name: profileById.get(message.sender_id)?.full_name || "Volunteer",
        sender_role: profileById.get(message.sender_id)?.role || "volunteer",
      })));
      return;
    }
    if (status) status.textContent = "Live • 3s database sync";
    renderMessages(data || []);
  }

  function renderMessages(messages) {
    messagesCache = messages;
    if (messages.length === 0) {
      messageList.innerHTML = `<div class="empty-state">No volunteer chat messages here.</div>`;
      return;
    }
    messageList.innerHTML = messages.map((message) => {
      const profileName = message.sender_name || "Volunteer";
      const senderRole = message.sender_role || "volunteer";
      const mine = message.sender_id === acctUserId;
      return `
        <div class="chat-message ${mine ? "mine" : ""} ${senderRole === "admin" ? "admin" : ""}">
          <div class="flex-between">
            <strong>${escapeHtml(profileName)}</strong>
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
    const incidentId = currentIncidentId();
    channel = sb.channel(`admin-chat-${incidentId || "general"}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "volunteer_chat_messages" }, (payload) => {
        const message = payload.new || payload.old;
        if (
          (incidentId && message.incident_id !== incidentId) ||
          (!incidentId && message.incident_id !== null)
        ) return;
        loadMessages();
      })
      .subscribe((state) => {
        if (status && state === "SUBSCRIBED") status.textContent = "Live • 3s database sync";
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
    let { data: sent, error } = await sb.rpc("admin_send_chat_message", {
      p_incident_id: incidentId,
      p_body: body,
    });
    if (error) {
      const fallback = await sb
        .from("volunteer_chat_messages")
        .insert({ incident_id: incidentId, sender_id: acctUserId, body })
        .select("id, incident_id, sender_id, body, created_at")
        .single();
      if (fallback.error) {
        showToast("Chat message failed", fallback.error.message, "error");
        return;
      }
      sent = {
        message: {
          ...fallback.data,
          sender_name: profileName,
          sender_role: "admin",
        },
      };
    }
    input.value = "";
    const local = sent?.message;
    renderMessages([...messagesCache, local || {
      id: `local-${Date.now()}`,
      sender_id: acctUserId,
      sender_name: profileName,
      sender_role: "admin",
      body,
      created_at: new Date().toISOString(),
    }]);
  };

  incidentWrap.classList.toggle("hidden", roomType.value !== "incident");
  await loadMessages();
  subscribe();
  pollTimer = window.setInterval(loadMessages, 3000);

  return () => {
    if (channel) sb.removeChannel(channel);
    if (pollTimer) window.clearInterval(pollTimer);
  };
}
// AI used: GitHub Copilot
