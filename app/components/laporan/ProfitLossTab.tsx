"use client";

// app/components/laporan/ProfitLossTab.tsx
// Tab Laba Rugi. Hanya menampilkan hasil dari hooks/useProfitLoss.ts;
// perhitungannya ada di lib/pos/profitLossLogic.ts dan profitLossBreakdown.ts.

import { AlertTriangle, Inbox, Loader2 } from "lucide-react";
import { formatRupiah } from "@/lib/pos/cartLogic";
import type { UseProfitLossResult } from "@/hooks/useProfitLoss";

const thClass =
  "px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-400";
const thRightClass = `${thClass} text-right`;
const tdClass = "px-3 py-2 text-sm text-zinc-800 dark:text-zinc-200";
const tdRightClass = `${tdClass} text-right tabular-nums`;

const MAX_PRODUCT_ROWS = 20;

function AmountRow({
  label,
  amount,
  strong = false,
  deduction = false,
  hint,
}: {
  label: string;
  amount: number;
  strong?: boolean;
  deduction?: boolean;
  hint?: string;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 py-1.5 ${
        strong ? "mt-1 border-t border-zinc-200 pt-2 font-semibold dark:border-zinc-700" : ""
      }`}
    >
      <dt className="text-sm text-zinc-700 dark:text-zinc-300">
        {label}
        {hint && (
          <span className="block text-xs font-normal text-zinc-500">{hint}</span>
        )}
      </dt>
      <dd className="text-sm tabular-nums text-zinc-900 dark:text-zinc-100">
        {deduction && amount > 0 ? "− " : ""}
        {formatRupiah(amount)}
      </dd>
    </div>
  );
}

export function ProfitLossTab({ data, isLoading, error }: UseProfitLossResult) {
  if (isLoading) {
    return (
      <div
        role="status"
        aria-label="Memuat laporan laba rugi"
        className="flex items-center gap-2 p-6 text-sm text-zinc-600"
      >
        <Loader2 className="h-4 w-4 animate-spin" /> Memuat laporan laba rugi…
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-xl border border-lco-coral/40 bg-lco-coral/5 p-4 text-sm text-lco-coral"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{error}</span>
      </div>
    );
  }

  if (!data) return null;

  const { pnl, expenses, products, itemsWithoutCost, saleCount } = data;

  if (saleCount === 0 && expenses.total === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-600">
        <Inbox className="h-6 w-6" />
        Tidak ada penjualan atau pengeluaran pada rentang ini.
      </div>
    );
  }

  const visibleProducts = products.slice(0, MAX_PRODUCT_ROWS);

  return (
    <div className="space-y-5">
      {itemsWithoutCost > 0 && (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-lco-mustard/50 bg-lco-mustard/10 p-3 text-sm text-zinc-800 dark:text-zinc-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-lco-mustard" />
          <span>
            HPP belum tercatat untuk <strong>{itemsWithoutCost}</strong> baris item. Biasanya
            karena transaksi dibuat sebelum harga modal tercatat, atau produk belum punya harga
            modal. Laba kotor pada rentang ini bisa terlihat lebih besar dari sebenarnya.
          </span>
        </div>
      )}

      <section
        aria-labelledby="pnl-summary-title"
        className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h3 id="pnl-summary-title" className="text-base font-semibold tracking-tight">
          Ringkasan laba rugi
        </h3>
        <p className="mt-1 text-xs text-zinc-500">{saleCount} transaksi penjualan dalam rentang ini.</p>

        <dl className="mt-3">
          <AmountRow label="Penjualan tercatat" amount={pnl.grossSales} />
          <AmountRow label="Pengembalian dana (retur)" amount={pnl.refundTotal} deduction />
          <AmountRow label="Penjualan bersih" amount={pnl.netRevenue} strong />
          <AmountRow
            label="Harga pokok penjualan (HPP)"
            amount={pnl.cogs}
            deduction
            hint="Modal barang terjual, dikurangi barang retur yang kembali ke stok."
          />
          <AmountRow label="Laba kotor" amount={pnl.grossProfit} strong />
          <div className="py-1 text-xs text-zinc-500">
            Margin laba kotor: {pnl.grossMarginPct.toFixed(1)}%
          </div>
          <AmountRow
            label="Pengeluaran operasional"
            amount={pnl.totalExpenses}
            deduction
            hint="Total pengeluaran dari seluruh kategori pada rentang ini."
          />
          <AmountRow
            label="Kerugian piutang (hapus buku)"
            amount={pnl.writeOffTotal}
            deduction
            hint="Piutang TEMPO yang dihapus buku pada rentang ini."
          />
          <AmountRow label="Laba bersih" amount={pnl.netProfit} strong />
          <div className="py-1 text-xs text-zinc-500">
            Margin laba bersih: {pnl.netMarginPct.toFixed(1)}%
          </div>
        </dl>

        <p className="mt-3 text-xs text-zinc-500">
          Laba bersih = laba kotor − pengeluaran operasional. Kerugian piutang (hapus buku) belum
          tersedia di aplikasi ini.
        </p>
      </section>

      <section
        aria-labelledby="pnl-expenses-title"
        className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h3 id="pnl-expenses-title" className="text-base font-semibold tracking-tight">
          Pengeluaran per kategori
        </h3>
        {expenses.lines.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">Tidak ada pengeluaran pada rentang ini.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-zinc-200 dark:divide-zinc-800">
              <thead>
                <tr>
                  <th className={thClass}>Kategori</th>
                  <th className={thRightClass}>Jumlah</th>
                  <th className={thRightClass}>Persen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {expenses.lines.map((line) => (
                  <tr key={line.categoryId ?? "tanpa-kategori"}>
                    <td className={tdClass}>{line.name}</td>
                    <td className={tdRightClass}>{formatRupiah(line.amount)}</td>
                    <td className={tdRightClass}>{line.percentage.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        aria-labelledby="pnl-products-title"
        className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h3 id="pnl-products-title" className="text-base font-semibold tracking-tight">
          Laba per produk
        </h3>
        <p className="mt-1 text-xs text-zinc-500">
          Diurutkan dari laba kotor terbesar. Menampilkan {visibleProducts.length} dari{" "}
          {products.length} produk.
        </p>
        {visibleProducts.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">Tidak ada penjualan produk pada rentang ini.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-zinc-200 dark:divide-zinc-800">
              <thead>
                <tr>
                  <th className={thClass}>Produk</th>
                  <th className={thRightClass}>Qty</th>
                  <th className={thRightClass}>Penjualan</th>
                  <th className={thRightClass}>HPP</th>
                  <th className={thRightClass}>Laba kotor</th>
                  <th className={thRightClass}>Margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {visibleProducts.map((row) => (
                  <tr key={row.key}>
                    <td className={tdClass}>
                      {row.name}
                      {row.hasUnknownCost && (
                        <span className="ml-2 rounded bg-lco-mustard/20 px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:text-zinc-200">
                          HPP belum lengkap
                        </span>
                      )}
                    </td>
                    <td className={tdRightClass}>{row.qty}</td>
                    <td className={tdRightClass}>{formatRupiah(row.revenue)}</td>
                    <td className={tdRightClass}>{formatRupiah(row.cogs)}</td>
                    <td className={tdRightClass}>{formatRupiah(row.grossProfit)}</td>
                    <td className={tdRightClass}>{row.marginPct.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
