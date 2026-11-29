// lib/pos/exchangeApi.ts
// Memanggil RPC exchange_transaction (migration 065): retur + penjualan pengganti dalam satu transaksi DB.

import { createClient } from "@/lib/supabase/client";

const supabase = createClient();

export interface ExchangeParams {
  transactionId: string;
  returnItems: { transactionItemId: string; qty: number; damagedQty: number }[];
  reason: string;
  newItems: { productId: string; price: number; qty: number }[];
  method: "CASH" | "TRANSFER";
  receivedAmount: number | null;
  total: number;
  notes?: string;
}

export interface ExchangeResult {
  success: boolean;
  return: { return_transaction_id: string; receipt_no: string; refund_amount: number };
  sale: { transaction_id: string; receipt_no: string };
}

export async function exchangeTransaction(params: ExchangeParams): Promise<ExchangeResult> {
  const payments = [
    {
      method: params.method,
      amount: params.total,
      received_amount: params.method === "CASH" ? params.receivedAmount : null,
      due_date: null,
    },
  ];

  const { data, error } = await supabase.rpc("exchange_transaction", {
    p_transaction_id: params.transactionId,
    p_return_items: params.returnItems.map((item) => ({
      transaction_item_id: item.transactionItemId,
      qty: item.qty,
      damaged_qty: item.damagedQty,
    })),
    p_reason: params.reason,
    p_new_items: params.newItems.map((item) => ({
      product_id: item.productId,
      qty: item.qty,
      unit_price: item.price,
      discount: 0,
      subtotal: item.price * item.qty,
    })),
    p_new_total: params.total,
    p_payments: payments,
    p_customer_phone: null,
    p_notes: params.notes ?? null,
  });

  if (error) throw new Error(error.message || "Tukar barang gagal.");
  return data as ExchangeResult;
}
