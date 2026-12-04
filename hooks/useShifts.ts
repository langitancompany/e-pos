// hooks/useShifts.ts
// ── TAMBAHAN ── Hook domain Shift Kasir (PRD §17 T-04): baca shift aktif & riwayat
// milik user yang sedang login dari tabel `shift_sessions` (migration 007), plus
// aksi buka/tutup shift. Konsumen pertama: app/components/kas/KasModule.tsx, dan
// KasirModule.tsx (untuk cek "sudah punya shift aktif?" sebelum layar transaksi
// bisa dipakai — lihat Definition of Done T-04).
//
// Pembagian tanggung jawab (pola sama dengan useSettings.ts):
// - openShift(): INSERT langsung dari client. Aman tanpa RPC karena `opening_cash`
//   murni input kasir, dijaga RLS `shift_sessions_insert_own` (migration 007) +
//   unique index satu-shift-aktif-per-kasir di DB (bukan cuma dicek di sini).
// - closeShift(): WAJIB lewat RPC `close_shift` (migration 008) — `expected_cash`
//   dihitung server-side dari data payments/transactions asli, client cuma kirim
//   `actual_cash` (hasil hitung fisik pecahan uang). Lihat Aturan Main #5 PRD.
//   ── TAMBAHAN (migration 041) ── Client boleh menambah `notes` (alasan selisih /
//   catatan serah terima). Server menolak selisih <> 0 tanpa catatan, dan menolak
//   penutupan selama masih ada pesanan tahan / pembayaran digital pending.

"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { getActiveBranchId } from "@/hooks/useActiveBranch";
import { getCachedUserId } from "@/lib/pos/offline/authCache";
import { isNetworkError } from "@/lib/pos/offline/network";
import { loadSnapshot, saveSnapshot, snapshotKeys } from "@/lib/pos/offline/snapshots";

const supabase = createClient();

export type ShiftStatus = "OPEN" | "CLOSED";

// Baris asli tabel `shift_sessions` (migration 007).
export interface ShiftSession {
  id: string;
  cashier_id: string;
  opened_at: string;
  opening_cash: number;
  closed_at: string | null;
  expected_cash: number | null;
  actual_cash: number | null;
  difference: number | null;
  status: ShiftStatus;
  /** ── TAMBAHAN (migration 047) ── Cabang tempat shift dibuka (null = data lama/belum ada cabang). */
  branch_id: string | null;
}

export interface CloseShiftResult {
  shift_id: string;
  opening_cash: number;
  /** Penjualan tunai (bruto, tanpa refund & tanpa transaksi yang di-void). */
  cash_sales: number;
  /** ── TAMBAHAN (migration 040) ── Refund tunai retur yang keluar dari laci. */
  cash_refunds: number;
  /** ── TAMBAHAN (040) ── Penjualan tunai yang di-void (dikeluarkan dari hitungan kas). */
  cash_voided: number;
  /** ── TAMBAHAN (040) ── Total kas masuk / kas keluar yang dicatat di shift ini. */
  cash_in: number;
  cash_out: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  /** ── TAMBAHAN (migration 041) ── Catatan penutupan yang tersimpan; null kalau tidak diisi. */
  notes: string | null;
  /** ── TAMBAHAN (041) ── User yang menutup sesi (bisa supervisor, bukan pemilik sesi). */
  closed_by: string | null;
}

interface UseShiftsResult {
  /** Shift milik user login yang statusnya masih OPEN, atau null kalau belum buka shift. */
  activeShift: ShiftSession | null;
  /** Riwayat shift (status CLOSED) milik user login, terbaru dulu. Maks 30 baris. */
  history: ShiftSession[];
  /** ── TAMBAHAN ── Jumlah seluruh sesi milik user (untuk nomor urut "#N"). */
  totalCount: number;
  /** Nomor urut sesi (1 = sesi pertama user). Null kalau tidak diketahui. */
  getSessionNumber: (shiftId: string) => number | null;
  isLoading: boolean;
  error: string | null;
  refetch: () => void;
  /**
   * Buka shift baru dengan modal awal `openingCash`. Ditolak (Error) kalau user
   * masih punya shift OPEN lain — pesan diambil dari unique_violation Postgres,
   * diterjemahkan ke Bahasa Indonesia di sini supaya UI tidak perlu urus itu.
   */
  openShift: (openingCash: number) => Promise<void>;
  /**
   * Tutup shift yang sedang aktif. `actualCash` = hasil hitung fisik pecahan uang
   * kasir. Selisih (`difference`) dihitung oleh RPC `close_shift`, bukan di sini.
   * `notes` (opsional) = alasan selisih / catatan serah terima; WAJIB kalau ada
   * selisih (server yang menolak, pesannya memuat kata "alasan selisih").
   */
  closeShift: (actualCash: number, notes?: string) => Promise<CloseShiftResult>;
}

export function useShifts(): UseShiftsResult {
  const [activeShift, setActiveShift] = useState<ShiftSession | null>(null);
  const [history, setHistory] = useState<ShiftSession[]>([]);
  const [allIds, setAllIds] = useState<string[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const refetch = useCallback(() => setReloadToken((t) => t + 1), []);

  useEffect(() => {
    let isCancelled = false;

    async function load() {
      setIsLoading(true);
      setError(null);

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      const applyRows = (rows: ShiftSession[], count: number | null) => {
        setAllIds(rows.map((row) => row.id));
        setTotalCount(count ?? rows.length);
        setActiveShift(rows.find((row) => row.status === "OPEN") ?? null);
        setHistory(rows.filter((row) => row.status === "CLOSED"));
        setIsLoading(false);
      };

      // ── TAMBAHAN (mode offline, 067) ── Shift terakhir yang diketahui, supaya kasir yang
      // sudah membuka sesi tetap bisa berjualan saat server tidak terjangkau.
      const applySnapshot = async (userId: string | null): Promise<boolean> => {
        if (!userId) return false;
        const cached = await loadSnapshot<{ rows: ShiftSession[]; count: number | null }>(
          snapshotKeys.shifts(userId),
        );
        if (isCancelled || !cached) return false;
        applyRows(cached.rows, cached.count);
        return true;
      };

      if (!user && (isNetworkError(userError) || !navigator.onLine)) {
        if (await applySnapshot(getCachedUserId())) return;
      }

      if (!user) {
        // Belum login — bukan kondisi error, cukup kosongkan state (pola sama
        // seperti hook lain saat sesi belum siap).
        if (!isCancelled) {
          setActiveShift(null);
          setHistory([]);
          setIsLoading(false);
        }
        return;
      }

      const { data, count, error: fetchError } = await supabase
        .from("shift_sessions")
        .select(
          "id, cashier_id, opened_at, opening_cash, closed_at, expected_cash, actual_cash, difference, status, branch_id",
          { count: "exact" },
        )
        .eq("cashier_id", user.id)
        .order("opened_at", { ascending: false })
        .limit(30);

      if (isCancelled) return;

      if (fetchError && isNetworkError(fetchError) && (await applySnapshot(user.id))) {
        return;
      }

      if (fetchError) {
        setError(fetchError.message || "Gagal memuat data shift.");
        setActiveShift(null);
        setHistory([]);
        setIsLoading(false);
        return;
      }

      const rows = (data ?? []) as ShiftSession[];
      applyRows(rows, count);
      void saveSnapshot(snapshotKeys.shifts(user.id), { rows, count });
    }

    load();

    return () => {
      isCancelled = true;
    };
  }, [reloadToken]);

  const openShift = useCallback(
    async (openingCash: number) => {
      if (openingCash < 0) {
        throw new Error("Modal awal kas tidak boleh negatif.");
      }

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (!user && (isNetworkError(userError) || !navigator.onLine)) {
        throw new Error("Membuka sesi kas butuh koneksi internet. Sambungkan dulu, lalu coba lagi.");
      }

      if (!user) {
        throw new Error("Sesi login tidak ditemukan. Silakan login ulang.");
      }

      const { error: insertError } = await supabase
        .from("shift_sessions")
        .insert({
          cashier_id: user.id,
          opening_cash: openingCash,
          // ── TAMBAHAN (migration 047) ── Shift terikat ke cabang yang sedang dipilih;
          // transaksi & kas masuk/keluar selama shift ini otomatis ikut cabang ini.
          ...(getActiveBranchId() ? { branch_id: getActiveBranchId() } : {}),
        });

      if (insertError) {
        // Kode 23505 = unique_violation. Ini yang dilempar unique index
        // `shift_sessions_one_open_per_cashier` (migration 007) kalau user
        // masih punya shift OPEN lain — beri pesan yang jelas, bukan pesan
        // teknis Postgres apa adanya.
        if (insertError.code === "23505") {
          throw new Error(
            "Anda masih memiliki shift yang belum ditutup. Tutup shift itu dulu sebelum membuka yang baru.",
          );
        }
        throw new Error(insertError.message || "Gagal membuka shift.");
      }

      refetch();
    },
    [refetch],
  );

  const closeShift = useCallback(
    async (actualCash: number, notes?: string): Promise<CloseShiftResult> => {
      if (!activeShift) {
        throw new Error("Tidak ada shift aktif untuk ditutup.");
      }

      if (actualCash < 0) {
        throw new Error("Nominal kas fisik tidak boleh negatif.");
      }

      // p_notes hanya dikirim kalau ada isinya, supaya tetap jalan di database
      // yang belum menjalankan migration 041 (fungsi lama tidak punya p_notes).
      const trimmedNotes = notes?.trim() ?? "";
      const { data, error: rpcError } = await supabase.rpc("close_shift", {
        p_shift_id: activeShift.id,
        p_actual_cash: actualCash,
        ...(trimmedNotes ? { p_notes: trimmedNotes } : {}),
      });

      if (rpcError) {
        console.error("close_shift RPC error:", rpcError);
        throw new Error(rpcError.message || "Gagal menutup shift.");
      }

      if (!data?.success) {
        throw new Error("Shift gagal ditutup.");
      }

      refetch();

      return {
        shift_id: data.shift_id,
        opening_cash: Number(data.opening_cash ?? 0),
        cash_sales: Number(data.cash_sales ?? 0),
        // Server sebelum migration 040 tidak mengirim 5 field berikut -> 0.
        cash_refunds: Number(data.cash_refunds ?? 0),
        cash_voided: Number(data.cash_voided ?? 0),
        cash_in: Number(data.cash_in ?? 0),
        cash_out: Number(data.cash_out ?? 0),
        expected_cash: Number(data.expected_cash ?? 0),
        actual_cash: Number(data.actual_cash ?? 0),
        difference: Number(data.difference ?? 0),
        // Server sebelum migration 041 tidak mengirim 2 field berikut -> null.
        notes: typeof data.notes === "string" ? data.notes : null,
        closed_by: typeof data.closed_by === "string" ? data.closed_by : null,
      };
    },
    [activeShift, refetch],
  );

  // Baris diurut terbaru dulu: yang terbaru bernomor = totalCount.
  const getSessionNumber = useCallback(
    (shiftId: string) => {
      const index = allIds.indexOf(shiftId);
      return index === -1 ? null : totalCount - index;
    },
    [allIds, totalCount],
  );

  return {
    activeShift,
    history,
    totalCount,
    getSessionNumber,
    isLoading,
    error,
    refetch,
    openShift,
    closeShift,
  };
}
// ── TAMBAHAN (migration 050) ── Rincian uang laci satu sesi yang SUDAH ditutup,
// untuk dialog "Detail Sesi Kas". Server menolak sesi yang masih berjalan.
export interface ShiftClosedRefund {
  receipt_no: string;
  amount: number;
  created_at: string;
}

export interface ShiftClosedDetail {
  shift_id: string;
  opening_cash: number;
  cash_sales: number;
  cash_refunds: number;
  cash_in: number;
  cash_out: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  refunds: ShiftClosedRefund[];
  cashier_name: string | null;
  closed_by_name: string | null;
  branch_name: string | null;
}

export async function fetchShiftClosedDetail(
  shiftId: string,
): Promise<ShiftClosedDetail> {
  const { data, error } = await supabase.rpc("shift_closed_detail", {
    p_shift_id: shiftId,
  });
  if (error) {
    throw new Error(error.message || "Gagal memuat detail sesi kas.");
  }
  const refunds = Array.isArray(data?.refunds) ? data.refunds : [];
  return {
    shift_id: String(data?.shift_id ?? shiftId),
    opening_cash: Number(data?.opening_cash ?? 0),
    cash_sales: Number(data?.cash_sales ?? 0),
    cash_refunds: Number(data?.cash_refunds ?? 0),
    cash_in: Number(data?.cash_in ?? 0),
    cash_out: Number(data?.cash_out ?? 0),
    expected_cash: Number(data?.expected_cash ?? 0),
    actual_cash: Number(data?.actual_cash ?? 0),
    difference: Number(data?.difference ?? 0),
    refunds: refunds.map((r: Record<string, unknown>) => ({
      receipt_no: String(r.receipt_no ?? ""),
      amount: Number(r.amount ?? 0),
      created_at: String(r.created_at ?? ""),
    })),
    cashier_name: typeof data?.cashier_name === "string" ? data.cashier_name : null,
    closed_by_name:
      typeof data?.closed_by_name === "string" ? data.closed_by_name : null,
    branch_name: typeof data?.branch_name === "string" ? data.branch_name : null,
  };
}

/**
 * ── TAMBAHAN (migration 050) ── Penjualan tunai per sesi yang sudah ditutup,
 * untuk kolom "Penjualan tunai" di riwayat. Sesi berjalan tidak ikut.
 */
export function useClosedCashSales(shiftIds: string[]): Record<string, number> {
  const [sales, setSales] = useState<Record<string, number>>({});
  const key = shiftIds.join(",");

  useEffect(() => {
    if (!key) return;
    let isCancelled = false;
    supabase
      .rpc("shift_closed_cash_sales", { p_shift_ids: key.split(",") })
      .then(({ data, error }) => {
        if (isCancelled || error || !data) return;
        const next: Record<string, number> = {};
        for (const [id, value] of Object.entries(data as Record<string, unknown>)) {
          next[id] = Number(value) || 0;
        }
        setSales(next);
      });
    return () => {
      isCancelled = true;
    };
  }, [key]);

  return sales;
}
