"use client";

// app/components/kasir/OfflineQueueModal.tsx
// Daftar penjualan yang dibuat saat offline: status kirim, alasan ditolak server, cetak
// ulang struk, dan kirim ulang. "Hapus" hanya untuk penjualan yang ditolak server, karena
// penjualan yang menunggu koneksi pasti terkirim sendiri.

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Printer, RotateCw, Trash2, WifiOff } from "lucide-react";
import Modal, { ModalHeader } from "@/app/components/ui/Modal";
import Button from "@/app/components/ui/Button";
import type { ReceiptData } from "@/lib/pos/printLogic";
import {
  discardOfflineSale,
  dismissReviewNotices,
  retryOfflineSale,
  syncOutbox,
  type OfflineSale,
  type OutboxState,
} from "@/lib/pos/offline/outbox";
import { probeConnection } from "@/lib/pos/offline/connection";
import { formatRp } from "./paymentUtils";

interface OfflineQueueModalProps {
  online: boolean;
  outbox: OutboxState;
  onClose: () => void;
  onReprint: (receipt: ReceiptData) => void;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function OfflineQueueModal({
  online,
  outbox,
  onClose,
  onReprint,
}: OfflineQueueModalProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const pending = outbox.sales.filter((s) => s.status === "pending");
  const failed = outbox.sales.filter((s) => s.status === "failed");

  const handleSendNow = async () => {
    setChecking(true);
    try {
      if (await probeConnection()) await syncOutbox();
    } finally {
      setChecking(false);
    }
  };

  const handleRetry = async (sale: OfflineSale) => {
    setBusyId(sale.clientId);
    try {
      await retryOfflineSale(sale.clientId);
    } finally {
      setBusyId(null);
    }
  };

  const handleDiscard = async (sale: OfflineSale) => {
    const ok = window.confirm(
      `Hapus ${sale.receiptNo} (${formatRp(sale.total)}) dari antrean?\n\nPenjualan ini TIDAK akan tercatat di server. Pastikan sudah dicatat manual lewat Riwayat Transaksi atau oleh admin.`,
    );
    if (!ok) return;
    setBusyId(sale.clientId);
    try {
      await discardOfflineSale(sale.clientId);
    } finally {
      setBusyId(null);
    }
  };

  const sending = outbox.syncing || checking;

  return (
    <Modal size="lg" layout="flex" padding="none" placement="sheet" onEscape={onClose} onBackdropClick={onClose} aria-label="Penjualan offline">
      <div className="border-b border-zinc-200 px-5 pt-5 dark:border-zinc-800">
        <ModalHeader
          title="Penjualan offline"
          icon={online ? undefined : <WifiOff className="h-4 w-4" />}
          onClose={onClose}
        />
        <p className="mb-4 text-sm text-zinc-600 dark:text-zinc-400">
          {online
            ? "Terhubung ke server. Penjualan di bawah dikirim otomatis."
            : "Tidak ada koneksi ke server. Penjualan disimpan di perangkat ini dan dikirim otomatis begitu koneksi kembali. Jangan hapus data browser."}
        </p>
        {outbox.waitingForLogin && (
          <p className="mb-4 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
            Sebagian penjualan milik kasir lain. Penjualan itu terkirim setelah kasir tersebut login di perangkat ini.
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {outbox.reviewNotices.length > 0 && (
          <div className="mb-4 rounded-lg border border-lco-mustard/40 bg-lco-mustard/5 p-3 text-sm">
            <p className="font-semibold text-zinc-900 dark:text-zinc-100">Stok perlu dicek</p>
            <p className="mt-1 text-zinc-700 dark:text-zinc-300">
              Stok di sistem kurang saat penjualan ini dikirim, jadi stok ditambah otomatis. Minta admin mencocokkan stok fisik.
            </p>
            <ul className="mt-2 space-y-1 text-zinc-700 dark:text-zinc-300">
              {outbox.reviewNotices.map((n) => (
                <li key={n.receiptNo}>
                  <span className="font-mono text-xs">{n.receiptNo}</span>: {n.shortages.join(", ")}
                </li>
              ))}
            </ul>
            <Button variant="secondary" size="sm" className="mt-3 min-h-11 sm:min-h-0" onClick={dismissReviewNotices}>
              Mengerti
            </Button>
          </div>
        )}

        {!outbox.loaded ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            Membaca antrean…
          </div>
        ) : outbox.sales.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-zinc-600 dark:text-zinc-400">
            <CheckCircle2 className="h-6 w-6 text-lco-teal" />
            Semua penjualan sudah terkirim ke server.
          </div>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {[...failed, ...pending].map((sale) => {
              const isFailed = sale.status === "failed";
              const busy = busyId === sale.clientId;
              return (
                <li key={sale.clientId} className="py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-sm font-semibold">{sale.receiptNo}</p>
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">
                        {formatTime(sale.createdAt)} · {sale.methodLabel}
                        {sale.cashierName ? ` · ${sale.cashierName}` : ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold tabular-nums">{formatRp(sale.total)}</p>
                      <p className={`text-xs font-medium ${isFailed ? "text-lco-coral" : "text-zinc-600 dark:text-zinc-400"}`}>
                        {isFailed ? "Ditolak server" : "Menunggu kirim"}
                      </p>
                    </div>
                  </div>

                  {isFailed && sale.lastError && (
                    <p className="mt-2 flex gap-2 rounded-lg bg-lco-coral/5 px-3 py-2 text-sm text-zinc-800 dark:text-zinc-200">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-lco-coral" />
                      <span>{sale.lastError}</span>
                    </p>
                  )}

                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 sm:min-h-0"
                      onClick={() => onReprint({ ...sale.receipt, isReprint: true })}
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Cetak ulang
                    </Button>
                    {isFailed && (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="min-h-11 sm:min-h-0"
                          disabled={busy || sending}
                          onClick={() => void handleRetry(sale)}
                        >
                          <RotateCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                          Coba lagi
                        </Button>
                        <Button
                          variant="outline-danger"
                          size="sm"
                          className="min-h-11 sm:min-h-0"
                          disabled={busy || sending}
                          onClick={() => void handleDiscard(sale)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Hapus
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {pending.length > 0 && (
        <div className="border-t border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <Button
            variant="primary"
            fullWidth
            className="min-h-11"
            disabled={sending}
            onClick={() => void handleSendNow()}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
            {sending ? "Mengirim…" : `Kirim ${pending.length} penjualan sekarang`}
          </Button>
        </div>
      )}
    </Modal>
  );
}
