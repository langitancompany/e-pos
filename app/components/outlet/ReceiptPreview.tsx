"use client";

// Pratinjau struk di tab Format Struk (Pengaturan Outlet). Struk contoh dibangun dengan builder yang
// sama dengan cetak Bluetooth/USB (buildReceiptBytes), lalu byte-nya digambar oleh escposPreview.ts.
// Logo, tulisan merek, header, footer, lebar kertas, barcode, dan QR promosi tampil seperti di kertas.

import { useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "@/hooks/useSettings";
import {
  previewCanvasWidth,
  renderEscPosPreview,
} from "@/lib/pos/escposPreview";
import { buildReceiptBytes } from "@/lib/pos/printerConnection";
import type { ReceiptData } from "@/lib/pos/printLogic";
import { loadReceiptBrand, type ReceiptBrand } from "@/lib/pos/receiptBrand";
import {
  getReceiptPromo,
  loadReceiptQr,
  type ReceiptQr,
} from "@/lib/pos/receiptQr";

// Skala tampilan: 0,55 px layar per titik printer. Kertas 80mm tampil ±343 px, 58mm ±238 px.
const DISPLAY_SCALE = 0.55;

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export default function ReceiptPreview({
  storeName,
  address,
  phone,
  header,
  footer,
  paper,
}: {
  storeName: string;
  address: string;
  phone: string;
  header: string;
  footer: string;
  paper: "58mm" | "80mm";
}) {
  // Pengaturan global (tanpa outlet aktif): footer cadangan dan QR promosi.
  const { settings } = useSettings({ raw: true });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [brand, setBrand] = useState<ReceiptBrand | null>(null);
  const [qr, setQr] = useState<ReceiptQr | null>(null);

  // Logo merek digambar ulang dari nama toko. Ditunda sebentar supaya tidak dibuat tiap ketikan.
  const debouncedName = useDebounced(storeName.trim(), 400);
  useEffect(() => {
    let alive = true;
    void loadReceiptBrand(debouncedName).then((result) => {
      if (alive) setBrand(result);
    });
    return () => {
      alive = false;
    };
  }, [debouncedName]);

  const promo = getReceiptPromo(settings);
  useEffect(() => {
    let alive = true;
    if (!promo.promoUrl) {
      setQr(null);
      return;
    }
    void loadReceiptQr(promo.promoUrl).then((result) => {
      if (alive) setQr(result);
    });
    return () => {
      alive = false;
    };
  }, [promo.promoUrl]);

  const sample = useMemo<ReceiptData>(
    () => ({
      storeName: storeName.trim() || "Langitan.co",
      storeAddress: address.trim() || undefined,
      storePhone: phone.trim() || undefined,
      headerText: header.trim() || undefined,
      footerText: footer.trim() || settings.footerStruk,
      paperWidth: paper,
      receiptNo: "LCO-STR/26/11/000123",
      createdAt: new Date().toISOString(),
      cashierName: "Kasir Contoh",
      items: [
        { name: "Kaos Polos Cotton Combed 30s", qty: 2, price: 65_000 },
        { name: "Totebag Kanvas", qty: 1, price: 45_000 },
        { name: "Stiker Logo", qty: 3, price: 5_000 },
      ],
      subtotal: 190_000,
      total: 190_000,
      method: "CASH",
      paidAmount: 200_000,
      changeAmount: 10_000,
      promoUrl: promo.promoUrl,
      promoText: promo.promoText,
    }),
    [
      storeName,
      address,
      phone,
      header,
      footer,
      paper,
      settings.footerStruk,
      promo.promoUrl,
      promo.promoText,
    ],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      renderEscPosPreview(canvas, buildReceiptBytes(sample, brand, qr), paper);
    } catch (err) {
      console.warn("[ReceiptPreview] gagal menggambar pratinjau:", err);
    }
  }, [sample, brand, qr, paper]);

  return (
    <div className="flex h-full flex-col">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-xs font-bold text-zinc-800 dark:text-zinc-200">
          Pratinjau Struk
        </p>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
          Kertas {paper.replace("mm", " mm")}
        </span>
      </div>
      <div className="max-h-[60vh] flex-1 overflow-y-auto rounded-lg bg-zinc-100 p-4 dark:bg-zinc-900">
        <canvas
          ref={canvasRef}
          aria-label="Pratinjau struk"
          className="mx-auto block rounded-sm shadow-sm"
          style={{ width: previewCanvasWidth(paper) * DISPLAY_SCALE }}
        />
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        Contoh transaksi. Tampilan sama dengan cetakan printer Bluetooth/USB.
        Garis putus-putus adalah tempat kertas dipotong.
      </p>
    </div>
  );
}
