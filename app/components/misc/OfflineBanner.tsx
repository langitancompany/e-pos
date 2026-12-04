"use client";

// app/components/misc/OfflineBanner.tsx
// Pita di atas menu selain Kasir. Saat offline, menu lain (laporan, stok, produk) tidak bisa
// memuat data, jadi kasir diarahkan kembali ke Kasir yang tetap jalan. Merender komponen ini
// juga menjaga antrean penjualan offline tetap terkirim walau kasir sedang di menu lain.

import { Loader2, WifiOff } from "lucide-react";
import { useConnection } from "@/lib/pos/offline/connection";
import { useOutbox } from "@/lib/pos/offline/outbox";

interface OfflineBannerProps {
  onOpenKasir: () => void;
}

export default function OfflineBanner({ onOpenKasir }: OfflineBannerProps) {
  const { online } = useConnection();
  const { sales, syncing } = useOutbox();

  if (online && sales.length === 0) return null;

  if (online) {
    return (
      <div role="status" className="flex shrink-0 items-center gap-2 border-b border-lco-teal/40 bg-lco-teal/10 px-4 py-2 text-sm text-lco-green dark:text-lco-teal">
        <Loader2 className={`h-4 w-4 shrink-0 ${syncing ? "animate-spin" : ""}`} />
        <span>
          {sales.length} penjualan offline belum masuk server{syncing ? ", sedang dikirim." : ". Cek di bar atas Kasir."}
        </span>
      </div>
    );
  }

  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-zinc-800 bg-zinc-900 px-4 py-2 text-sm text-white dark:border-zinc-200 dark:bg-zinc-100 dark:text-zinc-900">
      <WifiOff className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">
        Tidak ada koneksi ke server. Menu Kasir tetap bisa dipakai, menu lain butuh internet.
      </span>
      <button
        type="button"
        onClick={onOpenKasir}
        className="min-h-11 rounded-md bg-white px-3 text-sm font-semibold text-zinc-900 hover:bg-zinc-200 sm:min-h-0 sm:py-1.5 dark:bg-zinc-900 dark:text-white dark:hover:bg-zinc-700"
      >
        Buka Kasir
      </button>
    </div>
  );
}
