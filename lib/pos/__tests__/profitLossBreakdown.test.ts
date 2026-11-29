import { describe, expect, it } from "vitest";
import {
  buildExpenseBreakdown,
  buildProductProfit,
  type ProductSaleLine,
} from "../profitLossBreakdown";

describe("buildExpenseBreakdown", () => {
  it("mengelompokkan per kategori, urut dari terbesar, dengan persentase", () => {
    const r = buildExpenseBreakdown([
      { categoryId: "a", categoryName: "Listrik", amount: 30_000 },
      { categoryId: "b", categoryName: "Gaji", amount: 60_000 },
      { categoryId: "a", categoryName: "Listrik", amount: 10_000 },
    ]);
    expect(r.total).toBe(100_000);
    expect(r.lines.map((l) => l.name)).toEqual(["Gaji", "Listrik"]);
    expect(r.lines[0].amount).toBe(60_000);
    expect(r.lines[0].percentage).toBe(60);
    expect(r.lines[1].amount).toBe(40_000);
    expect(r.lines[1].percentage).toBe(40);
  });

  it("pengeluaran tanpa kategori dikelompokkan sendiri", () => {
    const r = buildExpenseBreakdown([
      { categoryId: null, categoryName: null, amount: 5_000 },
      { categoryId: null, categoryName: null, amount: 5_000 },
    ]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0].name).toBe("Tanpa kategori");
    expect(r.lines[0].amount).toBe(10_000);
  });

  it("daftar kosong: total 0 dan tanpa baris", () => {
    expect(buildExpenseBreakdown([])).toEqual({ total: 0, lines: [] });
  });
});

const sale = (over: Partial<ProductSaleLine>): ProductSaleLine => ({
  productId: "p1",
  productName: "Kopi",
  qty: 2,
  returnedQty: 0,
  subtotal: 20_000,
  costSnapshot: 4_000,
  ...over,
});

describe("buildProductProfit", () => {
  it("laba per produk tanpa retur", () => {
    const [row] = buildProductProfit([sale({})]);
    expect(row.qty).toBe(2);
    expect(row.revenue).toBe(20_000);
    expect(row.cogs).toBe(8_000);
    expect(row.grossProfit).toBe(12_000);
    expect(row.marginPct).toBe(60);
    expect(row.hasUnknownCost).toBe(false);
  });

  it("retur mengurangi qty, penjualan, dan HPP secara proporsional", () => {
    // Jual 2 @10.000 (subtotal 20.000), retur 1 → penjualan 10.000, HPP 4.000
    const [row] = buildProductProfit([sale({ returnedQty: 1 })]);
    expect(row.qty).toBe(1);
    expect(row.revenue).toBe(10_000);
    expect(row.cogs).toBe(4_000);
    expect(row.grossProfit).toBe(6_000);
  });

  it("baris dengan produk yang sama digabung", () => {
    const rows = buildProductProfit([
      sale({ qty: 1, subtotal: 10_000 }),
      sale({ qty: 3, subtotal: 30_000 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].qty).toBe(4);
    expect(rows[0].revenue).toBe(40_000);
    expect(rows[0].cogs).toBe(16_000);
  });

  it("harga modal belum tercatat: ditandai, tidak dihitung 0 diam-diam", () => {
    const [row] = buildProductProfit([sale({ costSnapshot: null })]);
    expect(row.cogs).toBe(0);
    expect(row.hasUnknownCost).toBe(true);
  });

  it("diurutkan dari laba kotor terbesar", () => {
    const rows = buildProductProfit([
      sale({ productId: "a", productName: "A", subtotal: 10_000, qty: 1, costSnapshot: 9_000 }),
      sale({ productId: "b", productName: "B", subtotal: 50_000, qty: 1, costSnapshot: 10_000 }),
    ]);
    expect(rows.map((r) => r.name)).toEqual(["B", "A"]);
  });

  it("penjualan nol tidak membagi nol untuk margin", () => {
    const [row] = buildProductProfit([sale({ qty: 0, subtotal: 0, returnedQty: 0 })]);
    expect(row.marginPct).toBe(0);
    expect(row.revenue).toBe(0);
  });
});
