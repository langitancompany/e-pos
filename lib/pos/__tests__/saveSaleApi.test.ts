import { beforeEach, describe, expect, it, vi } from "vitest";

// Jalur idempoten createTransaction (migration 067): dengan clientId, penjualan non-Digital
// dikirim lewat RPC save_sale; kalau RPC belum ada, jatuh ke create_transaction.
const h = vi.hoisted(() => {
  type Result = { data: unknown; error: { message: string; code?: string } | null };
  const state = {
    results: [] as Result[],
    calls: [] as { name: string; args: Record<string, unknown>; signal?: AbortSignal }[],
  };
  return { state };
});

vi.mock("../../supabase/client", () => ({
  createClient: () => ({
    rpc: (name: string, args: Record<string, unknown>) => {
      const call: (typeof h.state.calls)[number] = { name, args };
      h.state.calls.push(call);
      const result = Promise.resolve(h.state.results.shift() ?? { data: null, error: null });
      return Object.assign(result, {
        abortSignal(signal: AbortSignal) {
          call.signal = signal;
          return result;
        },
      });
    },
  }),
}));

import {
  buildCreateTransactionArgs,
  createTransaction,
  type CreateTransactionParams,
} from "../transactionApi";
import type { Product } from "../types";

const item: Product = {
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
};

const cash: CreateTransactionParams = {
  items: [{ product: item, qty: 2 }],
  subtotal: 100_000,
  total: 100_000,
  paymentMethod: "CASH",
  paymentAmount: 100_000,
  receivedAmount: 100_000,
};

const ok = {
  data: {
    success: true,
    transaction_id: "trx-1",
    receipt_no: "LCO-STR/26/12/000001",
    payment_id: "pay-1",
    payments: [{ payment_id: "pay-1", method: "CASH", amount: 100_000 }],
    change_amount: 0,
  },
  error: null,
};

beforeEach(() => {
  h.state.results = [];
  h.state.calls = [];
});

describe("createTransaction dengan clientId", () => {
  it("memakai save_sale dengan argumen yang sama persis seperti create_transaction", async () => {
    h.state.results = [ok];
    const result = await createTransaction(cash, { clientId: "c-1" });

    expect(h.state.calls).toHaveLength(1);
    expect(h.state.calls[0].name).toBe("save_sale");
    expect(h.state.calls[0].args).toEqual({
      p_client_id: "c-1",
      p_args: buildCreateTransactionArgs(cash),
    });
    expect(result.receipt_no).toBe("LCO-STR/26/12/000001");
  });

  it("RPC save_sale belum ada: jatuh ke create_transaction", async () => {
    h.state.results = [
      { data: null, error: { code: "PGRST202", message: "Could not find the function e_pos.save_sale" } },
      ok,
    ];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await createTransaction(cash, { clientId: "c-1" });
    warn.mockRestore();

    expect(h.state.calls.map((c) => c.name)).toEqual(["save_sale", "create_transaction"]);
    expect(h.state.calls[1].args).toEqual(buildCreateTransactionArgs(cash));
  });

  it("penolakan server dilempar dengan kode aslinya (bukan dianggap offline)", async () => {
    h.state.results = [{ data: null, error: { code: "P0001", message: "Stok tidak cukup" } }];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(createTransaction(cash, { clientId: "c-1" })).rejects.toMatchObject({
      message: "Stok tidak cukup",
      code: "P0001",
    });
    error.mockRestore();
    expect(h.state.calls).toHaveLength(1);
  });

  it("pembayaran Digital tetap lewat create_transaction_digital", async () => {
    h.state.results = [ok];
    await createTransaction(
      { ...cash, paymentMethod: "DIGITAL", receivedAmount: undefined, digitalOrderId: "ORD-1" },
      { clientId: "c-1" },
    );
    expect(h.state.calls[0].name).toBe("create_transaction_digital");
    expect(h.state.calls[0].args.p_order_id).toBe("ORD-1");
  });

  it("timeoutMs memasang AbortSignal pada permintaan", async () => {
    h.state.results = [ok];
    await createTransaction(cash, { clientId: "c-1", timeoutMs: 5_000 });
    expect(h.state.calls[0].signal).toBeInstanceOf(AbortSignal);
  });

  it("tanpa clientId perilaku lama tidak berubah", async () => {
    h.state.results = [ok];
    await createTransaction(cash);
    expect(h.state.calls[0].name).toBe("create_transaction");
  });
});
