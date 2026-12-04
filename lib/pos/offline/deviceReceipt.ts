// lib/pos/offline/deviceReceipt.ts
// Nomor struk offline per perangkat: kode perangkat (acak, disimpan sekali) + nomor urut per bulan.

import {
  formatOfflineReceiptNo,
  generateDeviceCode,
  receiptPeriod,
} from "./offlineLogic";

const DEVICE_CODE_KEY = "lco-pos-offline-device";
const SEQUENCE_KEY_PREFIX = "lco-pos-offline-seq:";

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Tanpa localStorage nomor urut mulai ulang; server menambah akhiran kalau nomor bentrok.
  }
}

export function getDeviceCode(): string {
  const stored = readStorage(DEVICE_CODE_KEY);
  if (stored && /^[A-Z0-9]{4}$/.test(stored)) return stored;
  const code = generateDeviceCode();
  writeStorage(DEVICE_CODE_KEY, code);
  return code;
}

export function nextOfflineReceiptNo(now: Date, timeZone?: string): string {
  const period = receiptPeriod(now, timeZone);
  const key = `${SEQUENCE_KEY_PREFIX}${period}`;
  const next = (Number.parseInt(readStorage(key) ?? "0", 10) || 0) + 1;
  writeStorage(key, String(next));
  return formatOfflineReceiptNo(getDeviceCode(), period, next);
}

export function newClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Konteks tidak aman (http biasa): susun UUID v4 dari getRandomValues.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
