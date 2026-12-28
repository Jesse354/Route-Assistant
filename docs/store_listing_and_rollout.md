# Route Assistant — Store Listing & Rollout Prep

**Package ID:** `com.rebelcodes.routeassistant`  
**Pricing:** $4.99/month with a 7-day free trial

## Short Description (Google Play — 80 chars max)
Offline route order, delivery logging, and shift reminders for drivers.

## Full Description
**Route Assistant** keeps daily stops, delivery counts, bottle returns, and shift reminders in one fast, offline-first app built for delivery drivers.

No accounts. No cloud lock-in. No dead-zone crashes.

### What It Does
- **Daily Route Order:** Keep every stop in order with stop code, address, access notes, item tags, and Will Call badges. Add stops manually, paste a list, or scan a paper manifest.
- **Fast Delivery Logging & History:** Log products on a single dropdown row, track bottle returns separately, and mark stops Delivered, Attempted — Nothing Delivered, or Skipped.
- **Shift Reminders:** Start of Day, On Return / Unload, Clock-Out, and Custom.
- **Road Optimization:** Driving-time ordering when online, with an on-device fallback.
- **Private & Offline-First:** Route data is encrypted on the phone. Optional PIN lock and Wipe All Data.

## Privacy & Data Safety Summary
- Route data stays on device, encrypted at rest. Voice memo and manifest scan send only the current transcript or photo to a zero-retention proxy; nothing is stored on the server.
- Subscription billing would be handled through Google Play Billing / Apple StoreKit if wrapped with Capacitor later.

## Rollout Checklist
1. Field-test the PWA and collect cab UX feedback.
2. Sideload the Capacitor APK (`com.rebelcodes.routeassistant`) for offline field use; Play packaging can follow later.
3. Capture phone screenshots of Route, Complete-Stop Logger, History, Reminders, and Settings.
