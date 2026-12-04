"use client";

// app/components/kasir/useKasirCheckout.ts
// ── Dipecah dari KasirModule.tsx. Jalur pembayaran Kasir: buka/tutup
// PaymentModal, simpan transaksi (tunggal & split payment), simpan struk
// terakhir, kirim WA, dan cetak struk. Alur & urutan langkah dipindah APA
// ADANYA — hanya penyusunan struk yang dipindah ke lib/pos/kasirLogic.ts.
//
// Urutan di tiap handleConfirm*: (1) tentukan nama/HP efektif, (2) resolve
// pelanggan, (3) createTransaction, (4) segarkan saldo poin, (5) susun struk,
// (6) simpan struk terakhir, (7) reset keranjang/pelanggan/diskon lewat
// `resetAfterSale`, (8) refetch stok. Gagal di langkah mana pun -> pesan
// error tampil & dilempar ulang agar PaymentModal tahu transaksi gagal.

import { useState, type Dispatch, type SetStateAction } from "react";
import type { CartItem } from "@/lib/pos/types";
import type { Customer } from "@/hooks/useCustomers";
import {
  shareReceiptViaWhatsApp,
  type ReceiptData,
} from "@/lib/pos/printLogic";
import {
  buildCreateTransactionArgs,
  createTransaction,
  validateCreateTransactionParams,
  type CreatedPayment,
  type CreateTransactionParams,
  type PaymentMethod,
  type SplitPaymentLine,
} from "@/lib/pos/transactionApi";
import { buildSaleReceipt, summarizeSplitPayment } from "@/lib/pos/kasirLogic";
import { reportNetworkFailure, reportOnline } from "@/lib/pos/offline/connection";
import { newClientId, nextOfflineReceiptNo } from "@/lib/pos/offline/deviceReceipt";
import { isNetworkError } from "@/lib/pos/offline/network";
import { offlineSaleBlockReason, splitCashChange } from "@/lib/pos/offline/offlineLogic";
import { enqueueOfflineSale } from "@/lib/pos/offline/outbox";
import { getReceiptBranding } from "./kasirReceiptBranding";
import { formatMethodLabel } from "./paymentUtils";
import type {
  KasirUser,
  OutletSettingsValue,
  PosSettings,
  PrintReceiptFn,
} from "./kasirHookTypes";

interface Params {
  cart: CartItem[];
  subtotal: number;
  discount: number;
  /** ── TAMBAHAN (062) ── Promo yang aktif untuk keranjang ini. */
  promoId?: string | null;
  promoName?: string | null;
  tax: number;
  grandTotal: number;
  pointsBeingUsed: number;
  posSettings: PosSettings;
  outlet: OutletSettingsValue;
  user: KasirUser;
  printReceipt: PrintReceiptFn;
  selectedCustomer: Customer | null;
  resolveCustomerId: (
    name?: string,
    phone?: string,
  ) => Promise<string | undefined>;
  refetchCustomers: () => void;
  refetchProducts: () => void | Promise<void>;
  /** Kosongkan keranjang, kembali ke layar Produk, lepas pelanggan & diskon manual. */
  resetAfterSale: () => void;
  setTransactionError: Dispatch<SetStateAction<string | null>>;
  /** ── TAMBAHAN (mode offline, 067) ── Status koneksi ke server saat ini. */
  isOnline: boolean;
  /** Sesi kas aktif; penjualan offline wajib masuk ke sesi ini saat dikirim nanti. */
  shiftId: string | null;
  branchId: string | null;
}

// Penyimpanan online yang menggantung lebih lama dari ini dianggap putus koneksi dan
// penjualan masuk antrean offline. Aman karena save_sale idempoten (clientId sama).
const ONLINE_SAVE_TIMEOUT_MS = 15_000;

interface SavedSale {
  receiptNo: string;
  changeAmount: number;
  paymentId: string;
  payments: CreatedPayment[];
}

export interface ConfirmPaymentExtra {
  customerName?: string;
  customerPhone?: string;
  dueDate?: string;
  // Order ID Midtrans yang sudah LUNAS dari PaymentModal (038) — server
  // memverifikasi pembayaran digital lewat ini.
  digitalOrderId?: string;
}

export interface ConfirmSplitExtra {
  customerName?: string;
  customerPhone?: string;
  // Order ID lunas untuk baris DIGITAL di split (038).
  digitalOrderId?: string;
}

export function useKasirCheckout({
  cart,
  subtotal,
  discount,
  promoId = null,
  promoName = null,
  tax,
  grandTotal,
  pointsBeingUsed,
  posSettings,
  outlet,
  user,
  printReceipt,
  selectedCustomer,
  resolveCustomerId,
  refetchCustomers,
  refetchProducts,
  resetAfterSale,
  setTransactionError,
  isOnline,
  shiftId,
  branchId,
}: Params) {
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);

  /**
   * Simpan penjualan: online lewat save_sale, atau ke antrean offline kalau server tidak
   * terjangkau (sebelum atau selama penyimpanan). Penolakan server tetap dilempar.
   */
  const saveSale = async (
    params: CreateTransactionParams,
    offline: {
      methods: PaymentMethod[];
      changeAmount: number;
      methodLabel: string;
      buildReceipt: (receiptNo: string, createdAt: string, changeAmount: number) => ReceiptData;
    },
  ): Promise<{ saved: SavedSale; createdAt: string }> => {
    const clientId = newClientId();
    const blockReason = offlineSaleBlockReason({
      methods: offline.methods,
      pointsRedeemed: params.pointsRedeemed,
      digitalOrderId: params.digitalOrderId,
    });

    if (isOnline) {
      try {
        const result = await createTransaction(params, {
          clientId,
          timeoutMs: ONLINE_SAVE_TIMEOUT_MS,
        });
        reportOnline();
        return {
          saved: {
            receiptNo: result.receipt_no,
            changeAmount: result.change_amount,
            paymentId: result.payment_id,
            payments: result.payments,
          },
          createdAt: new Date().toISOString(),
        };
      } catch (err) {
        if (!isNetworkError(err)) throw err;
        reportNetworkFailure();
        if (blockReason) {
          throw new Error(`Koneksi internet terputus. ${blockReason}`);
        }
      }
    } else if (blockReason) {
      throw new Error(blockReason);
    }

    if (!shiftId || !user?.id) {
      throw new Error("Sesi kas tidak ditemukan di perangkat ini. Sambungkan internet lalu coba lagi.");
    }

    validateCreateTransactionParams(params);
    const createdAt = new Date().toISOString();
    const receiptNo = nextOfflineReceiptNo(new Date(createdAt), outlet.timezone);
    const receipt = offline.buildReceipt(receiptNo, createdAt, offline.changeAmount);

    await enqueueOfflineSale({
      clientId,
      userId: user.id,
      cashierName: user.full_name ?? user.email ?? null,
      shiftId,
      branchId,
      receiptNo,
      createdAt,
      total: params.total,
      methodLabel: offline.methodLabel,
      args: buildCreateTransactionArgs(params),
      receipt,
    });

    return {
      saved: {
        receiptNo,
        changeAmount: offline.changeAmount,
        paymentId: clientId,
        payments: offline.methods.map((method) => ({
          payment_id: clientId,
          method,
          amount: 0,
        })),
      },
      createdAt,
    };
  };
  const [isSavingTransaction, setIsSavingTransaction] = useState(false);

  // Struk transaksi TERAKHIR yang berhasil dibayar + no. HP pelanggan, disimpan
  // di sini (bukan di PaymentModal) supaya tetap tersedia untuk
  // handleSendWhatsApp() walau PaymentModal sempat re-render. null selama
  // belum ada transaksi sukses di sesi Kasir ini.
  const [lastReceipt, setLastReceipt] = useState<ReceiptData | null>(null);
  const [lastCustomerPhone, setLastCustomerPhone] = useState<string | null>(
    null,
  );

  // Dipakai tombol "Bayar"/F8 di mode Tablet & PC — guard-nya satu tempat.
  const handleOpenPayment = () => {
    if (cart.length === 0 || isSavingTransaction) return;
    setTransactionError(null);
    setIsPaymentModalOpen(true);
  };

  const closePaymentModal = () => {
    if (!isSavingTransaction) setIsPaymentModalOpen(false);
  };

  const handleConfirmPayment = async (
    method: PaymentMethod,
    paidAmount: number,
    change: number,
    extra?: ConfirmPaymentExtra,
  ): Promise<{ paymentId: string }> => {
    if (cart.length === 0) throw new Error("Keranjang masih kosong.");
    setTransactionError(null);
    setIsSavingTransaction(true);

    try {
      // Pelanggan yang dipilih kasir jadi default, tapi nama/HP yang SEMPAT
      // diketik manual di PaymentModal (`extra`) tetap menang.
      const effectiveCustomerName =
        extra?.customerName || selectedCustomer?.name;
      const effectiveCustomerPhone =
        extra?.customerPhone || selectedCustomer?.phone || undefined;

      // Offline: pelanggan baru tidak bisa didaftarkan, cukup pelanggan yang sudah dipilih.
      const customerId = isOnline
        ? await resolveCustomerId(extra?.customerName, extra?.customerPhone)
        : selectedCustomer?.id;

      const buildReceipt = (
        receiptNo: string,
        createdAt: string,
        changeAmount: number,
      ) =>
        buildSaleReceipt({
          promoName,
          branding: getReceiptBranding(posSettings, outlet, { withPromo: true }),
          receiptNo,
          createdAt,
          cashierName: user?.full_name ?? user?.email ?? null,
          customerName: effectiveCustomerName,
          cart,
          subtotal,
          discount,
          tax,
          total: grandTotal,
          paidAmount,
          changeAmount,
          method,
        });

      const { saved, createdAt } = await saveSale(
        {
          items: cart,
          subtotal,
          discount,
          promoId,
          tax,
          total: grandTotal,
          paymentMethod: method,
          paymentAmount: paidAmount,
          receivedAmount: method === "CASH" ? paidAmount : undefined,
          customerName: effectiveCustomerName,
          customerPhone: effectiveCustomerPhone,
          dueDate: extra?.dueDate,
          customerId,
          pointsRedeemed: pointsBeingUsed,
          digitalOrderId: extra?.digitalOrderId,
        },
        {
          methods: [method],
          changeAmount: change,
          methodLabel: formatMethodLabel(method),
          buildReceipt,
        },
      );

      // Segarkan saldo poin di daftar pelanggan (server sudah memotong/menambah).
      refetchCustomers();

      const receiptData = buildReceipt(
        saved.receiptNo,
        createdAt,
        saved.changeAmount,
      );

      // Cetak otomatis dipicu PaymentModal lewat onPrint saat layar sukses
      // muncul; struk + no. HP disimpan agar "Kirim WA" tahu struk MANA.
      setLastReceipt(receiptData);
      setLastCustomerPhone(effectiveCustomerPhone ?? null);

      resetAfterSale();
      await refetchProducts();
      return { paymentId: saved.paymentId };
    } catch (err) {
      console.error("Transaction failed:", err);
      const message =
        err instanceof Error ? err.message : "Transaksi gagal disimpan.";
      setTransactionError(message);
      throw err instanceof Error ? err : new Error(message);
    } finally {
      setIsSavingTransaction(false);
    }
  };

  // Versi split payment (021, T-11 bagian 2). Alurnya sengaja semirip mungkin
  // dengan handleConfirmPayment. Bedanya: createTransaction dipanggil dengan
  // `payments` (array); `paidAmount` struk = jumlah SEMUA baris; `method` struk
  // digabung dari semua metode ("Tunai + Digital"); mengembalikan `payments`
  // (id tiap baris pembayaran), bukan `paymentId` tunggal.
  const handleConfirmSplitPayment = async (
    lines: SplitPaymentLine[],
    extra?: ConfirmSplitExtra,
  ): Promise<{ payments: CreatedPayment[] }> => {
    if (cart.length === 0) throw new Error("Keranjang masih kosong.");
    setTransactionError(null);
    setIsSavingTransaction(true);

    try {
      const effectiveCustomerName =
        extra?.customerName || selectedCustomer?.name;
      const effectiveCustomerPhone =
        extra?.customerPhone || selectedCustomer?.phone || undefined;

      const customerId = isOnline
        ? await resolveCustomerId(extra?.customerName, extra?.customerPhone)
        : selectedCustomer?.id;

      const { totalPaid, methodLabel } = summarizeSplitPayment(lines);

      const buildReceipt = (
        receiptNo: string,
        createdAt: string,
        changeAmount: number,
      ) =>
        buildSaleReceipt({
          promoName,
          branding: getReceiptBranding(posSettings, outlet, { withPromo: true }),
          receiptNo,
          createdAt,
          cashierName: user?.full_name ?? user?.email ?? null,
          customerName: effectiveCustomerName,
          cart,
          subtotal,
          discount,
          tax,
          total: grandTotal,
          paidAmount: totalPaid,
          changeAmount,
          method: methodLabel,
        });

      const { saved, createdAt } = await saveSale(
        {
          items: cart,
          subtotal,
          discount,
          promoId,
          tax,
          total: grandTotal,
          payments: lines,
          customerName: effectiveCustomerName,
          customerPhone: effectiveCustomerPhone,
          customerId,
          pointsRedeemed: pointsBeingUsed,
          digitalOrderId: extra?.digitalOrderId,
        },
        {
          methods: lines.map((line) => line.method),
          changeAmount: splitCashChange(lines),
          methodLabel,
          buildReceipt,
        },
      );

      refetchCustomers();

      const receiptData = buildReceipt(
        saved.receiptNo,
        createdAt,
        saved.changeAmount,
      );

      setLastReceipt(receiptData);
      setLastCustomerPhone(effectiveCustomerPhone ?? null);

      resetAfterSale();
      await refetchProducts();
      return { payments: saved.payments };
    } catch (err) {
      console.error("Split transaction failed:", err);
      const message =
        err instanceof Error ? err.message : "Transaksi gagal disimpan.";
      setTransactionError(message);
      throw err instanceof Error ? err : new Error(message);
    } finally {
      setIsSavingTransaction(false);
    }
  };

  // Dipanggil PaymentModal saat kasir menekan "Kirim Struk via WhatsApp" di
  // layar sukses. Pakai lastReceipt/lastCustomerPhone dari state karena
  // tombolnya baru bisa diklik SETELAH createTransaction() selesai.
  const handleSendWhatsApp = async () => {
    if (!lastReceipt) {
      throw new Error(
        "Data struk tidak ditemukan. Muat ulang halaman lalu coba lagi.",
      );
    }
    return shareReceiptViaWhatsApp(lastReceipt, lastCustomerPhone);
  };

  // Dipanggil OTOMATIS oleh PaymentModal saat layar sukses muncul, selalu ke
  // printer thermal. Aman dipanggil berulang (mis. kertas macet).
  const handlePrintReceipt = () => {
    if (!lastReceipt) return;
    // Tidak perlu await: kegagalan printer sudah terlihat dari status printer
    // di Pengaturan > Printer.
    void printReceipt(lastReceipt);
  };

  return {
    isPaymentModalOpen,
    isSavingTransaction,
    lastReceipt,
    handleOpenPayment,
    closePaymentModal,
    handleConfirmPayment,
    handleConfirmSplitPayment,
    handleSendWhatsApp,
    handlePrintReceipt,
  };
}
