// Koneksi ke printer fisik: Web Bluetooth, WebUSB, dan builder byte ESC/POS. Tanpa state React,
// state ada di hooks/usePrinterProfiles.ts.
//
// Tipe koneksi hanya bluetooth, usb, dan browser. Browser tidak bisa membuka socket TCP ke IP:port,
// jadi printer jaringan didaftarkan sebagai printer OS dan dicetak lewat window.print() (tipe "browser").
// Bluetooth dan USB bisa langsung disambungkan dari browser tanpa driver.
//
// Tipe Web Bluetooth dan WebUSB ditulis manual karena tsconfig hanya memuat lib "dom" bawaan TypeScript.
// Keduanya masih eksperimental dan hanya di Chromium, jadi cukup subset yang dipakai di sini.

// Tipe minimal Web Bluetooth.

export interface MinimalBluetoothRemoteGATTCharacteristic {
  uuid?: string;
  properties?: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
  writeValueWithoutResponse(value: BufferSource): Promise<void>;
  writeValue?(value: BufferSource): Promise<void>;
}

interface MinimalBluetoothRemoteGATTService {
  uuid?: string;
  getCharacteristic(
    characteristic: string,
  ): Promise<MinimalBluetoothRemoteGATTCharacteristic>;
  getCharacteristics?(): Promise<MinimalBluetoothRemoteGATTCharacteristic[]>;
}

interface MinimalBluetoothRemoteGATTServer {
  connected: boolean;
  connect(): Promise<MinimalBluetoothRemoteGATTServer>;
  disconnect(): void;
  getPrimaryService(
    service: string,
  ): Promise<MinimalBluetoothRemoteGATTService>;
  getPrimaryServices?(): Promise<MinimalBluetoothRemoteGATTService[]>;
}

export interface MinimalBluetoothDevice {
  id: string;
  name?: string;
  gatt?: MinimalBluetoothRemoteGATTServer;
  addEventListener(
    type: "gattserverdisconnected" | "advertisementreceived",
    listener: () => void,
  ): void;
  removeEventListener(
    type: "gattserverdisconnected" | "advertisementreceived",
    listener: () => void,
  ): void;
  // Dipakai untuk menyambung ulang tanpa dialog setelah halaman di-refresh.
  watchAdvertisements?(options?: { signal?: AbortSignal }): Promise<void>;
}

interface MinimalBluetooth {
  requestDevice(options: {
    acceptAllDevices?: boolean;
    optionalServices?: string[];
  }): Promise<MinimalBluetoothDevice>;
  getDevices?(): Promise<MinimalBluetoothDevice[]>;
}

// Tipe minimal WebUSB.

interface MinimalUsbEndpoint {
  direction: "in" | "out";
  endpointNumber: number;
}

interface MinimalUsbAlternateInterface {
  interfaceClass?: number;
  endpoints: MinimalUsbEndpoint[];
}

interface MinimalUsbInterface {
  interfaceNumber: number;
  alternates: MinimalUsbAlternateInterface[];
}

interface MinimalUsbConfiguration {
  interfaces: MinimalUsbInterface[];
}

export interface MinimalUsbDevice {
  vendorId: number;
  productId: number;
  productName?: string;
  manufacturerName?: string;
  opened: boolean;
  configuration: MinimalUsbConfiguration | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  transferOut(
    endpointNumber: number,
    data: BufferSource,
  ): Promise<{ status: "ok" | "stall" | "babble"; bytesWritten: number }>;
  clearHalt?(direction: "in" | "out", endpointNumber: number): Promise<void>;
}

export interface UsbConnectionEvent {
  device: MinimalUsbDevice;
}

interface MinimalUsb {
  requestDevice(options: { filters: unknown[] }): Promise<MinimalUsbDevice>;
  getDevices(): Promise<MinimalUsbDevice[]>;
  addEventListener?(
    type: "connect" | "disconnect",
    listener: (event: UsbConnectionEvent) => void,
  ): void;
}

type NavigatorWithPrinterApis = Navigator & {
  bluetooth?: MinimalBluetooth;
  usb?: MinimalUsb;
};

function getNav(): NavigatorWithPrinterApis {
  return navigator as NavigatorWithPrinterApis;
}

// Import type-only, dan formatter Rupiah serta metode bayar yang juga dipakai printLogic.ts.
import type { ReceiptData } from "./printLogic";
import type { ReceiptBrand } from "./receiptBrand";
import { DEFAULT_PROMO_TEXT, type ReceiptQr } from "./receiptQr";
import { formatMethod, formatMoney } from "./printLogic";

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== "undefined" && !!getNav().bluetooth;
}

export function isWebUsbSupported(): boolean {
  return typeof navigator !== "undefined" && !!getNav().usb;
}

// UUID service dan characteristic BLE generik. Dipakai hampir semua printer thermal Bluetooth 58/80mm.
// Printer bermerek besar punya UUID sendiri dan belum didukung.
export const GENERIC_BLE_PRINTER_SERVICE = "000018f0-0000-1000-8000-00805f9b34fb";
export const GENERIC_BLE_PRINTER_CHARACTERISTIC =
  "00002af1-0000-1000-8000-00805f9b34fb";

// Web Bluetooth hanya mengizinkan service yang didaftarkan di optionalServices saat requestDevice().
// Karena itu semua service umum printer thermal didaftarkan di sini.
export const BLE_PRINTER_SERVICE_CANDIDATES = [
  GENERIC_BLE_PRINTER_SERVICE, // 18f0 (generik)
  "49535343-fe7d-4ae5-8fa9-9fafd205e455", // ISSC / Microchip transparent UART
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2", // varian printer thermal lain
  "0000ff00-0000-1000-8000-00805f9b34fb",
  "0000ffe0-0000-1000-8000-00805f9b34fb", // HM-10 style serial
  "0000fee7-0000-1000-8000-00805f9b34fb",
  "6e400001-b5a8-f393-e0a9-e50e24dcca9e", // Nordic UART
  "0000ae00-0000-1000-8000-00805f9b34fb",
  "0000a002-0000-1000-8000-00805f9b34fb",
  "0000fff0-0000-1000-8000-00805f9b34fb",
];

// Builder ESC/POS untuk tes print. Tidak butuh data transaksi, hanya membuktikan koneksi.

const ESC = 0x1b;
const GS = 0x1d;

/** Bangun byte mentah ESC/POS untuk satu halaman tes print. */
export function buildTestPrintBytes(
  storeName: string,
  printerName: string,
  options: { nativeQrSample?: boolean } = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const raw = (...values: number[]) => bytes.push(...values);
  const text = (value: string) => bytes.push(...Array.from(encoder.encode(value)));

  raw(ESC, 0x40); // reset printer
  raw(ESC, 0x61, 0x01); // rata tengah
  raw(ESC, 0x21, 0x30); // font besar (double width+height) untuk judul
  text(`${storeName || "Langitan.co"}\n`);
  raw(ESC, 0x21, 0x00); // font normal
  text("*** TES PRINT ***\n");
  text("-".repeat(RECEIPT_WIDTH) + "\n");
  raw(ESC, 0x61, 0x00); // rata kiri
  text(`Printer   : ${printerName}\n`);
  text(`Waktu     : ${new Date().toLocaleString("id-ID")}\n`);
  text("-".repeat(RECEIPT_WIDTH) + "\n");
  raw(ESC, 0x61, 0x01);
  text("Kalau teks ini tercetak rapi,\n");
  text("printer sudah terhubung dengan\n");
  text("benar dan siap dipakai.\n");
  if (options.nativeQrSample) {
    text("-".repeat(RECEIPT_WIDTH) + "\n");
    text("Kalau kotak QR muncul di bawah ini,\n");
    text("nyalakan 'QR bawaan printer'.\n");
    const qr = buildNativeQrBytes("https://langitan.co");
    if (qr) bytes.push(...qr);
    text("\n");
  }
  raw(ESC, 0x4a, FEED_BEFORE_CUT_DOTS); // ruang kosong sebelum potong
  raw(GS, 0x56, 0x42, 0x00); // potong kertas parsial (didukung kebanyakan printer mini)
  return new Uint8Array(bytes);
}

// QR bawaan printer (GS ( k, model 2). Printer menggambar QR sendiri dari teks link, jadi yang dikirim
// hanya puluhan byte, bukan bitmap ribuan byte. Tidak semua printer murah mendukungnya, karena itu
// dipakai hanya kalau "QR bawaan printer" dinyalakan di Pengaturan Printer setelah tes print.
const NATIVE_QR_MODULE_DOTS = 6; // ukuran satu kotak QR (titik). 6 = kira-kira 25-30 mm untuk link pendek.

export function buildNativeQrBytes(url: string, moduleDots = NATIVE_QR_MODULE_DOTS): number[] | null {
  const data = Array.from(new TextEncoder().encode(url));
  if (data.length === 0 || data.length > 300) return null;
  const storeLen = data.length + 3;
  return [
    GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00, // model 2
    GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, moduleDots, // ukuran kotak
    GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31, // koreksi error M
    GS, 0x28, 0x6b, storeLen & 0xff, (storeLen >> 8) & 0xff, 0x31, 0x50, 0x30, ...data, // simpan data
    GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30, // cetak
  ];
}

// Ukuran potongan yang diuji di "Uji Kecepatan". Diuji dari kecil ke besar: begitu satu ukuran
// terlalu besar untuk printer, sisa halaman rusak, jadi angka terakhir yang tercetak rapi adalah batasnya.
export const BLE_CHUNK_OPTIONS = [20, 60, 100, 180, 240, 500] as const;

/** Satu blok halaman uji kecepatan: judul, pita bitmap, dan teks pola. Dikirim dengan ukuran potongan `chunkSize`. */
export function buildSpeedTestBytes(chunkSize: number, isLast: boolean): Uint8Array {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const raw = (...values: number[]) => bytes.push(...values);
  const text = (value: string) => bytes.push(...Array.from(encoder.encode(value)));

  raw(ESC, 0x40);
  raw(ESC, 0x61, 0x01);
  raw(ESC, 0x45, 0x01);
  text(`UKURAN KIRIM ${chunkSize}\n`);
  raw(ESC, 0x45, 0x00);
  // Pita bitmap 24 baris bermotif kotak-kotak: kalau ada data hilang, motifnya bergeser atau rusak.
  const rowBytes = 48;
  raw(GS, 0x76, 0x30, 0x00, rowBytes, 0, 24, 0);
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < rowBytes; x++) raw((y >> 2) % 2 === (x % 2) ? 0xf0 : 0x0f);
  }
  raw(0x0a);
  const pattern = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  text(`${pattern}\n${pattern}\n`);
  text(`>> ${chunkSize} RAPI <<\n\n`);
  if (isLast) {
    text("Pilih angka TERBESAR yang\ntercetak rapi di atas.\n");
    raw(ESC, 0x4a, FEED_BEFORE_CUT_DOTS);
    raw(GS, 0x56, 0x42, 0x00);
  }
  return new Uint8Array(bytes);
}

// Builder ESC/POS untuk struk transaksi sungguhan, dipakai printReceipt() di usePrinterProfiles.ts.
// Menghasilkan byte mentah yang ditulis langsung ke printer, jadi tidak pernah memunculkan dialog cetak.
//
// Lebar baris: kertas 80mm = 48 karakter (Font A), 58mm = 32 karakter. Printer iWare XS-80BT dan
// RPP02N_BLE memakai 80mm. Kalau dipakai 58mm, ubah ke 32. Teks besar (ESC ! 0x30) hanya muat 24.
const RECEIPT_WIDTH = 48;

// Lebar baris struk yang sedang dibangun. Diatur di awal buildReceiptBytes() dari data.paperWidth
// (58mm = 32 kolom, 80mm = 48 kolom) dan dikembalikan setelah selesai. Builder berjalan sinkron,
// jadi tidak ada dua struk yang dibangun bersamaan.
let receiptCols = RECEIPT_WIDTH;

export function receiptColumnsFor(paper?: "58mm" | "80mm" | null): number {
  return paper === "58mm" ? 32 : RECEIPT_WIDTH;
}

/** Teks dari kolom isian (bisa berisi Enter): tiap paragraf dipecah per kata, baris kosong dipertahankan. */
function paragraphLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .flatMap((paragraph) => (paragraph.trim() ? wrapBalanced(paragraph) : [""]));
}

/** Pecah teks per kata supaya tidak terpotong di tengah kata. */
function wrapText(value: string, width = receiptCols): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of value.split(/\s+/).filter(Boolean)) {
    if (word.length > width) {
      if (current) out.push(current);
      current = "";
      for (let i = 0; i < word.length; i += width) out.push(word.slice(i, i + width));
      continue;
    }
    if (!current) current = word;
    else if (current.length + 1 + word.length <= width) current += " " + word;
    else {
      out.push(current);
      current = word;
    }
  }
  if (current) out.push(current);
  return out;
}

/** Pecah per kata, lalu seimbangkan panjang baris agar tidak ada satu kata yatim. Jumlah baris sama dengan wrapText(). */
function wrapBalanced(value: string, width = receiptCols): string[] {
  const lines = wrapText(value, width);
  if (lines.length < 2) return lines;
  const words = value.split(/\s+/).filter(Boolean);
  const total = words.join(" ").length;
  const longest = Math.max(...words.map((w) => w.length));
  for (let w = Math.max(Math.ceil(total / lines.length), longest); w < width; w++) {
    const trial = wrapText(value, w);
    if (trial.length === lines.length) return trial;
  }
  return lines;
}

/** "Label : nilai" — nilai panjang turun ke baris berikutnya, sejajar dengan nilai di atasnya. */
function labelLines(label: string, value: string): string[] {
  const parts = wrapText(value, receiptCols - label.length);
  if (parts.length === 0) return [label.trimEnd()];
  return parts.map((part, i) => (i === 0 ? label : " ".repeat(label.length)) + part);
}

// Ruang kosong sebelum pisau auto-cut, dalam titik (8 titik = 1 mm). Maksimal 255 per perintah.
const FEED_BEFORE_CUT_DOTS = 160;

/** Ratakan `left` di kiri dan `right` di kanan dalam `width` karakter (mis. "Total" ...... "15.000"). */
function padLine(left: string, right: string, width = receiptCols): string {
  const space = width - left.length - right.length;
  if (space <= 0) return `${left} ${right}`;
  return left + " ".repeat(space) + right;
}

/** Byte ESC/POS struk Buka Kasir: judul berbingkai, modal awal besar, kolom paraf. Tanpa item, subtotal, bayar, dan barcode. */
function buildShiftOpenBytes(
  data: ReceiptData,
  brand?: ReceiptBrand | null,
): Uint8Array {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const raw = (...values: number[]) => bytes.push(...values);
  const text = (value: string) => bytes.push(...Array.from(encoder.encode(value)));
  const line = (value: string = "") => {
    text(value);
    raw(0x0a); // LF
  };
  const divider = () => line("-".repeat(receiptCols));
  const solidDivider = () => line("=".repeat(receiptCols));

  const dateStr = new Date(data.createdAt ?? Date.now()).toLocaleString(
    "id-ID",
    { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" },
  );
  const openingCash = data.openingCash ?? data.total;
  const cashierName = data.cashierName ?? "-";

  raw(ESC, 0x40); // reset printer

  // Logo + tulisan merek (bitmap) di paling atas, kalau tersedia.
  raw(ESC, 0x61, 0x01); // tengah
  if (brand) for (let i = 0; i < brand.raster.length; i++) bytes.push(brand.raster[i]);

  // Judul besar berbingkai — font 2x lebar & tinggi (ESC ! 0x30) + bold.
  raw(ESC, 0x61, 0x01); // tengah
  solidDivider();
  raw(ESC, 0x21, 0x30);
  raw(ESC, 0x45, 0x01);
  line("BUKA KASIR");
  raw(ESC, 0x45, 0x00);
  raw(ESC, 0x21, 0x00);
  solidDivider();

  if (!brand) {
    raw(ESC, 0x45, 0x01);
    line(data.storeName || "Langitan.co");
    raw(ESC, 0x45, 0x00);
  }
  if (data.storeAddress) for (const l of wrapBalanced(data.storeAddress)) line(l);
  if (data.storePhone) line(data.storePhone);
  if (data.headerText) for (const l of paragraphLines(data.headerText)) line(l);

  raw(ESC, 0x61, 0x00); // rata kiri
  divider();
  for (const l of labelLines("Kasir     : ", cashierName)) line(l);
  line(`Waktu     : ${dateStr}`);
  line("Status    : SESI DIBUKA");
  divider();

  // Nominal modal awal — bagian paling menonjol di struk ini.
  raw(ESC, 0x61, 0x01);
  line("MODAL AWAL KAS");
  raw(ESC, 0x21, 0x30);
  raw(ESC, 0x45, 0x01);
  line(`Rp ${formatMoney(openingCash)}`);
  raw(ESC, 0x45, 0x00);
  raw(ESC, 0x21, 0x00);
  line("Hitung uang di laci, pastikan");
  line("sesuai nominal di atas.");
  divider();

  // Kolom paraf kasir.
  line("Paraf Kasir");
  line();
  line();
  line();
  for (const l of wrapBalanced(`(${cashierName})`)) line(l);
  solidDivider();
  raw(ESC, 0x45, 0x01);
  line("* BUKAN BUKTI PENJUALAN *");
  raw(ESC, 0x45, 0x00);

  raw(ESC, 0x4a, FEED_BEFORE_CUT_DOTS); // ESC J n: feed n titik (ruang kosong) sebelum potong
  raw(GS, 0x56, 0x42, 0x00); // potong kertas parsial
  return new Uint8Array(bytes);
}

/** Byte ESC/POS struk Tutup Sesi: judul berbingkai, rincian kas, kas seharusnya, uang hitung, selisih, dan kolom paraf. */
function buildShiftCloseBytes(
  data: ReceiptData,
  brand?: ReceiptBrand | null,
): Uint8Array {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const raw = (...values: number[]) => bytes.push(...values);
  const text = (value: string) => bytes.push(...Array.from(encoder.encode(value)));
  const line = (value: string = "") => {
    text(value);
    raw(0x0a); // LF
  };
  const divider = () => line("-".repeat(receiptCols));
  const solidDivider = () => line("=".repeat(receiptCols));
  const fmtDate = (iso?: string | null) =>
    new Date(iso ?? Date.now()).toLocaleString("id-ID", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

  const c = data.shiftClose;
  const cashierName = data.cashierName ?? "-";
  const diff = c?.difference ?? 0;
  const diffLabel =
    diff === 0
      ? "PAS"
      : diff < 0
        ? `KURANG Rp ${formatMoney(Math.abs(diff))}`
        : `LEBIH Rp ${formatMoney(diff)}`;

  raw(ESC, 0x40); // reset printer

  raw(ESC, 0x61, 0x01); // tengah
  if (brand) for (let i = 0; i < brand.raster.length; i++) bytes.push(brand.raster[i]);

  solidDivider();
  raw(ESC, 0x21, 0x30);
  raw(ESC, 0x45, 0x01);
  line("TUTUP SESI");
  raw(ESC, 0x45, 0x00);
  raw(ESC, 0x21, 0x00);
  solidDivider();

  if (!brand) {
    raw(ESC, 0x45, 0x01);
    line(data.storeName || "Langitan.co");
    raw(ESC, 0x45, 0x00);
  }
  if (data.storeAddress) for (const l of wrapBalanced(data.storeAddress)) line(l);
  if (data.storePhone) line(data.storePhone);
  if (data.headerText) for (const l of paragraphLines(data.headerText)) line(l);

  raw(ESC, 0x61, 0x00); // rata kiri
  divider();
  for (const l of labelLines("Kasir    : ", cashierName)) line(l);
  if (c?.openedAt) line(`Dibuka   : ${fmtDate(c.openedAt)}`);
  line(`Ditutup  : ${fmtDate(data.createdAt)}`);
  line("Status   : SESI DITUTUP");
  divider();

  line(padLine("Modal awal", formatMoney(data.openingCash ?? 0)));
  line(padLine("Penjualan tunai", formatMoney(c?.cashSales ?? 0)));
  line(padLine("Refund retur", `-${formatMoney(c?.cashRefunds ?? 0)}`));
  line(padLine("Kas masuk lain", `+${formatMoney(c?.cashIn ?? 0)}`));
  line(padLine("Kas keluar lain", `-${formatMoney(c?.cashOut ?? 0)}`));
  divider();
  raw(ESC, 0x45, 0x01);
  line(padLine("Kas seharusnya", formatMoney(c?.expectedCash ?? 0)));
  line(padLine("Uang hitung", formatMoney(c?.actualCash ?? 0)));
  raw(ESC, 0x45, 0x00);
  solidDivider();

  raw(ESC, 0x61, 0x01);
  raw(ESC, 0x45, 0x01);
  line("SELISIH");
  raw(ESC, 0x21, 0x10); // 2x tinggi
  line(diffLabel);
  raw(ESC, 0x21, 0x00);
  raw(ESC, 0x45, 0x00);
  raw(ESC, 0x61, 0x00);
  if (c?.notes) {
    divider();
    for (const l of labelLines("Catatan: ", c.notes)) line(l);
  }
  divider();

  raw(ESC, 0x61, 0x01);
  line("Paraf Kasir");
  line();
  line();
  line();
  for (const l of wrapBalanced(`(${cashierName})`)) line(l);
  solidDivider();
  raw(ESC, 0x45, 0x01);
  line("* BUKAN BUKTI PENJUALAN *");
  raw(ESC, 0x45, 0x00);

  raw(ESC, 0x4a, FEED_BEFORE_CUT_DOTS);
  raw(GS, 0x56, 0x42, 0x00); // potong kertas parsial
  return new Uint8Array(bytes);
}

/** Bangun byte mentah ESC/POS untuk SATU struk transaksi (dipakai bluetooth/usb). */
// brand opsional (receiptBrand.ts): kalau ada, kepala struk dicetak sebagai bitmap. Null, teks nama toko.
export function buildReceiptBytes(
  data: ReceiptData,
  brand?: ReceiptBrand | null,
  qr?: ReceiptQr | null,
  options: { nativeQrUrl?: string | null } = {},
): Uint8Array {
  const previousCols = receiptCols;
  receiptCols = receiptColumnsFor(data.paperWidth);
  try {
    // Struk Buka Kasir punya layout sendiri — lihat buildShiftOpenBytes() di atas.
    if (data.kind === "shift_open") return buildShiftOpenBytes(data, brand);
    if (data.kind === "shift_close") return buildShiftCloseBytes(data, brand);
    return buildSaleBytes(data, brand, qr, options);
  } finally {
    receiptCols = previousCols;
  }
}

function buildSaleBytes(
  data: ReceiptData,
  brand: ReceiptBrand | null | undefined,
  qr: ReceiptQr | null | undefined,
  options: { nativeQrUrl?: string | null },
): Uint8Array {

  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const raw = (...values: number[]) => bytes.push(...values);
  const text = (value: string) => bytes.push(...Array.from(encoder.encode(value)));
  const line = (value: string = "") => {
    text(value);
    raw(0x0a); // LF
  };
  const divider = () => line("-".repeat(receiptCols));

  const dateStr = new Date(data.createdAt ?? Date.now()).toLocaleString(
    "id-ID",
    { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" },
  );
  const discount = data.discount ?? 0;
  const tax = data.tax ?? 0;

  raw(ESC, 0x40); // reset printer

  // Logo + tulisan merek (bitmap) di paling atas, kalau tersedia.
  raw(ESC, 0x61, 0x01); // tengah
  if (brand) for (let i = 0; i < brand.raster.length; i++) bytes.push(brand.raster[i]);

  if (data.isReprint) {
    raw(ESC, 0x61, 0x01); // tengah
    line("*** CETAK ULANG ***");
  }

  raw(ESC, 0x61, 0x01); // tengah
  if (!brand) {
    raw(ESC, 0x21, 0x30); // font besar untuk nama toko (huruf 2x lebar: separuh jumlah kolom)
    for (const l of wrapText(data.storeName || "Langitan.co", Math.floor(receiptCols / 2))) line(l);
    raw(ESC, 0x21, 0x00); // font normal
  }
  if (data.storeAddress) for (const l of wrapBalanced(data.storeAddress)) line(l);
  if (data.storePhone) line(data.storePhone);
  if (data.headerText) for (const l of paragraphLines(data.headerText)) line(l);

  raw(ESC, 0x61, 0x00); // rata kiri
  divider();
  for (const l of labelLines("No. Struk : ", data.receiptNo)) line(l);
  line(`Waktu     : ${dateStr}`);
  for (const l of labelLines("Kasir     : ", data.cashierName ?? "-")) line(l);
  if (data.customerName) for (const l of labelLines("Pelanggan : ", data.customerName)) line(l);
  line(`Metode    : ${formatMethod(data.method)}`);
  divider();

  for (const item of data.items) {
    for (const l of wrapText(item.name)) line(l);
    const qtyPrice = `${item.qty}x ${formatMoney(item.price)}`;
    const subtotal = formatMoney(item.subtotal ?? item.qty * item.price);
    line(padLine(qtyPrice, subtotal));
  }
  divider();

  line(padLine("Subtotal", formatMoney(data.subtotal)));
  if (discount > 0) line(padLine(data.discountLabel ?? "Diskon", `-${formatMoney(discount)}`));
  if (tax > 0) line(padLine("Pajak", formatMoney(tax)));
  raw(ESC, 0x45, 0x01); // bold on
  line(padLine("Total", formatMoney(data.total)));
  raw(ESC, 0x45, 0x00); // bold off
  line(padLine("Bayar", formatMoney(data.paidAmount)));
  line(padLine("Kembali", formatMoney(data.changeAmount)));
  divider();

  raw(ESC, 0x61, 0x01); // tengah
  for (const l of paragraphLines(data.footerText || "Terima kasih atas kunjungan Anda")) line(l);
  line();

  // Barcode nomor struk memakai perintah native printer (GS k, CODE128), bukan SVG dari barcode.ts.
  try {
    const code128Payload = `{B${data.receiptNo}`; // "{B" = pilih subset B (Epson GS k spec)
    const codeBytes = Array.from(encoder.encode(code128Payload));
    // CODE128: 11 modul per karakter + start, checksum (11 tiap) dan stop (13). Lebar modul 2 kalau
    // muat di kertas, kalau tidak 1 (mis. nomor struk 20 karakter di kertas 58mm).
    const barcodeModules = (data.receiptNo.length + 2) * 11 + 13;
    const moduleWidth = barcodeModules * 2 <= receiptCols * 12 ? 2 : 1;
    raw(GS, 0x68, 64); // tinggi barcode 64 dot
    raw(GS, 0x77, moduleWidth); // lebar modul barcode
    raw(GS, 0x48, 2); // teks HRI dicetak di bawah barcode
    raw(GS, 0x6b, 73, codeBytes.length, ...codeBytes); // GS k m n d1..dn (m=73 -> CODE128)
  } catch {
    // Nomor struk mengandung karakter di luar dukungan — lewati barcode,
    // jangan sampai gagal cetak seluruh struk gara-gara ini.
  }

  // QR promosi di paling bawah, dengan teks ajakan. QR bawaan printer jauh lebih ringan daripada bitmap.
  const nativeQr = options.nativeQrUrl ? buildNativeQrBytes(options.nativeQrUrl) : null;
  if (nativeQr) {
    raw(ESC, 0x61, 0x01); // tengah
    line();
    const promoText = data.promoText || DEFAULT_PROMO_TEXT;
    for (const promoLine of wrapBalanced(promoText)) line(promoLine);
    bytes.push(...nativeQr);
    line();
  } else if (qr) {
    raw(ESC, 0x61, 0x01); // tengah
    line();
    const promoText = data.promoText || DEFAULT_PROMO_TEXT;
    for (const promoLine of wrapBalanced(promoText)) line(promoLine);
    for (let i = 0; i < qr.raster.length; i++) bytes.push(qr.raster[i]);
  }

  raw(ESC, 0x4a, FEED_BEFORE_CUT_DOTS); // ESC J n: feed n titik (ruang kosong) sebelum potong
  raw(GS, 0x56, 0x42, 0x00); // potong kertas parsial
  return new Uint8Array(bytes);
}

// Bluetooth.

/** Buka dialog pilih perangkat Bluetooth bawaan browser ("cari printer"). */
export async function requestBluetoothPrinter(): Promise<MinimalBluetoothDevice> {
  const bluetooth = getNav().bluetooth;
  if (!bluetooth) {
    throw new Error(
      "Browser ini tidak mendukung Web Bluetooth. Gunakan Chrome/Edge terbaru di desktop atau Android.",
    );
  }
  // acceptAllDevices: banyak printer BLE murah tidak mengiklankan service UUID, jadi filter akan menyembunyikannya.
  return bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: BLE_PRINTER_SERVICE_CANDIDATES,
  });
}

/** Daftar perangkat Bluetooth yang PERNAH diizinkan sebelumnya di origin ini (tanpa dialog baru). */
export async function getPairedBluetoothDevices(): Promise<
  MinimalBluetoothDevice[]
> {
  const bluetooth = getNav().bluetooth;
  if (!bluetooth?.getDevices) return [];
  try {
    return await bluetooth.getDevices();
  } catch {
    return [];
  }
}

/**
 * Sambungkan ke GATT server printer & ambil characteristic tulisnya.
 * Melempar error kalau printer mati/di luar jangkauan — pemanggil
 * (usePrinterProfiles) yang menerjemahkannya jadi status "terputus".
 */
export async function connectBluetoothPrinter(
  device: MinimalBluetoothDevice,
): Promise<MinimalBluetoothRemoteGATTCharacteristic> {
  if (!device.gatt) {
    throw new Error("Perangkat ini bukan printer BLE yang didukung (tidak ada GATT).");
  }
  const server = await device.gatt.connect();

  // 1) Jalur cepat: pasangan generik yang sudah dikenal.
  try {
    const service = await server.getPrimaryService(GENERIC_BLE_PRINTER_SERVICE);
    return await service.getCharacteristic(GENERIC_BLE_PRINTER_CHARACTERISTIC);
  } catch {
    // lanjut ke pencarian otomatis di bawah
  }

  // 2) Cari service kandidat lain, ambil characteristic pertama yang bisa ditulis.
  for (const serviceUuid of BLE_PRINTER_SERVICE_CANDIDATES) {
    try {
      const service = await server.getPrimaryService(serviceUuid);
      const characteristics = (await service.getCharacteristics?.()) ?? [];
      const writable = characteristics.find(
        (c) => c.properties?.write || c.properties?.writeWithoutResponse,
      );
      if (writable) return writable;
    } catch {
      // service ini tidak ada di printer — coba kandidat berikutnya
    }
  }

  // 3) Tidak ada yang cocok — sebutkan service yang SEBENARNYA ada di printer
  // supaya UUID-nya bisa ditambahkan ke BLE_PRINTER_SERVICE_CANDIDATES.
  let found = "tidak terbaca";
  try {
    const all = (await server.getPrimaryServices?.()) ?? [];
    if (all.length) found = all.map((x) => x.uuid).join(", ");
  } catch {
    // Browser menolak karena service tidak didaftarkan di optionalServices.
  }
  throw new Error(
    `Service printer tidak dikenali. Service yang terlihat: ${found}`,
  );
}

// Refresh memutus koneksi GATT, tapi izin printer tetap tersimpan. Printer diambil lagi lewat
// getDevices(), lalu disambung setelah iklannya terdengar (watchAdvertisements), karena
// gatt.connect() langsung sering gagal.
function waitForBluetoothAdvertisement(
  device: MinimalBluetoothDevice,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!device.watchAdvertisements) {
      reject(new Error("Browser ini tidak bisa memantau iklan Bluetooth."));
      return;
    }
    const controller = new AbortController();
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      device.removeEventListener("advertisementreceived", onAdvertisement);
      controller.abort();
      if (error) reject(error);
      else resolve();
    };
    const onAdvertisement = () => finish();

    const timer = setTimeout(
      () =>
        finish(
          new Error(
            "Printer tidak ditemukan — pastikan menyala dan dalam jangkauan.",
          ),
        ),
      timeoutMs,
    );
    device.addEventListener("advertisementreceived", onAdvertisement);
    device
      .watchAdvertisements({ signal: controller.signal })
      .catch((err) =>
        finish(err instanceof Error ? err : new Error(String(err))),
      );
  });
}

/** Sambung ulang ke printer yang sudah pernah diizinkan, tanpa dialog. Kalau gagal, tunggu iklannya lalu coba sekali lagi. */
export async function reconnectBluetoothPrinter(
  device: MinimalBluetoothDevice,
  timeoutMs = 8000,
): Promise<MinimalBluetoothRemoteGATTCharacteristic> {
  try {
    return await connectBluetoothPrinter(device);
  } catch (firstError) {
    const message =
      firstError instanceof Error ? firstError.message : String(firstError);
    // Printer ketemu tapi service-nya asing: menunggu iklan tidak menolong.
    if (message.includes("Service printer tidak dikenali")) throw firstError;
    if (!device.watchAdvertisements) throw firstError;
    await waitForBluetoothAdvertisement(device, timeoutMs);
    return connectBluetoothPrinter(device);
  }
}

// Potongan kirim ke printer BLE. Printer murah sering punya MTU 20 byte, dan potongan yang lebih
// besar dipotong diam-diam oleh stack Bluetooth. Ukuran potongan disetel per printer lewat
// "Uji Kecepatan" di Pengaturan Printer. localStorage (epos_ble_chunk, epos_ble_delay) tetap
// berlaku sebagai cadangan untuk perangkat yang belum dikalibrasi.
// Naikkan chunk satu tingkat per tes (20 -> 60 -> 100 -> 182). Kalau kertas berhenti atau muncul
// karakter acak, kembalikan ke tingkat sebelumnya. Reset: localStorage.removeItem("epos_ble_chunk").
const BLE_DEFAULT_CHUNK_SIZE = 20;
const BLE_DEFAULT_CHUNK_DELAY_MS = 5;

function readBleTuning(override?: { chunkSize?: number }): { chunkSize: number; delayMs: number } {
  let chunkSize = BLE_DEFAULT_CHUNK_SIZE;
  let delayMs = BLE_DEFAULT_CHUNK_DELAY_MS;
  try {
    const c = Number(localStorage.getItem("epos_ble_chunk"));
    const d = localStorage.getItem("epos_ble_delay");
    if (Number.isFinite(c) && c >= 20 && c <= 512) chunkSize = Math.floor(c);
    if (d !== null && d !== "" && Number.isFinite(Number(d))) {
      const n = Number(d);
      if (n >= 0 && n <= 100) delayMs = n;
    }
  } catch {
    // localStorage tidak tersedia -> pakai default aman.
  }
  // Ukuran dari Pengaturan Printer (per printer) menang atas localStorage.
  const fromProfile = override?.chunkSize;
  if (fromProfile && Number.isFinite(fromProfile) && fromProfile >= 20 && fromProfile <= 512) {
    chunkSize = Math.floor(fromProfile);
  }
  return { chunkSize, delayMs };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Chrome menolak tulis baru saat tulis sebelumnya belum selesai ("GATT operation already in progress").
// Error ini sementara, jadi potongan yang sama dicoba lagi. Error lain (printer terputus) diteruskan.
const BLE_BUSY_RETRIES = 4;

function isTransientBleError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /in progress|busy/i.test(message);
}

/** Error tulis yang membawa jumlah byte yang sudah terkirim sebelum gagal. */
export class PrinterWriteError extends Error {
  readonly bytesSent: number;
  constructor(cause: unknown, bytesSent: number) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "PrinterWriteError";
    this.bytesSent = bytesSent;
  }
}

/** Kirim byte ke printer BLE: potongan kecil + jeda, supaya buffer printer tidak meluap. */
export async function writeToBluetoothPrinter(
  characteristic: MinimalBluetoothRemoteGATTCharacteristic,
  bytes: Uint8Array,
  tuning?: { chunkSize?: number },
): Promise<void> {
  const { chunkSize, delayMs } = readBleTuning(tuning);

  // Kalau characteristic hanya mendukung tulis DENGAN respons, pakai itu —
  // tiap tulis ditunggu konfirmasinya, jadi aliran data terkontrol sendiri.
  const useWithResponse =
    characteristic.properties?.write === true &&
    characteristic.properties?.writeWithoutResponse !== true &&
    typeof characteristic.writeValue === "function";

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.slice(offset, offset + chunkSize);
    for (let attempt = 0; ; attempt++) {
      try {
        if (useWithResponse) await characteristic.writeValue!(chunk);
        else await characteristic.writeValueWithoutResponse(chunk);
        break;
      } catch (err) {
        if (attempt < BLE_BUSY_RETRIES && isTransientBleError(err)) {
          await sleep(20 * (attempt + 1));
          continue;
        }
        throw new PrinterWriteError(err, offset);
      }
    }
    if (!useWithResponse && delayMs > 0) await sleep(delayMs);
  }
}

export function disconnectBluetoothPrinter(device: MinimalBluetoothDevice): void {
  try {
    device.gatt?.disconnect();
  } catch {
    // Sudah terputus / tidak pernah tersambung — abaikan.
  }
}

// USB.

/** Buka dialog pilih perangkat USB bawaan browser ("cari printer"). */
export async function requestUsbPrinter(): Promise<MinimalUsbDevice> {
  const usb = getNav().usb;
  if (!usb) {
    throw new Error(
      "Browser ini tidak mendukung WebUSB. Gunakan Chrome/Edge terbaru di desktop.",
    );
  }
  // filters kosong: semua printer USB tetap terlihat, karena class dan driver tiap merek berbeda.
  return usb.requestDevice({ filters: [] });
}

/** Daftar perangkat USB yang PERNAH diizinkan sebelumnya (tanpa dialog baru) & sedang tercolok. */
export async function getAuthorizedUsbDevices(): Promise<MinimalUsbDevice[]> {
  const usb = getNav().usb;
  if (!usb) return [];
  try {
    return await usb.getDevices();
  } catch {
    return [];
  }
}

/** Buka koneksi + kirim byte mentah ke endpoint OUT printer USB, lalu lepas interface (device dibiarkan terbuka untuk print berikutnya). */
export async function writeToUsbPrinter(
  device: MinimalUsbDevice,
  bytes: Uint8Array,
): Promise<void> {
  if (!device.opened) {
    await device.open();
  }
  if (!device.configuration) {
    await device.selectConfiguration(1);
  }

  // Printer gabungan (mis. dengan pembaca kartu) punya beberapa interface. Pilih interface kelas
  // printer (7) yang punya endpoint OUT; kalau tidak ada, interface pertama yang punya endpoint OUT.
  const interfaces = device.configuration?.interfaces ?? [];
  const withOut = interfaces
    .map((iface) => ({
      iface,
      alt: iface.alternates[0],
      out: iface.alternates[0]?.endpoints.find((endpoint) => endpoint.direction === "out"),
    }))
    .filter((x) => x.out);
  const picked = withOut.find((x) => x.alt?.interfaceClass === 7) ?? withOut[0];
  if (!picked || !picked.out) {
    throw new Error("Endpoint OUT printer USB ini tidak ditemukan — kemungkinan bukan printer ESC/POS yang didukung.");
  }
  const { iface, out: outEndpoint } = picked;

  await device.claimInterface(iface.interfaceNumber);
  try {
    const payload = new Uint8Array(bytes);
    let result = await device.transferOut(outEndpoint.endpointNumber, payload);
    // Endpoint macet (stall), biasanya setelah kertas habis atau printer sempat sibuk:
    // bersihkan lalu kirim ulang sekali.
    if (result.status === "stall" && device.clearHalt) {
      await device.clearHalt("out", outEndpoint.endpointNumber);
      result = await device.transferOut(outEndpoint.endpointNumber, payload);
    }
    if (result.status !== "ok") {
      throw new Error(`Printer USB menolak data (${result.status}). Cek kertas dan tutup printer.`);
    }
  } finally {
    try {
      await device.releaseInterface(iface.interfaceNumber);
    } catch {
      // Kabel dicabut saat mencetak: interface sudah hilang, tidak ada yang perlu dilepas.
    }
  }
}