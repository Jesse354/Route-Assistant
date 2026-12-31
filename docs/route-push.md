# Encrypted route push

Adam runs a Node tool on the shared computer. The day's route appears in the phone app with no action on the phone after pairing.

This document uses synthetic examples only.

## Pairing (once)

1. On the phone, unlock and sign in.
2. Open **Settings → Route delivery**.
3. Tap **Set up route delivery**.
4. Send the pairing code to Adam once, then tap **Done**. The code is shown only in that sheet.
5. Adam saves the code in `/workspace/routes/.push-pairing` with mode `600`.
6. Delete the chat message after Adam confirms he saved it.

The status line reads `Not set up` or `Getting routes from Adam since {date}`.

The pairing secret lives only in the encrypted per-profile store on the phone. There is no key recovery. A lost or reset phone has to pair again. **Stop route delivery** deletes the mailbox and the stored secret. Running setup again makes a new secret and deletes the old mailbox.

Anyone with the pairing code can read the routes. Send it only to Adam.

Synthetic pairing file example (not a real secret):

```
RA1-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA-BBBB
```

```bash
install -m 600 /dev/null /workspace/routes/.push-pairing
# write the pairing code into that file, then:
chmod 600 /workspace/routes/.push-pairing
```

The pairing file belongs in the shared-computer data manifest and wipe list with the other files under `/workspace/routes/`.

## Push a route

```bash
node tools/push-route.mjs /workspace/routes/sample-route.json
node tools/push-route.mjs /workspace/routes/sample-route.json --pairing /workspace/routes/.push-pairing
```

The tool:

- Reads the pairing code and checks the checksum
- Validates the route with the same validator as file import
- Encrypts the route and PUTs it to the Worker
- Prints only the stop count, the date, and the HTTP status

It never prints the secret, a token, the key, plaintext, or field values. A bad checksum prints a fixed message.

The Worker host is `https://route-assistant.curtis-jesse22.workers.dev`.

## Phone behavior

The phone checks for a waiting route on open, unlock, and resume, then every 2 minutes while open and unlocked. It does not fetch while locked, signed out, or not paired. Offline checks stay quiet.

- Empty day: the route imports on its own. A notice stays until dismissed.
- Day with unfinished stops: a banner offers **Review**, which opens the existing Replace sheet.
- Day with finished stops: a banner can only be dismissed. The waiting slot stays until it expires.
- A route that cannot be opened shows a fixed banner with no route detail.

A newer push for the same date replaces the waiting slot.

## Privacy

Real route files and the pairing file stay in `/workspace/routes/` on the shared computer. They never go into this repo, tests, or other chats. Fixtures use SAMPLETOWN, ZZ 00000, made-up names, and account numbers starting with 99.

Delete real route files from `/workspace/routes/` after 7 days. Wipe `.push-pairing` with the rest of that directory when the shared computer is cleaned.
