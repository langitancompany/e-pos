// lib/pos/supplierApi.ts
// Akses data pemasok, utang, dan pesanan pembelian.
// Baca lewat tabel (RLS izin stok), tulis lewat RPC migration 063.

import { createClient } from "@/lib/supabase/client";
import { branchFilter } from "@/lib/pos/branches";

const supabase = createClient();

export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
}

export interface SupplierBill {
  id: string;
  supplier_id: string;
  supplier_name: string;
  branch_id: string | null;
  bill_no: string | null;
  bill_date: string;
  due_date: string | null;
  amount: number;
  paid_amount: number;
  note: string | null;
  purchase_order_id: string | null;
}

export interface PurchaseOrderItem {
  id: string;
  product_id: string;
  product_name: string;
  qty_ordered: number;
  unit_cost: number | null;
  has_expiry: boolean;
  unit: string | null;
}

export interface PurchaseOrder {
  id: string;
  po_no: string;
  supplier_id: string;
  supplier_name: string;
  branch_id: string | null;
  status: "OPEN" | "RECEIVED" | "CANCELLED";
  order_date: string;
  expected_date: string | null;
  note: string | null;
  receipt_id: string | null;
  received_at: string | null;
  cancel_reason: string | null;
  items: PurchaseOrderItem[];
}

interface RawBill {
  id: string;
  supplier_id: string;
  branch_id: string | null;
  bill_no: string | null;
  bill_date: string;
  due_date: string | null;
  amount: number | string;
  paid_amount: number | string;
  note: string | null;
  purchase_order_id: string | null;
  supplier: { name: string } | null;
}

interface RawItem {
  id: string;
  product_id: string;
  product_name: string;
  qty_ordered: number;
  unit_cost: number | string | null;
  product: { has_expiry: boolean; unit: string | null } | null;
}

interface RawPo {
  id: string;
  po_no: string;
  supplier_id: string;
  branch_id: string | null;
  status: "OPEN" | "RECEIVED" | "CANCELLED";
  order_date: string;
  expected_date: string | null;
  note: string | null;
  receipt_id: string | null;
  received_at: string | null;
  cancel_reason: string | null;
  supplier: { name: string } | null;
  items: RawItem[];
}

export async function listSuppliers(): Promise<Supplier[]> {
  const { data, error } = await supabase
    .from("suppliers")
    .select("id, name, phone, address, notes, is_active")
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as Supplier[];
}

export async function listBills(branchId: string | null): Promise<SupplierBill[]> {
  const { data, error } = await supabase
    .from("supplier_bills")
    .select(
      "id, supplier_id, branch_id, bill_no, bill_date, due_date, amount, paid_amount, note, purchase_order_id, supplier:suppliers(name)",
    )
    .match(branchFilter(branchId))
    .order("bill_date", { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);

  return ((data ?? []) as unknown as RawBill[]).map((row) => ({
    id: row.id,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier?.name ?? "-",
    branch_id: row.branch_id,
    bill_no: row.bill_no,
    bill_date: row.bill_date,
    due_date: row.due_date,
    amount: Number(row.amount),
    paid_amount: Number(row.paid_amount),
    note: row.note,
    purchase_order_id: row.purchase_order_id,
  }));
}

export async function listPurchaseOrders(branchId: string | null): Promise<PurchaseOrder[]> {
  const { data, error } = await supabase
    .from("purchase_orders")
    .select(
      "id, po_no, supplier_id, branch_id, status, order_date, expected_date, note, receipt_id, received_at, cancel_reason, supplier:suppliers(name), items:purchase_order_items(id, product_id, product_name, qty_ordered, unit_cost, product:products(has_expiry, unit))",
    )
    .match(branchFilter(branchId))
    .order("order_date", { ascending: false })
    .limit(300);
  if (error) throw new Error(error.message);

  return ((data ?? []) as unknown as RawPo[]).map((row) => ({
    id: row.id,
    po_no: row.po_no,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier?.name ?? "-",
    branch_id: row.branch_id,
    status: row.status,
    order_date: row.order_date,
    expected_date: row.expected_date,
    note: row.note,
    receipt_id: row.receipt_id,
    received_at: row.received_at,
    cancel_reason: row.cancel_reason,
    items: row.items.map((item) => ({
      id: item.id,
      product_id: item.product_id,
      product_name: item.product_name,
      qty_ordered: item.qty_ordered,
      unit_cost: item.unit_cost === null ? null : Number(item.unit_cost),
      has_expiry: item.product?.has_expiry ?? false,
      unit: item.product?.unit ?? null,
    })),
  }));
}

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || "Permintaan gagal.");
  return data as T;
}

export function saveSupplier(input: {
  id?: string | null;
  name: string;
  phone: string;
  address: string;
  notes: string;
}) {
  return call<string>("save_supplier", {
    p_id: input.id ?? null,
    p_name: input.name,
    p_phone: input.phone,
    p_address: input.address,
    p_notes: input.notes,
  });
}

export function recordBill(input: {
  supplierId: string;
  billNo: string;
  billDate: string;
  dueDate: string | null;
  amount: number;
  note: string;
  branchId: string | null;
}) {
  return call<string>("record_supplier_bill", {
    p_supplier_id: input.supplierId,
    p_bill_no: input.billNo,
    p_bill_date: input.billDate,
    p_due_date: input.dueDate,
    p_amount: input.amount,
    p_note: input.note,
    p_branch_id: input.branchId,
  });
}

export function payBill(input: { billId: string; amount: number; method: string; note: string }) {
  return call<{ success: boolean; remaining: number }>("pay_supplier_bill", {
    p_bill_id: input.billId,
    p_amount: input.amount,
    p_method: input.method,
    p_note: input.note,
  });
}

export function createPurchaseOrder(input: {
  supplierId: string;
  branchId: string | null;
  orderDate: string;
  expectedDate: string | null;
  note: string;
  items: { productId: string; qty: number; unitCost: number | null }[];
}) {
  return call<{ success: boolean; po_no: string }>("create_purchase_order", {
    p_supplier_id: input.supplierId,
    p_branch_id: input.branchId,
    p_order_date: input.orderDate,
    p_expected_date: input.expectedDate,
    p_note: input.note,
    p_items: input.items.map((item) => ({
      product_id: item.productId,
      qty: item.qty,
      unit_cost: item.unitCost,
    })),
  });
}

export function cancelPurchaseOrder(poId: string, reason: string) {
  return call<{ success: boolean }>("cancel_purchase_order", { p_po_id: poId, p_reason: reason });
}

export function receivePurchaseOrder(input: {
  poId: string;
  receivedAt: string;
  items: { productId: string; qty: number; unitCost: number | null; expiresOn: string | null }[];
  updateCost: boolean;
  billNo: string;
  billAmount: number | null;
  billDueDate: string | null;
}) {
  return call<{ success: boolean; receipt_id: string; bill_id: string | null }>("receive_purchase_order", {
    p_po_id: input.poId,
    p_received_at: input.receivedAt,
    p_items: input.items.map((item) => ({
      product_id: item.productId,
      qty: item.qty,
      unit_cost: item.unitCost,
      expires_on: item.expiresOn,
    })),
    p_update_cost: input.updateCost,
    p_bill_no: input.billNo,
    p_bill_amount: input.billAmount,
    p_bill_due_date: input.billDueDate,
  });
}

export function disposeExpiredBatches() {
  return call<{ success: boolean; batches: number; qty: number }>("dispose_expired_batches", {});
}
