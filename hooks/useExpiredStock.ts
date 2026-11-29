"use client";

// hooks/useExpiredStock.ts
// Membuang batch yang sudah lewat tanggal kedaluwarsa (migration 064).
// RPC bersifat idempoten: aman dipanggil berulang. Gagal (misalnya akun tanpa izin stok)
// hanya dicatat di konsol dan tidak mengganggu layar.

import { useEffect } from "react";
import { disposeExpiredBatches } from "@/lib/pos/supplierApi";

export function useExpiredStockSweep() {
  useEffect(() => {
    disposeExpiredBatches().catch((err) => {
      console.warn("dispose_expired_batches:", err instanceof Error ? err.message : err);
    });
  }, []);
}
