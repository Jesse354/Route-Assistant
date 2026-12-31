#!/usr/bin/env node
// Push an encrypted route to the paired phone. Prints counts, date, and HTTP status only.

import fs from 'node:fs';
import {
  ROUTE_FILE_MAX_BYTES,
  formatRouteFileCliSummary,
  validateRouteFileText
} from '../src/routeFile.js';
import {
  ROUTE_PUSH_BAD_CHECKSUM,
  ROUTE_PUSH_DATE_OVER,
  ROUTE_PUSH_DATE_TOO_FAR,
  ROUTE_PUSH_PAIRING_PATH,
  denverEndOfDateMs,
  deriveRoutePushKeys,
  dropDerivedRoutePushKeys,
  encryptRoutePushMessage,
  parsePairingCode,
  routeDateEndsMoreThan72h,
  routeDateIsOverInDenver,
  zeroBytes
} from '../src/routePush.js';

const WORKER_HOST = 'https://route-assistant.curtis-jesse22.workers.dev';
const DEFAULT_PAIRING = ROUTE_PUSH_PAIRING_PATH;

function usage() {
  process.stderr.write('Usage: node tools/push-route.mjs <route.json> [--pairing /workspace/route-push/pairing.key]\n');
}

function parseArgs(argv) {
  const args = argv.slice(2);
  let file = '';
  let pairing = DEFAULT_PAIRING;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--pairing') {
      pairing = args[i + 1] || '';
      i += 1;
      continue;
    }
    if (!file && !args[i].startsWith('-')) file = args[i];
  }
  return { file, pairing };
}

const { file, pairing } = parseArgs(process.argv);
if (!file || !pairing) {
  usage();
  process.exit(1);
}

let pairingText = '';
try {
  pairingText = fs.readFileSync(pairing, 'utf8');
} catch (_) {
  process.stdout.write('pairing: unreadable\n');
  process.exit(1);
}

if (process.platform !== 'win32') {
  try {
    const mode = fs.statSync(pairing).mode & 0o777;
    if (mode & 0o077) process.stdout.write('warning: pairing.key should be mode 600\n');
  } catch (_) {}
}

const parsedCode = await parsePairingCode(pairingText);
pairingText = '';
if (!parsedCode.ok) {
  process.stdout.write(ROUTE_PUSH_BAD_CHECKSUM + '\n');
  process.exit(1);
}

let stat;
try {
  stat = fs.statSync(file);
} catch (_) {
  zeroBytes(parsedCode.secret);
  process.stdout.write(formatRouteFileCliSummary({ ok: false, error: 'bad-file' }));
  process.exit(1);
}

if (!stat.isFile() || stat.size > ROUTE_FILE_MAX_BYTES) {
  zeroBytes(parsedCode.secret);
  process.stdout.write(formatRouteFileCliSummary({
    ok: false,
    error: stat.size > ROUTE_FILE_MAX_BYTES ? 'too-large' : 'bad-file'
  }));
  process.exit(1);
}

let text = '';
try {
  text = fs.readFileSync(file, 'utf8');
} catch (_) {
  zeroBytes(parsedCode.secret);
  process.stdout.write(formatRouteFileCliSummary({ ok: false, error: 'bad-file' }));
  process.exit(1);
}

const result = validateRouteFileText(text, { byteLength: stat.size });
if (!result.ok) {
  text = '';
  zeroBytes(parsedCode.secret);
  process.stdout.write(formatRouteFileCliSummary(result));
  process.exit(1);
}

if (routeDateIsOverInDenver(result.date)) {
  text = '';
  zeroBytes(parsedCode.secret);
  process.stdout.write(ROUTE_PUSH_DATE_OVER + '\n');
  process.exit(1);
}
if (routeDateEndsMoreThan72h(result.date)) {
  text = '';
  zeroBytes(parsedCode.secret);
  process.stdout.write(ROUTE_PUSH_DATE_TOO_FAR + '\n');
  process.exit(1);
}

let route;
try {
  route = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);
} catch (_) {
  text = '';
  zeroBytes(parsedCode.secret);
  process.stdout.write(formatRouteFileCliSummary({ ok: false, error: 'bad-file' }));
  process.exit(1);
}
text = '';

const keys = await deriveRoutePushKeys(parsedCode.secret);
zeroBytes(parsedCode.secret);

let encrypted;
try {
  encrypted = await encryptRoutePushMessage({
    keys,
    date: result.date,
    route
  });
} catch (_) {
  dropDerivedRoutePushKeys(keys);
  process.stdout.write('encrypt: failed\n');
  process.exit(1);
}
route = null;

const expiresAt = denverEndOfDateMs(result.date);
let status = 0;
try {
  const resp = await fetch(WORKER_HOST + '/push/' + encrypted.mailboxId + '/' + encrypted.dateTag, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + keys.writeToken
    },
    body: JSON.stringify({ ...encrypted.body, expiresAt })
  });
  status = resp.status;
} catch (_) {
  dropDerivedRoutePushKeys(keys);
  process.stdout.write('stops: ' + result.summary.stops + '\n');
  process.stdout.write('date: ' + result.date + '\n');
  process.stdout.write('status: 0\n');
  process.exit(1);
}

dropDerivedRoutePushKeys(keys);
process.stdout.write('stops: ' + result.summary.stops + '\n');
process.stdout.write('date: ' + result.date + '\n');
process.stdout.write('status: ' + status + '\n');
process.exit(status >= 200 && status < 300 ? 0 : 1);
