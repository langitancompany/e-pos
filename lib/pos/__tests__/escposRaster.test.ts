import { describe, expect, it } from "vitest";
import { compactRaster, compactRasterCached } from "../escposRaster";

const GS = 0x1d;
const ESC = 0x1b;

function band(mode: number, xBytes: number, rows: number, fill: number): number[] {
  return [GS, 0x76, 0x30, mode, xBytes, 0, rows, 0, ...new Array(xBytes * rows).fill(fill)];
}

describe("compactRaster", () => {
  it("pita putih diganti ESC J, pita berisi tetap utuh", () => {
    const raster = new Uint8Array([...band(0, 4, 24, 0), ...band(0, 4, 24, 0xff), ...band(0, 4, 24, 0)]);
    const out = compactRaster(raster);
    expect(Array.from(out.slice(0, 3))).toEqual([ESC, 0x4a, 24]);
    expect(Array.from(out.slice(3, 3 + 8 + 96))).toEqual(band(0, 4, 24, 0xff));
    expect(Array.from(out.slice(-3))).toEqual([ESC, 0x4a, 24]);
    expect(out.length).toBe(3 + 8 + 96 + 3);
  });

  it("pita putih berurutan digabung; lebih dari 255 titik dipecah", () => {
    const raster = new Uint8Array([
      ...Array.from({ length: 11 }, () => band(0, 1, 24, 0)).flat(),
      ...band(0, 1, 24, 1),
    ]);
    const out = Array.from(compactRaster(raster));
    // 11 x 24 = 264 titik -> 255 + 9
    expect(out.slice(0, 6)).toEqual([ESC, 0x4a, 255, ESC, 0x4a, 9]);
  });

  it("mode 3 (2x tinggi): jarak putih ikut dikali dua", () => {
    const raster = new Uint8Array([...band(3, 2, 24, 0), ...band(3, 2, 24, 7)]);
    expect(Array.from(compactRaster(raster).slice(0, 3))).toEqual([ESC, 0x4a, 48]);
  });

  it("tanpa pita putih: data asli dikembalikan", () => {
    const raster = new Uint8Array(band(0, 2, 24, 5));
    expect(compactRaster(raster)).toBe(raster);
  });

  it("data rusak atau bukan GS v 0: dikembalikan apa adanya", () => {
    const bad = new Uint8Array([GS, 0x76, 0x30, 0, 4, 0, 24, 0, 1, 2]);
    expect(compactRaster(bad)).toBe(bad);
    const other = new Uint8Array([ESC, 0x40]);
    expect(compactRaster(other)).toBe(other);
    const empty = new Uint8Array(0);
    expect(compactRaster(empty)).toBe(empty);
  });

  it("hasil disimpan per objek raster", () => {
    const raster = new Uint8Array([...band(0, 1, 24, 0), ...band(0, 1, 24, 1)]);
    expect(compactRasterCached(raster)).toBe(compactRasterCached(raster));
  });
});