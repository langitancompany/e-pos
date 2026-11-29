// lib/pos/exchangeLogic.ts
// Logika murni tukar barang (tanpa React/Supabase).

export interface ExchangeLine {
  price: number;
  qty: number;
}

export interface ExchangeReturnLine {
  qty: number;
  damagedQty: number;
}

/** Total barang pengganti (tanpa pajak dan potongan). */
export function exchangeNewTotal(lines: ExchangeLine[]): number {
  return lines.reduce((sum, line) => sum + line.price * line.qty, 0);
}

export interface ExchangeCheckInput {
  returnLines: ExchangeReturnLine[];
  reason: string;
  newLines: ExchangeLine[];
  method: "CASH" | "TRANSFER";
  receivedAmount: number | null;
}

/** Pesan error pertama, atau null kalau valid. */
export function exchangeCheck(input: ExchangeCheckInput): string | null {
  const returned = input.returnLines.filter((l) => l.qty > 0);
  if (returned.length === 0) return "Pilih minimal 1 barang yang diretur.";
  for (const line of returned) {
    if (line.damagedQty < 0 || line.damagedQty > line.qty) {
      return "Jumlah rusak tidak boleh melebihi jumlah retur.";
    }
  }
  if (!input.reason.trim()) return "Alasan tukar barang wajib diisi.";
  if (input.newLines.length === 0) return "Pilih minimal 1 barang pengganti.";
  if (input.newLines.some((l) => !Number.isInteger(l.qty) || l.qty <= 0)) {
    return "Jumlah barang pengganti harus angka bulat lebih dari 0.";
  }

  const total = exchangeNewTotal(input.newLines);
  if (input.method === "CASH") {
    if (input.receivedAmount === null || input.receivedAmount < total) {
      return "Uang tunai yang diterima kurang dari total barang pengganti.";
    }
  }
  return null;
}
