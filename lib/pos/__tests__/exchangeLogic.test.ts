import { describe, expect, it } from "vitest";
import { exchangeCheck, exchangeNewTotal } from "../exchangeLogic";

const base = {
  returnLines: [{ qty: 1, damagedQty: 0 }],
  reason: "Ukuran tidak cocok",
  newLines: [{ price: 15000, qty: 2 }],
  method: "CASH" as const,
  receivedAmount: 30000,
};

describe("exchangeNewTotal", () => {
  it("menjumlahkan harga x qty", () => {
    expect(exchangeNewTotal([{ price: 15000, qty: 2 }, { price: 5000, qty: 1 }])).toBe(35000);
  });
});

describe("exchangeCheck", () => {
  it("lolos untuk input valid", () => {
    expect(exchangeCheck(base)).toBeNull();
  });

  it("menolak kalau tidak ada barang diretur", () => {
    expect(exchangeCheck({ ...base, returnLines: [{ qty: 0, damagedQty: 0 }] })).toMatch(/minimal 1 barang/);
  });

  it("menolak rusak lebih dari jumlah retur", () => {
    expect(exchangeCheck({ ...base, returnLines: [{ qty: 1, damagedQty: 2 }] })).toMatch(/rusak/);
  });

  it("menolak alasan kosong", () => {
    expect(exchangeCheck({ ...base, reason: "  " })).toMatch(/Alasan/);
  });

  it("menolak tunai kurang dari total", () => {
    expect(exchangeCheck({ ...base, receivedAmount: 29999 })).toMatch(/kurang/);
  });

  it("transfer tidak butuh nominal tunai", () => {
    expect(exchangeCheck({ ...base, method: "TRANSFER", receivedAmount: null })).toBeNull();
  });
});
