# Route Assistant — Implementation Checklist

Core product work for the offline-first PWA and zero-retention AI proxy.

## 1. Hardened Security Spec
- Encrypt customer names, addresses, notes, and delivery history on-device with AES-256-GCM (Web Crypto API). No plaintext customer PII in localStorage/IndexedDB.
- PIN lock, configurable auto-lock, and privacy blur when the app is backgrounded.
- One-tap cryptographic Wipe All Data: destroy encryption keys and purge localStorage, IndexedDB, and service-worker caches. Optional passphrase-encrypted backups.
- Zero-retention AI proxy: keep the xAI API key strictly server-side; process manifest photos in memory; never log or retain customer data or images.
- Strict Content Security Policy and XSS sanitization on imported CSV/manifest fields. No third-party ad or tracking SDKs.

## 2. Real Road Route Optimization
- OpenStreetMap Nominatim geocoding plus OSRM driving-time route optimization, with the offline fallback intact.

## 3. Manifest Photo Scanning
- In-app Take Photo viewfinder, Snap Photo capture, and a separate Upload Photo picker. Photos go through the zero-retention server proxy.

## 4. Attempted / Nothing Delivered Stop Status
- Distinct from Skipped, for locked doors, closed businesses, or product already on hand.

## Voice Memo Auto-Stop
- One-tap voice button, 2.0 seconds of silence auto-stop, parse through the proxy, log the stop, and speak confirmation plus the next stop and access comments.

## Daily Delivery Spreadsheet Export (.xlsx)
- Client-side daily `.xlsx` and CSV with stop code, location, address, item columns, bottle returns, total pieces, clock time, status, notes, totals row, and optional shift timestamps. Employee pay rows are omitted.

## Product Logging UI
- Single row: product dropdown plus quantity steppers, with a `+` button to add more product rows.
- Default products: 5-Gallon Purified Water, 5-Gallon DI Water, 3-Gallon Purified Water, 1-Gallon DI Water, 50lb Salt, 40lb Salt.

## Bottle Returns Tracking
- Track bottle returns separately from delivered pieces.
- Auto-default: eligible water products except 1-Gallon DI Water fill a negative Bottle Returns count equal to eligible water units. After a manual edit on that stop, keep the manual value.

## Notes Field Mobile Keyboard UX
- `enterkeyhint="done"`; Enter/Go/Done keeps the note and dismisses the keyboard without completing the stop.

## Team Priority Rule
- Ship a workable core product first. Hold optional live-voice tiers until the core Route Assistant product is solid and tested.
