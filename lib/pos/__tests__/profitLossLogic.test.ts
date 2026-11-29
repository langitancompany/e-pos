import { describe, expect, it } from "vitest";
import { buildProfitLoss, calcNetCogs, marginPct } from "../profitLossLogic";

const line = (
  qty: number,
  costSnapshot: number | null,
  returnedGoodQty = 0,
  returnedDamagedQty = 0,
) => ({ qty, returnedGoodQty, returnedDamagedQty, costSnapshot });

describe("calcNetCogs", () => {
  it("tanpa retur: HPP = qty × harga modal", () => {
    const r = calcNetCogs([line(3, 4_000)]);
    expect(r.soldCogs).toBe(12_000);
    expect(r.returnedGoodCogs).toBe(0);
    expect(r.cogs).toBe(12_000);
  });

  it("retur kondisi baik mengurangi HPP (kembali ke stok)", () => {
    // Jual 2 @4.000, retur 1 yang kembali ke stok → HPP bersih 1 × 4.000
    const r = calcNetCogs([line(2, 4_000, 1)]);
    expect(r.cogs).toBe(4_000);
  });

  it("retur rusak TIDAK mengurangi HPP (tetap beban)", () => {
    // Jual 2 @4.000, retur 1 rusak (tidak masuk stok) → HPP tetap 8.000
    const r = calcNetCogs([line(2, 4_000, 0, 1)]);
    expect(r.cogs).toBe(8_000);
  });

  it("campuran baik dan rusak: hanya bagian baik yang dikurangi", () => {
    // Jual 5 @4.000, retur 2 baik + 1 rusak → HPP = 5×4.000 − 2×4.000 = 12.000
    const r = calcNetCogs([line(5, 4_000, 2, 1)]);
    expect(r.cogs).toBe(12_000);
  });

  it("qty retur baik dibatasi qty penjualan", () => {
    const r = calcNetCogs([line(2, 4_000, 9)]);
    expect(r.cogs).toBe(0);
  });

  it("item tanpa harga modal tidak dihitung 0 diam-diam, tapi dilaporkan", () => {
    const r = calcNetCogs([line(2, 4_000), line(3, null)]);
    expect(r.cogs).toBe(8_000);
    expect(r.itemsWithoutCost).toBe(1);
  });

  it("daftar kosong menghasilkan 0", () => {
    expect(calcNetCogs([])).toEqual({
      soldCogs: 0,
      returnedGoodCogs: 0,
      cogs: 0,
      itemsWithoutCost: 0,
    });
  });
});

describe("retur rusak", () => {
  it("retur rusak tidak mengurangi HPP, karena barangnya tidak kembali ke stok", () => {
    const result = calcNetCogs([line(10, 4000, 0, 3)]);
    expect(result.cogs).toBe(40000);
  });

  it("hanya qty baik yang mengurangi HPP", () => {
    const result = calcNetCogs([line(10, 4000, 4, 2)]);
    expect(result.cogs).toBe(24000);
  });
});

describe("buildProfitLoss", () => {
  it("menghitung rantai Penjualan → Laba Kotor → Laba Bersih", () => {
    const p = buildProfitLoss({
      grossSales: 100_000,
      refundTotal: 10_000,
      cogs: 40_000,
      totalExpenses: 15_000,
      writeOffTotal: 5_000,
      orderCount: 9,
    });
    expect(p.netRevenue).toBe(90_000);
    expect(p.grossProfit).toBe(50_000);
    expect(p.netProfit).toBe(30_000);
    expect(p.grossMarginPct).toBe(55.6);
    expect(p.netMarginPct).toBe(33.3);
    expect(p.averageBasket).toBe(10_000);
  });

  it("penjualan bersih nol atau negatif: margin 0, tidak dibagi nol", () => {
    const p = buildProfitLoss({
      grossSales: 0,
      refundTotal: 0,
      cogs: 0,
      totalExpenses: 1_000,
      writeOffTotal: 0,
      orderCount: 0,
    });
    expect(p.grossMarginPct).toBe(0);
    expect(p.netMarginPct).toBe(0);
    expect(p.averageBasket).toBe(0);
    expect(p.netProfit).toBe(-1_000);
  });

  it("kerugian bersih bisa negatif", () => {
    const p = buildProfitLoss({
      grossSales: 50_000,
      refundTotal: 0,
      cogs: 30_000,
      totalExpenses: 40_000,
      writeOffTotal: 0,
      orderCount: 2,
    });
    expect(p.netProfit).toBe(-20_000);
  });
});

describe("marginPct", () => {
  it("dibulatkan satu desimal", () => {
    expect(marginPct(1, 3)).toBe(33.3);
    expect(marginPct(2, 3)).toBe(66.7);
  });
});
