import { describe, expect, it } from "vitest";
import { interpretEscPos, previewCanvasWidth, PAPER_DOTS } from "../escposPreview";
import { buildNativeQrBytes, buildReceiptBytes } from "../printerConnection";
import type { ReceiptData } from "../printLogic";

const ESC = 0x1b;
const GS = 0x1d;
const enc = (s: string) => Array.from(new TextEncoder().encode(s));

describe("interpretEscPos", () => {
  it("teks per baris dengan gaya saat huruf pertama ditulis", () => {
    const ops = interpretEscPos(
      Uint8Array.from([ESC, 0x40, ESC, 0x61, 1, ESC, 0x45, 1, ...enc("Total"), 0x0a, ESC, 0x45, 0, ...enc("Biasa"), 0x0a]),
    );
    expect(ops).toEqual([
      { type: "text", text: "Total", align: 1, bold: true, dw: 1, dh: 1 },
      { type: "text", text: "Biasa", align: 1, bold: false, dw: 1, dh: 1 },
    ]);
  });

  it("ESC ! 0x30 = huruf 2x lebar dan tinggi; ESC @ mengembalikan bawaan", () => {
    const ops = interpretEscPos(Uint8Array.from([ESC, 0x21, 0x30, ...enc("A"), 0x0a, ESC, 0x40, ...enc("B"), 0x0a]));
    expect(ops[0]).toMatchObject({ text: "A", dw: 2, dh: 2 });
    expect(ops[1]).toMatchObject({ text: "B", dw: 1, dh: 1, align: 0 });
  });

  it("raster GS v 0, geser kertas, dan potong", () => {
    const ops = interpretEscPos(
      Uint8Array.from([GS, 0x76, 0x30, 3, 2, 0, 1, 0, 0xff, 0x00, ESC, 0x4a, 40, GS, 0x56, 0x42, 0x00]),
    );
    expect(ops[0]).toMatchObject({ type: "raster", widthBytes: 2, rows: 1, sx: 2, sy: 2 });
    expect(ops[1]).toEqual({ type: "feed", dots: 40 });
    expect(ops[2]).toEqual({ type: "cut" });
  });

  it("barcode CODE128 memakai tinggi dan lebar modul terakhir, awalan {B dibuang", () => {
    const data = enc("{BA1");
    const ops = interpretEscPos(
      Uint8Array.from([GS, 0x68, 64, GS, 0x77, 2, GS, 0x48, 2, GS, 0x6b, 73, data.length, ...data]),
    );
    expect(ops).toEqual([{ type: "barcode", value: "A1", height: 64, module: 2, hri: true, align: 0 }]);
  });

  it("QR bawaan printer dibaca dari perintah simpan + cetak", () => {
    const ops = interpretEscPos(Uint8Array.from(buildNativeQrBytes("https://a.co", 5)!));
    expect(ops).toEqual([{ type: "qr", value: "https://a.co", module: 5, align: 0 }]);
  });

  it("data terpotong atau perintah asing tidak melempar error", () => {
    expect(() => interpretEscPos(Uint8Array.from([GS, 0x76, 0x30, 0, 48, 0, 24]))).not.toThrow();
    expect(() => interpretEscPos(Uint8Array.from([ESC, 0x74, 0, 0x07, ...enc("x")]))).not.toThrow();
  });

  it("lebar canvas = area cetak + pinggir kertas", () => {
    expect(previewCanvasWidth("80mm")).toBeGreaterThan(PAPER_DOTS["80mm"]);
    expect(previewCanvasWidth("58mm")).toBeGreaterThan(PAPER_DOTS["58mm"]);
  });
});

describe("struk dari pengaturan outlet", () => {
  const sale: ReceiptData = {
    storeName: "Toko",
    receiptNo: "LCO-STR/26/11/000001",
    items: [{ name: "Kaos", qty: 1, price: 50_000 }],
    subtotal: 50_000,
    total: 50_000,
    method: "CASH",
    paidAmount: 50_000,
    changeAmount: 0,
  };
  const texts = (data: ReceiptData) =>
    interpretEscPos(buildReceiptBytes(data)).flatMap((op) => (op.type === "text" ? [op.text] : []));

  it("header struk outlet ikut tercetak, per baris", () => {
    const lines = texts({ ...sale, headerText: "Selamat datang\nBuka 08.00" });
    expect(lines).toContain("Selamat datang");
    expect(lines).toContain("Buka 08.00");
  });

  it("kertas 58mm: 32 kolom; 80mm (bawaan): 48 kolom", () => {
    const narrow = texts({ ...sale, paperWidth: "58mm" });
    expect(Math.max(...narrow.map((l) => l.length))).toBe(32);
    const wide = texts(sale);
    expect(Math.max(...wide.map((l) => l.length))).toBe(48);
  });

  it("lebar kolom kembali ke bawaan setelah struk 58mm dibuat", () => {
    texts({ ...sale, paperWidth: "58mm" });
    expect(Math.max(...texts(sale).map((l) => l.length))).toBe(48);
  });

  it("barcode nomor struk dipersempit di 58mm supaya muat", () => {
    const findBarcode = (data: ReceiptData) =>
      interpretEscPos(buildReceiptBytes(data)).find((op) => op.type === "barcode");
    expect(findBarcode(sale)).toMatchObject({ module: 2 });
    expect(findBarcode({ ...sale, paperWidth: "58mm" })).toMatchObject({ module: 1 });
  });

  it("footer bisa beberapa baris", () => {
    const lines = texts({ ...sale, footerText: "Terima kasih!\nSampai jumpa" });
    expect(lines).toContain("Terima kasih!");
    expect(lines).toContain("Sampai jumpa");
  });
});