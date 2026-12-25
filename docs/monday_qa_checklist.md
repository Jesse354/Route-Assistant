# Route Assistant — Monday Dec 28 QA & Acceptance Checklist

Zero personal or employer data anywhere in code, defaults, sample files, or exports.

## 1. Product Logging & Bottle Returns
- [ ] Single default row with product dropdown (`5-Gallon Purified Water`, `5-Gallon DI Water`, `3-Gallon Purified Water`, `1-Gallon DI Water`, `50lb Salt`, `40lb Salt`) + inline `- / count / +` steppers on the same row.
- [ ] `+` button underneath adds additional product rows cleanly on mobile.
- [ ] **Auto bottle-return rule:** Adding `5-Gallon Purified Water`, `5-Gallon DI Water`, or `3-Gallon Purified Water` auto-populates/updates a separate `Bottle Returns` entry to `-N` (negative total of eligible waters on that stop).
- [ ] `1-Gallon DI Water` does **not** increment or trigger auto bottle returns.
- [ ] Driver can manually edit `Bottle Returns` (e.g., delivered 4, picked up 2 empties -> `-2`, or `0`) without auto-fill overwriting their manual edit on that stop.
- [ ] `Bottle Returns` stays separate from `Total Pieces` in UI summary, CSV, and `.xlsx`.

## 2. Mobile Keyboard & Stop States
- [ ] Notes input sets `enterkeyhint="done"`; pressing Done/Enter/Go keeps the text and calls `blur()` to dismiss the keyboard **without** completing or submitting the stop.
- [ ] `Attempted — Nothing Delivered` is distinct from `Skipped` in UI, carryover logic, daily summary, CSV, and `.xlsx`.

## 3. Daily `.xlsx` & CSV Export
- [ ] Works 100% offline client-side and opens cleanly in Excel / Google Sheets / Apple Numbers.
- [ ] Columns: Stop Code, Customer/Location, Address, per-item columns, Bottle Returns, Total Pieces, Clock Time, Status (`Delivered` / `Attempted — Nothing Delivered` / `Skipped`), Notes.
- [ ] Auto-computed totals row matches logged stops; optional shift start/end timestamps and duration may appear. Employee pay, rate, commission, and earnings rows must not appear.

## 4. Road Optimization & AI Features (Graceful Unconfigured State)
- [ ] Nominatim geocoding + OSRM driving-time optimization works online; falls back cleanly to offline order/heuristic with zero crash when offline or rate-limited.
- [ ] Voice memo: 1-tap start, auto-stops after **2.0s** of silence (no second tap), sends transcript to `/api/...` zero-retention proxy, logs stop, and speaks confirmation + next stop + access notes via TTS.
- [ ] Manifest photo scan: **Take Photo** opens an in-app camera viewfinder with Snap Photo (fallback camera picker if needed); **Upload Photo** is a separate library picker with no `capture` attribute. Photos post to the server proxy in memory only.
- [ ] When `XAI_API_KEY` is unset on the server, both Voice Memo and Manifest Scan show a clear, calm notice (e.g., *"AI voice & manifest scan aren't active yet — manual logging and offline route tools work normally."*) instead of a raw error.

## 5. Hardened Security Baseline
- [ ] **At-rest encryption:** Inspect `localStorage` and `IndexedDB` in DevTools — zero plaintext customer names, addresses, notes, or delivery logs. All customer PII encrypted with AES-256-GCM (Web Crypto API). Geocache entries are encrypted with the signed-in client's key. The service worker caches only static app-shell assets.
- [ ] **KDF & lockout:** New accounts and PINs use PBKDF2-SHA256 at 600,000 iterations. Legacy 250,000-iteration accounts upgrade on successful sign-in. Repeated failed passphrase/PIN attempts persist exponential lockout across reloads.
- [ ] **Passphrases & PIN:** New account passphrases require at least 8 characters. Optional quick-unlock PINs require 4+ digits. Existing shorter legacy passphrases can still sign in.
- [ ] **Lock & privacy:** PIN unlock gates customer data; configurable auto-lock timeout locks cleanly; privacy blur obscures content when backgrounded/switched.
- [ ] **Wipe Current Account Data:** One-tap confirmation wipes only the signed-in client's namespaced keys, geocache, and in-memory state. Other client profiles stay intact.
- [ ] **Multi-client isolation:** Each account has its own PBKDF2 salt, AES-256-GCM key, and `ra_client_<profileId>_*` storage, including `ra_client_<profileId>_geocache`. Username registry keys use per-device HMAC-SHA-256, with a one-time migration from legacy unsalted SHA-256 keys.
- [ ] **Culligan (Test Profile):** Built-in preset and v1 migration are labeled as a testing profile, not an official corporate account.
- [ ] **Proxy & client hardening:** `XAI_API_KEY` exists strictly server-side (grep client bundle for key/x.ai tokens = 0 hits); strict CSP header/meta; XSS payloads in imported CSV/manifest fields (`<img src=x onerror=alert(1)>`) render strictly as plain text.

## 6. Suggested Plain-English UI Microcopy
- **Unconfigured AI fallback:** `Voice memo and manifest scan will turn on once the server key is added. Everything else works offline.`
- **Bottle return auto-hint:** `Auto-matched to eligible water bottles — tap to adjust.`
- **Wipe Current Account Data prompt:** `Erase this client's stops, history, settings, geocache, and encryption data? Other client accounts on this device stay intact. This can't be undone.`
- **Lock screen subtitle:** `Enter your PIN to unlock route data.`
