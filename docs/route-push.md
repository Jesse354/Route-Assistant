# Encrypted route push

Adam runs a Node tool on the shared computer. The day's route appears in the phone app with no action on the phone after pairing.

This document uses synthetic examples only.

## Pairing (once)

1. On the phone, unlock and sign in.
2. Open **Settings → Route delivery**.
3. Tap **Set up route delivery**.
4. Send the pairing code to Adam once, then tap **Done**. The code is shown only in that sheet.
5. Adam saves the code in `/workspace/route-push/pairing.key` with mode `600`.
6. After Adam confirms he has it, delete the message.

The status line reads `Not set up` or `Getting routes from Adam since {date}`.

The pairing secret lives only in the encrypted per-profile store on the phone. There is no key recovery. A lost or reset phone has to pair again. **Stop route delivery** deletes the mailbox and the stored secret. Running setup again makes a new secret and deletes the old mailbox.

Anyone with the pairing code can read the routes. Send it only to Adam.

Synthetic pairing file example (not a real secret):

```
RA1-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA-BBBB
```

```bash
mkdir -p /workspace/route-push
install -m 600 /dev/null /workspace/route-push/pairing.key
# write the pairing code into that file, then:
chmod 600 /workspace/route-push/pairing.key
```

`/workspace/route-push/pairing.key` is mode 600, listed in the data manifest, and covered by `wipe-culligan`. It lives outside `/workspace/routes/`, so the 7-day routes sweep does not delete it.

## Push a route

```bash
node tools/push-route.mjs /workspace/routes/sample-route.json
node tools/push-route.mjs /workspace/routes/sample-route.json --pairing /workspace/route-push/pairing.key
```

The tool:

- Reads the pairing code and checks the checksum
- Validates the route with the same validator as file import
- Refuses a route date that is already over in America/Denver
- Refuses a route date whose end is more than 72 hours from now
- Encrypts the route and PUTs it to the Worker with `expiresAt` set to the end of the route date in Denver
- Prints only the stop count, the date, and the HTTP status

It never prints the secret, a token, the key, plaintext, or field values. A bad checksum, an over date, or a date more than 72 hours away prints a fixed message and exits non-zero.

The Worker host is `https://route-assistant.curtis-jesse22.workers.dev`. The Worker clamps `expiresAt` to at most 72 hours after the slot is stored.

## Phone behavior

The phone checks for a waiting route on open, unlock, and resume, then every 2 minutes while open and unlocked. It does not fetch while locked, signed out, or not paired. Offline checks stay quiet.

- Empty day: the route imports on its own. A notice stays until dismissed.
- Day with unfinished stops: a banner offers **Review**, which opens the existing Replace sheet.
- Day with finished stops: a banner can only be dismissed. The waiting slot stays until it expires.
- A route that cannot be opened shows a fixed banner with no route detail.
- A dismissed waiting route stays dismissed until the end of that route date in Denver. A quiet `Route from Adam waiting` link with **Review** stays under the toolbar. A newer push brings the full banner back.

A newer push for the same date replaces the waiting slot.

## Privacy

Real route files stay in `/workspace/routes/` on the shared computer. The pairing key stays in `/workspace/route-push/pairing.key`. They never go into this repo, tests, or other chats. Fixtures use SAMPLETOWN, ZZ 00000, made-up names, and account numbers starting with 99.

Delete real route files from `/workspace/routes/` after 7 days. That sweep does not include `/workspace/route-push/pairing.key`. Wipe the pairing key with `wipe-culligan`.
