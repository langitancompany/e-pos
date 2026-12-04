// lib/pos/offline/snapshots.ts
// Salinan data terakhir yang berhasil dimuat dari server (produk, kategori, pengaturan,
// outlet, shift, pelanggan, promo). Dipakai saat server tidak terjangkau supaya layar Kasir
// tetap terisi, termasuk setelah halaman dimuat ulang tanpa internet.

import { idbClear, idbGet, idbPut, STORE_SNAPSHOTS } from "./idb";

interface SnapshotRow<T> {
  key: string;
  value: T;
  savedAt: string;
}

export const snapshotKeys = {
  products: (branchId: string | null) => `products:${branchId ?? "-"}`,
  categories: (branchId: string | null) => `categories:${branchId ?? "-"}`,
  settings: () => "settings",
  branches: () => "branches",
  shifts: (userId: string) => `shifts:${userId}`,
  customers: () => "customers",
  promos: () => "promos",
};

export async function saveSnapshot<T>(key: string, value: T): Promise<void> {
  try {
    await idbPut<SnapshotRow<T>>(STORE_SNAPSHOTS, {
      key,
      value,
      savedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn(`Salinan offline "${key}" gagal disimpan:`, err);
  }
}

export async function loadSnapshot<T>(key: string): Promise<T | null> {
  try {
    const row = await idbGet<SnapshotRow<T>>(STORE_SNAPSHOTS, key);
    return row ? row.value : null;
  } catch (err) {
    console.warn(`Salinan offline "${key}" gagal dibaca:`, err);
    return null;
  }
}

/** Dipanggil saat logout. Antrean penjualan TIDAK ikut dihapus. */
export async function clearSnapshots(): Promise<void> {
  try {
    await idbClear(STORE_SNAPSHOTS);
  } catch (err) {
    console.warn("Salinan offline gagal dihapus:", err);
  }
}
