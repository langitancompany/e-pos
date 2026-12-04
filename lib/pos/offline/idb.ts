// lib/pos/offline/idb.ts
// Pembungkus kecil IndexedDB. Dipakai karena data offline (antrean penjualan, katalog produk)
// harus bertahan walau tab ditutup, browser dimatikan, atau perangkat kehabisan baterai.

const DB_NAME = "lco-pos-offline";
const DB_VERSION = 1;

export const STORE_OUTBOX = "outbox";
export const STORE_SNAPSHOTS = "snapshots";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Browser ini tidak bisa menyimpan data offline (IndexedDB tidak tersedia)."));
  }
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: "clientId" });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS, { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Tab lain meng-upgrade skema: tutup koneksi ini supaya upgrade tidak tertahan.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error ?? new Error("Gagal membuka penyimpanan offline."));
      };
    });
  }
  return dbPromise;
}

async function run<T>(
  storeName: string,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = work(tx.objectStore(storeName));
    // Tunggu transaksi selesai (bukan cuma request) supaya tulisan benar-benar tersimpan.
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error ?? request.error ?? new Error("Penyimpanan offline gagal."));
    tx.onabort = () => reject(tx.error ?? new Error("Penyimpanan offline dibatalkan browser."));
  });
}

export function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  return run<T | undefined>(storeName, "readonly", (store) => store.get(key) as IDBRequest<T | undefined>);
}

export function idbGetAll<T>(storeName: string): Promise<T[]> {
  return run<T[]>(storeName, "readonly", (store) => store.getAll() as IDBRequest<T[]>);
}

export async function idbPut<T>(storeName: string, value: T): Promise<void> {
  await run(storeName, "readwrite", (store) => store.put(value));
}

export async function idbDelete(storeName: string, key: string): Promise<void> {
  await run(storeName, "readwrite", (store) => store.delete(key));
}

export async function idbClear(storeName: string): Promise<void> {
  await run(storeName, "readwrite", (store) => store.clear());
}

let persistRequested = false;

/** Minta browser tidak menghapus data offline saat ruang penyimpanan menipis. */
export function requestPersistentStorage(): void {
  if (persistRequested || typeof navigator === "undefined") return;
  persistRequested = true;
  navigator.storage?.persist?.().catch(() => {});
}
