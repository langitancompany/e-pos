"use client";

// lib/pos/offline/outbox.ts
// Antrean penjualan offline. Penjualan disimpan di IndexedDB lebih dulu (struk boleh dicetak),
// lalu dikirim berurutan ke RPC save_sale (migration 067) begitu server terjangkau.
// save_sale idempoten berdasarkan clientId, jadi mengirim ulang setelah koneksi putus di
// tengah jalan tidak membuat transaksi ganda.

import { useSyncExternalStore } from "react";
import { createClient } from "@/lib/supabase/client";
import type { ReceiptData } from "@/lib/pos/printLogic";
import { idbDelete, idbGetAll, idbPut, requestPersistentStorage, STORE_OUTBOX } from "./idb";
import { isOnlineNow, probeConnection, reportNetworkFailure, reportOnline, subscribeConnection } from "./connection";
import { errorMessage, isMissingRpcError, isNetworkError } from "./network";
import { itemsFromRpcArgs, type PendingItem } from "./offlineLogic";

const supabase = createClient();

const SYNC_TIMEOUT_MS = 20_000;
const RETRY_INTERVAL_MS = 30_000;

export type OfflineSaleStatus = "pending" | "failed";

export interface OfflineSale {
  clientId: string;
  userId: string;
  cashierName: string | null;
  shiftId: string;
  branchId: string | null;
  receiptNo: string;
  /** Jam penjualan di perangkat (ISO). */
  createdAt: string;
  total: number;
  methodLabel: string;
  /** Untuk mengurangi stok tampilan selama belum terkirim. */
  items: PendingItem[];
  /** Argumen create_transaction, persis seperti jalur online. */
  args: Record<string, unknown>;
  /** Untuk cetak ulang struk dari daftar antrean. */
  receipt: ReceiptData;
  status: OfflineSaleStatus;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
}

export interface SyncedSaleNotice {
  receiptNo: string;
  /** Produk yang stok sistemnya kurang dan ditambah otomatis oleh server. */
  shortages: string[];
}

export interface OutboxState {
  loaded: boolean;
  sales: OfflineSale[];
  syncing: boolean;
  /** Penjualan yang baru terkirim dan perlu dicek stoknya, untuk diberitahukan ke kasir. */
  reviewNotices: SyncedSaleNotice[];
  /** Antrean ada, tapi sesi login bukan milik kasir pemilik penjualan. */
  waitingForLogin: boolean;
}

const SERVER_STATE: OutboxState = {
  loaded: false,
  sales: [],
  syncing: false,
  reviewNotices: [],
  waitingForLogin: false,
};

let state: OutboxState = SERVER_STATE;
const listeners = new Set<() => void>();
let started = false;
let syncPromise: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let wasOnline = true;

function emit(patch: Partial<OutboxState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function sortByTime(sales: OfflineSale[]): OfflineSale[] {
  return [...sales].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function reload(): Promise<void> {
  try {
    const sales = await idbGetAll<OfflineSale>(STORE_OUTBOX);
    emit({ sales: sortByTime(sales), loaded: true });
  } catch (err) {
    console.warn("Antrean offline gagal dibaca:", err);
    emit({ loaded: true });
  }
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (!state.sales.some((s) => s.status === "pending")) return;
  retryTimer = setTimeout(() => void syncOutbox(), RETRY_INTERVAL_MS);
}

async function sessionUserId(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

async function sendOne(sale: OfflineSale): Promise<SyncedSaleNotice> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
  try {
    const { data, error } = await supabase
      .rpc("save_sale", {
        p_client_id: sale.clientId,
        p_args: sale.args,
        p_offline: {
          receipt_no: sale.receiptNo,
          created_at: sale.createdAt,
          shift_id: sale.shiftId,
        },
      })
      .abortSignal(controller.signal);
    if (error) throw error;
    const shortages = Array.isArray(data?.shortages)
      ? (data.shortages as { product_name?: string }[]).map((s) => s.product_name ?? "Produk")
      : [];
    return { receiptNo: String(data?.receipt_no ?? sale.receiptNo), shortages };
  } finally {
    clearTimeout(timer);
  }
}

async function runSync(): Promise<void> {
  const pending = state.sales.filter((s) => s.status === "pending");
  if (pending.length === 0) {
    emit({ waitingForLogin: false });
    return;
  }

  // Tanpa sesi (token kedaluwarsa saat offline) belum bisa mengirim; itu bukan "milik kasir lain".
  const userId = await sessionUserId();
  const mine = pending.filter((s) => s.userId === userId);
  emit({ waitingForLogin: userId !== null && mine.length < pending.length });
  if (!userId || mine.length === 0) return;

  emit({ syncing: true });
  const notices: SyncedSaleNotice[] = [];
  try {
    for (const sale of mine) {
      try {
        const notice = await sendOne(sale);
        await idbDelete(STORE_OUTBOX, sale.clientId);
        reportOnline();
        if (notice.shortages.length > 0) notices.push(notice);
      } catch (err) {
        if (isNetworkError(err)) {
          reportNetworkFailure();
          break;
        }
        const message = isMissingRpcError(err, "save_sale")
          ? "Database belum di-update untuk penjualan offline (migration 067). Hubungi admin, lalu tekan Coba Lagi."
          : errorMessage(err, "Server menolak penjualan ini.");
        await idbPut<OfflineSale>(STORE_OUTBOX, {
          ...sale,
          status: "failed",
          attempts: sale.attempts + 1,
          lastError: message,
          lastAttemptAt: new Date().toISOString(),
        });
      }
    }
  } finally {
    await reload();
    emit({
      syncing: false,
      reviewNotices: notices.length > 0 ? [...state.reviewNotices, ...notices] : state.reviewNotices,
    });
  }
}

/** Kirim semua penjualan tertunda milik kasir yang sedang login. Aman dipanggil berulang. */
export function syncOutbox(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (!syncPromise) {
    syncPromise = runSync()
      .catch((err) => console.warn("Sinkron penjualan offline gagal:", err))
      .finally(() => {
        syncPromise = null;
        scheduleRetry();
      });
  }
  return syncPromise;
}

export async function enqueueOfflineSale(
  sale: Omit<OfflineSale, "status" | "attempts" | "lastError" | "lastAttemptAt" | "items">,
): Promise<void> {
  requestPersistentStorage();
  await idbPut<OfflineSale>(STORE_OUTBOX, {
    ...sale,
    items: itemsFromRpcArgs(sale.args),
    status: "pending",
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
  });
  await reload();
  if (isOnlineNow()) void syncOutbox();
  else scheduleRetry();
}

/** Penjualan yang ditolak server dikirim ulang (mis. setelah admin memperbaiki harga/stok). */
export async function retryOfflineSale(clientId: string): Promise<void> {
  const sale = state.sales.find((s) => s.clientId === clientId);
  if (!sale) return;
  await idbPut<OfflineSale>(STORE_OUTBOX, { ...sale, status: "pending", lastError: null });
  await reload();
  await probeConnection();
  await syncOutbox();
}

/** Buang penjualan dari antrean. Hanya untuk yang ditolak server dan sudah dicatat manual. */
export async function discardOfflineSale(clientId: string): Promise<void> {
  await idbDelete(STORE_OUTBOX, clientId);
  await reload();
}

export function dismissReviewNotices(): void {
  emit({ reviewNotices: [] });
}

export function getOutboxState(): OutboxState {
  return state;
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  wasOnline = isOnlineNow();
  // Koneksi kembali: kirim antrean.
  subscribeConnection(() => {
    const online = isOnlineNow();
    if (online && !wasOnline) void syncOutbox();
    wasOnline = online;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && isOnlineNow()) void syncOutbox();
  });
  void reload().then(() => {
    if (isOnlineNow()) void syncOutbox();
    else scheduleRetry();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

export function useOutbox(): OutboxState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
