/**
 * RESCUE MAP — Geolocation, Accuracy Assessment & Haversine Distance Utilities
 *
 * PRIVACY & HONESTY RULES:
 *  - NEVER substitute default Pokhara coordinates as a fake current GPS location.
 *  - Always report GPS accuracy honestly.
 *  - Straight-line distance is labeled "Approximately X.X km away" — NEVER driving distance.
 *  - Never track volunteers continuously without explicit opt-in permission.
 */

export function isValidCoordinates(lat, lng) {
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

/**
 * Classifies GPS horizontal accuracy honestly (never calls coarse accuracy "exact").
 */
export function describeAccuracy(meters) {
  if (typeof meters !== "number" || !Number.isFinite(meters) || meters < 0) {
    return { level: "poor", label: "Accuracy unknown", advice: "Please verify the pin position on the map." };
  }
  const rounded = Math.round(meters);
  if (rounded <= 25) {
    return {
      level: "good",
      label: `±${rounded} m (High accuracy)`,
      advice: "Strong GPS signal captured.",
    };
  }
  if (rounded <= 100) {
    return {
      level: "fair",
      label: `±${rounded} m (Moderate accuracy)`,
      advice: "Approximate area. Verify or drag the map pin if needed.",
    };
  }
  return {
    level: "poor",
    label: `±${rounded} m (Low accuracy)`,
    advice: "GPS signal is weak — please check and adjust the marker manually.",
  };
}

/**
 * Requests browser geolocation with high accuracy enabled.
 * Rejects cleanly with user-friendly message & code if denied/unavailable/timeout.
 */
export function getCurrentGpsPosition(options = {}) {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      const err = new Error("Geolocation is not supported by this browser.");
      err.code = "UNSUPPORTED";
      reject(err);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        if (!isValidCoordinates(latitude, longitude)) {
          const err = new Error("Received invalid GPS coordinates from device.");
          err.code = "INVALID_COORDS";
          reject(err);
          return;
        }
        resolve({
          latitude,
          longitude,
          accuracy_meters: typeof accuracy === "number" && Number.isFinite(accuracy) ? accuracy : null,
          captured_at: new Date(position.timestamp || Date.now()).toISOString(),
          source: "gps",
        });
      },
      (geoErr) => {
        let code = "POSITION_UNAVAILABLE";
        let message = "Unable to determine your current GPS location.";
        if (geoErr.code === 1) {
          code = "PERMISSION_DENIED";
          message = "Location permission was denied. You can choose your location manually on the map or call emergency services directly.";
        } else if (geoErr.code === 3) {
          code = "TIMEOUT";
          message = "GPS request timed out. Move to an open area and retry, or select your location manually on the map.";
        }
        const err = new Error(message);
        err.code = code;
        reject(err);
      },
      {
        enableHighAccuracy: true,
        timeout: options.timeout ?? 15000,
        maximumAge: options.maximumAge ?? 0,
      }
    );
  });
}

/**
 * Haversine straight-line distance in kilometers.
 */
export function calculateHaversineKm(lat1, lon1, lat2, lon2) {
  if (!isValidCoordinates(lat1, lon1) || !isValidCoordinates(lat2, lon2)) {
    return null;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371.0;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.asin(Math.min(1, Math.sqrt(a)));
  return Math.round(R * c * 10) / 10;
}

/**
 * Honest straight-line distance phrasing (never called driving distance or ETA).
 */
export function formatApproxDistance(km) {
  if (typeof km !== "number" || !Number.isFinite(km) || km < 0) return null;
  if (km < 0.2) return "Approximately less than 200 m away";
  return `Approximately ${km.toFixed(1)} km away`;
}

/**
 * Starts an explicit opt-in watcher for an approved volunteer who enabled location sharing.
 * Returns a stop() function to clean up cleanly.
 */
export function startVolunteerLocationWatcher(onPosition, onError, minIntervalMs = 30_000) {
  if (!("geolocation" in navigator)) {
    onError?.(new Error("Geolocation is not supported by this browser."));
    return () => {};
  }

  let lastSentAt = 0;
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const now = Date.now();
      if (now - lastSentAt < minIntervalMs) return;
      const { latitude, longitude, accuracy } = pos.coords;
      if (!isValidCoordinates(latitude, longitude)) return;
      lastSentAt = now;
      onPosition({
        latitude,
        longitude,
        accuracy_meters: typeof accuracy === "number" ? accuracy : null,
        captured_at: new Date(pos.timestamp || now).toISOString(),
      });
    },
    (err) => onError?.(err),
    {
      enableHighAccuracy: true,
      maximumAge: 15000,
      timeout: 20000,
    }
  );

  return () => {
    navigator.geolocation.clearWatch(watchId);
  };
}
// AI used: GitHub Copilot
