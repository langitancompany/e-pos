"use client";

// hooks/useSuppliers.ts
// Data pemasok, tagihan, dan pesanan pembelian untuk outlet aktif.

import { useCallback, useEffect, useState } from "react";
import { useBranchScope } from "@/hooks/useActiveBranch";
import {
  listBills,
  listPurchaseOrders,
  listSuppliers,
  type PurchaseOrder,
  type Supplier,
  type SupplierBill,
} from "@/lib/pos/supplierApi";

export function useSuppliers() {
  const { branchId, ready } = useBranchScope();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [bills, setBills] = useState<SupplierBill[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!ready) return;
    let isCancelled = false;

    async function load() {
      setIsLoading(true);
      setError(null);
      try {
        const [s, b, o] = await Promise.all([
          listSuppliers(),
          listBills(branchId),
          listPurchaseOrders(branchId),
        ]);
        if (isCancelled) return;
        setSuppliers(s);
        setBills(b);
        setOrders(o);
      } catch (err) {
        if (isCancelled) return;
        console.error("useSuppliers load error:", err);
        setError(err instanceof Error ? err.message : "Gagal memuat data pemasok.");
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    }

    void load();
    return () => {
      isCancelled = true;
    };
  }, [branchId, ready, reloadToken]);

  const refetch = useCallback(() => setReloadToken((t) => t + 1), []);

  return { suppliers, bills, orders, isLoading, error, refetch };
}
