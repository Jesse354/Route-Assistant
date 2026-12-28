# Route Assistant

**Your day's stops, in order. Log each delivery. Never miss a reminder.**

Route Assistant is a mobile-first, offline-first route helper for delivery drivers. It is a zero-build Progressive Web App (plain HTML/CSS/JavaScript ES modules) and a Capacitor Android APK that bundles those same web assets for cold starts with no network.

Live PWA: [https://jesse354.github.io/Route-Assistant/](https://jesse354.github.io/Route-Assistant/)  
AI proxy: [https://route-assistant.curtis-jesse22.workers.dev/](https://route-assistant.curtis-jesse22.workers.dev/)

## Features

- **Daily Route Order** — ordered stops with stop code, name, address, access notes, item tags, and Will Call. Add stops manually, paste/import a list, scan a paper manifest, reorder, and Optimize Order with OpenStreetMap + OSRM driving times (offline fallback included). Undo Optimize restores the previous order.
- **Preferred navigation app** — Settings stores a per-account Navigate target (System Default, Google Maps, Apple Maps, Waze, CoPilot, Hammer, or Trucker Path). One tap on a stop opens that app with only the destination address or coordinates.
- **Custom GPS pins** — Save an exact lat/lng pin on any stop or on the depot with **Use Current Location**, pasted coordinates, or a Google Maps / Apple Maps link. Pins persist across future routes and PWA updates, show a Pin badge, and are used for Navigate and for Optimize Order coordinates without changing the routing algorithm.
- **Saved depot and settings stay put** — A new build or service-worker update never clears the saved depot, profile, pins, past-due review settings, or other client settings. Previous storage keys are migrated forward instead of being re-seeded.
- **Past-due period review** — Off by default on generic client profiles. On for the Culligan Test Profile and Field Test profile, with a configurable period threshold (default 2). After CSV, paste, or photo import, stops at or above the threshold open **Make sure you review these stops** with account numbers, Keep / Skip, and a past-due badge on kept stops.
- **Structured stop notes** — Stop cards show Access Comment, Account # and Phone, Billing / Period / Balance, Product Codes / Freq / ETA, then History or leftover note text. Raw notes stay in stored data and exports.
- **Auto-navigate to next stop** — Settings can open the preferred nav app after a stop is completed. If the browser blocks that launch, a one-tap banner offers Navigate using only the next stop address or coordinates.
- **Single-row product logger** — product dropdown plus quantity steppers on one row, with `+` to add more products. Defaults: 5-Gallon Purified Water, 5-Gallon DI Water, 3-Gallon Purified Water, 1-Gallon DI Water, 50lb Salt, 40lb Salt.
- **Bottle returns** — tracked separately from delivered pieces. Eligible water except 1-Gallon DI Water auto-fills a negative return count; a manual edit on that stop is kept.
- **Stop statuses** — Delivered, Attempted — Nothing Delivered, and Skipped, each counted in the daily summary and exports.
- **Daily `.xlsx` and CSV export** — client-side, offline, with item columns, bottle returns, totals, and optional shift start/end timestamps. Employee pay rows are not exported.
- **Client Billing Schedule** — Account Setup Step 3 and Settings capture only a Rebel Codes plan ID and billing cadence. No card, bank, or ACH details are collected in the app.
- **Voice memo** — one tap, 2.0-second silence auto-stop, parse through the Worker, log the stop, and speak confirmation plus the next stop.
- **Live Voice (Tier 3 / Tier 4)** — hands-free two-way route agent with Quiet Mode, local allowlisted stop tools, upfront quota leases, and automatic Push-to-Talk fallback.
- **Manifest scan** — **Take Photo** opens an in-app camera viewfinder with Snap Photo. **Upload Photo** picks an existing image. If the camera is unavailable, Take Photo falls back to the device camera picker.
- **Reminders** — Start of Day, On Return / Unload, Clock-Out, and Custom.
- **Multi-client login** — Sign In / Create Account with strict per-client isolation (`ra_client_<profileId>_*`), including a namespaced geocache. The built-in **Culligan (Test Profile)** preset is labeled for testing.
- **Field-test account bypass** — `TEST_RUN_ACCOUNT_BYPASS` in `src/config.js` is currently `true` so the PWA opens a local **Field Test** session with no login, password, or Client Admin setup. Set the flag to `false` to restore the full account flow. The account, encryption, and profile-isolation code stays in place either way.
- **Security** — AES-256-GCM encrypted local storage, 8+ character account passphrases, PBKDF2-SHA256 at 600,000 iterations, optional 4+ digit quick-unlock PIN, persisted login/PIN lockout, instant privacy blur on app switch, configurable auto-lock (default 30 minutes), Lock Now, Sign out, and Wipe Current Account Data. Username registry keys use a per-device HMAC so common names cannot be dictionary-checked from unsalted hashes.
- **Offline** — service worker uses network-first caching with versioned caches so updates deploy reliably. Relative paths work at `/` and at `/Route-Assistant/`.

## Privacy

The app starts empty. **Load Sample Route** adds clearly fictional stops such as Oak St Bakery, 120 Oak St. Customer data stays encrypted on the device. The xAI API key lives only on the Cloudflare Worker.

Voice memo and manifest scan turn on once the server key is added. Everything else works offline.

## Project Structure

```text
route-assistant/
├── index.html
├── manifest.json
├── manifest.webmanifest
├── sw.js
├── src/
│   ├── app.js
│   ├── config.js
│   ├── store.js
│   ├── crypto.js
│   ├── importParser.js
│   ├── optimize.js
│   ├── xlsxExport.js
│   ├── aiClient.js
│   ├── navigation.js
│   ├── locationPin.js
│   ├── stopNotes.js
│   └── icons.js
├── workers/ai-proxy/
├── styles/app.css
├── icons/
└── tests/
```

## Run Locally

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080`. Service workers need http/https, not `file://`.

```bash
npm test
```

## GitHub Pages

The workflow in `.github/workflows/pages.yml` publishes the static app from `main` to `https://jesse354.github.io/Route-Assistant/`. All asset paths are relative (`./...`).

## Cloudflare Worker

See `workers/ai-proxy/README.md`. Deploy with Wrangler, then set `XAI_API_KEY` as a Worker secret. The PWA calls the Worker in the background and does not expose a Worker URL field in Settings.

## Android APK (offline-first)

The native app is a Capacitor wrapper with package id `com.rebelcodes.routeassistant`. HTML, JS, CSS, and icons are copied into the APK and served from `https://localhost`, so a force-close in airplane mode still cold-starts with zero internet. The stable application id and origin keep `localStorage` / IndexedDB data (depots, stop pins, profiles, routes) across APK upgrades signed with the same sideload key.

GitHub Actions workflow `.github/workflows/android-apk.yml` builds `Route-Assistant.apk` on push to `main` and on `workflow_dispatch`. Download the artifact from the workflow run, or grab the rolling [android-latest](https://github.com/Jesse354/Route-Assistant/releases/tag/android-latest) release from the phone.

```bash
npm install
npm run copy:web
npx cap sync android
cd android && ./gradlew assembleRelease
```

The installable file is `android/app/build/outputs/apk/release/app-release.apk`.
