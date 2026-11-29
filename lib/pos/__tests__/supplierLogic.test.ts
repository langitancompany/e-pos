import { describe, expect, it } from "vitest";
import {
  billStatus,
  daysUntilExpiry,
  purchaseOrderTotal,
  summarizeBills,
} from "../supplierLogic";

const TODAY = "2026-06-15";

describe("billStatus", () => {
  it("lunas bila sisa 0", () => {
    expect(billStatus({ amount: 1000, paid_amount: 1000, due_date: "2026-01-01" }, TODAY)).toBe("LUNAS");
  });

  it("jatuh tempo bila lewat tanggal dan belum lunas", () => {
    expect(billStatus({ amount: 1000, paid_amount: 200, due_date: "2026-06-14" }, TODAY)).toBe("JATUH_TEMPO");
  });

  it("tanggal hari ini belum jatuh tempo", () => {
    expect(billStatus({ amount: 1000, paid_amount: 0, due_date: TODAY }, TODAY)).toBe("BELUM_LUNAS");
  });
});

describe("summarizeBills", () => {
  it("menjumlahkan sisa tagihan dan yang sudah jatuh tempo", () => {
    const s = summarizeBills(
      [
        { amount: 1000, paid_amount: 200, due_date: "2026-06-01" },
        { amount: 500, paid_amount: 0, due_date: "2026-07-01" },
        { amount: 300, paid_amount: 300, due_date: "2026-01-01" },
      ],
      TODAY,
    );
    expect(s).toEqual({ outstanding: 1300, overdue: 800, openCount: 2 });
  });
});

describe("purchaseOrderTotal", () => {
  it("baris tanpa harga beli tidak dihitung nol diam-diam", () => {
    const t = purchaseOrderTotal([
      { qty_ordered: 10, unit_cost: 2000 },
      { qty_ordered: 5, unit_cost: null },
    ]);
    expect(t).toEqual({ total: 20000, hasUnknownCost: true });
  });
});

describe("daysUntilExpiry", () => {
  it("negatif bila sudah lewat, nol bila hari ini", () => {
    expect(daysUntilExpiry("2026-06-14", TODAY)).toBe(-1);
    expect(daysUntilExpiry(TODAY, TODAY)).toBe(0);
    expect(daysUntilExpiry("2026-07-15", TODAY)).toBe(30);
  });
});
