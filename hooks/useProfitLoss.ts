// hooks/useProfitLoss.ts
// Data mentah tab Laba Rugi, dihitung lewat profitLossLogic.ts dan profitLossBreakdown.ts.
// e-pos tidak menyimpan item untuk transaksi retur, dan returned_qty tidak punya tanggal.
// Karena itu retur dikurangkan dari HPP periode penjualan asal, bukan periode retur.
// Kula memakai tanggal retur, jadi hasilnya berbeda hanya untuk retur lintas periode.
// Kerugian piutang (hapus buku) belum ada di e-pos, jadi selalu 0.

"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { DateRange } from "@/hooks/useReports";
import { chunkArray, fetchAllPages, ID_CHUNK_SIZE } from "@/lib/pos/paginate";
import { useBranchScope } from "@/hooks/useActiveBranch";
import { branchFilter } from "@/lib/pos/branches";
import { dateKey } from "@/lib/pos/dateRange";
import {
  buildProfitLoss,
  calcNetCogs,
  type ProfitLossCostLine,
  type ProfitLossResult,
} from "@/lib/pos/profitLossLogic";
import {
  buildExpenseBreakdown,
  buildProductProfit,
  type ExpenseBreakdown,
  type ProductProfitRow,
  type ProductSaleLine,
} from "@/lib/pos/profitLossBreakdown";

const supabase = createClient();

export interface ProfitLossReport {
  pnl: ProfitLossResult;
  expenses: ExpenseBreakdown;
  products: ProductProfitRow[];
  /** Jumlah baris item penjualan yang harga modalnya belum tercatat. */
  itemsWithoutCost: number;
  /** Jumlah transaksi penjualan (bukan retur) dalam rentang. */
  saleCount: number;
}

export interface UseProfitLossResult {
  data: ProfitLossReport | null;
  isLoading: boolean;
  error: string | null;
}

interface SaleRow {
  id: string;
  total: number;
}

interface ReturnRow {
  id: string;
  total: number;
}

interface ItemRow {
  id: string;
  transaction_id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  returned_qty: number;
  returned_damaged_qty: number;
  subtotal: number;
  cost_snapshot: number | null;
}

interface WriteOffRawRow {
  id: string;
  transaction_id: string;
  amount: number;
}

interface ExpenseRawRow {
  id: string;
  amount: number;
  category_id: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
}

export function useProfitLoss(
  dateRange: DateRange,
  options: { enabled?: boolean } = {},
): UseProfitLossResult {
  const enabled = options.enabled ?? true;
  const startMs = dateRange.start.getTime();
  const endMs = dateRange.end.getTime();
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();
  const startDay = dateKey(dateRange.start);
  const endDay = dateKey(dateRange.end);

  const [data, setData] = useState<ProfitLossReport | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { branchId, ready } = useBranchScope();

  useEffect(() => {
    if (!enabled || !ready) return;
    let isCancelled = false;

    async function load() {
      setIsLoading(true);
      setError(null);
      try {
        const sales = await fetchAllPages<SaleRow>((from, to) =>
          supabase
            .from("transactions")
            .select("id, total")
            .match(branchFilter(branchId))
            .eq("status", "PAID")
            .is("related_transaction_id", null)
            .is("deleted_at", null)
            .gte("created_at", startIso)
            .lte("created_at", endIso)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        );

        const returns = await fetchAllPages<ReturnRow>((from, to) =>
          supabase
            .from("transactions")
            .select("id, total")
            .match(branchFilter(branchId))
            .eq("status", "RETURN")
            .is("deleted_at", null)
            .gte("created_at", startIso)
            .lte("created_at", endIso)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        );

        // Item diambil per potongan id transaksi agar daftar id tidak terlalu panjang.
        const saleIds = sales.map((s) => s.id);
        const items: ItemRow[] = [];
        for (const ids of chunkArray(saleIds, ID_CHUNK_SIZE)) {
          const chunkItems = await fetchAllPages<ItemRow>((from, to) =>
            supabase
              .from("transaction_items")
              .select(
                "id, transaction_id, product_id, product_name, qty, returned_qty, returned_damaged_qty, subtotal, cost_snapshot",
              )
              .in("transaction_id", ids)
              .order("id", { ascending: true })
              .range(from, to),
          );
          items.push(...chunkItems);
        }

        // spent_at bertipe date, jadi rentang dibandingkan sebagai teks YYYY-MM-DD.
        const expenseRows = await fetchAllPages<ExpenseRawRow>((from, to) =>
          supabase
            .from("expenses")
            .select("id, amount, category_id")
            .match(branchFilter(branchId))
            .gte("spent_at", startDay)
            .lte("spent_at", endDay)
            .order("id", { ascending: true })
            .range(from, to),
        );

        // Nama kategori hanya pelengkap; kegagalannya tidak menggagalkan laporan.
        const categoryIds = Array.from(
          new Set(
            expenseRows
              .map((r) => r.category_id)
              .filter((id): id is string => id !== null),
          ),
        );
        const categoryNames = new Map<string, string>();
        try {
          for (const ids of chunkArray(categoryIds, ID_CHUNK_SIZE)) {
            const { data: rows, error: rowError } = await supabase
              .from("expense_categories")
              .select("id, name")
              .in("id", ids);
            if (rowError) throw new Error(rowError.message);
            for (const row of (rows ?? []) as CategoryRow[]) {
              categoryNames.set(row.id, row.name);
            }
          }
        } catch (lookupError) {
          console.error("Gagal memuat nama kategori pengeluaran:", lookupError);
        }

        // Hapus buku piutang dihitung di tanggal hapus buku (bukan tanggal jual),
        // lalu disaring ke cabang aktif lewat transaksi asalnya.
        const writtenOff = await fetchAllPages<WriteOffRawRow>((from, to) =>
          supabase
            .from("payments")
            .select("id, transaction_id, amount")
            .eq("method", "TEMPO")
            .not("written_off_at", "is", null)
            .gte("written_off_at", dateRange.start.toISOString())
            .lte("written_off_at", dateRange.end.toISOString())
            .order("id", { ascending: true })
            .range(from, to),
        );
        const writeOffTxIds = Array.from(new Set(writtenOff.map((p) => p.transaction_id)));
        const branchTxIds = new Set<string>();
        for (const ids of chunkArray(writeOffTxIds, ID_CHUNK_SIZE)) {
          const { data: txRows, error: txError } = await supabase
            .from("transactions")
            .select("id")
            .in("id", ids)
            .match(branchFilter(branchId));
          if (txError) throw new Error(txError.message);
          for (const row of (txRows ?? []) as { id: string }[]) {
            branchTxIds.add(row.id);
          }
        }
        const writeOffTotal = writtenOff
          .filter((p) => branchTxIds.has(p.transaction_id))
          .reduce((sum, p) => sum + Number(p.amount), 0);

        if (isCancelled) return;

        const grossSales = sales.reduce((sum, s) => sum + s.total, 0);
        // `0 - x` bukan `-x`: kalau x = 0, `-x` menghasilkan -0 dan tampil "-Rp 0".
        const refundTotal = 0 - returns.reduce((sum, r) => sum + r.total, 0);

        const costLines: ProfitLossCostLine[] = items.map((item) => ({
          qty: item.qty,
          returnedGoodQty: item.returned_qty - item.returned_damaged_qty,
          returnedDamagedQty: item.returned_damaged_qty,
          costSnapshot: item.cost_snapshot,
        }));
        const cogs = calcNetCogs(costLines);

        const expenses = buildExpenseBreakdown(
          expenseRows.map((row) => ({
            categoryId: row.category_id,
            categoryName: row.category_id
              ? (categoryNames.get(row.category_id) ?? null)
              : null,
            amount: row.amount,
          })),
        );

        const pnl = buildProfitLoss({
          grossSales,
          refundTotal,
          cogs: cogs.cogs,
          totalExpenses: expenses.total,
          writeOffTotal,
          orderCount: sales.length,
        });

        const productLines: ProductSaleLine[] = items.map((item) => ({
          productId: item.product_id,
          productName: item.product_name,
          qty: item.qty,
          returnedQty: item.returned_qty,
          subtotal: item.subtotal,
          costSnapshot: item.cost_snapshot,
        }));

        setData({
          pnl,
          expenses,
          products: buildProductProfit(productLines),
          itemsWithoutCost: cogs.itemsWithoutCost,
          saleCount: sales.length,
        });
      } catch (err) {
        if (isCancelled) return;
        setData(null);
        setError(err instanceof Error ? err.message : "Gagal memuat laporan laba rugi.");
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    }

    void load();
    return () => {
      isCancelled = true;
    };
  }, [enabled, startIso, endIso, startDay, endDay, branchId, ready]);

  return { data, isLoading, error };
}
