// hooks/useActiveBranch.ts
// ── BARU (migration 047, multi cabang) ── Cabang yang sedang dipilih di
// perangkat ini + daftar cabang yang boleh diakses user login.
//
// Dibuat sebagai store modul (bukan React context) karena hook lain di app ini
// juga tidak memakai provider — semua komponen (Header, Kasir, Laporan, dst.)
// membaca satu sumber yang sama lewat `useSyncExternalStore`.
//
// Daftar cabang SUDAH tersaring oleh RLS (`can_access_branch`): user yang
// dibatasi hanya menerima cabang miliknya, jadi tidak ada logika filter akses
// di sisi client — client cuma menampilkan apa yang database izinkan.
//
// Cara pakai di hook data:
//   const { branchId, ready } = useBranchScope();
//   // tunggu ready, lalu tambahkan .eq("branch_id", branchId) kalau branchId != null.
//   // branchId == null (+ ready) = belum ada cabang sama sekali -> jangan filter.

"use client";

import { useCallback, useSyncExternalStore } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  ACTIVE_BRANCH_STORAGE_KEY,
  normalizeBranch,
  resolveActiveBranchId,
  type Branch,
} from "@/lib/pos/branches";
import { selectBranchRows } from "@/lib/pos/branchQuery";
import { collectSessionDiagnostics } from "@/lib/pos/sessionDiagnostics";
import { isNetworkError } from "@/lib/pos/offline/network";
import { loadSnapshot, saveSnapshot, snapshotKeys } from "@/lib/pos/offline/snapshots";

const supabase = createClient();

interface BranchState {
  /** Hanya cabang yang boleh diakses user login (sudah disaring RLS). */
  branches: Branch[];
  activeId: string | null;
  loaded: boolean;
  error: string | null;
}

const SERVER_STATE: BranchState = { branches: [], activeId: null, loaded: false, error: null };

let state: BranchState = SERVER_STATE;
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | null = null;
let authWatching = false;

function emit(next: BranchState) {
  state = next;
  listeners.forEach((l) => l());
}

function readStoredId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_BRANCH_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredId(id: string | null) {
  try {
    if (id) window.localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_BRANCH_STORAGE_KEY);
  } catch {
    // localStorage diblokir (mode privat dsb.) — pilihan cukup hidup di memori.
  }
}

// ── TAMBAHAN (loading tak berujung di perangkat lain) ── Dashboard menunggu
// `loaded` jadi true. Kalau getSession()/query cabang tidak pernah kembali
// (jaringan putus, server Supabase tidak terjangkau, kunci sesi macet), dulu
// spinner berputar selamanya tanpa pesan apa pun. Sekarang tiap langkah punya
// batas waktu dan kegagalannya dicatat sebagai `error` yang bisa ditampilkan.
const SESSION_TIMEOUT_MS = 10_000;
const BRANCH_QUERY_TIMEOUT_MS = 15_000;

function withTimeout<T>(work: PromiseLike<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(work).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

// ── TAMBAHAN (mode offline, 067) ── Daftar outlet terakhir dari server, dipakai kalau
// server tidak terjangkau supaya Kasir tetap tahu outlet, stok, dan pengaturan struknya.
async function applyCachedBranches(): Promise<boolean> {
  const cached = await loadSnapshot<Branch[]>(snapshotKeys.branches());
  if (!cached || cached.length === 0) return false;
  const activeId = resolveActiveBranchId(cached, state.activeId ?? readStoredId());
  emit({ branches: cached, activeId, loaded: true, error: null });
  return true;
}

async function fetchBranches(): Promise<void> {
  try {
    const { data: sessionData, error: sessionError } = await withTimeout(
      supabase.auth.getSession(),
      SESSION_TIMEOUT_MS,
      "Sesi login tidak terbaca dalam 10 detik.",
    );
    if (!sessionData.session && (isNetworkError(sessionError) || !navigator.onLine)) {
      if (await applyCachedBranches()) return;
    }
    if (!sessionData.session) {
      // Belum login: jangan tandai loaded, nanti dimuat ulang saat login.
      // Pesan error dari getSession() (mis. refresh token ditolak) dan kondisi
      // browser disertakan supaya penyebabnya terlihat tanpa DevTools.
      const detail = sessionError?.message ? ` Detail: ${sessionError.message}.` : "";
      emit({
        ...state,
        branches: [],
        activeId: null,
        loaded: false,
        error: `Sesi login tidak ditemukan di perangkat ini.${detail} Info teknis: ${collectSessionDiagnostics()}.`,
      });
      return;
    }

    // Migration 053/048 yang belum dijalankan ditangani selectBranchRows (kolom cadangan).
    const { rows, errorMessage } = await withTimeout(
      selectBranchRows(supabase),
      BRANCH_QUERY_TIMEOUT_MS,
      "Server tidak merespons saat memuat daftar outlet (15 detik).",
    );

    if (errorMessage) {
      if (isNetworkError(errorMessage) && (await applyCachedBranches())) return;
      // Paling sering: migration 047 belum dijalankan -> app tetap jalan tanpa mode cabang.
      emit({ branches: [], activeId: null, loaded: true, error: errorMessage });
      return;
    }

    const branches: Branch[] = rows.map(normalizeBranch);
    const activeId = resolveActiveBranchId(branches, state.activeId ?? readStoredId());
    writeStoredId(activeId);
    emit({ branches, activeId, loaded: true, error: null });
    void saveSnapshot(snapshotKeys.branches(), branches);
  } catch (err) {
    if (await applyCachedBranches()) return;
    console.error("useActiveBranch: gagal memuat cabang:", err);
    emit({
      ...state,
      loaded: false,
      error: err instanceof Error ? err.message : "Gagal memuat daftar outlet.",
    });
  }
}

function watchAuthOnce() {
  if (authWatching || typeof window === "undefined") return;
  authWatching = true;
  supabase.auth.onAuthStateChange((event) => {
    // Ganti akun / logout: buang daftar lama supaya tidak bocor ke user berikutnya.
    if (event === "SIGNED_OUT") {
      loadPromise = null;
      emit({ branches: [], activeId: null, loaded: false, error: null });
    } else if (event === "SIGNED_IN") {
      loadPromise = null;
      emit({ ...state, loaded: false, error: null });
      ensureLoaded();
    }
  });
}

function ensureLoaded(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  watchAuthOnce();
  if (!loadPromise) {
    loadPromise = fetchBranches().finally(() => {
      // Boleh dimuat ulang kalau belum loaded (mis. belum login).
      if (!state.loaded) loadPromise = null;
    });
  }
  return loadPromise;
}

/** Muat ulang daftar cabang (dipanggil setelah tambah/ubah cabang). */
export function reloadBranches(): Promise<void> {
  loadPromise = null;
  return ensureLoaded();
}

function setActiveBranchId(id: string) {
  if (!state.branches.some((b) => b.id === id && b.is_active)) return;
  writeStoredId(id);
  emit({ ...state, activeId: id });
}

/** Pembacaan sekali (non-hook) — untuk kode di luar komponen React. */
export function getActiveBranchId(): string | null {
  return state.activeId;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void ensureLoaded();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

export function useActiveBranch() {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setActiveBranch = useCallback((id: string) => setActiveBranchId(id), []);
  const activeBranch = snap.branches.find((b) => b.id === snap.activeId) ?? null;
  return {
    branches: snap.branches,
    activeBranch,
    activeBranchId: snap.activeId,
    isLoading: !snap.loaded,
    error: snap.error,
    setActiveBranch,
    reload: reloadBranches,
  };
}

/**
 * Untuk hook data: cabang yang harus dipakai sebagai filter.
 * `ready` false = daftar cabang belum selesai dimuat (tunda query supaya tidak
 * sempat menarik data semua cabang lalu di-refetch).
 */
export function useBranchScope(): {
  branchId: string | null;
  ready: boolean;
  error: string | null;
} {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { branchId: snap.activeId, ready: snap.loaded, error: snap.error };
}
