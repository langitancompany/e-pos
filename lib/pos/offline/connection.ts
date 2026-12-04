"use client";

// lib/pos/offline/connection.ts
// Status koneksi ke server Supabase (bukan sekadar "ada WiFi"). navigator.onLine sering
// tetap true walau modem mati, jadi status juga dikoreksi oleh hasil permintaan sungguhan
// (reportNetworkFailure / reportOnline) dan oleh pengecekan berkala ke endpoint health.

import { useSyncExternalStore } from "react";

export interface ConnectionState {
  online: boolean;
  /** Pengecekan sedang berjalan. */
  checking: boolean;
}

const PROBE_TIMEOUT_MS = 6_000;
const PROBE_INTERVAL_OFFLINE_MS = 15_000;
const PROBE_INTERVAL_ONLINE_MS = 60_000;

const SERVER_STATE: ConnectionState = { online: true, checking: false };

let state: ConnectionState = SERVER_STATE;
let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let probing: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function emit(next: ConnectionState) {
  if (next.online === state.online && next.checking === state.checking) return;
  state = next;
  listeners.forEach((l) => l());
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(
    () => void probeConnection(),
    state.online ? PROBE_INTERVAL_ONLINE_MS : PROBE_INTERVAL_OFFLINE_MS,
  );
}

/**
 * Cek apakah server Supabase terjangkau. Jawaban HTTP apa pun (termasuk 401/404) berarti
 * terjangkau; hanya kegagalan jaringan atau batas waktu yang dianggap offline.
 */
export function probeConnection(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(true);
  if (probing) return probing;

  const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

  probing = (async () => {
    if (!navigator.onLine) return false;
    if (!baseUrl) return true;
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      await fetch(`${baseUrl.replace(/\/$/, "")}/auth/v1/health`, {
        method: "GET",
        headers: { apikey: anonKey },
        cache: "no-store",
        signal: controller.signal,
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(abortTimer);
    }
  })();

  emit({ ...state, checking: true });
  return probing.then((online) => {
    probing = null;
    emit({ online, checking: false });
    schedule();
    return online;
  });
}

/** Panggil saat permintaan ke server gagal karena jaringan. */
export function reportNetworkFailure(): void {
  emit({ ...state, online: false });
  schedule();
}

/** Panggil saat permintaan ke server berhasil. */
export function reportOnline(): void {
  emit({ ...state, online: true });
}

export function isOnlineNow(): boolean {
  return state.online;
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  emit({ online: navigator.onLine, checking: false });
  window.addEventListener("online", () => void probeConnection());
  window.addEventListener("offline", () => reportNetworkFailure());
  void probeConnection();
}

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

export function useConnection(): ConnectionState {
  return useSyncExternalStore(subscribeConnection, getSnapshot, getServerSnapshot);
}
