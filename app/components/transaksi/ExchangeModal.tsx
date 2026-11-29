"use client";

// app/components/transaksi/ExchangeModal.tsx
// Tukar barang: barang yang diretur (dari panel retur) ditukar barang pengganti.
// Server menjalankan retur dan penjualan baru dalam satu transaksi (migration 065).
// Refund retur dicatat seperti retur biasa, lalu barang pengganti dibayar penuh.

import { useMemo, useState } from "react";
import { CheckCircle2, Plus, X } from "lucide-react";
import { useProducts } from "@/hooks/useProducts";
import { formatRupiah } from "@/lib/pos/cartLogic";
import { exchangeCheck, exchangeNewTotal } from "@/lib/pos/exchangeLogic";
import {
  exchangeTransaction,
  type ExchangeParams,
  type ExchangeResult,
} from "@/lib/pos/exchangeApi";
import Button from "@/app/components/ui/Button";
import IconButton from "@/app/components/ui/IconButton";
import Modal from "@/app/components/ui/Modal";
import Input from "@/app/components/ui/Input";
import Select from "@/app/components/ui/Select";

interface ExchangeModalProps {
  transactionId: string;
  returnItems: ExchangeParams["returnItems"];
  reason: string;
  onClose: () => void;
  onDone: () => void;
}

interface NewLine {
  productId: string;
  name: string;
  price: number;
  qty: number;
}

export default function ExchangeModal({
  transactionId,
  returnItems,
  reason,
  onClose,
  onDone,
}: ExchangeModalProps) {
  const { products } = useProducts();
  const [pickId, setPickId] = useState("");
  const [lines, setLines] = useState<NewLine[]>([]);
  const [method, setMethod] = useState<"CASH" | "TRANSFER">("CASH");
  const [received, setReceived] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExchangeResult | null>(null);

  const sellable = useMemo(
    () => products.filter((p) => p.is_active && !p.is_service),
    [products],
  );

  const total = exchangeNewTotal(
    lines.map((l) => ({ price: l.price, qty: l.qty })),
  );

  const addLine = () => {
    const product = sellable.find((p) => p.id === pickId);
    if (!product || lines.some((l) => l.productId === product.id)) return;
    setLines((prev) => [
      ...prev,
      {
        productId: product.id,
        name: product.name,
        price: product.sell_price,
        qty: 1,
      },
    ]);
    setPickId("");
  };

  const submit = async () => {
    setError(null);
    const receivedAmount = method === "CASH" ? Number(received) : null;
    const problem = exchangeCheck({
      returnLines: returnItems.map((i) => ({
        qty: i.qty,
        damagedQty: i.damagedQty,
      })),
      reason,
      newLines: lines.map((l) => ({ price: l.price, qty: l.qty })),
      method,
      receivedAmount:
        receivedAmount === null || received.trim() === ""
          ? null
          : receivedAmount,
    });
    if (problem) return setError(problem);

    setBusy(true);
    try {
      const res = await exchangeTransaction({
        transactionId,
        returnItems,
        reason,
        newItems: lines.map((l) => ({
          productId: l.productId,
          price: l.price,
          qty: l.qty,
        })),
        method,
        receivedAmount,
        total,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tukar barang gagal.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal size="md" layout="plain">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-base font-semibold">Tukar Barang</h3>
        <IconButton
          type="button"
          onClick={onClose}
          aria-label="Tutup"
          size="sm"
        >
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      {result ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-lco-teal/30 bg-lco-teal/10 p-3 text-xs text-lco-teal">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="space-y-1">
              <p>
                Retur {result.return.receipt_no} tercatat. Dana kembali{" "}
                {formatRupiah(result.return.refund_amount)}.
              </p>
              <p>Penjualan baru {result.sale.receipt_no} tercatat.</p>
            </div>
          </div>
          <Button type="button" onClick={onDone} size="lg" fullWidth>
            Selesai
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-zinc-500">
            Refund barang yang diretur dicatat dulu, lalu barang pengganti
            dibayar penuh. Dana refund dihitung server sesuai aturan retur.
          </p>

          <div className="flex gap-2">
            <Select
              fullWidth
              value={pickId}
              onChange={(e) => setPickId(e.target.value)}
            >
              <option value="">Pilih barang pengganti…</option>
              {sellable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {formatRupiah(p.sell_price)}
                </option>
              ))}
            </Select>
            <Button
              type="button"
              size="sm"
              onClick={addLine}
              disabled={!pickId}
            >
              <Plus className="h-3.5 w-3.5" />
              Tambah
            </Button>
          </div>

          {lines.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
                  {lines.map((line) => (
                    <tr key={line.productId}>
                      <td className="px-4 py-2 text-xs">{line.name}</td>
                      <td className="px-4 py-2 text-right">
                        <Input
                          size="sm"
                          fullWidth={false}
                          className="w-20 text-right font-mono text-xs"
                          type="number"
                          min={1}
                          value={line.qty}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.productId === line.productId
                                  ? { ...l, qty: Number(e.target.value) }
                                  : l,
                              ),
                            )
                          }
                        />
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs tabular-nums">
                        {formatRupiah(line.price * line.qty)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          className="text-xs text-lco-coral"
                          onClick={() =>
                            setLines((prev) =>
                              prev.filter(
                                (l) => l.productId !== line.productId,
                              ),
                            )
                          }
                        >
                          Hapus
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center justify-between rounded-md border border-zinc-200 p-3 text-sm dark:border-zinc-800">
            <span className="text-zinc-500">Total barang pengganti</span>
            <span className="font-mono font-semibold tabular-nums">
              {formatRupiah(total)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">Metode bayar</span>
              <Select
                fullWidth
                value={method}
                onChange={(e) =>
                  setMethod(e.target.value as "CASH" | "TRANSFER")
                }
              >
                <option value="CASH">Tunai</option>
                <option value="TRANSFER">Transfer</option>
              </Select>
            </label>
            {method === "CASH" && (
              <label className="block text-xs">
                <span className="mb-1 block text-zinc-500">
                  Uang diterima (Rp)
                </span>
                <Input
                  type="number"
                  min={0}
                  value={received}
                  onChange={(e) => setReceived(e.target.value)}
                />
              </label>
            )}
          </div>

          {error && <p className="text-xs text-lco-coral">{error}</p>}
          <div className="flex gap-3 pt-1">
            <Button
              type="button"
              onClick={onClose}
              disabled={busy}
              variant="secondary"
              size="sm"
              className="flex-1"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={submit}
              disabled={busy}
              size="sm"
              className="flex-1"
            >
              Proses Tukar Barang
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
