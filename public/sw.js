// public/sw.js
// Service worker LCO POS.
//
// Mode offline (migration 067): kerangka aplikasi (HTML, JS, CSS, font, ikon) disimpan
// supaya layar Kasir tetap bisa dibuka saat internet atau listrik mati. DATA (stok, harga,
// shift, pembayaran) TIDAK pernah lewat sini: permintaan ke Supabase beda origin dan tidak
// disentuh, dan /api/* selalu langsung ke jaringan. Data offline diurus aplikasi sendiri
// lewat IndexedDB (lib/pos/offline/).
//
// Naikkan VERSION kalau strategi cache di file ini berubah.

const VERSION = "v2";
const SHELL_CACHE = `lco-pos-shell-${VERSION}`;
const STATIC_CACHE = `lco-pos-static-${VERSION}`;
const NAVIGATION_TIMEOUT_MS = 5000;
const STATIC_LIMIT = 400;

const isDevHost = ["localhost", "127.0.0.1"].includes(self.location.hostname);

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, STATIC_CACHE]);
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("lco-pos-") && !keep.has(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

function isCacheableResponse(response) {
  // Redirect (mis. belum login -> /login) tidak boleh tersimpan sebagai halaman utama.
  return response && response.ok && response.type === "basic" && !response.redirected;
}

async function trimCache(cacheName, limit) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - limit; i += 1) {
    await cache.delete(keys[i]);
  }
}

async function cacheStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    await cache.put(request, response.clone());
    void trimCache(STATIC_CACHE, STATIC_LIMIT);
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then(async (response) => {
      if (isCacheableResponse(response)) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  // Ada salinan: tampilkan langsung, salinan diperbarui di belakang.
  if (cached) return cached;
  return (await network) || Response.error();
}

async function navigate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const url = new URL(request.url);
  const key = new Request(url.origin + url.pathname);

  const network = fetch(request).then(async (response) => {
    if (isCacheableResponse(response)) await cache.put(key, response.clone());
    return response;
  });
  // Ditangani di bawah; ini hanya mencegah "unhandled rejection" kalau cache yang menang.
  network.catch(() => {});

  // Jaringan lambat/putus: pakai halaman tersimpan setelah batas waktu.
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS));

  try {
    const first = await Promise.race([network, timeout]);
    if (first) return first;
  } catch {
    // jaringan gagal: lanjut ke cache
  }

  const cached = (await cache.match(key)) || (await cache.match(new Request(url.origin + "/")));
  if (cached) return cached;

  // Belum pernah tersimpan: tunggu jaringan apa adanya (bisa tetap gagal).
  return network;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (isDevHost || request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) return;
  // Permintaan data React Server Components selalu langsung ke server.
  if (request.headers.get("RSC") || url.searchParams.has("_rsc")) return;

  if (request.mode === "navigate") {
    event.respondWith(navigate(request));
    return;
  }

  // File build Next ber-hash: isinya tidak pernah berubah untuk URL yang sama.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheStatic(request));
    return;
  }

  if (
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.json" ||
    url.pathname === "/favicon.ico"
  ) {
    event.respondWith(staleWhileRevalidate(request));
  }
});

// Aplikasi mengirim daftar file yang sudah termuat sebelum service worker aktif
// (kunjungan pertama), supaya file itu juga tersedia saat offline.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "CACHE_URLS" || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      for (const raw of data.urls.slice(0, 200)) {
        try {
          const url = new URL(raw, self.location.origin);
          if (url.origin !== self.location.origin) continue;
          if (url.pathname.startsWith("/_next/static/")) {
            await cacheStatic(new Request(url.href));
          } else if (data.pages && data.pages.includes(url.pathname)) {
            const response = await fetch(url.href, { credentials: "same-origin" });
            if (isCacheableResponse(response)) {
              const cache = await caches.open(SHELL_CACHE);
              await cache.put(new Request(url.origin + url.pathname), response);
            }
          }
        } catch {
          // satu file gagal tidak menghentikan yang lain
        }
      }
    })(),
  );
});
