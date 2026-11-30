// Cetak struk dan nota. Dipakai untuk dua skenario: struk langsung setelah bayar (data dari
// keranjang) dan cetak ulang dari Riwayat Transaksi (data dari getTransactionDetail()).
// Kasir, waktu transaksi, dan nomor struk wajib dikirim pemanggil, tidak di-hardcode.
// Dokumen HTML dicetak lewat iframe tersembunyi. Jangan pakai @media print di komponen React
// atau globals.css (PRD §16.5). Barcode Code128 nomor struk ada di bagian bawah struk.

import { buildBarcodeSvgSafe } from "./barcode";
import type { ReceiptBrand } from "./receiptBrand";
import { DEFAULT_PROMO_TEXT, type ReceiptQr } from "./receiptQr";

export interface ReceiptItem {
  name: string;
  qty: number;
  /** Harga satuan sebelum diskon item. */
  price: number;
  /** Subtotal baris (qty x price - diskon item). Kalau tidak dikirim, dihitung dari qty x price. */
  subtotal?: number;
}

/** Rincian struk Tutup Sesi Kas (hasil RPC close_shift). */
export interface ShiftCloseReceiptData {
  /** Waktu sesi dibuka (ISO). */
  openedAt?: string | null;
  cashSales: number;
  cashRefunds: number;
  cashIn: number;
  cashOut: number;
  expectedCash: number;
  actualCash: number;
  /** actual - expected: negatif = kurang, positif = lebih. */
  difference: number;
  notes?: string | null;
}

export interface ReceiptData {
  // Field header toko dari Pengaturan > Toko. Semua opsional, dengan fallback di tiap fungsi cetak.
  /** Dari `settings.namaToko`. Kosong/undefined -> fallback "Langitan.co". */
  storeName?: string;
  /** Dari `settings.alamat`. Kosong/undefined -> baris alamat tidak dicetak. */
  storeAddress?: string;
  /** Dari `settings.telepon`. Kosong/undefined -> baris telepon tidak dicetak. */
  storePhone?: string;
  /** Dari `settings.footerStruk`. Kosong/undefined -> fallback "Terima kasih atas kunjungan Anda". */
  footerText?: string;
  /** Dari header struk outlet (migration 048). Kosong/undefined -> tidak dicetak. */
  headerText?: string;
  /** Lebar kertas thermal outlet. 58mm = 32 kolom, 80mm (bawaan) = 48 kolom di jalur Bluetooth/USB. */
  paperWidth?: "58mm" | "80mm";
  /** Nomor struk asli, mis. LCO-STR/26/09/000001. Wajib — sebelumnya tidak pernah ditampilkan. */
  receiptNo: string;
  /** ISO datetime transaksi. Kalau tidak dikirim (transaksi baru), pakai waktu sekarang. */
  createdAt?: string;
  cashierName?: string | null;
  customerName?: string | null;
  items: ReceiptItem[];
  subtotal: number;
  discount?: number;
  /** Label baris diskon, mis. "Diskon (Promo Lebaran)". Default "Diskon". */
  discountLabel?: string;
  tax?: number;
  total: number;
  method: string;
  paidAmount: number;
  changeAmount: number;
  /** Tampilkan label "STRUK CETAK ULANG" di header (dipakai dari Riwayat Transaksi). */
  isReprint?: boolean;
  // Jenis struk: kosong atau "sale" = struk penjualan. "shift_open" = struk Buka Kasir dengan layout
  // sendiri, tanpa item, subtotal, dan barcode. Dirender oleh buildShiftOpenHtml().
  kind?: "sale" | "shift_open" | "shift_close";
  /** Modal awal kas — dipakai kind "shift_open" & "shift_close". Kosong -> jatuh ke `total`. */
  openingCash?: number;
  // Rincian penutupan sesi, dipakai kind "shift_close". Dicetak setelah sesi tertutup.
  shiftClose?: ShiftCloseReceiptData;
  // Diisi dari getReceiptPromo() di receiptQr.ts. Hanya untuk struk penjualan thermal.
  /** Link tujuan QR promosi. Kosong -> QR tidak dicetak. */
  promoUrl?: string;
  /** Teks ajakan di atas QR. Kosong -> "Scan untuk ikuti kami". */
  promoText?: string;
}

// Metode bayar: CASH (Tunai), DIGITAL, dan TEMPO (Piutang). Key lama tetap jadi fallback label.
// Ubah juga PREVIEW_METHOD_LABELS di PaymentModal.tsx agar preview dan cetak sama.
const METHOD_LABELS: Record<string, string> = {
  CASH: "Tunai",
  DIGITAL: "Digital",
  TEMPO: "Piutang",
  tunai: "Tunai",
  transfer: "Digital",
  BANK_TRANSFER: "Digital",
  QRIS: "Digital",
};

// Di-export agar printerConnection.ts memakai format uang dan metode bayar yang sama.
export function formatMethod(method: string): string {
  return METHOD_LABELS[method] ?? method.toUpperCase();
}

export function formatMoney(amount: number): string {
  return Math.round(amount).toLocaleString("id-ID");
}

function escapeHtml(value: string): string {
  if (!value) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// HTML struk Buka Kasir untuk window.print. Sengaja beda dari struk penjualan supaya tidak tertukar.
// Tanpa barcode, karena nomor BUKA-... bukan nomor transaksi.
function buildShiftOpenHtml(
  data: ReceiptData,
  dateStr: string,
  brand?: ReceiptBrand | null,
): string {
  const openingCash = data.openingCash ?? data.total;
  return `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Buka Kasir</title>
        <style>
          body {
            font-family: "Courier New", Courier, monospace;
            font-size: 12px;
            color: #000;
            width: 58mm;
            margin: 0;
            padding: 0;
          }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .font-bold { font-weight: bold; }
          .divider { border-bottom: 1px dashed #000; margin: 5px 0; }
          .divider-solid { border-bottom: 2px solid #000; margin: 6px 0; }
          table { width: 100%; border-collapse: collapse; }
          td { vertical-align: top; padding: 2px 0; }
          .title-box {
            text-align: center;
            font-weight: bold;
            font-size: 18px;
            letter-spacing: 2px;
            border: 3px double #000;
            padding: 6px 0;
            margin-bottom: 8px;
          }
          .amount-label { text-align: center; letter-spacing: 1px; margin-top: 4px; }
          .amount-box {
            text-align: center;
            font-weight: bold;
            font-size: 22px;
            border: 2px solid #000;
            padding: 6px 0;
            margin: 4px 0 6px;
          }
          .sign-line { border-bottom: 1px solid #000; height: 38px; margin: 0 8px 2px; }
          .note { text-align: center; font-size: 11px; margin-top: 4px; }
          .brand-img { display: block; width: 100%; height: auto; margin: 0 auto 4px; }
        </style>
      </head>
      <body>
        ${brand ? `<img class="brand-img" src="${brand.dataUrl}" alt="" />` : ""}
        <div class="title-box">BUKA KASIR</div>
        ${brand ? "" : `<div class="text-center font-bold">${escapeHtml(data.storeName || "Langitan.co")}</div>`}
        ${data.storeAddress ? `<div class="text-center">${escapeHtml(data.storeAddress)}</div>` : ""}
        ${data.storePhone ? `<div class="text-center">${escapeHtml(data.storePhone)}</div>` : ""}
        ${data.headerText ? `<div class="text-center">${escapeHtml(data.headerText)}</div>` : ""}
        <div class="divider"></div>

        <table>
          <tr><td>Kasir</td><td class="text-right">${escapeHtml(data.cashierName ?? "-")}</td></tr>
          <tr><td>Waktu</td><td class="text-right">${dateStr}</td></tr>
          <tr><td>Status</td><td class="text-right font-bold">SESI DIBUKA</td></tr>
        </table>

        <div class="divider-solid"></div>
        <div class="amount-label">MODAL AWAL KAS</div>
        <div class="amount-box">Rp ${formatMoney(openingCash)}</div>
        <div class="note">Hitung uang di laci, pastikan sesuai nominal di atas.</div>

        <div class="divider"></div>
        <div class="text-center">Paraf Kasir</div>
        <div class="sign-line"></div>
        <div class="text-center">(${escapeHtml(data.cashierName ?? "-")})</div>

        <div class="divider-solid"></div>
        <div class="text-center font-bold">*** BUKAN BUKTI PENJUALAN ***</div>
      </body>
    </html>
  `;
}


// HTML struk Tutup Sesi untuk window.print. Gayanya sama dengan Buka Kasir, ditambah rincian kas.
function buildShiftCloseHtml(
  data: ReceiptData,
  dateStr: string,
  brand?: ReceiptBrand | null,
): string {
  const c = data.shiftClose;
  const openingCash = data.openingCash ?? 0;
  const openedStr = c?.openedAt
    ? new Date(c.openedAt).toLocaleString("id-ID", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  const diff = c?.difference ?? 0;
  const diffLabel =
    diff === 0
      ? "PAS"
      : diff < 0
        ? `KURANG Rp ${formatMoney(Math.abs(diff))}`
        : `LEBIH Rp ${formatMoney(diff)}`;
  const row = (label: string, value: string) =>
    `<tr><td>${label}</td><td class="text-right">${value}</td></tr>`;
  return `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Tutup Sesi Kas</title>
        <style>
          body {
            font-family: "Courier New", Courier, monospace;
            font-size: 12px;
            color: #000;
            width: 58mm;
            margin: 0;
            padding: 0;
          }
          .text-center { text-align: center; }
          .text-right { text-align: right; white-space: nowrap; }
          .font-bold { font-weight: bold; }
          .divider { border-bottom: 1px dashed #000; margin: 5px 0; }
          .divider-solid { border-bottom: 2px solid #000; margin: 6px 0; }
          table { width: 100%; border-collapse: collapse; }
          td { vertical-align: top; padding: 2px 0; }
          .title-box {
            text-align: center;
            font-weight: bold;
            font-size: 18px;
            letter-spacing: 2px;
            border: 3px double #000;
            padding: 6px 0;
            margin-bottom: 8px;
          }
          .diff-box {
            text-align: center;
            font-weight: bold;
            font-size: 15px;
            border: 2px solid #000;
            padding: 6px 0;
            margin: 6px 0;
          }
          .sign-line { border-bottom: 1px solid #000; height: 38px; margin: 0 8px 2px; }
          .note { font-size: 11px; margin-top: 4px; word-break: break-word; }
          .brand-img { display: block; width: 100%; height: auto; margin: 0 auto 4px; }
        </style>
      </head>
      <body>
        ${brand ? `<img class="brand-img" src="${brand.dataUrl}" alt="" />` : ""}
        <div class="title-box">TUTUP SESI KAS</div>
        ${brand ? "" : `<div class="text-center font-bold">${escapeHtml(data.storeName || "Langitan.co")}</div>`}
        ${data.storeAddress ? `<div class="text-center">${escapeHtml(data.storeAddress)}</div>` : ""}
        ${data.storePhone ? `<div class="text-center">${escapeHtml(data.storePhone)}</div>` : ""}
        <div class="divider"></div>

        <table>
          ${row("Kasir", escapeHtml(data.cashierName ?? "-"))}
          ${openedStr ? row("Dibuka", openedStr) : ""}
          ${row("Ditutup", dateStr)}
          ${row("Status", "<b>SESI DITUTUP</b>")}
        </table>

        <div class="divider-solid"></div>
        <table>
          ${row("Modal awal", formatMoney(openingCash))}
          ${row("Penjualan tunai", formatMoney(c?.cashSales ?? 0))}
          ${row("Refund retur", `- ${formatMoney(c?.cashRefunds ?? 0)}`)}
          ${row("Kas masuk lain", `+ ${formatMoney(c?.cashIn ?? 0)}`)}
          ${row("Kas keluar lain", `- ${formatMoney(c?.cashOut ?? 0)}`)}
        </table>
        <div class="divider"></div>
        <table>
          ${row("<b>Kas seharusnya</b>", `<b>${formatMoney(c?.expectedCash ?? 0)}</b>`)}
          ${row("<b>Uang hitung</b>", `<b>${formatMoney(c?.actualCash ?? 0)}</b>`)}
        </table>
        <div class="diff-box">SELISIH: ${diffLabel}</div>
        ${c?.notes ? `<div class="note">Catatan: ${escapeHtml(c.notes)}</div>` : ""}

        <div class="divider"></div>
        <div class="text-center">Paraf Kasir</div>
        <div class="sign-line"></div>
        <div class="text-center">(${escapeHtml(data.cashierName ?? "-")})</div>

        <div class="divider-solid"></div>
        <div class="text-center font-bold">*** BUKAN BUKTI PENJUALAN ***</div>
      </body>
    </html>
  `;
}

// Jika brand ada, kepala struk memakai ikon dan tulisan merek. Jika null, nama toko sebagai teks.
export const printThermalReceipt = (
  data: ReceiptData,
  brand?: ReceiptBrand | null,
  qr?: ReceiptQr | null,
) => {
  // Iframe tersembunyi dengan ukuran kertas asli, diletakkan di luar layar (left: -9999px).
  // Ukuran 0x0 membuat Chrome melewati dialog cetak tanpa pesan error.
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.top = "0";
  iframe.style.left = "-9999px";
  iframe.style.width = "302px"; // ~80mm, cukup lebar untuk thermal 58/80mm
  iframe.style.height = "600px";
  iframe.style.border = "0";
  document.body.appendChild(iframe);


  const iframeDoc = iframe.contentWindow?.document;
  if (!iframeDoc) {
    console.warn("[printLogic] iframeDoc null — dibatalkan sebelum sempat mencetak");
    document.body.removeChild(iframe);
    return;
  }

  // Pakai waktu transaksi asli bila ada (penting untuk cetak ulang), jika tidak waktu sekarang.
  const dateStr = new Date(data.createdAt ?? Date.now()).toLocaleString(
    "id-ID",
    {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    },
  );

  const discount = data.discount ?? 0;
  const tax = data.tax ?? 0;

  // Template HTML murni tanpa Tailwind untuk printer thermal 58mm, dengan font monospace sistem.
  // Struk Buka Kasir punya template sendiri (buildShiftOpenHtml).
  const htmlContent = data.kind === "shift_open"
    ? buildShiftOpenHtml(data, dateStr, brand)
    : data.kind === "shift_close"
      ? buildShiftCloseHtml(data, dateStr, brand)
      : `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Struk ${escapeHtml(data.receiptNo)}</title>
        <style>
          body {
            font-family: "Courier New", Courier, monospace;
            font-size: 12px;
            color: #000;
            width: 58mm; /* Ukuran thermal standar */
            margin: 0;
            padding: 0;
          }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .font-bold { font-weight: bold; }
          .divider { border-bottom: 1px dashed #000; margin: 5px 0; }
          table { width: 100%; border-collapse: collapse; }
          td { vertical-align: top; padding: 2px 0; }
          .item-name { display: block; margin-bottom: 2px; }
          .brand-img { display: block; width: 100%; height: auto; margin: 0 auto 4px; }
          .barcode-wrap { margin: 8px 0 2px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .barcode-text { font-size: 11px; letter-spacing: 1px; margin-bottom: 2px; }
          .promo-text { margin-top: 6px; font-size: 11px; }
          .promo-qr { display: block; width: 100%; height: auto; margin: 2px auto 0; }
          .reprint-badge {
            text-align: center;
            font-weight: bold;
            border: 1px dashed #000;
            padding: 2px 0;
            margin-bottom: 6px;
          }
        </style>
      </head>
      <body>
        ${brand ? `<img class="brand-img" src="${brand.dataUrl}" alt="" />` : ""}
        ${data.isReprint ? `<div class="reprint-badge">*** CETAK ULANG ***</div>` : ""}
        ${brand ? "" : `<div class="text-center font-bold" style="font-size: 16px;">${escapeHtml(data.storeName || "Langitan.co")}</div>`}
        ${data.storeAddress ? `<div class="text-center">${escapeHtml(data.storeAddress)}</div>` : ""}
        ${data.storePhone ? `<div class="text-center">${escapeHtml(data.storePhone)}</div>` : ""}
        ${data.headerText ? `<div class="text-center">${escapeHtml(data.headerText)}</div>` : ""}
        <div class="divider"></div>

        <table>
          <tr><td>No. Struk</td><td class="text-right">${escapeHtml(data.receiptNo)}</td></tr>
          <tr><td>Waktu</td><td class="text-right">${dateStr}</td></tr>
          <tr><td>Kasir</td><td class="text-right">${escapeHtml(data.cashierName ?? "-")}</td></tr>
          ${data.customerName ? `<tr><td>Pelanggan</td><td class="text-right">${escapeHtml(data.customerName)}</td></tr>` : ""}
          <tr><td>Metode</td><td class="text-right">${escapeHtml(formatMethod(data.method))}</td></tr>
        </table>

        <div class="divider"></div>

        <table>
          ${data.items
            .map(
              (item) => `
            <tr>
              <td colspan="3"><span class="item-name">${escapeHtml(item.name)}</span></td>
            </tr>
            <tr>
              <td>${item.qty}x</td>
              <td>${formatMoney(item.price)}</td>
              <td class="text-right">${formatMoney(item.subtotal ?? item.qty * item.price)}</td>
            </tr>
          `,
            )
            .join("")}
        </table>

        <div class="divider"></div>

        <table>
          <tr>
            <td>Subtotal</td>
            <td class="text-right">${formatMoney(data.subtotal)}</td>
          </tr>
          ${
            discount > 0
              ? `<tr><td>${escapeHtml(data.discountLabel ?? "Diskon")}</td><td class="text-right">-${formatMoney(discount)}</td></tr>`
              : ""
          }
          ${
            tax > 0
              ? `<tr><td>Pajak</td><td class="text-right">${formatMoney(tax)}</td></tr>`
              : ""
          }
          <tr>
            <td class="font-bold">Total</td>
            <td class="text-right font-bold">${formatMoney(data.total)}</td>
          </tr>
          <tr>
            <td>Bayar</td>
            <td class="text-right">${formatMoney(data.paidAmount)}</td>
          </tr>
          <tr>
            <td>Kembali</td>
            <td class="text-right">${formatMoney(data.changeAmount)}</td>
          </tr>
        </table>

        <div class="divider"></div>
        <div class="text-center">${escapeHtml(data.footerText || "Terima kasih atas kunjungan Anda")}</div>

        <div class="divider"></div>
        <div class="text-center barcode-wrap">${buildBarcodeSvgSafe(data.receiptNo)}</div>
        <div class="text-center barcode-text">${escapeHtml(data.receiptNo)}</div>
        ${qr ? `<div class="divider"></div><div class="text-center promo-text">${escapeHtml(data.promoText || DEFAULT_PROMO_TEXT)}</div><img class="promo-qr" src="${qr.dataUrl}" alt="" />` : ""}
      </body>
    </html>
  `;

  iframeDoc.open();
  iframeDoc.write(htmlContent);
  iframeDoc.close();

  // Tunggu gambar kepala struk (maks. 1,5 detik) agar logo tidak terlewat saat cetak.
  const imagesReady = Promise.race([
    Promise.all(
      Array.from(iframeDoc.images).map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) return resolve();
            img.onload = () => resolve();
            img.onerror = () => resolve();
          }),
      ),
    ),
    new Promise<void>((resolve) => setTimeout(resolve, 1500)),
  ]);

  // Tunggu sebentar agar browser selesai merender HTML, lalu cetak
  void imagesReady.then(() => setTimeout(() => {
    // Jika print() gagal (misalnya WebView Android), error tetap terlihat di console.
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch (err) {
      console.error("printThermalReceipt: window.print() gagal:", err);
    }
    // Hapus iframe setelah selesai agar tidak menumpuk di DOM
    setTimeout(() => {
      document.body.removeChild(iframe);
    }, 1000);
  }, 250));
};

// Nota A6/A5 dengan layout berbeda, memakai iframe tersembunyi yang sama.
export const printA6Nota = (data: ReceiptData, paperSize: "A6" | "A5" = "A6") => {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.top = "0";
  iframe.style.left = "-9999px";
  iframe.style.width = paperSize === "A5" ? "560px" : "397px"; // ~A5/A6 di 96dpi
  iframe.style.height = "800px";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const iframeDoc = iframe.contentWindow?.document;
  if (!iframeDoc) {
    console.warn("[printLogic] iframeDoc null — dibatalkan sebelum sempat mencetak");
    document.body.removeChild(iframe);
    return;
  }

  const dateStr = new Date(data.createdAt ?? Date.now()).toLocaleString("id-ID", {
    day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });

  const discount = data.discount ?? 0;
  const tax = data.tax ?? 0;

  // Setelan CSS sesuai ukuran kertas
  const widthStr = paperSize === "A5" ? "148mm" : "105mm";
  const heightStr = paperSize === "A5" ? "210mm" : "148mm";

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Nota ${escapeHtml(data.receiptNo)}</title>
        <style>
          @page { size: ${paperSize}; margin: 5mm; }
          body {
            font-family: Arial, Helvetica, sans-serif;
            font-size: ${paperSize === "A5" ? "12px" : "10px"};
            color: #000;
            width: ${widthStr};
            min-height: ${heightStr};
            margin: 0;
            padding: 10px;
            box-sizing: border-box;
          }
          .header { text-align: center; margin-bottom: 15px; border-bottom: 2px solid #000; padding-bottom: 10px; }
          .header h1 { margin: 0; font-size: ${paperSize === "A5" ? "24px" : "18px"}; font-weight: bold; letter-spacing: 1px; }
          .header p { margin: 3px 0 0 0; color: #333; }
          
          .info-table { width: 100%; margin-bottom: 15px; }
          .info-table td { padding: 2px 5px 2px 0; vertical-align: top; }
          .info-label { width: 80px; font-weight: bold; }
          
          .item-table { width: 100%; border-collapse: collapse; margin-bottom: 15px; }
          .item-table th { background: #f0f0f0; border: 1px solid #000; padding: 6px; text-align: left; }
          .item-table th.text-right { text-align: right; }
          .item-table td { border: 1px solid #ccc; padding: 6px; }
          .item-table td.text-right { text-align: right; }
          .item-table td.text-center { text-align: center; }
          
          .summary-table { width: 100%; max-width: 250px; margin-left: auto; border-collapse: collapse; }
          .summary-table td { padding: 4px; }
          .summary-table td.text-right { text-align: right; }
          .summary-table .font-bold { font-weight: bold; }
          .summary-table .total-row td { border-top: 1px solid #000; border-bottom: 1px solid #000; font-size: 14px; }
          
          .footer { text-align: center; margin-top: 30px; font-size: 10px; color: #555; border-top: 1px solid #ccc; padding-top: 10px; }
          .reprint-badge { text-align: center; font-weight: bold; background: #eee; padding: 4px; border-radius: 4px; margin-bottom: 10px; letter-spacing: 2px;}
        </style>
      </head>
      <body>
        ${data.isReprint ? `<div class="reprint-badge">SALINAN / CETAK ULANG</div>` : ""}
        
        <div class="header">
          <h1>${escapeHtml((data.storeName || "Langitan.co").toUpperCase())}</h1>
          ${data.storeAddress ? `<p>${escapeHtml(data.storeAddress)}</p>` : ""}
          ${data.storePhone ? `<p>${escapeHtml(data.storePhone)}</p>` : ""}
          ${data.headerText ? `<p>${escapeHtml(data.headerText)}</p>` : ""}
        </div>

        <table class="info-table">
          <tr>
            <td class="info-label">No. Nota</td><td>: ${escapeHtml(data.receiptNo)}</td>
            <td class="info-label">Kasir</td><td>: ${escapeHtml(data.cashierName ?? "-")}</td>
          </tr>
          <tr>
            <td class="info-label">Tanggal</td><td>: ${dateStr}</td>
            <td class="info-label">Metode</td><td>: ${escapeHtml(formatMethod(data.method))}</td>
          </tr>
          ${data.customerName ? `
          <tr>
            <td class="info-label">Pelanggan</td><td colspan="3">: ${escapeHtml(data.customerName)}</td>
          </tr>` : ""}
        </table>

        <table class="item-table">
          <thead>
            <tr>
              <th>Produk / Item</th>
              <th class="text-center" style="width: 50px;">Qty</th>
              <th class="text-right" style="width: 80px;">Harga</th>
              <th class="text-right" style="width: 90px;">Subtotal</th>
            </tr>
          </thead>
          <tbody>
            ${data.items.map(item => `
              <tr>
                <td>${escapeHtml(item.name)}</td>
                <td class="text-center">${item.qty}</td>
                <td class="text-right">${formatMoney(item.price)}</td>
                <td class="text-right">${formatMoney(item.subtotal ?? item.qty * item.price)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>

        <table class="summary-table">
          <tr>
            <td>Subtotal</td>
            <td class="text-right">${formatMoney(data.subtotal)}</td>
          </tr>
          ${discount > 0 ? `<tr><td>${escapeHtml(data.discountLabel ?? "Diskon")}</td><td class="text-right">-${formatMoney(discount)}</td></tr>` : ""}
          ${tax > 0 ? `<tr><td>Pajak</td><td class="text-right">${formatMoney(tax)}</td></tr>` : ""}
          <tr class="total-row">
            <td class="font-bold">Total Tagihan</td>
            <td class="text-right font-bold">${formatMoney(data.total)}</td>
          </tr>
          <tr>
            <td>Bayar</td>
            <td class="text-right">${formatMoney(data.paidAmount)}</td>
          </tr>
          <tr>
            <td>Kembalian</td>
            <td class="text-right">${formatMoney(data.changeAmount)}</td>
          </tr>
        </table>

        <div class="footer">
          <p>${escapeHtml(data.footerText || "Terima kasih atas kunjungan Anda")}</p>
        </div>
      </body>
    </html>
  `;

  iframeDoc.open();
  iframeDoc.write(htmlContent);
  iframeDoc.close();

  setTimeout(() => {
    // Sama seperti printThermalReceipt(): error print ditampilkan di console.
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch (err) {
      console.error("printA6Nota: window.print() gagal:", err);
    }
    setTimeout(() => {
      document.body.removeChild(iframe);
    }, 1000);
  }, 250);
};

// Halaman tes print untuk printer bertipe "browser" (jaringan atau USB yang didaftarkan di OS).
// Mekanismenya sama dengan printThermalReceipt() (iframe tersembunyi + window.print()), isinya halaman tes.
export const printBrowserTestPage = (storeName: string, printerLabel: string) => {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.top = "0";
  iframe.style.left = "-9999px";
  iframe.style.width = "302px";
  iframe.style.height = "400px";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const iframeDoc = iframe.contentWindow?.document;
  if (!iframeDoc) {
    console.warn("[printLogic] iframeDoc null — tes print dibatalkan");
    document.body.removeChild(iframe);
    return;
  }

  const dateStr = new Date().toLocaleString("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Tes Print</title>
        <style>
          body {
            font-family: "Courier New", Courier, monospace;
            font-size: 12px;
            color: #000;
            width: 58mm;
            margin: 0;
            padding: 0;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          .divider { border-bottom: 1px dashed #000; margin: 5px 0; }
        </style>
      </head>
      <body>
        <div class="text-center font-bold" style="font-size: 16px;">${escapeHtml(storeName || "Langitan.co")}</div>
        <div class="divider"></div>
        <div class="text-center font-bold">*** TES PRINT ***</div>
        <div class="divider"></div>
        <div>Printer: ${escapeHtml(printerLabel)}</div>
        <div>Waktu: ${dateStr}</div>
        <div class="divider"></div>
        <div class="text-center">Kalau halaman ini tercetak rapi,</div>
        <div class="text-center">printer sudah terhubung dengan benar.</div>
      </body>
    </html>
  `;

  iframeDoc.open();
  iframeDoc.write(htmlContent);
  iframeDoc.close();

  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch (err) {
      console.error("printBrowserTestPage: window.print() gagal:", err);
    }
    setTimeout(() => {
      document.body.removeChild(iframe);
    }, 1000);
  }, 250);
};

// generateReceiptImage() merender struk jadi JPEG untuk dibagikan lewat WhatsApp (PRD §4.7).
// Hasilnya file gambar, bukan kertas. Elemen dirender off-screen (bukan display:none, karena
// html-to-image tidak bisa merender elemen tanpa ukuran layout). html-to-image di-import dinamis
// supaya fungsi cetak tidak ikut memuat bundel itu.

/** Render data jadi JPEG (Blob) untuk struk digital. Lebar tetap 380px agar konsisten di WhatsApp. */
export async function generateReceiptImage(data: ReceiptData): Promise<Blob> {
  if (typeof document === "undefined") {
    throw new Error("generateReceiptImage() hanya bisa dipanggil di browser.");
  }

  const { toJpeg } = await import("html-to-image");

  const container = buildShareReceiptElement(data);
  document.body.appendChild(container);

  try {
    // Dua frame agar elemen yang baru ditempel (termasuk font) selesai di-render sebelum diukur.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

    const dataUrl = await toJpeg(container, {
      backgroundColor: "#ffffff",
      pixelRatio: 2,
      quality: 0.92,
      cacheBust: true,
    });

    const response = await fetch(dataUrl);
    return await response.blob();
  } finally {
    document.body.removeChild(container);
  }
}

/** Bangun elemen off-screen untuk di-snapshot `generateReceiptImage()`. */
function buildShareReceiptElement(data: ReceiptData): HTMLDivElement {
  const dateStr = new Date(data.createdAt ?? Date.now()).toLocaleString("id-ID", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const discount = data.discount ?? 0;
  const tax = data.tax ?? 0;

  const itemsHtml = data.items
    .map(
      (item) => `
      <tr>
        <td colspan="3" style="padding-top:6px;font-weight:600;">${escapeHtml(item.name)}</td>
      </tr>
      <tr>
        <td style="padding:0 0 6px;color:#52525b;">${item.qty} x ${formatMoney(item.price)}</td>
        <td></td>
        <td style="padding:0 0 6px;text-align:right;">${formatMoney(item.subtotal ?? item.qty * item.price)}</td>
      </tr>`,
    )
    .join("");

  const container = document.createElement("div");
  // Off-screen, BUKAN display:none — lihat catatan di atas fungsi ini.
  container.style.cssText =
    "position:fixed;top:0;left:-9999px;width:380px;background:#ffffff;";
  container.innerHTML = `
    <div style="width:380px;padding:24px;font-family:'Courier New',Courier,monospace;color:#18181b;box-sizing:border-box;">
      ${
        data.isReprint
          ? `<div style="text-align:center;font-weight:bold;border:1px dashed #18181b;padding:4px 0;margin-bottom:10px;">*** CETAK ULANG ***</div>`
          : ""
      }
      <div style="text-align:center;font-weight:bold;font-size:20px;letter-spacing:0.5px;">${escapeHtml((data.storeName || "Langitan.co").toUpperCase())}</div>
      ${data.storeAddress ? `<div style="text-align:center;font-size:12px;color:#52525b;">${escapeHtml(data.storeAddress)}</div>` : ""}
      ${data.storePhone ? `<div style="text-align:center;font-size:12px;color:#52525b;margin-bottom:14px;">${escapeHtml(data.storePhone)}</div>` : ""}
      ${data.headerText ? `<div style="text-align:center;font-size:12px;color:#52525b;margin-bottom:14px;">${escapeHtml(data.headerText)}</div>` : ""}
      <div style="border-top:1px dashed #a1a1aa;margin:10px 0;"></div>
      <table style="width:100%;font-size:13px;border-collapse:collapse;">
        <tr><td style="padding:2px 0;">No. Struk</td><td style="text-align:right;">${escapeHtml(data.receiptNo)}</td></tr>
        <tr><td style="padding:2px 0;">Waktu</td><td style="text-align:right;">${dateStr}</td></tr>
        <tr><td style="padding:2px 0;">Kasir</td><td style="text-align:right;">${escapeHtml(data.cashierName ?? "-")}</td></tr>
        ${
          data.customerName
            ? `<tr><td style="padding:2px 0;">Pelanggan</td><td style="text-align:right;">${escapeHtml(data.customerName)}</td></tr>`
            : ""
        }
        <tr><td style="padding:2px 0;">Metode</td><td style="text-align:right;">${escapeHtml(formatMethod(data.method))}</td></tr>
      </table>
      <div style="border-top:1px dashed #a1a1aa;margin:10px 0;"></div>
      <table style="width:100%;font-size:13px;border-collapse:collapse;">${itemsHtml}</table>
      <div style="border-top:1px dashed #a1a1aa;margin:10px 0;"></div>
      <table style="width:100%;font-size:13px;border-collapse:collapse;">
        <tr><td style="padding:2px 0;">Subtotal</td><td style="text-align:right;">${formatMoney(data.subtotal)}</td></tr>
        ${discount > 0 ? `<tr><td style="padding:2px 0;">${escapeHtml(data.discountLabel ?? "Diskon")}</td><td style="text-align:right;">-${formatMoney(discount)}</td></tr>` : ""}
        ${tax > 0 ? `<tr><td style="padding:2px 0;">Pajak</td><td style="text-align:right;">${formatMoney(tax)}</td></tr>` : ""}
        <tr><td style="padding:6px 0 2px;font-weight:bold;">Total</td><td style="padding:6px 0 2px;text-align:right;font-weight:bold;">${formatMoney(data.total)}</td></tr>
        <tr><td style="padding:2px 0;">Bayar</td><td style="text-align:right;">${formatMoney(data.paidAmount)}</td></tr>
        <tr><td style="padding:2px 0;">Kembali</td><td style="text-align:right;">${formatMoney(data.changeAmount)}</td></tr>
      </table>
      <div style="border-top:1px dashed #a1a1aa;margin:10px 0;"></div>
      <div style="text-align:center;font-size:12px;color:#52525b;">${escapeHtml(data.footerText || "Terima kasih atas kunjungan Anda")}</div>
    </div>
  `;

  return container;
}

/** Hasil `shareReceiptViaWhatsApp()` — dipakai UI pemanggil untuk pesan status. */
export interface ShareReceiptResult {
  /**
   * "web-share" = berhasil lewat Web Share API (`navigator.share`) dengan
   * file gambar terlampir langsung — pengguna tinggal pilih WhatsApp di
   * sheet share bawaan OS/browser. Umumnya tersedia di HP (Android/iOS
   * Chrome/Safari), termasuk device kasir kalau pakai tablet/HP.
   *
   * "download-fallback" = Web Share API dengan file TIDAK tersedia (paling
   * umum: browser desktop). Gambar diunduh otomatis ke device, lalu tab
   * WhatsApp Web/`wa.me` dibuka dengan teks siap-kirim — kasir WAJIB
   * melampirkan file yang baru terunduh secara manual. Ini keterbatasan
   * `wa.me` sendiri (URL scheme resminya cuma menerima parameter teks,
   * tidak ada parameter attachment file) — bukan bug di fungsi ini.
   */
  method: "web-share" | "download-fallback";
}

/**
 * Ubah nomor HP Indonesia ke format yang diterima `wa.me` (`62xxxxxxxxxx`,
 * tanpa `+`/spasi/strip). "0812..." → "62812...", "+62812..."/"62812..." →
 * dipakai apa adanya (setelah dibuang karakter non-digit).
 */
function sanitizeIndonesianWaNumber(rawPhone: string): string {
  const digitsOnly = rawPhone.replace(/\D/g, "");
  if (digitsOnly.startsWith("62")) return digitsOnly;
  if (digitsOnly.startsWith("0")) return `62${digitsOnly.slice(1)}`;
  return digitsOnly;
}

/** Kirim struk digital ke WhatsApp: Web Share API jika bisa, kalau tidak unduh gambar lalu buka wa.me. customerPhone opsional. */
export async function shareReceiptViaWhatsApp(
  data: ReceiptData,
  customerPhone?: string | null,
): Promise<ShareReceiptResult> {
  const blob = await generateReceiptImage(data);
  const safeReceiptNo = data.receiptNo.replace(/[\\/:*?"<>|]/g, "-");
  const fileName = `Struk-${safeReceiptNo}.jpg`;
  const file = new File([blob], fileName, { type: "image/jpeg" });
  // Caption memakai nama toko dari settings, bukan teks tetap.
  const caption = `Struk pembelian ${data.storeName || "Langitan.co"} No. ${data.receiptNo}. ${data.footerText || "Terima kasih atas kunjungan Anda"}!`;

  // canShare dengan files belum ada di semua versi lib.dom TypeScript, jadi dicek dengan optional chaining.
  const nav = navigator as Navigator & {
    canShare?: (shareData?: { files?: File[] }) => boolean;
    share?: (shareData: { files?: File[]; text?: string; title?: string }) => Promise<void>;
  };

  if (nav.canShare && nav.share && nav.canShare({ files: [file] })) {
    await nav.share({ files: [file], text: caption, title: `Struk ${data.receiptNo}` });
    return { method: "web-share" };
  }

  // Fallback: unduh JPEG lewat <a download> sementara.
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke ditunda: beberapa browser masih memakai blob URL walau elemen <a> sudah dibuang.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

  const phoneDigits = customerPhone ? sanitizeIndonesianWaNumber(customerPhone) : "";
  const waBase = phoneDigits ? `https://wa.me/${phoneDigits}` : "https://wa.me/";
  const waCaption = `${caption} (gambar struk sudah terunduh ke perangkat ini, mohon dilampirkan manual)`;
  window.open(`${waBase}?text=${encodeURIComponent(waCaption)}`, "_blank", "noopener,noreferrer");

  return { method: "download-fallback" };
}