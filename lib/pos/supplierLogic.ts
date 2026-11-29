// lib/pos/supplierLogic.ts
// Logika murni pemasok, utang, dan pesanan pembelian (tanpa React/Supabase).

export type BillStatus = "LUNAS" | "JATUH_TEMPO" | "BELUM_LUNAS";

export interface BillLike {
  amount: number;
  paid_amount: number;
  due_date: string | null;
}

export function billRemaining(bill: BillLike): number {
  return Math.max(bill.amount - bill.paid_amount, 0);
}

/** `todayKey` berformat YYYY-MM-DD (tanggal WIB). Tanggal jatuh tempo dibandingkan sebagai teks. */
export function billStatus(bill: BillLike, todayKey: string): BillStatus {
  if (billRemaining(bill) <= 0) return "LUNAS";
  if (bill.due_date && bill.due_date < todayKey) return "JATUH_TEMPO";
  return "BELUM_LUNAS";
}

export interface BillSummary {
  outstanding: number;
  overdue: number;
  openCount: number;
}

export function summarizeBills(bills: BillLike[], todayKey: string): BillSummary {
  let outstanding = 0;
  let overdue = 0;
  let openCount = 0;

  for (const bill of bills) {
    const remaining = billRemaining(bill);
    if (remaining <= 0) continue;
    outstanding += remaining;
    openCount += 1;
    if (billStatus(bill, todayKey) === "JATUH_TEMPO") overdue += remaining;
  }

  return { outstanding, overdue, openCount };
}

export interface PoLineLike {
  qty_ordered: number;
  unit_cost: number | null;
}

/** Total pesanan. `hasUnknownCost` bila ada baris tanpa harga beli. */
export function purchaseOrderTotal(lines: PoLineLike[]): { total: number; hasUnknownCost: boolean } {
  let total = 0;
  let hasUnknownCost = false;
  for (const line of lines) {
    if (line.unit_cost === null) {
      hasUnknownCost = true;
      continue;
    }
    total += line.qty_ordered * line.unit_cost;
  }
  return { total, hasUnknownCost };
}

/** Jumlah hari dari `todayKey` ke tanggal kedaluwarsa. Negatif = sudah lewat. */
export function daysUntilExpiry(expiresOn: string, todayKey: string): number {
  const toUtc = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(expiresOn) - toUtc(todayKey)) / 86_400_000);
}
