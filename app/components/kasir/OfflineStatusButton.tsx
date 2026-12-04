"use client";

// app/components/kasir/OfflineStatusButton.tsx
// Penanda koneksi di bar atas Kasir. Tidak tampil saat online tanpa antrean, supaya bar
// tetap bersih di kondisi normal; muncul begitu offline atau masih ada penjualan yang
// belum terkirim, dan membuka daftar antrean saat diklik.

import type { ReactNode } from "react";
import { AlertTriangle, Loader2, WifiOff } from "lucide-react";

interface OfflineStatusButtonProps {
  online: boolean;
  pendingCount: number;
  failedCount: number;
  syncing: boolean;
  onClick: () => void;
  /** Kelas dasar tombol dari KasirTopBar supaya ukuran & bentuknya sama. */
  baseClassName: string;
}

export default function OfflineStatusButton({
  online,
  pendingCount,
  failedCount,
  syncing,
  onClick,
  baseClassName,
}: OfflineStatusButtonProps) {
  if (online && pendingCount === 0 && failedCount === 0) return null;

  let tone: string;
  let icon: ReactNode;
  let label: string;
  let shortLabel: string;

  if (failedCount > 0) {
    tone = "border-lco-coral/50 bg-lco-coral/10 text-lco-coral";
    icon = <AlertTriangle className="h-3.5 w-3.5" />;
    label = `${failedCount} gagal terkirim`;
    shortLabel = `${failedCount} gagal`;
  } else if (!online) {
    tone = "border-zinc-800 bg-zinc-900 text-white dark:border-zinc-200 dark:bg-zinc-100 dark:text-zinc-900";
    icon = <WifiOff className="h-3.5 w-3.5" />;
    label = pendingCount > 0 ? `Offline · ${pendingCount} belum terkirim` : "Offline";
    shortLabel = pendingCount > 0 ? String(pendingCount) : "Offline";
  } else {
    tone = "border-lco-teal/50 bg-lco-teal/10 text-lco-green dark:text-lco-teal";
    icon = <Loader2 className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />;
    label = `Mengirim ${pendingCount}`;
    shortLabel = String(pendingCount);
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title="Lihat penjualan offline"
      aria-label={label}
      className={`${baseClassName} ${tone}`}
    >
      {icon}
      <span className="hidden whitespace-nowrap lg:inline">{label}</span>
      <span className="whitespace-nowrap lg:hidden">{shortLabel}</span>
    </button>
  );
}
