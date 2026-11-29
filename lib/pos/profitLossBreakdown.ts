// lib/pos/profitLossBreakdown.ts
// Rincian Laba Rugi: pengeluaran per kategori dan laba per produk.
// Aturan HPP sama dengan profitLossLogic.ts.

export interface ExpenseRow {
  categoryId: string | null;
  categoryName: string | null;
  amount: number;
}

export interface ExpenseCategoryLine {
  categoryId: string | null;
  name: string;
  amount: number;
  /** Persen terhadap total, satu desimal. */
  percentage: number;
}

export interface ExpenseBreakdown {
  total: number;
  lines: ExpenseCategoryLine[];
}

const NO_CATEGORY_KEY = "__tanpa_kategori__";

export function buildExpenseBreakdown(rows: ExpenseRow[]): ExpenseBreakdown {
  const byKey = new Map<string, ExpenseCategoryLine>();
  let total = 0;

  for (const row of rows) {
    const amount = Math.max(0, row.amount);
    total += amount;
    const key = row.categoryId ?? NO_CATEGORY_KEY;
    const existing = byKey.get(key);
    if (existing) {
      existing.amount += amount;
    } else {
      byKey.set(key, {
        categoryId: row.categoryId,
        name: row.categoryName ?? "Tanpa kategori",
        amount,
        percentage: 0,
      });
    }
  }

  const lines = Array.from(byKey.values())
    .map((line) => ({
      ...line,
      percentage: total > 0 ? Math.round((line.amount / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  return { total, lines };
}

export interface ProductSaleLine {
  productId: string | null;
  productName: string;
  /** Qty terjual pada transaksi asli. */
  qty: number;
  /** Qty yang diretur (kembali ke stok). */
  returnedQty: number;
  /** Subtotal baris setelah diskon, untuk qty penuh. */
  subtotal: number;
  /** Harga modal satuan saat dijual. NULL = belum tercatat. */
  costSnapshot: number | null;
}

export interface ProductProfitRow {
  key: string;
  productId: string | null;
  name: string;
  qty: number;
  /** Penjualan bersih (setelah retur). */
  revenue: number;
  /** HPP bersih. Tidak termasuk baris yang harga modalnya belum tercatat. */
  cogs: number;
  grossProfit: number;
  marginPct: number;
  /** True bila ada baris produk ini yang harga modalnya belum tercatat. */
  hasUnknownCost: boolean;
}

export function buildProductProfit(lines: ProductSaleLine[]): ProductProfitRow[] {
  const byKey = new Map<string, ProductProfitRow>();

  for (const line of lines) {
    const qty = Math.max(0, line.qty);
    const netQty = Math.max(0, qty - Math.max(0, line.returnedQty));
    const key = line.productId ?? `nama:${line.productName}`;

    const netRevenue =
      qty > 0 ? Math.round((Math.max(0, line.subtotal) * netQty) / qty) : 0;

    let row = byKey.get(key);
    if (!row) {
      row = {
        key,
        productId: line.productId,
        name: line.productName,
        qty: 0,
        revenue: 0,
        cogs: 0,
        grossProfit: 0,
        marginPct: 0,
        hasUnknownCost: false,
      };
      byKey.set(key, row);
    }

    row.qty += netQty;
    row.revenue += netRevenue;
    if (line.costSnapshot === null || line.costSnapshot === undefined) {
      row.hasUnknownCost = true;
    } else {
      row.cogs += netQty * Math.max(0, line.costSnapshot);
    }
  }

  return Array.from(byKey.values())
    .map((row) => {
      const grossProfit = row.revenue - row.cogs;
      return {
        ...row,
        grossProfit,
        marginPct:
          row.revenue > 0 ? Math.round((grossProfit / row.revenue) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.grossProfit - a.grossProfit);
}
