"use client";

// app/components/misc/ServiceWorkerRegistrar.tsx
// Mendaftarkan public/sw.js di semua halaman (termasuk saat aplikasi sudah terpasang),
// lalu mengirim daftar file yang sudah termuat supaya kerangka aplikasi tersedia offline
// sejak kunjungan pertama.

import { useEffect } from "react";

// Halaman yang HTML-nya disimpan untuk dibuka tanpa internet. Layar Kasir ada di "/".
const OFFLINE_PAGES = ["/"];
// Sekali per tab: file yang termuat sebelum service worker versi ini aktif ikut disimpan.
const PRIMED_KEY = "lco-pos-sw-primed-v2";

function alreadyPrimed(): boolean {
  try {
    return window.sessionStorage.getItem(PRIMED_KEY) === "1";
  } catch {
    return false;
  }
}

function markPrimed(): void {
  try {
    window.sessionStorage.setItem(PRIMED_KEY, "1");
  } catch {
    // abaikan
  }
}

export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    let cancelled = false;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (cancelled || alreadyPrimed() || !registration.active) return;
        markPrimed();
        const urls = performance
          .getEntriesByType("resource")
          .map((entry) => entry.name)
          .filter((name) => name.startsWith(`${location.origin}/_next/static/`));
        registration.active.postMessage({
          type: "CACHE_URLS",
          urls: [...OFFLINE_PAGES, ...urls],
          pages: OFFLINE_PAGES,
        });
      })
      .catch((err) => console.warn("Service worker gagal didaftarkan:", err));

    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
