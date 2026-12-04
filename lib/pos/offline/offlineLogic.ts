// lib/pos/offline/offlineLogic.ts
// Aturan murni mode offline kasir (tanpa React, tanpa browser API) supaya bisa dites.

import type { Product } from "../types";
import type { PaymentMethod, SplitPaymentLine } from "../transactionApi";

/** Metode yang tetap aman dipakai tanpa internet. Digital butuh Midtrans, Piutang dan poin butuh saldo terbaru. */
export const OFFLINE_PAYMENT_METHODS: readonly PaymentMethod[] = ["CASH", "TRANSFER"];

export function isOfflineMethod(method: PaymentMethod): boolean {
  return OFFLINE_PAYMENT_METHODS.includes(method);
}

/**
 * Alasan penjualan tidak bisa disimpan offline, atau null kalau boleh.
 * Server (save_sale, migration 067) menegakkan aturan yang sama.
 */
export function offlineSaleBlockReason(params: {
  methods: PaymentMethod[];
  pointsRedeemed?: number;
  digitalOrderId?: string;
}): string | null {
  if (params.digitalOrderId || params.methods.includes("DIGITAL")) {
    return "Pembayaran Digital butuh internet. Pakai Tunai atau Transfer.";
  }
  if (params.methods.includes("TEMPO")) {
    return "Piutang butuh internet. Pakai Tunai atau Transfer.";
  }
  if (!params.methods.every(isOfflineMethod)) {
    return "Saat offline hanya bisa bayar Tunai atau Transfer.";
  }
  if ((params.pointsRedeemed ?? 0) > 0) {
    return "Poin pelanggan tidak bisa dipakai saat offline. Matikan pemakaian poin dulu.";
  }
  return null;
}

const DEVICE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Kode 4 huruf pembeda perangkat di nomor struk offline. Huruf yang mirip angka (I, L, O, 0, 1) dibuang. */
export function generateDeviceCode(random: () => number = Math.random): string {
  let code = "";
  for (let i = 0; i < 4; i += 1) {
    code += DEVICE_CODE_ALPHABET[Math.floor(random() * DEVICE_CODE_ALPHABET.length)];
  }
  return code;
}

/** "YYMM" di zona waktu toko, sama dengan cara server menyusun nomor struk (Asia/Jakarta). */
export function receiptPeriod(date: Date, timeZone = "Asia/Jakarta"): string {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone, year: "2-digit", month: "2-digit" });
  } catch {
    // Zona waktu outlet tidak dikenal browser: jangan sampai penjualan gagal karenanya.
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", year: "2-digit", month: "2-digit" });
  }
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "00";
  const month = parts.find((p) => p.type === "month")?.value ?? "00";
  return `${year}${month}`;
}

/** Nomor struk offline, mis. LCO-OFF/26/12/K7QM-0003. Tidak pernah bentrok dengan LCO-STR milik server. */
export function formatOfflineReceiptNo(
  deviceCode: string,
  period: string,
  sequence: number,
): string {
  const yy = period.slice(0, 2);
  const mm = period.slice(2, 4);
  return `LCO-OFF/${yy}/${mm}/${deviceCode}-${String(sequence).padStart(4, "0")}`;
}

/** Kembalian split payment: hanya baris Tunai yang bisa punya kembalian. */
export function splitCashChange(lines: SplitPaymentLine[]): number {
  return lines.reduce((sum, line) => {
    if (line.method !== "CASH") return sum;
    return sum + Math.max((line.receivedAmount ?? line.amount) - line.amount, 0);
  }, 0);
}

export interface PendingItem {
  product_id: string;
  qty: number;
}

/** Jumlah per produk dari penjualan offline yang belum terkirim. */
export function pendingQtyByProduct(
  sales: { items: PendingItem[] }[],
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const sale of sales) {
    for (const item of sale.items) {
      totals.set(item.product_id, (totals.get(item.product_id) ?? 0) + item.qty);
    }
  }
  return totals;
}

/**
 * Stok yang ditampilkan kasir = stok server terakhir dikurangi penjualan offline yang belum
 * terkirim. Produk jasa tidak punya stok. Objek produk yang tidak berubah dikembalikan apa adanya.
 */
export function applyPendingStock<T extends Product>(
  products: T[],
  pending: Map<string, number>,
): T[] {
  if (pending.size === 0) return products;
  return products.map((product) => {
    const qty = pending.get(product.id);
    if (!qty || product.is_service || product.type === "JASA") return product;
    return { ...product, stock: Math.max(product.stock - qty, 0) };
  });
}

/** Ambil product_id & qty dari argumen RPC (p_items) untuk menghitung stok tertunda. */
export function itemsFromRpcArgs(args: Record<string, unknown>): PendingItem[] {
  const raw = args.p_items;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const { product_id, qty } = row as { product_id?: unknown; qty?: unknown };
    if (typeof product_id !== "string" || typeof qty !== "number") return [];
    return [{ product_id, qty }];
  });
}
