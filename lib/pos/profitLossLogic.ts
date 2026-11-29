// lib/pos/profitLossLogic.ts
// Logika murni Laba Rugi, dengan aturan HPP yang disamakan dengan Kula POS.
//
// HPP bersih = Σ(qty × harga modal) − Σ(qty retur kondisi baik × harga modal).
// Retur rusak tidak masuk stok, jadi HPP-nya tetap menjadi beban.
// e-pos belum punya opsi rusak, sehingga returnedDamagedQty selalu 0.
// Item tanpa harga modal dilaporkan lewat itemsWithoutCost, tidak dihitung 0 diam-diam.

export interface ProfitLossCostLine {
  /** Qty terjual pada transaksi asli (sebelum retur). */
  qty: number;
  /** Qty yang diretur dan kembali ke stok (kondisi baik). */
  returnedGoodQty: number;
  /** Qty yang diretur dalam kondisi rusak (tidak masuk stok). Selalu 0 sampai ada opsi rusak. */
  returnedDamagedQty: number;
  /** Harga modal satuan saat dijual. NULL = belum tercatat. */
  costSnapshot: number | null;
}

export interface ProfitLossCogsResult {
  /** HPP penjualan sebelum retur. */
  soldCogs: number;
  /** HPP unit retur kondisi baik yang kembali ke stok. */
  returnedGoodCogs: number;
  cogs: number;
  /** Jumlah baris item yang harga modalnya belum tercatat. */
  itemsWithoutCost: number;
}

/**
 * Hitung HPP bersih untuk satu periode dari baris item transaksi.
 * Qty dan harga tidak boleh negatif; baris yang tidak valid dilewati dan dihitung
 * sebagai "tanpa harga modal" bila costSnapshot kosong.
 */
export function calcNetCogs(lines: ProfitLossCostLine[]): ProfitLossCogsResult {
  let soldCogs = 0;
  let returnedGoodCogs = 0;
  let itemsWithoutCost = 0;

  for (const line of lines) {
    if (line.costSnapshot === null || line.costSnapshot === undefined) {
      itemsWithoutCost += 1;
      continue;
    }
    const cost = Math.max(0, line.costSnapshot);
    const qty = Math.max(0, line.qty);
    const goodQty = Math.min(Math.max(0, line.returnedGoodQty), qty);

    soldCogs += qty * cost;
    returnedGoodCogs += goodQty * cost;
  }

  return {
    soldCogs,
    returnedGoodCogs,
    cogs: soldCogs - returnedGoodCogs,
    itemsWithoutCost,
  };
}

export interface ProfitLossInput {
  /** Penjualan tercatat (setelah diskon, sebelum refund). */
  grossSales: number;
  /** Total refund retur pada periode. */
  refundTotal: number;
  cogs: number;
  totalExpenses: number;
  /** Kerugian piutang hapus buku periode (0 bila belum ada fitur ini). */
  writeOffTotal: number;
  /** Jumlah transaksi penjualan (bukan baris retur). */
  orderCount: number;
}

export interface ProfitLossResult {
  grossSales: number;
  refundTotal: number;
  netRevenue: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  totalExpenses: number;
  writeOffTotal: number;
  netProfit: number;
  netMarginPct: number;
  averageBasket: number;
}

/** Margin dalam persen, dibulatkan satu desimal. 0 bila penjualan bersih tidak positif. */
export function marginPct(profit: number, revenue: number): number {
  if (revenue <= 0) return 0;
  return Math.round((profit / revenue) * 1000) / 10;
}

/** Rumus Laba Rugi. Urutan dan definisi mengikuti laporan Kula POS. */
export function buildProfitLoss(input: ProfitLossInput): ProfitLossResult {
  const netRevenue = input.grossSales - input.refundTotal;
  const grossProfit = netRevenue - input.cogs;
  const netProfit = grossProfit - input.totalExpenses - input.writeOffTotal;

  return {
    grossSales: input.grossSales,
    refundTotal: input.refundTotal,
    netRevenue,
    cogs: input.cogs,
    grossProfit,
    grossMarginPct: marginPct(grossProfit, netRevenue),
    totalExpenses: input.totalExpenses,
    writeOffTotal: input.writeOffTotal,
    netProfit,
    netMarginPct: marginPct(netProfit, netRevenue),
    averageBasket: input.orderCount > 0 ? Math.trunc(netRevenue / input.orderCount) : 0,
  };
}
