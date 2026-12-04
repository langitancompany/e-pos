import { describe, expect, it } from "vitest";
import {
  applyPendingStock,
  formatOfflineReceiptNo,
  generateDeviceCode,
  itemsFromRpcArgs,
  offlineSaleBlockReason,
  pendingQtyByProduct,
  receiptPeriod,
  splitCashChange,
} from "../offline/offlineLogic";
import { isMissingRpcError, isNetworkError } from "../offline/network";
import type { Product } from "../types";

function product(over: Partial<Product> = {}): Product {
  return {
    id: "p1",
    sku: "SKU-1",
    barcode: null,
    name: "Kaos",
    type: "FASHION",
    is_service: false,
    category_id: null,
    unit: "pcs",
    sell_price: 50_000,
    cost_price: 30_000,
    stock: 10,
    min_stock: 1,
    photo_url: null,
    is_active: true,
    created_at: "",
    updated_at: "",
    deleted_at: null,
    ...over,
  };
}

describe("offlineSaleBlockReason", () => {
  it("Tunai, Transfer, dan kombinasinya boleh", () => {
    expect(offlineSaleBlockReason({ methods: ["CASH"] })).toBeNull();
    expect(offlineSaleBlockReason({ methods: ["TRANSFER"] })).toBeNull();
    expect(offlineSaleBlockReason({ methods: ["CASH", "TRANSFER"] })).toBeNull();
  });

  it("Digital, Piutang, dan poin ditolak dengan alasan yang jelas", () => {
    expect(offlineSaleBlockReason({ methods: ["DIGITAL"] })).toMatch(/Digital/);
    expect(offlineSaleBlockReason({ methods: ["CASH"], digitalOrderId: "ORD-1" })).toMatch(/Digital/);
    expect(offlineSaleBlockReason({ methods: ["CASH", "TEMPO"] })).toMatch(/Piutang/);
    expect(offlineSaleBlockReason({ methods: ["CASH"], pointsRedeemed: 5 })).toMatch(/Poin/);
  });
});

describe("nomor struk offline", () => {
  it("format LCO-OFF/YY/MM/KODE-0001", () => {
    expect(formatOfflineReceiptNo("K7QM", "2612", 3)).toBe("LCO-OFF/26/12/K7QM-0003");
    expect(formatOfflineReceiptNo("K7QM", "2601", 12345)).toBe("LCO-OFF/26/01/K7QM-12345");
  });

  it("periode memakai zona waktu toko, bukan UTC", () => {
    // 30 Nov 2026 18:00 UTC = 1 Des 2026 01:00 WIB
    const date = new Date("2026-11-30T18:00:00Z");
    expect(receiptPeriod(date, "Asia/Jakarta")).toBe("2612");
    expect(receiptPeriod(date, "UTC")).toBe("2611");
  });

  it("zona waktu outlet yang tidak dikenal tidak menggagalkan penjualan", () => {
    expect(receiptPeriod(new Date("2026-11-30T18:00:00Z"), "Bukan/Zona")).toBe("2612");
  });

  it("kode perangkat 4 karakter tanpa huruf/angka yang mirip", () => {
    const code = generateDeviceCode();
    expect(code).toMatch(/^[A-Z0-9]{4}$/);
    expect(code).not.toMatch(/[ILO01]/);
    expect(generateDeviceCode(() => 0)).toBe("AAAA");
    expect(generateDeviceCode(() => 0.9999)).toBe("9999");
  });
});

describe("splitCashChange", () => {
  it("hanya baris Tunai yang memberi kembalian", () => {
    expect(
      splitCashChange([
        { method: "CASH", amount: 30_000, receivedAmount: 50_000 },
        { method: "TRANSFER", amount: 20_000, receivedAmount: 99_999 },
      ]),
    ).toBe(20_000);
    expect(splitCashChange([{ method: "CASH", amount: 30_000 }])).toBe(0);
  });
});

describe("stok tertunda", () => {
  const sales = [
    { items: [{ product_id: "p1", qty: 2 }, { product_id: "jasa", qty: 1 }] },
    { items: [{ product_id: "p1", qty: 3 }] },
  ];

  it("menjumlahkan qty per produk dari semua penjualan offline", () => {
    const totals = pendingQtyByProduct(sales);
    expect(totals.get("p1")).toBe(5);
    expect(totals.get("jasa")).toBe(1);
  });

  it("mengurangi stok tampilan, tidak pernah di bawah 0, jasa tidak tersentuh", () => {
    const list = [
      product({ id: "p1", stock: 4 }),
      product({ id: "p2", stock: 7 }),
      product({ id: "jasa", type: "JASA", is_service: true, stock: 0 }),
    ];
    const result = applyPendingStock(list, pendingQtyByProduct(sales));
    expect(result[0].stock).toBe(0);
    expect(result[1]).toBe(list[1]);
    expect(result[2]).toBe(list[2]);
  });

  it("tanpa antrean, daftar dikembalikan apa adanya", () => {
    const list = [product()];
    expect(applyPendingStock(list, new Map())).toBe(list);
  });

  it("itemsFromRpcArgs membaca p_items dan melewati baris rusak", () => {
    expect(
      itemsFromRpcArgs({
        p_items: [
          { product_id: "p1", qty: 2, unit_price: 1 },
          { product_id: 5, qty: 1 },
          null,
        ],
      }),
    ).toEqual([{ product_id: "p1", qty: 2 }]);
    expect(itemsFromRpcArgs({})).toEqual([]);
  });
});

describe("isNetworkError", () => {
  it("mengenali kegagalan fetch di berbagai browser", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new TypeError("NetworkError when attempting to fetch resource."))).toBe(true);
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(isNetworkError({ message: "TypeError: Failed to fetch", details: "", hint: "", code: "" })).toBe(true);
    expect(isNetworkError("TypeError: Failed to fetch")).toBe(true);
  });

  it("batas waktu dan AbortError dianggap putus koneksi", () => {
    const abort = new Error("The operation was aborted.");
    abort.name = "AbortError";
    expect(isNetworkError(abort)).toBe(true);
    expect(isNetworkError({ name: "AuthRetryableFetchError", message: "x", status: 0 })).toBe(true);
    expect(isNetworkError({ message: "Bad gateway" }, 502)).toBe(true);
  });

  it("penolakan server BUKAN gagal jaringan", () => {
    expect(isNetworkError({ message: "Stok tidak cukup", code: "P0001" })).toBe(false);
    expect(isNetworkError(Object.assign(new Error("statement timeout"), { code: "57014" }))).toBe(false);
    expect(isNetworkError(new Error("Harga sudah berubah"))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });

  it("isMissingRpcError mengenali RPC yang belum dibuat", () => {
    expect(isMissingRpcError({ code: "PGRST202", message: "Could not find the function e_pos.save_sale" }, "save_sale")).toBe(true);
    expect(isMissingRpcError({ code: "42883", message: "function e_pos.save_sale(uuid) does not exist" }, "save_sale")).toBe(true);
    expect(isMissingRpcError({ code: "P0001", message: "save_sale ditolak" }, "save_sale")).toBe(false);
  });
});
