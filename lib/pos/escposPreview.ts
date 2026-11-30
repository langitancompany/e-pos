// Pratinjau struk thermal dari byte ESC/POS.
//
// Pratinjau tidak menggambar ulang struk dengan HTML sendiri. Ia membaca byte yang SAMA PERSIS dengan
// yang dikirim ke printer Bluetooth/USB (buildReceiptBytes), lalu meniru cara printer mencetaknya:
// huruf Font A 12 x 24 titik, rata kiri/tengah, tebal, huruf besar, bitmap logo (GS v 0), barcode
// CODE128 (GS k), QR bawaan printer (GS ( k), geser kertas (ESC J), dan potong kertas (GS V).
// Jadi apa pun yang berubah di builder struk otomatis terlihat di pratinjau.
//
// interpretEscPos() murni (bisa dites tanpa browser). renderEscPosPreview() menggambar ke canvas.

import QRCode from "qrcode";
import { encodeCode128B } from "./barcode";

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export const PAPER_DOTS: Record<"58mm" | "80mm", number> = { "58mm": 384, "80mm": 576 };

/** Pinggir kertas di luar area cetak (titik), kiri dan kanan. Hanya untuk tampilan. */
export const PREVIEW_SIDE_MARGIN = 24;

/** Lebar canvas pratinjau dalam titik: area cetak + pinggir kertas. */
export function previewCanvasWidth(paper: "58mm" | "80mm"): number {
  return PAPER_DOTS[paper] + PREVIEW_SIDE_MARGIN * 2;
}

const CHAR_W = 12;
const CHAR_H = 24;
const LINE_GAP = 6; // jarak antarbaris bawaan printer (~30 titik per baris)

type Align = 0 | 1 | 2;

export type PreviewOp =
  | { type: "text"; text: string; align: Align; bold: boolean; dw: number; dh: number }
  | { type: "raster"; widthBytes: number; rows: number; data: Uint8Array; sx: number; sy: number; align: Align }
  | { type: "barcode"; value: string; height: number; module: number; hri: boolean; align: Align }
  | { type: "qr"; value: string; module: number; align: Align }
  | { type: "feed"; dots: number }
  | { type: "cut" };

/** Ubah byte ESC/POS jadi daftar langkah cetak. Perintah yang tidak dikenal dilewati, tidak pernah melempar error. */
export function interpretEscPos(bytes: Uint8Array): PreviewOp[] {
  const ops: PreviewOp[] = [];
  const decoder = new TextDecoder();
  let align: Align = 0;
  let bold = false;
  let dw = 1;
  let dh = 1;
  let barcodeHeight = 162;
  let barcodeModule = 3;
  let hri = false;
  let qrModule = 3;
  let qrData = "";

  let lineBytes: number[] = [];
  let lineStyle: { align: Align; bold: boolean; dw: number; dh: number } | null = null;

  const pushChar = (b: number) => {
    if (!lineStyle) lineStyle = { align, bold, dw, dh };
    lineBytes.push(b);
  };
  const flushLine = (emitEmpty: boolean) => {
    if (lineBytes.length === 0 && !emitEmpty) return;
    const style = lineStyle ?? { align, bold, dw, dh };
    ops.push({ type: "text", text: decoder.decode(new Uint8Array(lineBytes)), ...style });
    lineBytes = [];
    lineStyle = null;
  };

  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === LF) {
      flushLine(true);
      i += 1;
      continue;
    }
    if (b === ESC) {
      const c = bytes[i + 1];
      const n = bytes[i + 2] ?? 0;
      if (c === 0x40) {
        align = 0; bold = false; dw = 1; dh = 1;
        i += 2;
      } else if (c === 0x61) {
        align = (n % 3) as Align;
        i += 3;
      } else if (c === 0x45) {
        bold = (n & 1) === 1;
        i += 3;
      } else if (c === 0x21) {
        bold = (n & 0x08) !== 0;
        dh = n & 0x10 ? 2 : 1;
        dw = n & 0x20 ? 2 : 1;
        i += 3;
      } else if (c === 0x4a) {
        flushLine(false);
        ops.push({ type: "feed", dots: n });
        i += 3;
      } else if (c === 0x64) {
        flushLine(false);
        ops.push({ type: "feed", dots: n * (CHAR_H + LINE_GAP) });
        i += 3;
      } else {
        i += 3; // perintah ESC 1 parameter lain (mis. ESC t, ESC 3)
      }
      continue;
    }
    if (b === GS) {
      const c = bytes[i + 1];
      if (c === 0x76 && bytes[i + 2] === 0x30) {
        flushLine(false);
        const mode = bytes[i + 3];
        const widthBytes = bytes[i + 4] + bytes[i + 5] * 256;
        const rows = bytes[i + 6] + bytes[i + 7] * 256;
        const start = i + 8;
        const data = bytes.slice(start, start + widthBytes * rows);
        ops.push({
          type: "raster",
          widthBytes,
          rows,
          data,
          sx: mode & 1 ? 2 : 1,
          sy: mode & 2 ? 2 : 1,
          align,
        });
        i = start + widthBytes * rows;
      } else if (c === 0x56) {
        flushLine(false);
        ops.push({ type: "cut" });
        i += bytes[i + 2] === 0x41 || bytes[i + 2] === 0x42 ? 4 : 3;
      } else if (c === 0x68) {
        barcodeHeight = bytes[i + 2];
        i += 3;
      } else if (c === 0x77) {
        barcodeModule = bytes[i + 2];
        i += 3;
      } else if (c === 0x48) {
        hri = bytes[i + 2] !== 0;
        i += 3;
      } else if (c === 0x6b) {
        flushLine(false);
        const m = bytes[i + 2];
        if (m >= 65) {
          const len = bytes[i + 3];
          let value = decoder.decode(bytes.slice(i + 4, i + 4 + len));
          if (value.startsWith("{B") || value.startsWith("{A") || value.startsWith("{C")) value = value.slice(2);
          ops.push({ type: "barcode", value, height: barcodeHeight, module: barcodeModule, hri, align });
          i += 4 + len;
        } else {
          let j = i + 3;
          while (j < bytes.length && bytes[j] !== 0) j++;
          i = j + 1;
        }
      } else if (c === 0x28 && bytes[i + 2] === 0x6b) {
        const len = bytes[i + 3] + bytes[i + 4] * 256;
        const fn = bytes[i + 6];
        const body = bytes.slice(i + 5, i + 5 + len);
        if (fn === 0x43) qrModule = body[2] ?? qrModule;
        if (fn === 0x50) qrData = decoder.decode(body.slice(3));
        if (fn === 0x51 && qrData) {
          flushLine(false);
          ops.push({ type: "qr", value: qrData, module: qrModule, align });
        }
        i += 5 + len;
      } else {
        i += 3;
      }
      continue;
    }
    if (b < 0x20 && b !== 0x09) {
      i += 1; // karakter kontrol lain diabaikan printer
      continue;
    }
    pushChar(b);
    i += 1;
  }
  flushLine(false);
  return ops;
}

function alignX(align: Align, paperDots: number, width: number): number {
  if (align === 1) return Math.max(0, Math.floor((paperDots - width) / 2));
  if (align === 2) return Math.max(0, paperDots - width);
  return 0;
}

function qrMatrix(value: string): { size: number; data: Uint8Array } | null {
  try {
    const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
    return { size: qr.modules.size, data: qr.modules.data as Uint8Array };
  } catch {
    return null;
  }
}

/** Tinggi tiap langkah dalam titik, untuk menghitung panjang kertas sebelum menggambar. */
function opHeight(op: PreviewOp): number {
  switch (op.type) {
    case "text":
      return CHAR_H * op.dh + LINE_GAP;
    case "raster":
      return op.rows * op.sy;
    case "barcode":
      return op.height + (op.hri ? CHAR_H + 4 : 0) + 4;
    case "qr": {
      const m = qrMatrix(op.value);
      return m ? m.size * op.module + 8 : 0;
    }
    case "feed":
      return op.dots;
    case "cut":
      return 0;
  }
}

/**
 * Gambar pratinjau ke canvas. Lebar canvas = area cetak (384 titik untuk 58mm, 576 untuk 80mm)
 * ditambah pinggir kertas; perbesar/perkecil lewat CSS. Mengembalikan tinggi kertas dalam titik.
 */
export function renderEscPosPreview(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  paper: "58mm" | "80mm",
): number {
  const paperDots = PAPER_DOTS[paper];
  const ops = interpretEscPos(bytes);
  const margin = 16;
  const height = margin * 2 + ops.reduce((sum, op) => sum + opHeight(op), 0);

  canvas.width = previewCanvasWidth(paper);
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return height;

  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, height);
  ctx.translate(PREVIEW_SIDE_MARGIN, 0);
  ctx.fillStyle = "#111";
  ctx.textBaseline = "top";

  let y = margin;
  for (const op of ops) {
    if (op.type === "text") {
      const charW = CHAR_W * op.dw;
      const chars = Array.from(op.text);
      const x0 = alignX(op.align, paperDots, chars.length * charW);
      ctx.save();
      ctx.font = `${op.bold ? 700 : 400} ${20 * op.dh}px "Courier New", Courier, monospace`;
      chars.forEach((ch, idx) => {
        if (ch === " ") return;
        const x = x0 + idx * charW;
        ctx.save();
        ctx.translate(x, y + 2 * op.dh);
        ctx.scale(op.dw / op.dh, 1);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      });
      ctx.restore();
    } else if (op.type === "raster") {
      const w = op.widthBytes * 8;
      const x0 = alignX(op.align, paperDots, w * op.sx);
      for (let row = 0; row < op.rows; row++) {
        for (let col = 0; col < w; col++) {
          const byte = op.data[row * op.widthBytes + (col >> 3)];
          if (byte & (0x80 >> (col & 7))) {
            ctx.fillRect(x0 + col * op.sx, y + row * op.sy, op.sx, op.sy);
          }
        }
      }
    } else if (op.type === "barcode") {
      try {
        const modules = encodeCode128B(op.value);
        const total = modules.reduce((sum, m) => sum + m.width, 0) * op.module;
        let x = alignX(op.align, paperDots, total);
        for (const m of modules) {
          const w = m.width * op.module;
          if (m.isBar) ctx.fillRect(x, y, w, op.height);
          x += w;
        }
        if (op.hri) {
          ctx.font = `400 18px "Courier New", Courier, monospace`;
          ctx.textAlign = "center";
          ctx.fillText(op.value, paperDots / 2, y + op.height + 4);
          ctx.textAlign = "left";
        }
      } catch {
        // Nilai barcode tidak valid: printer juga tidak mencetaknya.
      }
    } else if (op.type === "qr") {
      const m = qrMatrix(op.value);
      if (m) {
        const size = m.size * op.module;
        const x0 = alignX(op.align, paperDots, size);
        for (let r = 0; r < m.size; r++) {
          for (let c = 0; c < m.size; c++) {
            if (m.data[r * m.size + c]) ctx.fillRect(x0 + c * op.module, y + 4 + r * op.module, op.module, op.module);
          }
        }
      }
    } else if (op.type === "cut") {
      ctx.save();
      ctx.strokeStyle = "#a1a1aa";
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(-PREVIEW_SIDE_MARGIN, y + 0.5);
      ctx.lineTo(paperDots + PREVIEW_SIDE_MARGIN, y + 0.5);
      ctx.stroke();
      ctx.restore();
    }
    y += opHeight(op);
  }
  return height;
}