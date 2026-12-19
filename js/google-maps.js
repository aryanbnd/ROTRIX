/**
 * RESCUE MAP — Google Maps JavaScript API & Official Directions URL Helper
 *
 * KEY DESIGN GUARANTEES:
 *  1. Official Google Maps Directions URLs ALWAYS work even when GOOGLE_MAPS_API_KEY
 *     is NOT configured!
 *  2. Initial interactive map centers on Pokhara, Nepal (28.2096, 83.9856).
 *  3. Custom SVG markers differentiate critical (coral), high (orange),
 *     medium (yellow), low (lime), and SOS (distinctive expanding-ring icon).
 *  4. Reverse geocoding only runs when the Google Maps API is loaded & authorized.
 */
import { CONFIG, isGoogleMapsKeyConfigured } from "./config.js";
import { isValidCoordinates } from "./location.js";
import { escapeHtml, formatCategory, formatStatus } from "./utils.js";

const VALID_TRAVEL_MODES = new Set(["driving", "walking", "bicycling"]);

let _mapsLoadPromise = null;

/**
 * Official Google Maps Directions URL using REAL incident coordinates.
 * Works on mobile (opens Google Maps app if installed) and desktop browsers.
 */
export function buildGoogleMapsDirectionsUrl(latitude, longitude, travelMode = "driving") {
  if (!isValidCoordinates(Number(latitude), Number(longitude))) {
    return null;
  }
  const lat = Number(latitude).toFixed(6);
  const lng = Number(longitude).toFixed(6);
  const mode = VALID_TRAVEL_MODES.has(travelMode) ? travelMode : "driving";
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${lat},${lng}`
  )}&travelmode=${encodeURIComponent(mode)}`;
}

/**
 * Official Google Maps View Pin URL (useful fallback when API key isn't set).
 */
export function buildGoogleMapsPlaceUrl(latitude, longitude) {
  if (!isValidCoordinates(Number(latitude), Number(longitude))) return null;
  const lat = Number(latitude).toFixed(6);
  const lng = Number(longitude).toFixed(6);
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`;
}

/**
 * Dynamically loads Google Maps JavaScript API only when key is configured.
 */
export function loadGoogleMapsApi() {
  if (window.google?.maps?.Map) {
    return Promise.resolve(window.google.maps);
  }
  if (!isGoogleMapsKeyConfigured()) {
    return Promise.reject(new Error("GOOGLE_MAPS_API_KEY_NOT_CONFIGURED"));
  }
  if (_mapsLoadPromise) return _mapsLoadPromise;

  _mapsLoadPromise = new Promise((resolve, reject) => {
    const callbackName = "__rescueMapInitCallback";
    window[callbackName] = () => {
      delete window[callbackName];
      if (window.google?.maps?.Map) resolve(window.google.maps);
      else reject(new Error("Google Maps failed to initialize."));
    };

    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      CONFIG.GOOGLE_MAPS_API_KEY
    )}&callback=${callbackName}&v=weekly`;
    script.async = true;
    script.defer = true;
    script.onerror = () => {
      delete window[callbackName];
      _mapsLoadPromise = null;
      reject(new Error("Could not load Google Maps JavaScript API."));
    };
    document.head.appendChild(script);
  });

  return _mapsLoadPromise;
}

/** Dark alpine-friendly Google Maps styling */
export const DARK_MAP_STYLE = [
  { elementType: "geometry", stylers: [{ color: "#141d28" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#0b1118" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#9fb0c4" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#223042" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#2d435c" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#0a2230" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#132924" }] },
];

export function severityColor(severity) {
  switch ((severity || "").toLowerCase()) {
    case "critical": return "#ff5747";
    case "high": return "#f97316";
    case "medium": return "#eab308";
    case "low": return "#84cc16";
    default: return "#14b8a6";
  }
}

/**
 * Custom SVG marker data URL (supports standard severity pin & distinctive SOS marker).
 */
export function buildMarkerIcon(severity, isSos = false) {
  const fill = isSos ? "#ff5747" : severityColor(severity);
  const svg = isSos
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44">
         <circle cx="22" cy="22" r="19" fill="${fill}" fill-opacity="0.24"/>
         <circle cx="22" cy="22" r="13" fill="${fill}" stroke="#ffffff" stroke-width="2.5"/>
         <text x="22" y="25.5" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" font-weight="700" fill="#ffffff">SOS</text>
       </svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="40" viewBox="0 0 32 40">
         <path d="M16 1C7.7 1 1 7.7 1 16c0 10.6 15 23 15 23s15-12.4 15-23C31 7.7 24.3 1 16 1z" fill="${fill}" stroke="#ffffff" stroke-width="2"/>
         <circle cx="16" cy="16" r="5.5" fill="#0b1118" fill-opacity="0.72"/>
       </svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
  };
}

/**
 * Renders an honest fallback panel when GOOGLE_MAPS_API_KEY is not configured.
 * Still displays real coordinates (if captured) AND working Google Maps links!
 */
export function renderMapFallback(container, opts = {}) {
  if (!container) return;
  const hasCoords = isValidCoordinates(Number(opts.lat), Number(opts.lng));
  const dirUrl = hasCoords ? buildGoogleMapsDirectionsUrl(opts.lat, opts.lng, opts.travelMode || "driving") : null;
  const viewUrl = hasCoords ? buildGoogleMapsPlaceUrl(opts.lat, opts.lng) : null;
  const lat = hasCoords ? Number(opts.lat) : CONFIG.DEFAULT_CENTER.lat;
  const lng = hasCoords ? Number(opts.lng) : CONFIG.DEFAULT_CENTER.lng;
  const bbox = `${(lng - 0.055).toFixed(5)},${(lat - 0.035).toFixed(5)},${(lng + 0.055).toFixed(5)},${(lat + 0.035).toFixed(5)}`;
  const osmEmbedUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(`${lat},${lng}`)}`;

  container.innerHTML = `
    <div class="map-fallback" style="padding:0">
      <iframe
        title="${escapeHtml(opts.title || "Pokhara map")}"
        src="${escapeHtml(osmEmbedUrl)}"
        style="width:100%;height:100%;border:0"
        loading="lazy"
        referrerpolicy="no-referrer-when-downgrade"
        allowfullscreen
      ></iframe>
      ${dirUrl || viewUrl ? `
        <div class="flex-wrap" style="position:absolute;right:0.75rem;bottom:0.75rem;z-index:2">
          ${dirUrl ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(dirUrl)}" target="_blank" rel="noopener noreferrer">Directions</a>` : ""}
        </div>
      ` : ""}
    </div>
  `;
}

/**
 * Creates an interactive Google Map centered on Pokhara (or provided center).
 * Returns { map, addIncidentMarker, setSelectableMarker, drawPulseCircle, clearMarkers }.
 */
export async function createInteractiveMap(container, options = {}) {
  if (!container) return null;
  let maps;
  try {
    maps = await loadGoogleMapsApi();
  } catch {
    renderMapFallback(container, {
      lat: options.center?.lat,
      lng: options.center?.lng,
      title: options.fallbackTitle,
      message: options.fallbackMessage,
    });
    return null;
  }

  const center =
    options.center && isValidCoordinates(options.center.lat, options.center.lng)
      ? { lat: options.center.lat, lng: options.center.lng }
      : { lat: CONFIG.DEFAULT_CENTER.lat, lng: CONFIG.DEFAULT_CENTER.lng };

  const map = new maps.Map(container, {
    center,
    zoom: options.zoom ?? CONFIG.DEFAULT_ZOOM,
    styles: DARK_MAP_STYLE,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: true,
  });

  const infoWindow = new maps.InfoWindow();
  const markers = [];
  const circles = [];
  const pulseTimers = [];

  function addPulseCircle(lat, lng, color = "#ff5747", baseRadius = 180) {
    const circle = new maps.Circle({
      map,
      center: { lat, lng },
      radius: baseRadius,
      strokeColor: color,
      strokeOpacity: 0.55,
      strokeWeight: 1.5,
      fillColor: color,
      fillOpacity: 0.14,
      clickable: false,
    });
    circles.push(circle);

    // Subtle slow expanding ring (respects reduced motion)
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      let step = 0;
      const timer = window.setInterval(() => {
        step = (step + 1) % 30;
        const factor = 1 + (step / 30) * 1.4;
        circle.setRadius(baseRadius * factor);
        circle.setOptions({
          strokeOpacity: Math.max(0.08, 0.55 - (step / 30) * 0.48),
          fillOpacity: Math.max(0.02, 0.16 - (step / 30) * 0.14),
        });
      }, 120);
      pulseTimers.push(timer);
    }
    return circle;
  }

  function addIncidentMarker(incident) {
    const lat = Number(incident.latitude ?? incident.approx_lat);
    const lng = Number(incident.longitude ?? incident.approx_lng);
    if (!isValidCoordinates(lat, lng)) return null;

    const isSos = Boolean(incident.is_sos);
    const marker = new maps.Marker({
      map,
      position: { lat, lng },
      icon: buildMarkerIcon(incident.severity, isSos),
      title: `${formatCategory(incident.category)} — ${incident.severity}`,
      zIndex: isSos ? 999 : undefined,
    });

    if (isSos) {
      addPulseCircle(lat, lng, "#ff5747", 220);
    }

    marker.addListener("click", () => {
      const dirUrl = incident.allowDirections
        ? buildGoogleMapsDirectionsUrl(lat, lng, "driving")
        : null;
      const tid = incident.tracking_id || incident.tracking_code_masked || "";
      const html = `
        <div style="color:#0f172a;font-family:Inter,sans-serif;max-width:240px;line-height:1.4">
          <div style="font-weight:700;margin-bottom:4px">${escapeHtml(isSos ? "SOS Alert" : formatCategory(incident.category))}</div>
          ${tid ? `<div style="font-family:monospace;font-size:12px;margin-bottom:4px">${escapeHtml(tid)}</div>` : ""}
          <div style="font-size:12px">Severity: <strong>${escapeHtml((incident.severity || "").toUpperCase())}</strong></div>
          <div style="font-size:12px">Status: ${escapeHtml(formatStatus(incident.status))}</div>
          <div style="font-size:12px;margin-bottom:6px">${escapeHtml(incident.approximate_location || incident.approximate_area || "")}</div>
          ${dirUrl ? `<a href="${escapeHtml(dirUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:5px 10px;background:#0f766e;color:#fff;border-radius:6px;font-size:12px;font-weight:600;text-decoration:none">Get Directions</a>` : ""}
        </div>
      `;
      infoWindow.setContent(html);
      infoWindow.open(map, marker);
      options.onMarkerClick?.(incident);
    });

    markers.push(marker);
    return marker;
  }

  let selectableMarker = null;
  function setSelectableMarker(lat, lng, { draggable = true, isSos = false, onMove } = {}) {
    if (!isValidCoordinates(lat, lng)) return null;
    if (!selectableMarker) {
      selectableMarker = new maps.Marker({
        map,
        position: { lat, lng },
        draggable,
        icon: buildMarkerIcon(isSos ? "critical" : "high", isSos),
        title: draggable ? "Drag to adjust location" : "Selected location",
      });
      if (draggable) {
        selectableMarker.addListener("dragend", (ev) => {
          onMove?.(ev.latLng.lat(), ev.latLng.lng());
        });
      }
      if (onMove) {
        map.addListener("click", (ev) => {
          const nLat = ev.latLng.lat();
          const nLng = ev.latLng.lng();
          selectableMarker.setPosition({ lat: nLat, lng: nLng });
          onMove(nLat, nLng);
        });
      }
    } else {
      selectableMarker.setPosition({ lat, lng });
    }
    map.panTo({ lat, lng });
    if (map.getZoom() < 15) map.setZoom(15);
    return selectableMarker;
  }

  function clearMarkers() {
    markers.forEach((m) => m.setMap(null));
    markers.length = 0;
    circles.forEach((c) => c.setMap(null));
    circles.length = 0;
    pulseTimers.forEach((t) => window.clearInterval(t));
    pulseTimers.length = 0;
  }

  function fitToMarkers() {
    if (markers.length === 0) return;
    const bounds = new maps.LatLngBounds();
    markers.forEach((m) => bounds.extend(m.getPosition()));
    map.fitBounds(bounds, 56);
    if (markers.length === 1) map.setZoom(15);
  }

  return {
    map,
    maps,
    addIncidentMarker,
    addPulseCircle,
    setSelectableMarker,
    clearMarkers,
    fitToMarkers,
    destroy: () => {
      clearMarkers();
    },
  };
}

/**
 * Optional reverse geocoding (runs ONLY when Google Maps JS API is loaded).
 */
export async function reverseGeocode(lat, lng) {
  if (!isValidCoordinates(lat, lng) || !window.google?.maps?.Geocoder) {
    return null;
  }
  return new Promise((resolve) => {
    const geocoder = new window.google.maps.Geocoder();
    geocoder.geocode({ location: { lat, lng } }, (results, status) => {
      if (status === "OK" && results && results[0]?.formatted_address) {
        resolve(results[0].formatted_address);
      } else {
        resolve(null);
      }
    });
  });
}
// AI used: GitHub Copilot
