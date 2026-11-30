"use client";

// Modul Dashboard. Semua agregat dihitung di hooks/useDashboard.ts, file ini hanya menampilkan.
// Susunan: hero (jam dan sapaan), stat hari ini dan bulan berjalan, grafik omzet dan kategori,
// lalu Action List (stok menipis, piutang jatuh tempo, shift belum ditutup).
//
// Yang perlu diingat sebelum mengubah:
// 1. Jam diisi di useEffect, bukan saat render pertama, supaya tidak beda antara server dan klien.
// 2. Toggle 7/30 hari hanya memotong array, tidak query ulang (lihat useDashboard.ts).
// 3. Warna grafik harus sama dengan app/globals.css. Recharts butuh string warna, jadi hex ada di CHART_COLORS.
// 4. Omzet harian yang negatif (retur lebih besar dari penjualan) ditampilkan merah apa adanya.
// 5. Chart tidak di-unmount saat refetch, supaya layout tidak bergeser. Loading pertama memakai
//    skeleton dengan tinggi yang sama. Pola ini dipakai di bar chart, pie chart, dan Action List.

import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CalendarDays,
  ChartColumn,
  ChartPie,
  Clock,
  Inbox,
  Loader2,
  Receipt,
  RefreshCw,
  ShoppingBag,
  ShoppingCart,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  useDashboard,
  type ActionGroup,
  type ActionSeverity,
  type DailyPoint,
} from "@/hooks/useDashboard";
import { formatRupiah } from "@/lib/pos/cartLogic";
import Button from "@/app/components/ui/Button";
import Chip from "@/app/components/ui/Chip";

/** Hex tema LCO Flat. Harus sama dengan app/globals.css. Recharts tidak bisa memakai class Tailwind. */
const CHART_COLORS = {
  teal: "#49bfb4",
  green: "#124540",
  coral: "#f4435e",
  // Kuning lama tidak ada di palet resmi. Token resmi lco-mustard adalah #E45742.
  mustard: "#E45742",
  zinc: "#a1a1aa",
} as const;

/** Urutan warna irisan pie kalau kategori tidak punya warna sendiri. Mengikuti CHART_SERIES di theme-guide §7. */
const PIE_FALLBACK = [
  CHART_COLORS.green,
  CHART_COLORS.teal,
  CHART_COLORS.mustard,
  CHART_COLORS.coral,
  CHART_COLORS.zinc,
];

/** Kategori sisanya digabung jadi satu irisan supaya pie tetap terbaca. */
const PIE_MAX_SLICES = 5;

type ChartRange = 7 | 30;

/** Menu tujuan Action List — harus cocok dengan `activeMenu` di app/page.tsx. */
export type DashboardTargetMenu = ActionGroup["targetMenu"];

interface DashboardModuleProps {
  /**
   * Dipanggil saat baris Action List diklik. Opsional supaya komponen tetap bisa
   * dirender sendirian (mis. saat pengembangan) tanpa wiring menu — kalau tidak
   * diberikan, kartunya tetap tampil tapi tidak bisa diklik.
   */
  onNavigate?: (menu: DashboardTargetMenu) => void;
  // Prop terpisah dari onNavigate, supaya tipe menu di useDashboard.ts tidak perlu diubah.
  onOpenKasir?: () => void;
}

// Util tampilan.

function greeting(hour: number): string {
  if (hour < 11) return "Selamat pagi";
  if (hour < 15) return "Selamat siang";
  if (hour < 18) return "Selamat sore";
  return "Selamat malam";
}

/** Angka uang: negatif ditulis coral (lihat keputusan #4 di header). */
function moneyColorClass(amount: number): string {
  if (amount < 0) return "text-lco-coral";
  return "text-zinc-900 dark:text-zinc-100";
}

function severityTextClass(severity: ActionSeverity): string {
  switch (severity) {
    case "danger":
      return "text-lco-coral";
    case "warning":
      return "text-lco-mustard";
    default:
      return "text-lco-teal";
  }
}

/** Badge count di ActionCard. Danger harus solid, warning harus soft (theme-guide §2 dan §6.2). */
function severityBadgeClass(severity: ActionSeverity): string {
  switch (severity) {
    case "danger":
      return "bg-lco-coral text-white";
    case "warning":
      return "bg-lco-mustard/15 text-lco-mustard border border-lco-mustard/30";
    default:
      return "bg-lco-teal/15 text-lco-teal";
  }
}

// Komponen statis (dideklarasikan di luar render). Memilih komponen ikon lewat
// fungsi lalu merendernya sebagai `<Icon />` di dalam render dianggap
// "membuat komponen saat render" (react-hooks/static-components).
function ActionIcon({
  kind,
  className,
}: {
  kind: ActionGroup["kind"];
  className?: string;
}) {
  switch (kind) {
    case "low_stock":
      return <Boxes className={className} />;
    case "due_receivable":
      return <Receipt className={className} />;
    default:
      return <Wallet className={className} />;
  }
}

/** Label tombol menuju modul terkait, per jenis action. */
function actionCta(kind: ActionGroup["kind"]): string {
  switch (kind) {
    case "low_stock":
      return "Buka Stok & Opname";
    case "due_receivable":
      return "Buka Riwayat Transaksi";
    default:
      return "Buka Kas & Shift";
  }
}

// Overlay spinner kecil saat refetch, ditumpuk di atas konten yang sudah tampil.
function RefetchOverlay() {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center rounded-md bg-white/60 backdrop-blur-[1px] dark:bg-zinc-950/60">
      <Loader2 className="h-5 w-5 animate-spin text-lco-teal" />
    </div>
  );
}

// Kartu stat.

function StatCard({
  label,
  value,
  icon: Icon,
  accentClass = "text-zinc-900 dark:text-zinc-100",
  hint,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
  accentClass?: string;
  hint?: string;
}) {
  return (
    // Background wash tipis untuk kartu ringkasan (theme-guide §6.4). Opacity rendah karena kartu ini berulang.
    <div className="rounded-xl border border-lco-teal/20 bg-lco-teal/5 p-4 dark:bg-lco-teal/10">
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </p>
      <p
        className={`mt-2 font-mono text-2xl font-semibold leading-none tabular-nums ${accentClass}`}
      >
        {value}
      </p>
      {hint && <p className="mt-1.5 text-[11px] text-zinc-500">{hint}</p>}
    </div>
  );
}

// Kartu stat versi kaca untuk hero gradient. Dibuat terpisah dari StatCard karena kontrasnya beda.
function HeroStat({
  label,
  value,
  icon: Icon,
  valueClass = "text-white",
  hint,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
  valueClass?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl bg-white/10 px-4 py-3">
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/60">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </p>
      <p
        className={`mt-1.5 font-mono text-lg font-semibold leading-none tabular-nums ${valueClass}`}
      >
        {value}
      </p>
      {hint && <p className="mt-1.5 text-[10px] text-white/50">{hint}</p>}
    </div>
  );
}

interface TooltipPayloadEntry {
  payload?: { label?: string; name?: string; revenue?: number; value?: number };
}

function ChartTooltip({
  active,
  payload,
  valueLabel,
}: {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
  valueLabel: string;
}) {
  if (!active || !payload || payload.length === 0) return null;

  const row = payload[0]?.payload;
  if (!row) return null;

  const amount = row.revenue ?? row.value ?? 0;

  return (
    <div className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950">
      <p className="font-medium text-zinc-900 dark:text-zinc-100">
        {row.label ?? row.name}
      </p>
      <p className="mt-0.5 text-[10px] uppercase tracking-[0.12em] text-zinc-400">
        {valueLabel}
      </p>
      <p
        className={`font-mono text-sm font-semibold tabular-nums ${moneyColorClass(amount)}`}
      >
        {formatRupiah(amount)}
      </p>
    </div>
  );
}

// Kartu Action List.

function ActionCard({
  group,
  onNavigate,
}: {
  group: ActionGroup;
  onNavigate?: (menu: DashboardTargetMenu) => void;
}) {
  const sisa = group.count - group.entries.length;
  const isClickable = !!onNavigate;

  return (
    <div className="flex flex-col rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
          <ActionIcon
            kind={group.kind}
            className={`h-3.5 w-3.5 ${severityTextClass(group.severity)}`}
          />
          {group.title}
        </p>
        <span
          className={`rounded-full px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${severityBadgeClass(group.severity)}`}
        >
          {group.count}
        </span>
      </div>

      <ul className="mt-3 flex-1 space-y-2">
        {group.entries.map((entry) => (
          <li
            key={`${group.kind}-${entry.title}-${entry.detail}`}
            className="border-b border-zinc-100 pb-2 last:border-0 last:pb-0 dark:border-zinc-900"
          >
            <p className="truncate text-sm text-zinc-900 dark:text-zinc-100">
              {entry.title}
            </p>
            <p className="truncate text-[11px] text-zinc-500">{entry.detail}</p>
          </li>
        ))}
      </ul>

      {sisa > 0 && (
        <p className="mt-2 font-mono text-[11px] tabular-nums text-zinc-400">
          +{sisa} lainnya
        </p>
      )}

      {isClickable && (
        <Button
          type="button"
          onClick={() => onNavigate?.(group.targetMenu)}
          variant="secondary"
          size="sm"
          className="mt-3"
        >
          {actionCta(group.kind)}
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

// Komponen utama.

export default function DashboardModule({
  onNavigate,
  onOpenKasir,
}: DashboardModuleProps) {
  const {
    today,
    month,
    daily,
    categories,
    actions,
    isLoading,
    error,
    refetch,
    lastUpdatedAt,
  } = useDashboard();

  const [range, setRange] = useState<ChartRange>(7);

  // Jam dimulai null agar render pertama sama dengan server (lihat keputusan #1).
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Menandai bahwa data pertama sudah pernah dimuat. Setelah true tidak kembali false.
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);

  useEffect(() => {
    if (!isLoading) setHasLoadedOnce(true);
  }, [isLoading]);

  // Skeleton hanya untuk loading pertama. Refetch tetap menampilkan chart lama dengan overlay.
  const isInitialLoading = isLoading && !hasLoadedOnce;
  const isRefetching = isLoading && hasLoadedOnce;

  // Potong deret harian sesuai rentang yang dipilih — tanpa query ulang.
  const chartData: DailyPoint[] = useMemo(
    () => daily.slice(-range),
    [daily, range],
  );

  const chartTotal = useMemo(
    () => chartData.reduce((total, point) => total + point.revenue, 0),
    [chartData],
  );

  // Kategori di luar 5 besar digabung jadi "Lainnya" supaya pie tetap terbaca.
  const pieData = useMemo(() => {
    if (categories.length <= PIE_MAX_SLICES) return categories;

    const utama = categories.slice(0, PIE_MAX_SLICES - 1);
    const sisa = categories.slice(PIE_MAX_SLICES - 1);
    const nilaiSisa = sisa.reduce((total, slice) => total + slice.value, 0);

    return [
      ...utama,
      {
        categoryId: null,
        name: `Lainnya (${sisa.length} kategori)`,
        value: nilaiSisa,
        color: null,
      },
    ];
  }, [categories]);

  const pieTotal = useMemo(
    () => pieData.reduce((total, slice) => total + slice.value, 0),
    [pieData],
  );

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat("id-ID", {
        month: "long",
        year: "numeric",
      }).format(now ?? new Date()),
    [now],
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-zinc-100 p-4 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 md:p-6">
      {/* Hero: tanggal dan jam. */}
      {/* Root hero: tinggi dikunci supaya tidak terdorong saat refetch. */}
      <div className="relative mb-6 shrink-0 overflow-hidden rounded-2xl bg-gradient-to-br from-lco-green to-lco-teal px-5 py-6 text-white md:px-8 md:py-7">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-20 -right-16 h-56 w-56 rounded-full bg-lco-teal/25"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-24 -left-12 h-64 w-64 rounded-full bg-lco-teal/15"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-1/4 h-28 w-28 -translate-y-1/2 rounded-full border border-white/10"
        />

        <div className="relative flex flex-col justify-between gap-5 md:flex-row md:items-center">
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-lco-teal">
              Assalamu&apos;alaikum
            </p>
            <h2 className="text-2xl font-semibold tracking-tight">
              {now ? greeting(now.getHours()) : "Dashboard"}
            </h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/70">
              <span className="flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5" />
                <span className="font-mono tabular-nums">
                  {now
                    ? new Intl.DateTimeFormat("id-ID", {
                        weekday: "long",
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                      }).format(now)
                    : "—"}
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                <span className="font-mono tabular-nums">
                  {now
                    ? new Intl.DateTimeFormat("id-ID", {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                        hour12: false,
                      }).format(now)
                    : "--:--:--"}
                </span>
              </span>
            </p>
          </div>

          <div className="flex items-center gap-3">
            {lastUpdatedAt && (
              <p className="hidden text-[11px] text-white/60 sm:block">
                Diperbarui{" "}
                <span className="font-mono tabular-nums">
                  {new Intl.DateTimeFormat("id-ID", {
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  }).format(lastUpdatedAt)}
                </span>
              </p>
            )}
            <button
              type="button"
              onClick={refetch}
              disabled={isLoading}
              className="flex items-center justify-center gap-2 rounded-md border border-white/25 bg-white/10 px-3 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-white/20 disabled:opacity-50"
            >
              {isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              Muat Ulang
            </button>
            {/* Tombol Buka Kasir paling kanan: salah satu dari dua jalan masuk ke Kasir. */}
            {onOpenKasir && (
              <button
                onClick={onOpenKasir}
                type="button"
                className="flex items-center gap-2 rounded-md border border-white bg-white px-4 py-2 text-sm font-semibold text-lco-green shadow-sm transition-colors duration-150 hover:bg-white/90"
              >
                <ShoppingCart className="h-4 w-4" />
                Buka Kasir
              </button>
            )}
          </div>
        </div>

        <div className="relative mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <HeroStat
            label="Omzet"
            value={formatRupiah(today.revenue)}
            icon={TrendingUp}
            valueClass={today.revenue < 0 ? "text-lco-coral" : "text-white"}
            hint="Sudah dikurangi retur"
          />
          <HeroStat
            label="Transaksi"
            value={String(today.transactionCount)}
            icon={Receipt}
          />
          <HeroStat
            label="Item Terjual"
            value={String(today.itemsSold)}
            icon={ShoppingBag}
          />
          <HeroStat
            label="Rata-rata"
            value={formatRupiah(today.averageTicket)}
            icon={Wallet}
            hint="Per transaksi"
          />
        </div>
      </div>

      {error && (
        <div className="mb-4 flex items-start gap-3 rounded-md border border-lco-coral/30 bg-lco-coral/10 p-4 text-sm text-lco-coral">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {/* Stat bulan berjalan. */}
      <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
        Bulan {monthLabel}
      </p>
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          label="Omzet Bulan Ini"
          value={formatRupiah(month.revenue)}
          icon={TrendingUp}
          accentClass={moneyColorClass(month.revenue)}
        />
        <StatCard
          label="Transaksi"
          value={String(month.transactionCount)}
          icon={Receipt}
          hint={`${month.itemsSold} item terjual`}
        />
        <StatCard
          label="Rata-rata"
          value={formatRupiah(month.averageTicket)}
          icon={Wallet}
          hint="Per transaksi"
        />
      </div>

      {/* Grafik. */}
      <div className="mb-6 grid grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Bar: omzet harian */}
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 lg:col-span-2">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
                <ChartColumn className="h-3.5 w-3.5" />
                Omzet {range} Hari Terakhir
              </p>
              <p
                className={`mt-2 font-mono text-xl font-semibold leading-none tabular-nums ${moneyColorClass(chartTotal)}`}
              >
                {formatRupiah(chartTotal)}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              {([7, 30] as ChartRange[]).map((option) => (
                <Chip
                  key={option}
                  type="button"
                  onClick={() => setRange(option)}
                  selected={range === option}
                  className="font-mono tabular-nums"
                >
                  {option} Hari
                </Chip>
              ))}
            </div>
          </div>

          {/* Skeleton saat loading pertama, chart saat sudah ada data. */}
          {isInitialLoading ? (
            <div className="flex h-64 items-center justify-center text-zinc-400">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            <div className="relative h-64">
              {isRefetching && <RefetchOverlay />}
              <div
                className={`h-full transition-opacity duration-150 ${
                  isRefetching ? "opacity-40" : "opacity-100"
                }`}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={chartData}
                    margin={{ top: 4, right: 4, bottom: 0, left: 4 }}
                  >
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      interval={range === 30 ? 4 : 0}
                      tick={{ fontSize: 10, fill: CHART_COLORS.zinc }}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      width={48}
                      tick={{ fontSize: 10, fill: CHART_COLORS.zinc }}
                      tickFormatter={(value: number) =>
                        value === 0
                          ? "0"
                          : `${Math.round(value / 1000).toLocaleString("id-ID")}k`
                      }
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(73, 191, 180, 0.08)" }}
                      content={<ChartTooltip valueLabel="Omzet bersih" />}
                    />
                    <Bar dataKey="revenue" radius={[3, 3, 0, 0]}>
                      {chartData.map((point) => (
                        <Cell
                          key={point.date}
                          fill={
                            point.revenue < 0
                              ? CHART_COLORS.coral
                              : CHART_COLORS.teal
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        {/* Pie: kategori terlaris */}
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
            <ChartPie className="h-3.5 w-3.5" />
            Kategori Terlaris
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">30 hari terakhir</p>

          {/* Sama seperti bar chart. */}
          {isInitialLoading ? (
            <div className="flex h-48 items-center justify-center text-zinc-400">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : pieData.length === 0 ? (
            <div className="relative flex h-48 flex-col items-center justify-center text-center text-zinc-400">
              {isRefetching && <RefetchOverlay />}
              <Inbox className="mb-2 h-5 w-5" />
              <p className="text-xs">Belum ada penjualan</p>
            </div>
          ) : (
            <div className="relative">
              {isRefetching && <RefetchOverlay />}
              <div
                className={`transition-opacity duration-150 ${
                  isRefetching ? "opacity-40" : "opacity-100"
                }`}
              >
                <div className="h-40">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={pieData}
                        dataKey="value"
                        nameKey="name"
                        innerRadius="55%"
                        outerRadius="85%"
                        paddingAngle={1}
                        stroke="none"
                        isAnimationActive={false}
                      >
                        {pieData.map((slice, index) => (
                          <Cell
                            key={`${slice.categoryId ?? "none"}-${index}`}
                            fill={PIE_FALLBACK[index % PIE_FALLBACK.length]}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        content={<ChartTooltip valueLabel="Nilai penjualan" />}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                {/* Legenda dibuat manual — legenda bawaan recharts tidak bisa
                    menampilkan angka dengan font-mono tabular-nums (§16.3). */}
                <ul className="mt-3 space-y-1.5">
                  {pieData.map((slice, index) => {
                    const persen =
                      pieTotal > 0
                        ? Math.round((slice.value / pieTotal) * 100)
                        : 0;

                    return (
                      <li
                        key={`${slice.categoryId ?? "none"}-legend-${index}`}
                        className="flex items-center gap-2 text-xs"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-sm"
                          style={{
                            backgroundColor:
                              PIE_FALLBACK[index % PIE_FALLBACK.length],
                          }}
                        />
                        <span className="flex-1 truncate text-zinc-600 dark:text-zinc-400">
                          {slice.name}
                        </span>
                        <span className="font-mono tabular-nums text-zinc-400">
                          {persen}%
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Action List. */}
      <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
        Perlu Perhatian
      </p>

      {/* Sama seperti grafik. */}
      {isInitialLoading ? (
        <div className="flex items-center justify-center rounded-xl border border-zinc-200 bg-white py-10 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : actions.length === 0 ? (
        <div className="relative flex flex-col items-center justify-center rounded-xl border border-zinc-200 bg-white py-10 text-center dark:border-zinc-800 dark:bg-zinc-950">
          {isRefetching && <RefetchOverlay />}
          <Inbox className="mb-2 h-5 w-5 text-zinc-300 dark:text-zinc-700" />
          <p className="text-sm text-zinc-500">Tidak ada yang perlu ditindak</p>
          <p className="mt-0.5 text-[11px] text-zinc-400">
            Stok aman, tidak ada piutang jatuh tempo, semua shift sudah ditutup.
          </p>
        </div>
      ) : (
        <div className="relative pb-2">
          {isRefetching && <RefetchOverlay />}
          <div
            className={`grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 transition-opacity duration-150 ${
              isRefetching ? "opacity-40" : "opacity-100"
            }`}
          >
            {actions.map((group) => (
              <ActionCard
                key={group.kind}
                group={group}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
