# Route Assistant AI proxy

Zero-retention Cloudflare Worker that forwards voice-memo transcripts and manifest photos to xAI Grok. The API key stays on the Worker (`XAI_API_KEY`) and is never bundled in the PWA.

## Endpoints

- `GET /health` — `{ ok, configured }`
- `POST /api/voice-parse` — `{ transcript, currentStop, itemTypes }`
- `POST /api/manifest-scan` — `{ imageDataUrl }`

## Deploy

1. `npx wrangler login`
2. `npx wrangler secret put XAI_API_KEY`
3. `npx wrangler deploy`

The PWA calls `https://route-assistant.curtis-jesse22.workers.dev` in the background. Drivers do not configure a Worker URL in Settings.

CORS allows `https://jesse354.github.io`, `http://localhost:*`, and `http://127.0.0.1:*`. Payloads and keys are never logged. Upstream xAI calls abort after 25 seconds.
