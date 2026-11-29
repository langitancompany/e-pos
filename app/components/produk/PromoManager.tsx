"use client";

// app/components/produk/PromoManager.tsx
// Tab Promo di menu Produk: daftar promo dan form tambah/ubah.
// Penyimpanan lewat RPC save_promo (server memeriksa izin dan nilai).

import { useState } from "react";
import { CheckCircle2, Pencil, Plus, X } from "lucide-react";
import { formatRupiah } from "@/lib/pos/cartLogic";
import {
  promoEligibility,
  type Promo,
  type PromoType,
} from "@/lib/pos/promoLogic";
import { usePromos } from "@/hooks/usePromos";
import Button from "@/app/components/ui/Button";
import IconButton from "@/app/components/ui/IconButton";
import Modal from "@/app/components/ui/Modal";
import Input from "@/app/components/ui/Input";
import Select from "@/app/components/ui/Select";

const toDateInput = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("sv-SE") : "";

const dayStartIso = (date: string) =>
  date ? new Date(`${date}T00:00:00`).toISOString() : null;

const dayEndIso = (date: string) =>
  date ? new Date(`${date}T23:59:59.999`).toISOString() : null;

function describeValue(promo: Promo) {
  return promo.type === "percent"
    ? `${promo.value}%`
    : formatRupiah(promo.value);
}

function describePeriod(promo: Promo) {
  if (!promo.starts_at && !promo.ends_at) return "Tanpa batas";
  const from = promo.starts_at ? toDateInput(promo.starts_at) : "…";
  const to = promo.ends_at ? toDateInput(promo.ends_at) : "…";
  return `${from} s/d ${to}`;
}

export default function PromoManager() {
  const { promos, isLoading, error, save } = usePromos();
  const [editing, setEditing] = useState<Promo | "new" | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-zinc-500">
          Promo otomatis dihitung di server saat transaksi disimpan. Kasir
          memilihnya di kolom Promo pada layar Kasir (mode PC).
        </p>
        <Button type="button" size="sm" onClick={() => setEditing("new")}>
          <Plus className="h-3.5 w-3.5" />
          Tambah Promo
        </Button>
      </div>

      {error && <p className="text-xs text-lco-coral">{error}</p>}

      {isLoading ? (
        <p className="text-sm text-zinc-500">Memuat promo…</p>
      ) : promos.length === 0 ? (
        <div className="flex min-h-32 items-center justify-center rounded-xl border border-zinc-200 text-sm text-zinc-500 dark:border-zinc-800">
          Belum ada promo.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
              <tr>
                {[
                  "Nama",
                  "Potongan",
                  "Min. belanja",
                  "Berlaku",
                  "Status",
                  "",
                ].map((h) => (
                  <th
                    key={h}
                    className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
              {promos.map((promo) => {
                const now = new Date();
                const live = promoEligibility(
                  promo,
                  Number.MAX_SAFE_INTEGER,
                  now,
                );
                return (
                  <tr key={promo.id}>
                    <td className="px-4 py-3 font-medium">{promo.name}</td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums">
                      {describeValue(promo)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums">
                      {promo.min_purchase > 0
                        ? formatRupiah(promo.min_purchase)
                        : "-"}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {describePeriod(promo)}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {!promo.is_active
                        ? "Nonaktif"
                        : live.ok
                          ? "Aktif"
                          : live.reason}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <IconButton
                        type="button"
                        onClick={() => setEditing(promo)}
                        aria-label="Ubah promo"
                        size="sm"
                      >
                        <Pencil className="h-4 w-4" />
                      </IconButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <PromoFormModal
          promo={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSave={save}
        />
      )}
    </div>
  );
}

function PromoFormModal({
  promo,
  onClose,
  onSave,
}: {
  promo: Promo | null;
  onClose: () => void;
  onSave: (input: {
    id?: string | null;
    name: string;
    type: PromoType;
    value: number;
    minPurchase: number;
    startsAt: string | null;
    endsAt: string | null;
    isActive: boolean;
  }) => Promise<void>;
}) {
  const [name, setName] = useState(promo?.name ?? "");
  const [type, setType] = useState<PromoType>(promo?.type ?? "percent");
  const [value, setValue] = useState(promo ? String(promo.value) : "");
  const [minPurchase, setMinPurchase] = useState(
    promo ? String(promo.min_purchase) : "0",
  );
  const [startDate, setStartDate] = useState(
    toDateInput(promo?.starts_at ?? null),
  );
  const [endDate, setEndDate] = useState(toDateInput(promo?.ends_at ?? null));
  const [isActive, setIsActive] = useState(promo?.is_active ?? true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async () => {
    setError(null);
    const numericValue = Number(value);
    const numericMin = Number(minPurchase || "0");
    if (!name.trim()) return setError("Nama promo wajib diisi.");
    if (!Number.isFinite(numericValue) || numericValue <= 0)
      return setError("Nilai promo harus lebih dari 0.");
    if (type === "percent" && numericValue > 100)
      return setError("Promo persen maksimal 100.");
    if (!Number.isFinite(numericMin) || numericMin < 0)
      return setError("Minimal belanja tidak boleh negatif.");
    if (startDate && endDate && endDate < startDate)
      return setError("Tanggal selesai harus sesudah tanggal mulai.");

    setIsSubmitting(true);
    try {
      await onSave({
        id: promo?.id ?? null,
        name: name.trim(),
        type,
        value: Math.round(numericValue),
        minPurchase: Math.round(numericMin),
        startsAt: dayStartIso(startDate),
        endsAt: dayEndIso(endDate),
        isActive,
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan promo.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal size="sm" layout="plain">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-base font-semibold">
          {promo ? "Ubah Promo" : "Tambah Promo"}
        </h3>
        <IconButton
          type="button"
          onClick={onClose}
          aria-label="Tutup"
          size="sm"
        >
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      {done ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-lco-teal/30 bg-lco-teal/10 p-3 text-xs text-lco-teal">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Promo &quot;{name}&quot; tersimpan.
          </div>
          <Button type="button" onClick={onClose} size="lg" fullWidth>
            Selesai
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">Nama promo</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">Jenis</span>
              <Select
                fullWidth
                value={type}
                onChange={(e) => setType(e.target.value as PromoType)}
              >
                <option value="percent">Persen (%)</option>
                <option value="amount">Nominal (Rp)</option>
              </Select>
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">
                {type === "percent" ? "Persen" : "Nominal"}
              </span>
              <Input
                type="number"
                min={1}
                max={type === "percent" ? 100 : undefined}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          </div>
          <label className="block text-xs">
            <span className="mb-1 block text-zinc-500">
              Minimal belanja (Rp, 0 = tanpa minimal)
            </span>
            <Input
              type="number"
              min={0}
              value={minPurchase}
              onChange={(e) => setMinPurchase(e.target.value)}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">Mulai (opsional)</span>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-zinc-500">
                Selesai (opsional)
              </span>
              <Input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            Promo aktif
          </label>
          {error && <p className="text-xs text-lco-coral">{error}</p>}
          <div className="flex gap-3 pt-1">
            <Button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              variant="secondary"
              size="sm"
              className="flex-1"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={isSubmitting}
              size="sm"
              className="flex-1"
            >
              Simpan
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
