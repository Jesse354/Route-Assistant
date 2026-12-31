const CACHE_NAME = 'route-assistant-app-v2.12.9';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './manifest.webmanifest',
  './styles/app.css',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './src/app.js',
  './src/config.js',
  './src/store.js',
  './src/crypto.js',
  './src/icons.js',
  './src/importParser.js',
  './src/optimize.js',
  './src/geocode.js',
  './src/routeParams.js',
  './src/xlsxExport.js',
  './src/aiClient.js',
  './src/manifestScan.js',
  './src/qtyInput.js',
  './src/accounts.js',
  './src/lockout.js',
  './src/profile.js',
  './src/pay.js',
  './src/productImport.js',
  './src/liveVoice.js',
  './src/pcmCapture.worklet.js',
  './src/navigation.js',
  './src/locationPin.js',
  './src/stopNotes.js',
  './src/uiCopy.js',
  './src/scanMapping.js',
  './src/search.js',
  './src/accountMerge.js',
  './src/routeFile.js',
  './src/routePush.js',
  './src/routePushApp.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function appShellPath(url) {
  const scope = new URL(self.registration.scope);
  let path = url.pathname;
  if (path.startsWith(scope.pathname)) path = path.slice(scope.pathname.length - (scope.pathname.endsWith('/') ? 1 : 0));
  if (!path.startsWith('/')) path = '/' + path;
  if (path === '/' || path === '') return './';
  return '.' + path;
}

function isStaticAppShellRequest(url) {
  if (url.search) return false;
  const rel = appShellPath(url);
  return APP_SHELL.includes(rel) || APP_SHELL.includes(rel.replace(/\/$/, '/index.html'));
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let url;
  try {
    url = new URL(event.request.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/voice/')) return;
  if (!isStaticAppShellRequest(url)) return;

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((resp) => {
        if (resp && resp.status === 200 && (resp.type === 'basic' || resp.type === 'default')) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return resp;
      })
      .catch(() =>
        caches.match(event.request, { ignoreSearch: true }).then((cached) => cached || caches.match('./index.html'))
      )
  );
});
