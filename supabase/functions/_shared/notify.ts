// Shared helper to notify eligible approved volunteers (used by create-sos and notify-eligible-volunteers)
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { haversineKm, isValidCoordinatePair } from "./auth.ts";

export interface NotifyResult {
  notified_count: number;
  skipped_duplicate_or_ineligible: number;
}

export async function dispatchVolunteerNotifications(
  adminClient: SupabaseClient,
  incidentId: string
): Promise<NotifyResult> {
  const { data: incident, error: incErr } = await adminClient
    .from("incidents")
    .select(
      "id, tracking_id, category, severity, status, is_sos, is_private, latitude, longitude, approximate_location"
    )
    .eq("id", incidentId)
    .single();

  if (incErr || !incident) {
    throw new Error("Incident not found for notification dispatch.");
  }

  // Never broadcast private, rejected, resolved, or cancelled incidents
  if (
    incident.is_private ||
    ["rejected", "resolved", "cancelled"].includes(incident.status)
  ) {
    return { notified_count: 0, skipped_duplicate_or_ineligible: 0 };
  }

  // Fetch approved, available volunteers who opted into notifications
  const { data: volunteers, error: volErr } = await adminClient
    .from("volunteer_profiles")
    .select(
      "user_id, approval_status, availability_status, notification_enabled, service_categories, response_radius_km, location_sharing, current_lat, current_lng, last_location_at"
    )
    .eq("approval_status", "approved")
    .eq("availability_status", "available")
    .eq("notification_enabled", true);

  if (volErr || !volunteers || volunteers.length === 0) {
    return { notified_count: 0, skipped_duplicate_or_ineligible: 0 };
  }

  // Check existing alerts for this incident to avoid duplicates
  const alertType = incident.is_sos ? "sos_alert" : "emergency_alert";
  const { data: existingRows } = await adminClient
    .from("notifications")
    .select("user_id")
    .eq("incident_id", incident.id)
    .eq("type", alertType);

  const alreadyNotified = new Set<string>(
    (existingRows ?? []).map((r: { user_id: string }) => r.user_id)
  );

  const hasIncidentCoords = isValidCoordinatePair(incident.latitude, incident.longitude);
  const categoryLabel = incident.category.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase());
  const priority =
    incident.severity === "critical"
      ? "critical"
      : incident.severity === "high"
      ? "high"
      : "normal";

  const staleCutoffMs = Date.now() - 2 * 60 * 60 * 1000; // 2 hours
  const rowsToInsert: Array<Record<string, unknown>> = [];
  let skipped = 0;

  for (const vol of volunteers) {
    if (alreadyNotified.has(vol.user_id)) {
      skipped++;
      continue;
    }

    // Category filter (SOS always matches unless explicitly empty and user wants nothing)
    const cats: string[] = Array.isArray(vol.service_categories)
      ? vol.service_categories
      : [];
    if (
      !incident.is_sos &&
      cats.length > 0 &&
      !cats.includes(incident.category)
    ) {
      skipped++;
      continue;
    }

    // Distance filter only applies when BOTH locations exist and volunteer's shared location is fresh
    let distanceKm: number | null = null;
    const volLocationFresh =
      vol.location_sharing &&
      isValidCoordinatePair(vol.current_lat, vol.current_lng) &&
      vol.last_location_at &&
      new Date(vol.last_location_at).getTime() >= staleCutoffMs;

    if (hasIncidentCoords && volLocationFresh) {
      distanceKm = haversineKm(
        vol.current_lat as number,
        vol.current_lng as number,
        incident.latitude as number,
        incident.longitude as number
      );
      if (
        typeof vol.response_radius_km === "number" &&
        vol.response_radius_km > 0 &&
        distanceKm > vol.response_radius_km
      ) {
        skipped++;
        continue;
      }
    }

    const distanceNote =
      distanceKm !== null ? ` • Approximately ${distanceKm.toFixed(1)} km away` : "";

    // Privacy: never include citizen name, phone, or exact private address in general alert notifications!
    rowsToInsert.push({
      user_id: vol.user_id,
      incident_id: incident.id,
      type: alertType,
      priority,
      delivery_status: "delivered",
      title: incident.is_sos
        ? "NEW EMERGENCY SOS ALERT"
        : "NEW EMERGENCY ALERT",
      body: `Emergency type: ${categoryLabel} • Severity: ${incident.severity.toUpperCase()} • Location: ${incident.approximate_location} • Tracking ID: ${incident.tracking_id}${distanceNote}`,
      metadata: {
        tracking_id: incident.tracking_id,
        category: incident.category,
        severity: incident.severity,
        is_sos: Boolean(incident.is_sos),
        approximate_location: incident.approximate_location,
        ...(distanceKm !== null ? { approx_distance_km: distanceKm } : {}),
      },
    });
  }

  if (rowsToInsert.length === 0) {
    return { notified_count: 0, skipped_duplicate_or_ineligible: skipped };
  }

  const { error: insertErr } = await adminClient
    .from("notifications")
    .upsert(rowsToInsert, {
      onConflict: "user_id,incident_id,type",
      ignoreDuplicates: true,
    });

  if (insertErr) {
    console.error("Notification batch insert error:", insertErr.message);
    // Fallback row-by-row ignoring unique conflict
    let inserted = 0;
    for (const row of rowsToInsert) {
      const { error: singleErr } = await adminClient
        .from("notifications")
        .insert(row);
      if (!singleErr) inserted++;
      else skipped++;
    }
    return { notified_count: inserted, skipped_duplicate_or_ineligible: skipped };
  }

  return {
    notified_count: rowsToInsert.length,
    skipped_duplicate_or_ineligible: skipped,
  };
}
// AI used: GitHub Copilot
