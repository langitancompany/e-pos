"use client";

// Modul Laporan (PRD §4.5, §4.7): tab Harian/Bulanan, Jam & Hari Ramai, Retur, Laba Rugi,
// Per Shift, dan Piutang/Tempo. Data dari hooks/useReports.ts dan hook masing-masing tab.
//
// Akses diasumsikan admin dan supervisor, sama seperti StokModule.tsx (lihat catatan ASUMSI
// di hooks/useReports.ts). Kalau salah, cukup ubah canViewReports.
//
// Belum ada di sini: generateReceiptImage untuk share WA (ada di printLogic.ts), dan
// penyembunyian menu Laporan untuk kasir (di Sidebar.tsx dan page.tsx).
//
// Setiap tab punya filter rentang sendiri (DateRangeFilter.tsx). Piutang tidak memakai rentang.
// Excel berisi data mentah Harian, Per Shift, dan Piutang sekaligus. PDF hanya snapshot tab aktif.

import { useMemo, useRef, useState } from "react";
import {
  Loader2,
  AlertTriangle,
  Inbox,
  ShieldAlert,
  TrendingUp,
  Users,
  Wallet,
  CheckCircle2,
  Clock,
  X,
  Download,
  ChevronDown,
  Activity,
  Calculator,
  RotateCcw,
} from "lucide-react";
import {
  useReports,
  type ReceivableRow,
  type ReceivableStatus,
} from "@/hooks/useReports";
import { useReportDateRange } from "@/hooks/useReportDateRange";
import { useAuth, hasPermission } from "@/hooks/useAuth";
import { formatRupiah } from "@/lib/pos/cartLogic";
import { exportReportToExcel, exportReportToPdf } from "@/lib/pos/reportExport";
import {
  useSalesInsights,
  type UseSalesInsightsResult,
} from "@/hooks/useSalesInsights";
import { useHourlyTraffic } from "@/hooks/useHourlyTraffic";
import { useReturnsReport } from "@/hooks/useReturnsReport";
import { useProfitLoss, type UseProfitLossResult } from "@/hooks/useProfitLoss";
import { ProfitLossTab } from "@/app/components/laporan/ProfitLossTab";
import { TrafficTab } from "@/app/components/laporan/TrafficTab";
import { ReturnsTab } from "@/app/components/laporan/ReturnsTab";
import {
  DateRangeFilter,
  formatRangeLabel,
} from "@/app/components/laporan/DateRangeFilter";
import {
  ComparisonCaption,
  DeltaBadge,
  HarianInsightsSection,
} from "@/app/components/laporan/HarianInsights";
import Modal from "@/app/components/ui/Modal";
import Button from "@/app/components/ui/Button";
import IconButton from "@/app/components/ui/IconButton";

// Piutang tidak memakai rentang tanggal; label ini dipakai di judul PDF & Excel.
const PIUTANG_RANGE_LABEL =
  "Semua piutang belum lunas + yang lunas 30 hari terakhir";

type ReportTab = "harian" | "ramai" | "retur" | "laba" | "shift" | "piutang";

const TABS: { key: ReportTab; label: string; icon: typeof TrendingUp }[] = [
  { key: "harian", label: "Harian/Bulanan", icon: TrendingUp },
  { key: "ramai", label: "Jam & Hari Ramai", icon: Activity },
  { key: "retur", label: "Retur", icon: RotateCcw },
  { key: "laba", label: "Laba Rugi", icon: Calculator },
  { key: "shift", label: "Per Shift", icon: Users },
  { key: "piutang", label: "Piutang/Tempo", icon: Wallet },
];

// Util tampilan.

function formatDateTime(isoString: string): string {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(isoString));
}

function formatDateOnly(value: string | null): string {
  if (!value) return "-";
  // Parse manual `YYYY-MM-DD`. Jangan new Date(value): akan diparse sebagai UTC
  // dan mundur satu hari di WIB.
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("id-ID", { dateStyle: "medium" }).format(
    new Date(year, month - 1, day),
  );
}

function differenceColorClass(difference: number | null): string {
  if (difference === null) return "text-zinc-400";
  if (difference === 0) return "text-lco-teal";
  if (difference < 0) return "text-lco-coral";
  return "text-lco-mustard";
}

function differenceLabel(difference: number | null): string {
  if (difference === null) return "-";
  if (difference === 0) return `Pas — ${formatRupiah(0)}`;
  if (difference < 0) return `Kurang ${formatRupiah(Math.abs(difference))}`;
  return `Lebih ${formatRupiah(difference)}`;
}

const RECEIVABLE_BADGE: Record<
  ReceivableStatus,
  { label: string; className: string }
> = {
  LUNAS: {
    label: "Lunas",
    className: "bg-lco-teal/10 text-lco-teal border-lco-teal/30",
  },
  JATUH_TEMPO: {
    label: "Jatuh Tempo",
    className: "bg-lco-coral/10 text-lco-coral border-lco-coral/30",
  },
  BELUM_LUNAS: {
    label: "Belum Lunas",
    className:
      "bg-lco-mustard/20 text-zinc-700 dark:text-lco-mustard border-lco-mustard/40",
  },
};

// Modal Tandai Lunas.

function WriteOffReceivableModal({
  receivable,
  onClose,
  onWriteOff,
}: {
  receivable: ReceivableRow;
  onClose: () => void;
  onWriteOff: (paymentId: string, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async () => {
    if (!reason.trim()) {
      setError("Alasan hapus buku wajib diisi.");
      return;
    }
    setError(null);
    setIsSubmitting(true);
    try {
      await onWriteOff(receivable.payment_id, reason);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menghapus buku piutang.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-base font-semibold">Hapus Buku Piutang</h3>
        <IconButton type="button" onClick={onClose} aria-label="Tutup" size="sm">
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      {done ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-lco-teal/30 bg-lco-teal/10 p-3 text-xs text-lco-teal">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Piutang {receivable.receipt_no} sudah dihapus buku dan dicatat sebagai kerugian.
          </div>
          <Button type="button" onClick={onClose} size="md" fullWidth>
            Selesai
          </Button>
        </div>
      ) : (
        <>
          <p className="mb-4 text-xs text-zinc-500">
            Piutang yang dihapus buku keluar dari daftar piutang aktif dan dihitung sebagai
            kerugian di Laba Rugi pada tanggal ini. Tindakan ini tidak bisa dibatalkan.
          </p>
          <div className="mb-4 space-y-1 rounded-md border border-zinc-200 p-3 text-xs dark:border-zinc-800">
            <div className="flex justify-between">
              <span className="text-zinc-500">Struk</span>
              <span className="font-mono">{receivable.receipt_no}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Pelanggan</span>
              <span>{receivable.customer_name ?? "-"}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Nominal</span>
              <span className="font-mono tabular-nums font-semibold">
                {formatRupiah(receivable.amount)}
              </span>
            </div>
          </div>
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Alasan
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            placeholder="Contoh: pelanggan pindah alamat, tidak bisa dihubungi"
            className="mb-4 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
          />
          {error && <p className="mb-3 text-xs text-lco-coral">{error}</p>}
          <div className="flex gap-3">
            <Button type="button" onClick={onClose} disabled={isSubmitting} variant="secondary" size="md" className="flex-1">
              Batal
            </Button>
            <Button type="button" onClick={handleSubmit} disabled={isSubmitting} size="md" className="flex-1">
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Hapus Buku
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function SettleReceivableModal({
  receivable,
  onClose,
  onSettle,
}: {
  receivable: ReceivableRow;
  onClose: () => void;
  onSettle: (paymentId: string) => Promise<void>;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async () => {
    setError(null);
    setIsSubmitting(true);
    try {
      await onSettle(receivable.payment_id);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menandai lunas.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <CheckCircle2 className="h-4 w-4 text-lco-teal" />
          Tandai Lunas
        </h3>
        <IconButton
          type="button"
          onClick={onClose}
          aria-label="Tutup"
          size="sm"
        >
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      {done ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-lco-teal/30 bg-lco-teal/10 p-3 text-xs text-lco-teal">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Piutang {receivable.receipt_no} berhasil ditandai lunas.
          </div>
          <Button
            type="button"
            onClick={onClose}
            size="md"
            fullWidth
          >
            Selesai
          </Button>
        </div>
      ) : (
        <>
          <div className="mb-4 space-y-1 rounded-md border border-zinc-200 p-3 text-xs dark:border-zinc-800">
            <div className="flex justify-between">
              <span className="text-zinc-500">Struk</span>
              <span className="font-mono">{receivable.receipt_no}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Pelanggan</span>
              <span>{receivable.customer_name ?? "-"}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Nominal</span>
              <span className="font-mono tabular-nums font-semibold">
                {formatRupiah(receivable.amount)}
              </span>
            </div>
          </div>

          {error && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-lco-coral/30 bg-lco-coral/10 p-3 text-xs text-lco-coral">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {error}
            </div>
          )}

          <Button
            type="button"
            onClick={handleSubmit}
            disabled={isSubmitting}
            size="lg"
            fullWidth
            className="mt-5"
          >
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            Tandai Lunas
          </Button>
        </>
      )}
    </Modal>
  );
}

// Sub-tab Harian/Bulanan.

// Kartu laba ringkas untuk tab Harian. Angka lengkapnya ada di tab Laba Rugi.
function ProfitKpi({
  label,
  amount,
  marginPct,
  pending,
}: {
  label: string;
  amount: number | null;
  marginPct: number | null;
  pending: boolean;
}) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
        {label}
      </p>
      <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
        {amount === null ? (pending ? "Memuat…" : "-") : formatRupiah(amount)}
      </p>
      {marginPct !== null && (
        <p className="mt-1 text-xs text-zinc-500">Margin {marginPct.toFixed(1)}%</p>
      )}
    </div>
  );
}

function HarianBulananTab({
  summary,
  daily,
  insights,
  profit,
}: {
  summary: ReturnType<typeof useReports>["salesSummary"];
  daily: ReturnType<typeof useReports>["dailySales"];
  insights: UseSalesInsightsResult;
  profit: UseProfitLossResult;
}) {
  const pl = profit.data;
  const hppMissing = pl ? pl.itemsWithoutCost : 0;
  // Selisih KPI dibandingkan periode sebelumnya (hanya kalau datanya sudah ada).
  const comparison = insights.data
    ? {
        current: insights.data.currentSummary,
        previous: insights.data.previousSummary,
      }
    : null;

  return (
    <div>
      <div className="mb-3 grid grid-cols-2 gap-3">
        <ProfitKpi
          label="Laba kotor"
          amount={pl ? pl.pnl.grossProfit : null}
          marginPct={pl ? pl.pnl.grossMarginPct : null}
          pending={profit.isLoading}
        />
        <ProfitKpi
          label="Laba bersih"
          amount={pl ? pl.pnl.netProfit : null}
          marginPct={pl ? pl.pnl.netMarginPct : null}
          pending={profit.isLoading}
        />
      </div>
      {hppMissing > 0 && (
        <p className="mb-5 text-xs text-lco-mustard">
          HPP belum tercatat untuk {hppMissing} item di rentang ini, jadi laba bisa terlihat lebih besar.
        </p>
      )}
      {profit.error && (
        <p className="mb-5 text-xs text-lco-coral">Laba tidak dapat dimuat: {profit.error}</p>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Omzet
          </p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatRupiah(summary.revenue)}
          </p>
          {comparison && (
            <DeltaBadge
              current={comparison.current.revenue}
              previous={comparison.previous.revenue}
            />
          )}
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Transaksi
          </p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {summary.transactionCount}
          </p>
          {comparison && (
            <DeltaBadge
              current={comparison.current.transactionCount}
              previous={comparison.previous.transactionCount}
            />
          )}
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Item Terjual
          </p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {summary.itemsSold}
          </p>
          {comparison && (
            <DeltaBadge
              current={comparison.current.itemsSold}
              previous={comparison.previous.itemsSold}
            />
          )}
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Rata-rata/Transaksi
          </p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatRupiah(summary.averageTicket)}
          </p>
          {comparison && (
            <DeltaBadge
              current={comparison.current.averageTicket}
              previous={comparison.previous.averageTicket}
            />
          )}
        </div>
      </div>

      {insights.data && <ComparisonCaption data={insights.data} />}

      <HarianInsightsSection insights={insights} />

      <div className="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
            <tr>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-200">
                Tanggal
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-200">
                Omzet
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-200">
                Transaksi
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
            {daily.map((point) => (
              <tr key={point.date}>
                <td className="px-5 py-2.5 text-xs">{point.label}</td>
                <td
                  className={`px-5 py-2.5 font-mono text-xs tabular-nums ${
                    point.revenue < 0 ? "text-lco-coral" : ""
                  }`}
                >
                  {formatRupiah(point.revenue)}
                </td>
                <td className="px-5 py-2.5 font-mono text-xs tabular-nums">
                  {point.transactionCount}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Sub-tab Per Shift.

function PerShiftTab({
  shifts,
}: {
  shifts: ReturnType<typeof useReports>["shifts"];
}) {
  if (shifts.length === 0) {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center rounded-xl border border-zinc-200 px-6 text-center dark:border-zinc-800">
        <Inbox className="mb-2 h-6 w-6 text-zinc-400" />
        <p className="text-sm text-zinc-500">
          Tidak ada shift pada rentang tanggal ini.
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
      <table className="w-full whitespace-nowrap text-left text-sm">
        <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
          <tr>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Kasir
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Dibuka
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Ditutup
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Status
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Modal Awal
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Kas Masuk
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Kas Keluar
            </th>
            <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Selisih
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
          {shifts.map((shift) => (
            <tr key={shift.id}>
              <td className="px-5 py-3 text-xs font-medium">
                {shift.cashier_name ?? "-"}
              </td>
              <td className="px-5 py-3 font-mono text-xs tabular-nums">
                {formatDateTime(shift.opened_at)}
              </td>
              <td className="px-5 py-3 font-mono text-xs tabular-nums">
                {shift.closed_at ? formatDateTime(shift.closed_at) : "-"}
              </td>
              <td className="px-5 py-3 text-xs">
                {shift.status === "OPEN" ? (
                  <span className="rounded-full border border-lco-mustard/40 bg-lco-mustard/20 px-2 py-0.5 text-[10px] font-semibold text-zinc-700 dark:text-lco-mustard">
                    Belum Ditutup
                  </span>
                ) : (
                  <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[10px] font-semibold text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    Selesai
                  </span>
                )}
              </td>
              <td className="px-5 py-3 font-mono text-xs tabular-nums">
                {formatRupiah(shift.opening_cash)}
              </td>
              <td className="px-5 py-3 font-mono text-xs tabular-nums">
                {shift.cash_in === null ? "-" : formatRupiah(shift.cash_in)}
              </td>
              <td className="px-5 py-3 font-mono text-xs tabular-nums">
                {shift.cash_out === null ? "-" : formatRupiah(shift.cash_out)}
              </td>
              <td
                className={`px-5 py-3 font-mono text-xs font-medium tabular-nums ${differenceColorClass(shift.difference)}`}
              >
                {differenceLabel(shift.difference)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Sub-tab Piutang/Tempo.

function PiutangTab({
  receivables,
  onSettle,
  onWriteOff,
}: {
  receivables: ReceivableRow[];
  onSettle: (paymentId: string) => Promise<void>;
  onWriteOff: (paymentId: string, reason: string) => Promise<void>;
}) {
  const [target, setTarget] = useState<ReceivableRow | null>(null);
  const [writeOffTarget, setWriteOffTarget] = useState<ReceivableRow | null>(null);

  if (receivables.length === 0) {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center rounded-xl border border-zinc-200 px-6 text-center dark:border-zinc-800">
        <Inbox className="mb-2 h-6 w-6 text-zinc-400" />
        <p className="text-sm text-zinc-500">
          Tidak ada piutang — baik yang belum lunas maupun yang lunas 30 hari
          terakhir.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
            <tr>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Struk
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Pelanggan
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Jatuh Tempo
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Nominal
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Status
              </th>
              <th className="px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
            {receivables.map((row) => {
              const badge = RECEIVABLE_BADGE[row.status];
              return (
                <tr key={row.payment_id}>
                  <td className="px-5 py-3 font-mono text-xs">
                    {row.receipt_no}
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {row.customer_name ?? "-"}
                  </td>
                  <td className="px-5 py-3 font-mono text-xs tabular-nums">
                    {formatDateOnly(row.due_date)}
                  </td>
                  <td className="px-5 py-3 font-mono text-xs font-semibold tabular-nums">
                    {formatRupiah(row.amount)}
                  </td>
                  <td className="px-5 py-3">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right">
                    {!row.is_settled && (
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          onClick={() => setWriteOffTarget(row)}
                          variant="secondary"
                          size="sm"
                        >
                          Hapus Buku
                        </Button>
                        <Button
                          type="button"
                          onClick={() => setTarget(row)}
                          size="sm"
                        >
                          Tandai Lunas
                        </Button>
                      </div>
                    )}
                    {row.is_settled && row.settled_at && (
                      <span className="flex items-center justify-end gap-1 text-[11px] text-zinc-400">
                        <Clock className="h-3 w-3" />
                        {formatDateTime(row.settled_at)}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {target && (
        <SettleReceivableModal
          receivable={target}
          onClose={() => setTarget(null)}
          onSettle={onSettle}
        />
      )}

      {writeOffTarget && (
        <WriteOffReceivableModal
          receivable={writeOffTarget}
          onClose={() => setWriteOffTarget(null)}
          onWriteOff={onWriteOff}
        />
      )}
    </>
  );
}

// Komponen utama Laporan.

export default function LaporanModule() {
  const { user, isLoading: isAuthLoading } = useAuth();

  // Satu rentang tanggal per tab. State di sini supaya pilihan tidak hilang saat pindah tab.
  const harianRange = useReportDateRange("this_month");
  const ramaiRange = useReportDateRange("this_month");
  const returRange = useReportDateRange("this_month");
  const shiftRange = useReportDateRange("this_month");
  const labaRange = useReportDateRange("this_month");

  const {
    salesSummary,
    dailySales,
    isSalesLoading,
    salesError,
    shifts,
    isShiftsLoading,
    shiftsError,
    receivables,
    isReceivablesLoading,
    receivablesError,
    settleReceivable,
    writeOffReceivable,
  } = useReports({
    salesRange: harianRange.dateRange,
    shiftRange: shiftRange.dateRange,
  });

  // Wawasan penjualan untuk tab Harian. Hanya dimuat untuk user dengan izin laporan.
  const insights = useSalesInsights(harianRange.dateRange, {
    enabled: hasPermission(user, "laporan"),
  });

  const [activeTab, setActiveTab] = useState<ReportTab>("harian");

  // Tab Jam & Hari Ramai dan Retur dimuat saat tabnya dibuka.
  const canLoadReports = hasPermission(user, "laporan");
  const traffic = useHourlyTraffic(ramaiRange.dateRange, {
    enabled: canLoadReports && activeTab === "ramai",
  });
  const returnsReport = useReturnsReport(returRange.dateRange, {
    enabled: canLoadReports && activeTab === "retur",
  });
  // Laba Rugi: hanya dihitung saat tabnya dibuka (lihat hooks/useProfitLoss.ts).
  const profitLoss = useProfitLoss(labaRange.dateRange, {
    enabled: canLoadReports && activeTab === "laba",
  });
  // Ringkasan laba untuk tab Harian memakai rentang tab Harian sendiri.
  const harianProfit = useProfitLoss(harianRange.dateRange, {
    enabled: canLoadReports && activeTab === "harian",
  });

  // State dan ref export. reportContentRef hanya membungkus konten tab aktif, supaya PDF
  // tidak ikut menangkap filter atau tombol tab.
  const reportContentRef = useRef<HTMLDivElement>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Rentang tiap tab sebagai label — format sama dengan yang tampil di
  // DateRangeFilter, supaya isi file Excel/PDF mudah dicocokkan dengan layar.
  const harianRangeLabel = formatRangeLabel(harianRange.dateRange);
  const shiftRangeLabel = formatRangeLabel(shiftRange.dateRange);
  const activeRangeLabel =
    activeTab === "harian"
      ? harianRangeLabel
      : activeTab === "ramai"
        ? formatRangeLabel(ramaiRange.dateRange)
        : activeTab === "retur"
          ? formatRangeLabel(returRange.dateRange)
          : activeTab === "shift"
            ? shiftRangeLabel
            : activeTab === "laba"
              ? formatRangeLabel(labaRange.dateRange)
              : PIUTANG_RANGE_LABEL;

  const handleExportExcel = async () => {
    setIsExportMenuOpen(false);
    setExportError(null);
    try {
      await exportReportToExcel({
        salesRangeLabel: harianRangeLabel,
        shiftRangeLabel,
        receivablesRangeLabel: PIUTANG_RANGE_LABEL,
        summary: salesSummary,
        daily: dailySales,
        shifts,
        receivables,
        profitLoss:
          profitLoss.data && activeTab === "laba"
            ? {
                rangeLabel: formatRangeLabel(labaRange.dateRange),
                pnl: profitLoss.data.pnl,
                expenses: profitLoss.data.expenses,
                products: profitLoss.data.products,
              }
            : undefined,
      });
    } catch (err) {
      // Pembuatan file jarang gagal (murni proses client), tapi tetap
      // dibungkus try/catch — mis. browser yang memblokir download otomatis.
      setExportError(
        err instanceof Error ? err.message : "Gagal membuat file Excel.",
      );
    }
  };

  const handleExportPdf = async () => {
    setIsExportMenuOpen(false);
    setExportError(null);

    if (!reportContentRef.current) {
      // Secara teori tidak akan kejadian (tombol Export selalu ada bareng
      // konten tab), tapi dijaga eksplisit — daripada exportReportToPdf()
      // dipanggil dengan null dan error-nya jadi TypeError yang membingungkan.
      setExportError("Konten laporan belum siap untuk diekspor.");
      return;
    }

    setIsExporting(true);
    try {
      const tabLabel =
        TABS.find((tab) => tab.key === activeTab)?.label ?? "Laporan";
      await exportReportToPdf(reportContentRef.current, {
        title: `Laporan ${tabLabel}`,
        dateRangeLabel: activeRangeLabel,
      });
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : "Gagal membuat file PDF.",
      );
    } finally {
      setIsExporting(false);
    }
  };

  // Izin dinamis "laporan" (migration 028/030), bukan role string.
  const canViewReports = hasPermission(user, "laporan");

  const receivablesUnsettledCount = useMemo(
    () => receivables.filter((r) => !r.is_settled).length,
    [receivables],
  );

  if (!isAuthLoading && !canViewReports) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-zinc-100 p-6 text-center dark:bg-zinc-950">
        <div className="mb-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <ShieldAlert className="h-6 w-6 text-lco-coral" />
        </div>
        <h3 className="text-sm font-semibold">Akses Ditolak</h3>
        <p className="mt-1 max-w-sm text-sm text-zinc-500 dark:text-zinc-400">
          Modul Laporan hanya untuk supervisor dan admin. Hubungi admin kalau
          Anda memang perlu melihat laporan ini.
        </p>
      </div>
    );
  }

  // Rentang, loading, dan error milik tab yang sedang aktif. `null` berarti
  // tab itu tidak punya filter tanggal (Piutang) atau mengurus loading/error-nya
  // sendiri (Jam & Hari Ramai, Retur — lihat TrafficTab/ReturnsTab).
  const activeRange =
    activeTab === "harian"
      ? harianRange
      : activeTab === "ramai"
        ? ramaiRange
        : activeTab === "retur"
          ? returRange
          : activeTab === "shift"
            ? shiftRange
            : activeTab === "laba"
              ? labaRange
              : null;

  const activeLoading =
    activeTab === "harian"
      ? isSalesLoading
      : activeTab === "shift"
        ? isShiftsLoading
        : activeTab === "piutang"
          ? isReceivablesLoading
          : false;

  const activeError =
    activeTab === "harian"
      ? salesError
      : activeTab === "shift"
        ? shiftsError
        : activeTab === "piutang"
          ? receivablesError
          : null;

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-zinc-100 p-4 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 md:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      {/* Tab laporan. */}
      <div className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-xl bg-zinc-200/70 p-1 dark:bg-zinc-900">
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors duration-150 ${
              activeTab === key
                ? "bg-white text-lco-green shadow-sm dark:bg-zinc-800 dark:text-lco-teal"
                : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
            {key === "piutang" && receivablesUnsettledCount > 0 && (
              <span className="rounded-full bg-lco-coral px-1.5 text-[10px] font-bold text-white">
                {receivablesUnsettledCount}
              </span>
            )}
          </button>
        ))}
      </div>

        {/* Export: dropdown Excel atau PDF. */}
        <div className="relative">
          <Button
            type="button"
            onClick={() => setIsExportMenuOpen((open) => !open)}
            disabled={isExporting}
            variant="secondary"
            size="lg"
          >
            {isExporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Export
            <ChevronDown
              className={`h-3 w-3 transition-transform duration-150 ${
                isExportMenuOpen ? "rotate-180" : ""
              }`}
            />
          </Button>

          {isExportMenuOpen && (
            <div className="absolute right-0 z-10 mt-2 w-60 overflow-hidden rounded-md border border-zinc-200 bg-white shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
              <button
                type="button"
                onClick={handleExportExcel}
                className="block w-full px-4 py-2.5 text-left text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                Excel (.xlsx) — Harian, Shift &amp; Piutang
              </button>
              <button
                type="button"
                onClick={handleExportPdf}
                className="block w-full border-t border-zinc-100 px-4 py-2.5 text-left text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                PDF — tab &quot;
                {TABS.find((tab) => tab.key === activeTab)?.label}&quot; ini
              </button>
            </div>
          )}
        </div>
      </div>

      {exportError && (
        <div className="mb-4 flex items-start gap-3 rounded-md border border-lco-coral/30 bg-lco-coral/10 p-4 text-sm text-lco-coral">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {exportError}
        </div>
      )}

      {/* Filter rentang waktu tab aktif. Piutang tidak punya filter. */}
      {activeRange ? (
        <DateRangeFilter
          preset={activeRange.preset}
          dateRange={activeRange.dateRange}
          onChange={activeRange.setPreset}
        />
      ) : (
        <p className="mb-4 flex items-start gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950">
          <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Piutang tidak mengikuti rentang tanggal: yang ditampilkan semua
          piutang belum lunas, ditambah yang lunas dalam 30 hari terakhir.
        </p>
      )}

      {activeError && (
        <div className="mb-4 flex items-start gap-3 rounded-md border border-lco-coral/30 bg-lco-coral/10 p-4 text-sm text-lco-coral">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {activeError}
        </div>
      )}

      {activeLoading ? (
        <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-zinc-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Memuat data laporan...
        </div>
      ) : (
        !activeError && (
          <div ref={reportContentRef} className="p-1">
            {activeTab === "harian" && (
              <HarianBulananTab
                summary={salesSummary}
                daily={dailySales}
                insights={insights}
                profit={harianProfit}
              />
            )}
            {activeTab === "ramai" && <TrafficTab traffic={traffic} />}
            {activeTab === "retur" && <ReturnsTab returns={returnsReport} />}
            {activeTab === "laba" && <ProfitLossTab {...profitLoss} />}
            {activeTab === "shift" && <PerShiftTab shifts={shifts} />}
            {activeTab === "piutang" && (
              <PiutangTab
                receivables={receivables}
                onSettle={settleReceivable}
                onWriteOff={writeOffReceivable}
              />
            )}
          </div>
        )
      )}
    </div>
  );
}
