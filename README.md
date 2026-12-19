# RESCUE MAP — Pokhara Emergency Coordination Platform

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

---

## Setup Guide

### 1. Apply Supabase Migrations
Run migrations `001` through `007` in order using Supabase CLI or the SQL Editor:
```bash
supabase db push
```
Files:
- `supabase/migrations/001_initial_schema.sql`
- `supabase/migrations/002_auth_and_roles.sql`
- `supabase/migrations/003_rls_policies.sql`
- `supabase/migrations/004_storage_and_helpers.sql`
- `supabase/migrations/005_realtime_and_indexes.sql`
- `supabase/migrations/006_ai_triage_and_analytics.sql`
- `supabase/migrations/007_sos_volunteer_navigation.sql`

### 2. Deploy Edge Functions & Secrets
```bash
supabase secrets set GEMINI_API_KEY=your_gemini_api_key
supabase functions deploy create-sos
supabase functions deploy search-incident-by-tracking-id
supabase functions deploy notify-eligible-volunteers
supabase functions deploy accept-incident-assignment
supabase functions deploy update-volunteer-location
supabase functions deploy update-response-status
supabase functions deploy triage-incident
```
(`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase Edge Functions.)

### 3. Configure Frontend (`js/config.js` or `js/config.local.js`)
Update `js/config.js` (or create a gitignored `js/config.local.js`):
```js
window.RESCUE_MAP_CONFIG = {
  SUPABASE_URL: "https://YOUR_PROJECT.supabase.co",
  SUPABASE_ANON_KEY: "YOUR_PUBLISHABLE_OR_ANON_KEY",
  GOOGLE_MAPS_API_KEY: "YOUR_HTTP_REFERRER_RESTRICTED_KEY", // optional
  SOS_DEFAULT_PRIORITY: "critical", // 'critical' or 'high'
};
```
Restrict your browser `GOOGLE_MAPS_API_KEY` in Google Cloud Console to:
- Allowed HTTP referrers (e.g., `https://aryanbnd.github.io/*`, `http://localhost:*/*`)
- Required APIs only (`Maps JavaScript API`, `Geocoding API` if reverse geocoding is desired)
- Appropriate daily API quotas

### 4. Bootstrap First Administrator
After creating your user account via `pages/login.html`, promote them in Supabase SQL Editor:
```sql
UPDATE public.profiles SET role = 'admin' WHERE email = 'your-admin@example.com';
```

### 5. Deploy to GitHub Pages
Push the repository to GitHub (`origin` main branch) and enable **Settings → Pages → Deploy from a branch (`main`, `/ (root)`)**. All links use relative paths compatible with `/ROOTRIX/`.

---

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
