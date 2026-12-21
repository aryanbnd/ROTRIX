# RESCUE MAP — Pokhara Emergency Coordination Platform

## Team

- Aryan Bhandari
- Alish Adhikari
- Subodh Subedi
- Sujal Lamsal

## Problem

During local emergencies, citizens need a faster way to share accurate location and incident details with approved responders.

## Solution

RESCUE MAP provides citizen SOS reporting, Supabase authentication and database services, volunteer verification, Realtime notifications, incident tracking, and navigation to reported locations. It is focused on Pokhara, Nepal.

## Project Structure

- `src/` — complete application source mirror
- `css/`, `js/`, `pages/`, and `supabase/` — active GitHub Pages source and backend resources
- `docs/` — project diagrams and screenshots
- `assets/` — images and media
- `package.json` — local run scripts
- `LICENSE` — MIT license

## Setup and Run

1. Apply the migrations in `supabase/migrations/` in numbered order.
2. Deploy the Edge Functions in `supabase/functions/`.
3. Copy `js/config.local.example.js` to `js/config.local.js`, then replace the placeholders.
   The local file is already gitignored and must set
   `window.RESCUE_MAP_CONFIG = { SUPABASE_URL, SUPABASE_ANON_KEY }`.
4. In Supabase Auth URL Configuration, set:
   - Site URL: `https://aryanbnd.github.io/ROTRIX/`
   - Allowed redirect URLs: `https://aryanbnd.github.io/ROTRIX/pages/reset-password.html`
   - For local testing, also add `http://localhost:5500/pages/reset-password.html`
5. Run locally with `npm start`.
6. Open `http://localhost:5500/`.

**RESCUE MAP — When Every Second Matters.**

Real-backend emergency coordination platform built with HTML5, CSS3, ES Modules, **Supabase** (Auth, Postgres, RLS, Realtime, Storage, Edge Functions), optional **Gemini AI triage**, and **Google Maps** navigation/mapping. Designed to deploy cleanly on **GitHub Pages** with zero build step.

---

## Core Architecture

- **One Supabase Authentication System** with strict database-verified roles (`citizen`, `volunteer`, `admin`) and admin-gated volunteer approvals.
- **No Fake Locations**: GPS capture uses `navigator.geolocation.getCurrentPosition()` with honest accuracy reporting. Default Pokhara coordinates (`28.2096, 83.9856`) are used **only** as the initial map center, never substituted as a fake user GPS coordinate.
- **5-Step Emergency SOS Workflow**: GPS capture → location preview & manual adjustment → minimal confirmation (`ARE YOU IN AN EMERGENCY?`) → atomic `create-sos` Edge Function → `SOS RECEIVED` screen with Tracking ID, emergency disclaimer, and Nepal hotlines (`100`, `102`, `101`, `103`, `1144`).
- **Volunteer Realtime Alerts**: Supabase Realtime subscriptions with unread counts, deduplication, in-app alert banner, optional browser notifications (requested only after explicit user click), and clean unsubscribe on unload.
- **Race-Safe Assignments**: PostgreSQL row-level locking (`SELECT ... FOR UPDATE`) plus a partial unique index prevents two volunteers from claiming the same incident simultaneously.
- **Google Maps Navigation Always Works**: Official Directions URLs (`https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>&travelmode=<mode>`) work on desktop & mobile even when `GOOGLE_MAPS_API_KEY` is not configured.
- **Privacy & Security**: RLS on every exposed table, `app_private` schema for `SECURITY DEFINER` helpers, anonymized `incidents_public` table for the landing map, rate limiting on SOS/search/triage, and immutable `audit_logs`.

## Mandatory Acceptance Tests (1–20)

1. Citizen logs in via `pages/login.html` → redirects to `pages/dashboard.html`.
2. Approved volunteer logs in via `pages/volunteer-login.html` → redirects to `pages/volunteer.html`.
3. Citizen attempting to open `pages/volunteer.html` is redirected & denied by DB checks.
4. Volunteer attempting to open `pages/admin.html` is redirected & denied by RLS/DB checks.
5. Citizen presses SOS (`pages/sos.html`) and grants GPS permission.
6. `create-sos` saves actual GPS coordinates, `gps_accuracy_meters`, and `location_captured_at`.
7. Unique `RM-YYYY-XXXXXX` tracking ID returned and displayed on `SOS RECEIVED`.
8. Approved, available volunteers with notifications enabled receive Realtime in-app alert.
9. Approved volunteer sees eligible incident in **AVAILABLE EMERGENCY RESPONSES**.
10. Volunteer searches by tracking ID (`search-incident-by-tracking-id` Edge Function).
11. Unauthorized volunteer receives `"Incident not found or you do not have permission to view it."`.
12. Volunteer accepts assignment via atomic `accept-incident-assignment`.
13. Simultaneous accepts return `409 Conflict` to the second volunteer (`FOR UPDATE` + unique index).
14. Volunteer clicks **GET DIRECTIONS** on card, modal, or search result.
15. Google Maps opens with the incident's actual `latitude,longitude` and selected travel mode.
16. Volunteer updates status (`Accepted → Responding → Arrived at Location → Assistance Completed`).
17. Citizen sees live status updates in `pages/dashboard.html` and `pages/track.html`.
18. Denied/unavailable GPS displays warning, manual pin selection, coordinate inputs, and phone links.
19. Without `GOOGLE_MAPS_API_KEY`, fallback UI shows coordinates and working external Google Maps links.
20. All Supabase, optional Gemini AI triage, reporting, tracking, and GitHub Pages flows work together.

### **Project Vision**

Our vision is to use artificial intelligence and modern technology to improve emergency communication, strengthen community support and help connect people with assistance when every second matters.

**Important Disclaimer:** RESCUE MAP is an emergency coordination prototype, not an official emergency dispatch service. Submitting an SOS does not guarantee that an ambulance, police officer or volunteer has been dispatched. In life-threatening situations, contact official emergency services directly.

**RESCUE MAP – When Every Second Matters.**
