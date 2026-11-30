"use client";

// app/components/stok/PemasokModule.tsx
// Tab "Pemasok & Utang" di menu Stok: data pemasok, tagihan (utang), dan pesanan pembelian.
// Semua penulisan lewat RPC (migration 063). Izin dicek di server.

import { useMemo, useState } from "react";
import { CheckCircle2, Plus, X } from "lucide-react";
import { useProducts } from "@/hooks/useProducts";
import { useBranchScope } from "@/hooks/useActiveBranch";
import { useSuppliers } from "@/hooks/useSuppliers";
import { dateKey } from "@/lib/pos/dateRange";
import { formatRupiah } from "@/lib/pos/cartLogic";
import {
  billRemaining,
  billStatus,
  purchaseOrderTotal,
  summarizeBills,
  type BillStatus,
} from "@/lib/pos/supplierLogic";
import {
  cancelPurchaseOrder,
  payBill,
  receivePurchaseOrder,
  createPurchaseOrder,
  recordBill,
  saveSupplier,
  type PurchaseOrder,
  type Supplier,
  type SupplierBill,
} from "@/lib/pos/supplierApi";
import type { ProductWithCategory } from "@/hooks/useProducts";
import TabSwitcher from "@/app/components/ui/TabSwitcher";
import Button from "@/app/components/ui/Button";
import IconButton from "@/app/components/ui/IconButton";
import Modal from "@/app/components/ui/Modal";
import Input from "@/app/components/ui/Input";
import Select from "@/app/components/ui/Select";

type Section = "pemasok" | "utang" | "po";

const SECTION_TABS: { key: Section; label: string }[] = [
  { key: "pemasok", label: "Pemasok" },
  { key: "utang", label: "Utang" },
  { key: "po", label: "Pesanan Pembelian" },
];

const thClass =
  "px-4 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500";

const STATUS_LABEL: Record<BillStatus, string> = {
  LUNAS: "Lunas",
  JATUH_TEMPO: "Jatuh tempo",
  BELUM_LUNAS: "Belum lunas",
};

const STATUS_CLASS: Record<BillStatus, string> = {
  LUNAS: "border-lco-teal/40 text-lco-teal",
  JATUH_TEMPO: "border-lco-coral/40 text-lco-coral",
  BELUM_LUNAS: "border-lco-mustard/40 text-lco-mustard",
};

const PO_STATUS_LABEL: Record<PurchaseOrder["status"], string> = {
  OPEN: "Menunggu",
  RECEIVED: "Diterima",
  CANCELLED: "Dibatalkan",
};

function errorText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return <p className="text-xs text-lco-coral">{message}</p>;
}

function DoneBox({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-md border border-lco-teal/30 bg-lco-teal/10 p-3 text-xs text-lco-teal">
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {text}
      </div>
      <Button type="button" onClick={onClose} size="md" fullWidth>
        Selesai
      </Button>
    </div>
  );
}

function ModalHeader({
  title,
  onClose,
}: {
  title: string;
  onClose: () => void;
}) {
  return (
    <div className="mb-4 flex items-center justify-between">
      <h3 className="text-base font-semibold">{title}</h3>
      <IconButton type="button" onClick={onClose} aria-label="Tutup" size="sm">
        <X className="h-4 w-4" />
      </IconButton>
    </div>
  );
}

export default function PemasokModule({
  canEdit = true,
}: {
  canEdit?: boolean;
}) {
  const [section, setSection] = useState<Section>("pemasok");
  const { branchId } = useBranchScope();
  const { suppliers, bills, orders, isLoading, error, refetch } =
    useSuppliers();
  const { products } = useProducts();

  return (
    <div className="space-y-4">
      <TabSwitcher
        tabs={SECTION_TABS}
        value={section}
        onChange={setSection}
        className="w-fit"
      />

      {error && <p className="text-xs text-lco-coral">{error}</p>}
      {isLoading && (
        <p className="text-sm text-zinc-500">Memuat data pemasok…</p>
      )}
      {!canEdit && !isLoading && (
        <p className="text-xs text-zinc-500">
          Anda hanya bisa melihat data ini.
        </p>
      )}

      {/* Fieldset yang dinonaktifkan membuat semua tombol dan input di dalamnya ikut nonaktif. */}
      <fieldset disabled={!canEdit} className="contents">
        {!isLoading && section === "pemasok" && (
          <SupplierSection suppliers={suppliers} onChanged={refetch} />
        )}
        {!isLoading && section === "utang" && (
          <BillSection
            bills={bills}
            suppliers={suppliers}
            branchId={branchId}
            onChanged={refetch}
          />
        )}
        {!isLoading && section === "po" && (
          <PurchaseOrderSection
            orders={orders}
            suppliers={suppliers}
            products={products}
            branchId={branchId}
            onChanged={refetch}
          />
        )}
      </fieldset>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Pemasok
// ─────────────────────────────────────────────────────────────

function SupplierSection({
  suppliers,
  onChanged,
}: {
  suppliers: Supplier[];
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-zinc-500">
          Data pemasok dipakai di tagihan dan pesanan pembelian.
        </p>
        <Button type="button" size="lg" onClick={() => setEditing("new")}>
          <Plus className="h-3.5 w-3.5" />
          Tambah Pemasok
        </Button>
      </div>

      {suppliers.length === 0 ? (
        <div className="flex min-h-32 items-center justify-center rounded-xl border border-zinc-200 text-sm text-zinc-500 dark:border-zinc-800">
          Belum ada pemasok.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
              <tr>
                <th className={thClass}>Nama</th>
                <th className={thClass}>Telepon</th>
                <th className={thClass}>Alamat</th>
                <th className={thClass} />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
              {suppliers.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-3 font-medium">{s.name}</td>
                  <td className="px-4 py-3 text-xs">{s.phone ?? "-"}</td>
                  <td className="px-4 py-3 text-xs">{s.address ?? "-"}</td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setEditing(s)}
                    >
                      Ubah
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <SupplierFormModal
          supplier={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function SupplierFormModal({
  supplier,
  onClose,
  onSaved,
}: {
  supplier: Supplier | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(supplier?.name ?? "");
  const [phone, setPhone] = useState(supplier?.phone ?? "");
  const [address, setAddress] = useState(supplier?.address ?? "");
  const [notes, setNotes] = useState(supplier?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!name.trim()) return setError("Nama pemasok wajib diisi.");
    setBusy(true);
    try {
      await saveSupplier({
        id: supplier?.id ?? null,
        name,
        phone,
        address,
        notes,
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, "Gagal menyimpan pemasok."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <ModalHeader
        title={supplier ? "Ubah Pemasok" : "Tambah Pemasok"}
        onClose={onClose}
      />
      <div className="space-y-3">
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Nama</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
          />
        </label>
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Telepon (opsional)</span>
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Alamat (opsional)</span>
          <Input value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Catatan (opsional)</span>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <FormError message={error} />
        <div className="flex gap-3 pt-1">
          <Button
            type="button"
            onClick={onClose}
            disabled={busy}
            variant="secondary"
            size="md"
            className="flex-1"
          >
            Batal
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={busy}
            size="md"
            className="flex-1"
          >
            Simpan
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────
// Utang (tagihan pemasok)
// ─────────────────────────────────────────────────────────────

function BillSection({
  bills,
  suppliers,
  branchId,
  onChanged,
}: {
  bills: SupplierBill[];
  suppliers: Supplier[];
  branchId: string | null;
  onChanged: () => void;
}) {
  const today = dateKey(new Date());
  const summary = useMemo(() => summarizeBills(bills, today), [bills, today]);
  const [creating, setCreating] = useState(false);
  const [paying, setPaying] = useState<SupplierBill | null>(null);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Total utang
          </p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums">
            {formatRupiah(summary.outstanding)}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Sudah jatuh tempo
          </p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-lco-coral">
            {formatRupiah(summary.overdue)}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Tagihan terbuka
          </p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums">
            {summary.openCount}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-zinc-500">
          Pembayaran utang tidak mengurangi kas laci dan tidak masuk Laba Rugi.
        </p>
        <Button
          type="button"
          size="lg"
          onClick={() => setCreating(true)}
          disabled={suppliers.length === 0}
        >
          <Plus className="h-3.5 w-3.5" />
          Catat Tagihan
        </Button>
      </div>

      {bills.length === 0 ? (
        <div className="flex min-h-32 items-center justify-center rounded-xl border border-zinc-200 text-sm text-zinc-500 dark:border-zinc-800">
          Belum ada tagihan.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
              <tr>
                <th className={thClass}>Pemasok</th>
                <th className={thClass}>No. Tagihan</th>
                <th className={thClass}>Tanggal</th>
                <th className={thClass}>Jatuh Tempo</th>
                <th className={`${thClass} text-right`}>Nominal</th>
                <th className={`${thClass} text-right`}>Sisa</th>
                <th className={thClass}>Status</th>
                <th className={thClass} />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
              {bills.map((bill) => {
                const remaining = billRemaining(bill);
                const status = billStatus(bill, today);
                return (
                  <tr key={bill.id}>
                    <td className="px-4 py-3 font-medium">
                      {bill.supplier_name}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {bill.bill_no ?? "-"}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {bill.bill_date}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {bill.due_date ?? "-"}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                      {formatRupiah(bill.amount)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                      {formatRupiah(remaining)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STATUS_CLASS[status]}`}
                      >
                        {STATUS_LABEL[status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {remaining > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setPaying(bill)}
                        >
                          Bayar
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <BillFormModal
          suppliers={suppliers}
          branchId={branchId}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            onChanged();
          }}
        />
      )}
      {paying && (
        <PayBillModal
          bill={paying}
          onClose={() => setPaying(null)}
          onPaid={() => {
            setPaying(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function BillFormModal({
  suppliers,
  branchId,
  onClose,
  onSaved,
}: {
  suppliers: Supplier[];
  branchId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = dateKey(new Date());
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id ?? "");
  const [billNo, setBillNo] = useState("");
  const [billDate, setBillDate] = useState(today);
  const [dueDate, setDueDate] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    const value = Number(amount);
    if (!supplierId) return setError("Pilih pemasok.");
    if (!Number.isInteger(value) || value <= 0)
      return setError("Nominal harus angka bulat lebih dari 0.");
    setBusy(true);
    try {
      await recordBill({
        supplierId,
        billNo,
        billDate,
        dueDate: dueDate || null,
        amount: value,
        note,
        branchId,
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, "Gagal mencatat tagihan."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <ModalHeader title="Catat Tagihan Pemasok" onClose={onClose} />
      <div className="space-y-3">
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Pemasok</span>
          <Select
            fullWidth
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">
              No. tagihan (opsional)
            </span>
            <Input value={billNo} onChange={(e) => setBillNo(e.target.value)} />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">Nominal (Rp)</span>
            <Input
              type="number"
              min={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">Tanggal tagihan</span>
            <Input
              type="date"
              value={billDate}
              onChange={(e) => setBillDate(e.target.value)}
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">
              Jatuh tempo (opsional)
            </span>
            <Input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </label>
        </div>
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Catatan (opsional)</span>
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <FormError message={error} />
        <div className="flex gap-3 pt-1">
          <Button
            type="button"
            onClick={onClose}
            disabled={busy}
            variant="secondary"
            size="md"
            className="flex-1"
          >
            Batal
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={busy}
            size="md"
            className="flex-1"
          >
            Simpan
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PayBillModal({
  bill,
  onClose,
  onPaid,
}: {
  bill: SupplierBill;
  onClose: () => void;
  onPaid: () => void;
}) {
  const remaining = billRemaining(bill);
  const [amount, setAmount] = useState(String(remaining));
  const [method, setMethod] = useState("TRANSFER");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setError(null);
    const value = Number(amount);
    if (!Number.isInteger(value) || value <= 0)
      return setError("Nominal harus angka bulat lebih dari 0.");
    if (value > remaining)
      return setError(`Melebihi sisa tagihan (${formatRupiah(remaining)}).`);
    setBusy(true);
    try {
      await payBill({ billId: bill.id, amount: value, method, note });
      setDone(true);
    } catch (err) {
      setError(errorText(err, "Gagal mencatat pembayaran."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <ModalHeader title="Bayar Tagihan" onClose={onClose} />
      {done ? (
        <DoneBox
          text={`Pembayaran ${bill.supplier_name} tercatat.`}
          onClose={onPaid}
        />
      ) : (
        <div className="space-y-3">
          <div className="space-y-1 rounded-md border border-zinc-200 p-3 text-xs dark:border-zinc-800">
            <div className="flex justify-between">
              <span className="text-zinc-500">Pemasok</span>
              <span>{bill.supplier_name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Sisa tagihan</span>
              <span className="font-mono font-semibold">
                {formatRupiah(remaining)}
              </span>
            </div>
          </div>
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">
              Nominal dibayar (Rp, boleh sebagian)
            </span>
            <Input
              type="number"
              min={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">Metode</span>
            <Select
              fullWidth
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              <option value="TRANSFER">Transfer</option>
              <option value="CASH">Tunai</option>
              <option value="DIGITAL">Digital</option>
              <option value="OTHER">Lainnya</option>
            </Select>
          </label>
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">Catatan (opsional)</span>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <FormError message={error} />
          <div className="flex gap-3 pt-1">
            <Button
              type="button"
              onClick={onClose}
              disabled={busy}
              variant="secondary"
              size="md"
              className="flex-1"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={submit}
              disabled={busy}
              size="md"
              className="flex-1"
            >
              Bayar
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────
// Pesanan pembelian
// ─────────────────────────────────────────────────────────────

function PurchaseOrderSection({
  orders,
  suppliers,
  products,
  branchId,
  onChanged,
}: {
  orders: PurchaseOrder[];
  suppliers: Supplier[];
  products: ProductWithCategory[];
  branchId: string | null;
  onChanged: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null);
  const [cancelling, setCancelling] = useState<PurchaseOrder | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-zinc-500">
          Menerima pesanan otomatis mencatat barang masuk dan, bila diisi,
          tagihan utang.
        </p>
        <Button
          type="button"
          size="lg"
          onClick={() => setCreating(true)}
          disabled={suppliers.length === 0}
        >
          <Plus className="h-3.5 w-3.5" />
          Pesanan Baru
        </Button>
      </div>

      {orders.length === 0 ? (
        <div className="flex min-h-32 items-center justify-center rounded-xl border border-zinc-200 text-sm text-zinc-500 dark:border-zinc-800">
          Belum ada pesanan pembelian.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
              <tr>
                <th className={thClass}>No. PO</th>
                <th className={thClass}>Pemasok</th>
                <th className={thClass}>Tanggal</th>
                <th className={thClass}>Estimasi</th>
                <th className={`${thClass} text-right`}>Total</th>
                <th className={thClass}>Status</th>
                <th className={thClass} />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
              {orders.map((po) => {
                const totals = purchaseOrderTotal(
                  po.items.map((i) => ({
                    qty_ordered: i.qty_ordered,
                    unit_cost: i.unit_cost,
                  })),
                );
                return (
                  <tr key={po.id}>
                    <td className="px-4 py-3 font-mono text-xs">{po.po_no}</td>
                    <td className="px-4 py-3 font-medium">
                      {po.supplier_name}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {po.order_date}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {po.expected_date ?? "-"}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                      {formatRupiah(totals.total)}
                      {totals.hasUnknownCost && (
                        <span className="block text-[10px] text-lco-mustard">
                          harga belum lengkap
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {PO_STATUS_LABEL[po.status]}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {po.status === "OPEN" && (
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => setCancelling(po)}
                          >
                            Batalkan
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => setReceiving(po)}
                          >
                            Terima
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <PurchaseOrderFormModal
          suppliers={suppliers}
          products={products}
          branchId={branchId}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            onChanged();
          }}
        />
      )}
      {receiving && (
        <ReceivePurchaseOrderModal
          po={receiving}
          onClose={() => setReceiving(null)}
          onReceived={() => {
            setReceiving(null);
            onChanged();
          }}
        />
      )}
      {cancelling && (
        <CancelPurchaseOrderModal
          po={cancelling}
          onClose={() => setCancelling(null)}
          onCancelled={() => {
            setCancelling(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

type DraftLine = {
  productId: string;
  name: string;
  qty: string;
  unitCost: string;
};

function PurchaseOrderFormModal({
  suppliers,
  products,
  branchId,
  onClose,
  onSaved,
}: {
  suppliers: Supplier[];
  products: ProductWithCategory[];
  branchId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = dateKey(new Date());
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id ?? "");
  const [orderDate, setOrderDate] = useState(today);
  const [expectedDate, setExpectedDate] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [pickId, setPickId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdNo, setCreatedNo] = useState<string | null>(null);

  const stockProducts = useMemo(
    () => products.filter((p) => !p.is_service),
    [products],
  );

  const addLine = () => {
    const product = stockProducts.find((p) => p.id === pickId);
    if (!product || lines.some((l) => l.productId === product.id)) return;
    setLines((prev) => [
      ...prev,
      { productId: product.id, name: product.name, qty: "1", unitCost: "" },
    ]);
    setPickId("");
  };

  const submit = async () => {
    setError(null);
    if (!supplierId) return setError("Pilih pemasok.");
    if (lines.length === 0) return setError("Tambahkan minimal satu produk.");
    const items: { productId: string; qty: number; unitCost: number | null }[] =
      [];
    for (const line of lines) {
      const qty = Number(line.qty);
      if (!Number.isInteger(qty) || qty <= 0)
        return setError(
          `Jumlah "${line.name}" harus angka bulat lebih dari 0.`,
        );
      const cost = line.unitCost.trim() === "" ? null : Number(line.unitCost);
      if (cost !== null && (!Number.isInteger(cost) || cost < 0))
        return setError(`Harga beli "${line.name}" tidak valid.`);
      items.push({ productId: line.productId, qty, unitCost: cost });
    }
    setBusy(true);
    try {
      const result = await createPurchaseOrder({
        supplierId,
        branchId,
        orderDate,
        expectedDate: expectedDate || null,
        note,
        items,
      });
      setCreatedNo(result.po_no);
    } catch (err) {
      setError(errorText(err, "Gagal membuat pesanan."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal size="md" layout="plain">
      <ModalHeader title="Pesanan Pembelian Baru" onClose={onClose} />
      {createdNo ? (
        <DoneBox text={`Pesanan ${createdNo} dibuat.`} onClose={onSaved} />
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">Pemasok</span>
              <Select
                fullWidth
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">Tanggal pesan</span>
              <Input
                type="date"
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">
                Estimasi tiba (opsional)
              </span>
              <Input
                type="date"
                value={expectedDate}
                onChange={(e) => setExpectedDate(e.target.value)}
              />
            </label>
          </div>

          <div className="flex gap-2">
            <Select
              fullWidth
              value={pickId}
              onChange={(e) => setPickId(e.target.value)}
            >
              <option value="">Pilih produk…</option>
              {stockProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Button
              type="button"
              size="lg"
              onClick={addLine}
              disabled={!pickId}
            >
              Tambah
            </Button>
          </div>

          {lines.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                  <tr>
                    <th className={thClass}>Produk</th>
                    <th className={`${thClass} text-right`}>Jumlah</th>
                    <th className={`${thClass} text-right`}>Harga beli (Rp)</th>
                    <th className={thClass} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
                  {lines.map((line) => (
                    <tr key={line.productId}>
                      <td className="px-4 py-2 text-xs">{line.name}</td>
                      <td className="px-4 py-2 text-right">
                        <Input
                          size="sm"
                          fullWidth={false}
                          className="w-24 text-right font-mono text-xs"
                          type="number"
                          min={1}
                          value={line.qty}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.productId === line.productId
                                  ? { ...l, qty: e.target.value }
                                  : l,
                              ),
                            )
                          }
                        />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Input
                          size="sm"
                          fullWidth={false}
                          className="w-28 text-right font-mono text-xs"
                          type="number"
                          min={0}
                          value={line.unitCost}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.productId === line.productId
                                  ? { ...l, unitCost: e.target.value }
                                  : l,
                              ),
                            )
                          }
                        />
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

          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">Catatan (opsional)</span>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <FormError message={error} />
          <div className="flex gap-3 pt-1">
            <Button
              type="button"
              onClick={onClose}
              disabled={busy}
              variant="secondary"
              size="md"
              className="flex-1"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={submit}
              disabled={busy}
              size="md"
              className="flex-1"
            >
              Simpan Pesanan
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ReceivePurchaseOrderModal({
  po,
  onClose,
  onReceived,
}: {
  po: PurchaseOrder;
  onClose: () => void;
  onReceived: () => void;
}) {
  const today = dateKey(new Date());
  const [receivedAt, setReceivedAt] = useState(today);
  const [updateCost, setUpdateCost] = useState(false);
  const [rows, setRows] = useState(
    po.items.map((item) => ({
      productId: item.product_id,
      name: item.product_name,
      hasExpiry: item.has_expiry,
      qty: String(item.qty_ordered),
      unitCost: item.unit_cost === null ? "" : String(item.unit_cost),
      expiresOn: "",
    })),
  );
  const [billNo, setBillNo] = useState("");
  const [billAmount, setBillAmount] = useState("");
  const [billDue, setBillDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const patchRow = (productId: string, patch: Partial<(typeof rows)[number]>) =>
    setRows((prev) =>
      prev.map((r) => (r.productId === productId ? { ...r, ...patch } : r)),
    );

  const submit = async () => {
    setError(null);
    const items: {
      productId: string;
      qty: number;
      unitCost: number | null;
      expiresOn: string | null;
    }[] = [];
    for (const row of rows) {
      const qty = Number(row.qty);
      if (!Number.isInteger(qty) || qty <= 0)
        return setError(`Jumlah "${row.name}" harus angka bulat lebih dari 0.`);
      const cost = row.unitCost.trim() === "" ? null : Number(row.unitCost);
      if (cost !== null && (!Number.isInteger(cost) || cost < 0))
        return setError(`Harga beli "${row.name}" tidak valid.`);
      if (row.hasExpiry && !row.expiresOn)
        return setError(`Isi tanggal kedaluwarsa "${row.name}".`);
      items.push({
        productId: row.productId,
        qty,
        unitCost: cost,
        expiresOn: row.hasExpiry ? row.expiresOn : null,
      });
    }

    const amount = billAmount.trim() === "" ? null : Number(billAmount);
    if (amount !== null && (!Number.isInteger(amount) || amount < 0))
      return setError("Nominal tagihan tidak valid.");

    setBusy(true);
    try {
      const r = await receivePurchaseOrder({
        poId: po.id,
        receivedAt,
        items,
        updateCost,
        billNo,
        billAmount: amount && amount > 0 ? amount : null,
        billDueDate: billDue || null,
      });
      setResult(
        `Pesanan ${po.po_no} diterima${r.bill_id ? ", tagihan utang dibuat" : ""}.`,
      );
    } catch (err) {
      setError(errorText(err, "Gagal menerima pesanan."));
    } finally {
      setBusy(false);
    }
  };

  const suggestedTotal = purchaseOrderTotal(
    rows.map((r) => ({
      qty_ordered: Number(r.qty) || 0,
      unit_cost: r.unitCost.trim() === "" ? null : Number(r.unitCost),
    })),
  ).total;

  return (
    <Modal size="md" layout="plain">
      <ModalHeader title={`Terima ${po.po_no}`} onClose={onClose} />
      {result ? (
        <DoneBox text={result} onClose={onReceived} />
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">Tanggal terima</span>
              <Input
                type="date"
                value={receivedAt}
                onChange={(e) => setReceivedAt(e.target.value)}
              />
            </label>
            <label className="flex items-end gap-2 pb-2 text-xs">
              <input
                type="checkbox"
                checked={updateCost}
                onChange={(e) => setUpdateCost(e.target.checked)}
              />
              Perbarui harga modal produk
            </label>
          </div>

          <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                <tr>
                  <th className={thClass}>Produk</th>
                  <th className={`${thClass} text-right`}>Jumlah</th>
                  <th className={`${thClass} text-right`}>Harga beli</th>
                  <th className={thClass}>Kedaluwarsa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
                {rows.map((row) => (
                  <tr key={row.productId}>
                    <td className="px-4 py-2 text-xs">{row.name}</td>
                    <td className="px-4 py-2 text-right">
                      <Input
                        size="sm"
                        fullWidth={false}
                        className="w-20 text-right font-mono text-xs"
                        type="number"
                        min={1}
                        value={row.qty}
                        onChange={(e) =>
                          patchRow(row.productId, { qty: e.target.value })
                        }
                      />
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Input
                        size="sm"
                        fullWidth={false}
                        className="w-24 text-right font-mono text-xs"
                        type="number"
                        min={0}
                        value={row.unitCost}
                        onChange={(e) =>
                          patchRow(row.productId, { unitCost: e.target.value })
                        }
                      />
                    </td>
                    <td className="px-4 py-2">
                      {row.hasExpiry ? (
                        <Input
                          size="sm"
                          fullWidth={false}
                          className="text-xs"
                          type="date"
                          value={row.expiresOn}
                          onChange={(e) =>
                            patchRow(row.productId, {
                              expiresOn: e.target.value,
                            })
                          }
                        />
                      ) : (
                        <span className="text-xs text-zinc-400">-</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">
                No. faktur pemasok (opsional)
              </span>
              <Input
                value={billNo}
                onChange={(e) => setBillNo(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className={`mb-1 block text-zinc-500`}>
                Nominal tagihan (kosong = tanpa tagihan)
              </span>
              <Input
                type="number"
                min={0}
                value={billAmount}
                placeholder={suggestedTotal > 0 ? String(suggestedTotal) : ""}
                onChange={(e) => setBillAmount(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">
                Jatuh tempo (opsional)
              </span>
              <Input
                type="date"
                value={billDue}
                onChange={(e) => setBillDue(e.target.value)}
              />
            </label>
          </div>

          <FormError message={error} />
          <div className="flex gap-3 pt-1">
            <Button
              type="button"
              onClick={onClose}
              disabled={busy}
              variant="secondary"
              size="md"
              className="flex-1"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={submit}
              disabled={busy}
              size="md"
              className="flex-1"
            >
              Terima Barang
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function CancelPurchaseOrderModal({
  po,
  onClose,
  onCancelled,
}: {
  po: PurchaseOrder;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!reason.trim()) return setError("Alasan pembatalan wajib diisi.");
    setBusy(true);
    try {
      await cancelPurchaseOrder(po.id, reason);
      onCancelled();
    } catch (err) {
      setError(errorText(err, "Gagal membatalkan pesanan."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <ModalHeader title={`Batalkan ${po.po_no}`} onClose={onClose} />
      <div className="space-y-3">
        <label className="block text-xs">
          <span className="mb-1 block text-zinc-500">Alasan</span>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <FormError message={error} />
        <div className="flex gap-3 pt-1">
          <Button
            type="button"
            onClick={onClose}
            disabled={busy}
            variant="secondary"
            size="md"
            className="flex-1"
          >
            Batal
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={busy}
            size="md"
            className="flex-1"
          >
            Batalkan Pesanan
          </Button>
        </div>
      </div>
    </Modal>
  );
}
