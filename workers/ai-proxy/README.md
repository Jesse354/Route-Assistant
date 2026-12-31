# Route Assistant AI proxy

Zero-retention Cloudflare Worker that forwards voice-memo transcripts and manifest photos to xAI Grok, and mints short-lived Live Voice client secrets. The API key stays on the Worker (`XAI_API_KEY`) and is never bundled in the PWA.

Live Voice metering uses Durable Object `VoiceQuotaDO`. Entitlement tokens are verified with a **pinned public key** (`ENTITLEMENT_PUBLIC_KEY`). Billing signing keys and payment secrets must never be placed on this Worker.

## Endpoints

- `GET /health` — `{ ok, configured }`
- `POST /api/voice-parse` — `{ transcript, currentStop, itemTypes }`
- `POST /api/manifest-scan` — `{ imageDataUrl }`
- `POST /voice/session` — mint an ephemeral xAI client secret after verifying a signed Live Voice entitlement (`clientId`, `accountId`/`sub`, `tierId`, `exp`) and reserving an upfront quota lease
- `POST /voice/session/end` — voluntarily release the active lease so another call can start
- `POST /geocode/census` — `{ street, city, state, zip }` proxied to the US Census address geocoder. Exact matches return `{ lat, lng, matchedAddress, quality: 'exact' }`. Non-exact matches return `quality: 'approximate'`. No match returns `{ match: false }`. This route needs no secret.
- `POST /push/register` — register a mailbox with hashed read/write tokens
- `PUT /push/<mailboxId>/<dateTag>` — store one encrypted slot (write token)
- `GET /push/<mailboxId>` — list encrypted slots (read token)
- `DELETE /push/<mailboxId>/<dateTag>` — ack a slot (read token)
- `DELETE /push/<mailboxId>` — delete a mailbox (read token)

## Deploy

1. `npx wrangler login`
2. `npx wrangler secret put XAI_API_KEY`
3. `npx wrangler secret put ENTITLEMENT_PUBLIC_KEY`
4. `npx wrangler deploy`

The PWA calls `https://route-assistant.curtis-jesse22.workers.dev` in the background. Drivers do not configure a Worker URL in Settings.

CORS allows `https://jesse354.github.io`, `http://localhost:*`, `https://localhost`, `http://127.0.0.1:*`, Capacitor Android `https://localhost`, and Capacitor iOS `capacitor://localhost`. `POST /geocode/census` uses an exact-match allowlist: `https://jesse354.github.io`, `https://localhost`, `capacitor://localhost`, and `http://localhost`. Manifest scan accepts an optional `printedProductCodes: true` flag from the v2.12.4 Culligan client; without that flag the prompt and response stay unchanged. Payloads, audio, transcripts, addresses, and keys are never logged. Voice parse calls abort after 25 seconds. Manifest vision calls abort after 80 seconds. Census lookups abort after 8 seconds. Live Voice connect secrets expire in 60 seconds or less.

Quota windows: Tier 3 Light 2 hrs/month, Tier 3 Standard 5 hrs/month, Tier 4 Full-Shift 10 hrs/week. Each mint reserves a 10-minute lease up front (clamped to remaining balance and the session cap). One concurrent call per account.
