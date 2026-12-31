# Route Assistant route file (version 1)

A teammate transcribes the delivery manifest into a JSON route file and sends it to the driver. The driver imports it on the phone. Scanning stays the backup. Routing stays in the app.

This document uses synthetic examples only.

## Producer rules

- Account #, ZIP, T number, and product codes must be JSON strings. A number is rejected and never coerced, so leading zeros stay.
- Include `lat`/`lng` only when the geocoder's matched address has the same house number, direction, street name, suffix, and city as the stop. A direction present on only one side does not count as a match. The ZIP may differ, because TIGER and USPS ZIPs often disagree. The live Census address API returns no `matchType` field, so `Census Exact` cannot be read from the response; the producer must compare the matched address itself. Nominatim counts only when the result has a house number equal to ours on the same street and city. Anything else omits `lat`/`lng`. The app then treats the stop as needing a pin and the router anchors it. An approximate point treated as exact reorders the route badly.
- Real route files travel only on the shared computer and the driver's private 1:1 chat. They never go into this repo, other chats, or tests.
- Delete real route files from `/workspace/routes/` after 7 days.
- Do not transcribe `starred`. The manifest star marks Per >= 2. The field stays accepted if present and is not stored.

## File

UTF-8 JSON object. A leading UTF-8 BOM is accepted. MIME type is ignored; the app and `tools/validate-route-file.mjs` validate the content.

```json
{
  "kind": "route-assistant-route",
  "version": 1,
  "date": "2026-12-31",
  "stops": []
}
```

- `kind` must be `route-assistant-route`.
- `version` must be the number `1`.
- `date` must be a real calendar date `YYYY-MM-DD`.
- `stops` must be a non-empty array.
- A top-level array is rejected.
- Unknown top-level keys and unknown stop keys are IGNORED, not rejected, and are not imported.
- `__proto__`, `constructor`, and `prototype` are ignored.
- The file cannot set profile or settings fields, including `clientPreset`. Culligan rules use only the stored profile.

## Stop

| Field | Type | Rules |
| --- | --- | --- |
| `t` | string | `^T\d{0,3}$`. `T` and `T0` pass validation and are dropped later by the Culligan scan rules. `TO` is rejected. JSON numbers are rejected. |
| `account` | string | Digits only. Leading zeros stay. JSON numbers are rejected. Max 40 characters. |
| `name` | string | Max 160 characters. |
| `street` | string | Max 160 characters. |
| `city` | string | Max 80 characters. |
| `state` | string | Two letters. |
| `zip` | string | 5 digits, or 9 digits with an optional hyphen. JSON numbers are rejected. |
| `per` | integer | `>= 0` and `<= 99`. Negatives are rejected. Parsed later the same way as a scan. |
| `products` | array | Optional. Missing means `[]`. If present, must be an array of at most 12 items. Each item: `code` (5-digit string) and optional `qty`. Missing `qty` or `qty: null` means no quantity. If `qty` is present and not null, it must be an integer `0..999` (a JSON number, not a string). `0` is valid and renders as `x0`, matching a scan. `""`, any other string, a negative number, a non-integer, or a value over 999 is rejected. The Culligan manifest leaves Qty blank, and Freq is not a quantity, so do not transcribe Freq as qty. Import maps a product with qty to `{code} x{qty}`, including `x1` and `x0`. A product with no qty maps to the code only (`12180`). |
| `notes` | string | Optional. Missing means `''`. If present, must be a string of at most 500 characters, matching the scanner. A wrong type is rejected. |
| `willCall` | boolean | Optional. Maps to the existing stop `willCall` field. |
| `starred` | boolean | Optional. Derived from Per: the manifest star marks Per >= 2. Do not transcribe it. Accepted if present and not stored. |
| `lat` / `lng` | number | Optional. Both or neither. Finite, latitude ±90, longitude ±180. `0,0` is treated as a bad pin. |

Account #, ZIP, T number, and product codes must be JSON strings. A number is rejected and never coerced.

Over a cap rejects the whole file. Nothing is truncated.

Limits:

- File size: 256 KB, checked before the text is read
- Paste size: 256 KB of UTF-8, measured after trimming outer whitespace and before JSON.parse. Exactly 256 KB is accepted. 256 KB + 1 byte is rejected.
- Stops: 150
- Products per stop: 12
- Notes: 500 characters
- Name: 160, street: 160, city: 80

## Paste

The driver can paste the same JSON route from a chat message when the phone cannot save the `.json` file. Paste uses the same validator, date-mismatch question, finished-stops block, Replace sheet, Undo, pins, merge, Per >= 2 pop-up, and T0/bare-T exclusion as file import.

- Paste the whole JSON object.
- A surrounding Markdown code fence (` ``` ` or ` ```json `) is tolerated.
- Extra text before or after the object is tolerated: the app takes the substring from the first `{` to the last `}`.
- Leading and trailing whitespace, blank lines, a UTF-8 BOM, zero-width characters, NBSP, and CRLF line endings are normalized.
- Typographic double quotes (`U+201C` and `U+201D`) are converted to `"` only when the text does not parse as-is. Single quotes and apostrophes are left unchanged.
- The size cap is 256 KB of UTF-8 after trimming outer whitespace. Exactly 256 KB is accepted. 256 KB + 1 byte is rejected with the too-large message.
- Empty or whitespace-only text, a truncated paste, a raw line break inside a string, and two routes pasted back to back fail with the fixed bad-route message.
- Paste import makes no network calls and does not keep the raw pasted text.

## Example

```json
{
  "kind": "route-assistant-route",
  "version": 1,
  "date": "2026-12-31",
  "stops": [
    {
      "t": "T1",
      "account": "99001001",
      "name": "Sample Bakery",
      "street": "120 OAK ST",
      "city": "SAMPLETOWN",
      "state": "ZZ",
      "zip": "00000",
      "per": 1,
      "products": [{ "code": "01234", "qty": 2 }, { "code": "12180" }],
      "notes": "Side door",
      "willCall": false,
      "lat": 20.001,
      "lng": -20.001
    },
    {
      "t": "T2",
      "account": "99001001",
      "name": "Sample Bakery",
      "street": "120 OAK ST",
      "city": "SAMPLETOWN",
      "state": "ZZ",
      "zip": "00000",
      "per": 2,
      "products": [{ "code": "04567", "qty": 1 }],
      "notes": "Per 2"
    }
  ]
}
```

## Import path

Validated stops are copied onto an allowlist, then mapped onto the same scan fields a manifest scan uses (`stopNumber`, `accountNumber`, `customerName`, `address`, `notes`, `per`, `productCodes`, `willCall`). File order is the listed order and is kept as the routing baseline. Every imported stop starts as `pending`.

The scan pipeline then runs:

- Culligan `T0` / bare `T` rows are dropped quietly when `profile.clientPreset === 'culligan'`.
- Same-account Culligan stops merge into the lowest T (PR #21).
- Duplicate T numbers follow the scan path: same account can merge; otherwise both stops stay and the existing duplicate-account warning still applies. Duplicate T numbers are never dropped in silence.
- After import, Culligan Per >= 2 stops open the same single past-due pop-up as a scan.

A pin the driver saved by hand for that stop wins over file coordinates. File `lat`/`lng` become that day's stop pin only, marked `pinSource: 'route-file'`, skip geocoding, and are not written to the geocode cache or to saved account pins. Only an explicit driver pin edit writes `settings.locationPins`. Copying a day drops route-file pins so the copied stop geocodes normally, unless a saved driver pin applies. Stops without coordinates geocode on Optimize like scanned stops. A bad pair (string, out of range, lone lat, `0,0`) does not fail the import: the pin is dropped and the stop geocodes later.

If the target day already has stops and none are completed or attempted, the app asks before replacing. Cancel leaves the day unchanged. After a replace, one Undo restores the previous stops. If any stop on the target day is completed or attempted, replace is blocked with a sheet and the day stays unchanged. The block is checked after the date-mismatch choice, against the target day. **Paste route** and **Import route** stay enabled when the viewed day has finished stops, because the route may belong to another date. On a viewed day with completed or attempted stops, the hint `This day's finished stops can't be replaced.` appears under the toolbar.

When validation fails on a specific stop, the app shows the fixed bad-route message plus one detail line with the stop number, T number when that T is valid, field name, and a fixed reason. It never shows the field value. A pure parse failure shows only the fixed message.

If the file date differs from the viewed day, the app asks before importing to the file date. It never writes silently to another day.

Import runs only while the app is unlocked and signed in, writes to the encrypted per-profile store, makes no network calls, and does not keep the raw file or pasted text.

## Validate

```bash
node tools/validate-route-file.mjs path/to/file.json
```

The command uses the same validator as the app. On success it prints counts, including `stops` and `importable` (the count after Culligan T0/bare-T drops and same-account merges), and T numbers only. On rejection it prints the error code plus the stop index, T number when that T is valid, field name, and a fixed reason. It never prints field values. Exit code is non-zero when the file is rejected. The app shows the generic placeholder, plus the stop detail line when validation fails on a specific stop.

## Privacy

Real route files live only in `/workspace/routes/` on the shared computer, are sent only via the driver's private 1:1 chat, and are deleted from `/workspace/routes/` after 7 days. They never go into this repo, chats other than that 1:1, or tests. Fixtures use SAMPLETOWN, ZZ 00000, made-up names, and account numbers starting with 99.
