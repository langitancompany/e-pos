"use client";

// hooks/usePromos.ts
// Daftar promo untuk kasir dan menu Produk. Muat ulang setelah promo disimpan.

import { useCallback, useEffect, useState } from "react";
import { listPromos, savePromo, type SavePromoInput } from "@/lib/pos/promoApi";
import type { Promo } from "@/lib/pos/promoLogic";
import { isNetworkError } from "@/lib/pos/offline/network";
import { loadSnapshot, saveSnapshot, snapshotKeys } from "@/lib/pos/offline/snapshots";

export function usePromos() {
  const [promos, setPromos] = useState<Promo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let isCancelled = false;

    async function load() {
      setIsLoading(true);
      setError(null);
      try {
        const rows = await listPromos();
        if (!isCancelled) setPromos(rows);
        void saveSnapshot(snapshotKeys.promos(), rows);
      } catch (err) {
        // ── TAMBAHAN (mode offline, 067) ── Promo terakhir tetap bisa dipilih di Kasir.
        const cached = isNetworkError(err)
          ? await loadSnapshot<Promo[]>(snapshotKeys.promos())
          : null;
        if (isCancelled) return;
        if (cached) {
          setPromos(cached);
          return;
        }
        console.error("usePromos load error:", err);
        setError(err instanceof Error ? err.message : "Gagal memuat promo.");
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    }

    void load();
    return () => {
      isCancelled = true;
    };
  }, [reloadToken]);

  const refetch = useCallback(() => setReloadToken((t) => t + 1), []);

  const save = useCallback(
    async (input: SavePromoInput) => {
      await savePromo(input);
      refetch();
    },
    [refetch],
  );

  return { promos, isLoading, error, refetch, save };
}
