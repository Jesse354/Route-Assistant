#!/usr/bin/env node
// Validate a Route Assistant route file. Counts and T numbers only. No network.

import fs from 'node:fs';
import {
  ROUTE_FILE_MAX_BYTES,
  formatRouteFileCliSummary,
  validateRouteFileText
} from '../src/routeFile.js';

const file = process.argv[2];
if (!file) {
  process.stderr.write('Usage: node tools/validate-route-file.mjs <file>\n');
  process.exit(1);
}

let stat;
try {
  stat = fs.statSync(file);
} catch (_) {
  process.stdout.write(formatRouteFileCliSummary({ ok: false, error: 'bad-file' }));
  process.exit(1);
}

if (!stat.isFile() || stat.size > ROUTE_FILE_MAX_BYTES) {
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
  process.stdout.write(formatRouteFileCliSummary({ ok: false, error: 'bad-file' }));
  process.exit(1);
}

const result = validateRouteFileText(text, { byteLength: stat.size });
text = '';
process.stdout.write(formatRouteFileCliSummary(result));
process.exit(result.ok ? 0 : 1);
