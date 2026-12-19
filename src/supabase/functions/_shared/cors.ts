// Shared CORS & safe JSON response helpers for RESCUE MAP Edge Functions

export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function handlePreflight(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  return null;
}

export function jsonResponse(
  body: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function errorResponse(
  message: string,
  status = 400,
  code?: string
): Response {
  return jsonResponse(
    {
      ok: false,
      error: message,
      ...(code ? { code } : {}),
    },
    status
  );
}

export function requirePost(req: Request): Response | null {
  if (req.method !== "POST") {
    return errorResponse("Method not allowed. Use POST.", 405, "METHOD_NOT_ALLOWED");
  }
  return null;
}
// AI used: GitHub Copilot
