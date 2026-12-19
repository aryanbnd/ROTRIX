// RESCUE MAP — Edge Function: triage-incident (POST)
// Uses Gemini API server-side (never exposes GEMINI_API_KEY to browser) to suggest
// incident category, severity, and a concise triage note.

import { handlePreflight, jsonResponse, errorResponse, requirePost } from "../_shared/cors.ts";
import { authenticateRequest, enforceRateLimit, sanitizeText } from "../_shared/auth.ts";

const VALID_CATEGORIES = new Set([
  "road_accident",
  "medical",
  "fire",
  "flood",
  "landslide",
  "rescue",
  "earthquake",
  "missing_person",
  "sos_unknown",
  "other",
]);

const VALID_SEVERITIES = new Set(["low", "medium", "high", "critical"]);

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  const methodErr = requirePost(req);
  if (methodErr) return methodErr;

  try {
    const auth = await authenticateRequest(req);
    if (!auth.ctx) {
      return errorResponse(auth.error ?? "Authentication required.", auth.status ?? 401, "UNAUTHORIZED");
    }

    const { user, adminClient } = auth.ctx;
    const allowed = await enforceRateLimit(adminClient, `triage:${user.id}`, 10, 300);
    if (!allowed) {
      return errorResponse("Too many AI triage requests. Please submit the form directly.", 429, "RATE_LIMITED");
    }

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return errorResponse("Invalid JSON request body.", 400, "INVALID_JSON");
    }

    const description = sanitizeText(payload.description, 1500);
    if (!description || description.length < 10) {
      return errorResponse("Provide at least 10 characters describing the emergency.", 400, "DESCRIPTION_TOO_SHORT");
    }

    const geminiKey = Deno.env.get("GEMINI_API_KEY");
    if (!geminiKey) {
      return jsonResponse({
        ok: true,
        configured: false,
        message: "Gemini AI triage is not configured on this server. Please choose the category and severity manually.",
      });
    }

    const model = Deno.env.get("GEMINI_MODEL") ?? "gemini-2.5-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(geminiKey)}`;

    const prompt = `You are an emergency triage assistant for RESCUE MAP (Pokhara, Nepal).
Analyze the incident description and return ONLY valid JSON with these exact keys:
- "category": one of ["road_accident","medical","fire","flood","landslide","rescue","earthquake","missing_person","sos_unknown","other"]
- "severity": one of ["low","medium","high","critical"]
- "summary": concise 1-2 sentence responder triage summary (do not claim services are dispatched)
- "safety_tip": 1 short immediate safety reminder for the reporter

Incident description: ${description}`;

    const aiRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2,
          maxOutputTokens: 256,
        },
      }),
    });

    if (!aiRes.ok) {
      console.error("Gemini API error status:", aiRes.status);
      return errorResponse("AI triage is temporarily unavailable. Select category and severity manually.", 502, "AI_UNAVAILABLE");
    }

    const aiJson = await aiRes.json();
    const rawText = aiJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return errorResponse("Could not parse AI triage response.", 502, "AI_PARSE_ERROR");
    }

    const suggestedCategory =
      typeof parsed.category === "string" && VALID_CATEGORIES.has(parsed.category)
        ? parsed.category
        : "other";
    const suggestedSeverity =
      typeof parsed.severity === "string" && VALID_SEVERITIES.has(parsed.severity)
        ? parsed.severity
        : "medium";
    const summary = sanitizeText(parsed.summary, 350) ?? "Triage review complete.";
    const safetyTip = sanitizeText(parsed.safety_tip, 220) ?? "If you are in immediate danger, call 100 (Police), 102 (Ambulance), or 101 (Fire).";

    await adminClient.from("ai_triage_logs").insert({
      user_id: user.id,
      suggested_category: suggestedCategory,
      suggested_severity: suggestedSeverity,
      summary,
      provider: "gemini",
      model,
    });

    return jsonResponse({
      ok: true,
      configured: true,
      suggestion: {
        category: suggestedCategory,
        severity: suggestedSeverity,
        summary,
        safety_tip: safetyTip,
      },
    });
  } catch (err) {
    console.error("triage-incident error:", err);
    return errorResponse("Unexpected error during AI triage.", 500, "INTERNAL_ERROR");
  }
});
// AI used: GitHub Copilot
