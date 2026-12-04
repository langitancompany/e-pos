// lib/pos/offline/authCache.ts
// Profil kasir terakhir yang berhasil dimuat. Tanpa ini, membuka ulang aplikasi saat
// offline (token login sudah kedaluwarsa dan tidak bisa diperbarui) menampilkan layar
// kosong karena profil tidak bisa diambil dari server.

const KEY = "lco-pos-offline-user";

export function saveCachedUser<T extends { id: string }>(user: T): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(user));
  } catch {
    // localStorage diblokir: mode offline setelah muat ulang tidak tersedia.
  }
}

export function loadCachedUser<T extends { id: string }>(): T | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    return parsed && typeof parsed.id === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function getCachedUserId(): string | null {
  return loadCachedUser()?.id ?? null;
}

export function clearCachedUser(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // abaikan
  }
}
