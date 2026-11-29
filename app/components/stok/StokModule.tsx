"use client";

// Modul Stok & Opname dengan empat tab: Stok Saat Ini, Barang Masuk, Sesi Opname,
// dan Riwayat Mutasi. Modal opname dan penyesuaian ada di AdjustStockModal.tsx.
//
// Filter dan halaman riwayat disimpan di sini, bukan di tab, supaya tidak hilang
// saat pindah tab. Tombol "Riwayat" di Stok Saat Ini membuka tab Riwayat terfilter.
//
// Akses: modul digate izin `stok`, opname digate `stok:edit` (migration 031).
// Yang benar-benar mengikat tetap RLS dan cek izin di RPC adjust_stock, bukan layar blokir ini.

import { useCallback, useState } from "react";
import {
  ClipboardCheck,
  ArrowRightLeft,
  ClipboardList,
  History,
  Package,
  PackagePlus,
  ShieldAlert,
  Truck,
} from "lucide-react";
import {
  useStock,
  useStockActors,
  STOCK_PAGE_SIZE,
  type AdjustStockResult,
  type ManualMovementType,
} from "@/hooks/useStock";
import { useProducts, type ProductWithCategory } from "@/hooks/useProducts";
import { useAuth, hasPermission, hasPermissionAction } from "@/hooks/useAuth";
import AdjustStockModal from "./AdjustStockModal";
import BarangMasukTab from "./BarangMasukTab";
import OpnameTab from "./OpnameTab";
import PemasokModule from "./PemasokModule";
import { useExpiredStockSweep } from "@/hooks/useExpiredStock";
import TransferTab from "./TransferTab";
import StokSaatIniTab from "./StokSaatIniTab";
import StokRiwayatTab, {
  EMPTY_RIWAYAT_FILTERS,
  type RiwayatFilters,
} from "./StokRiwayatTab";
import TabSwitcher from "@/app/components/ui/TabSwitcher";
import Button from "@/app/components/ui/Button";

type StokTab = "saat_ini" | "barang_masuk" | "transfer" | "opname" | "pemasok" | "riwayat";

const TABS: { key: StokTab; label: string; icon: typeof Package }[] = [
  { key: "saat_ini", label: "Stok Saat Ini", icon: Package },
  { key: "barang_masuk", label: "Barang Masuk", icon: PackagePlus },
  { key: "transfer", label: "Transfer", icon: ArrowRightLeft },
  { key: "opname", label: "Sesi Opname", icon: ClipboardList },
  { key: "pemasok", label: "Pemasok & Utang", icon: Truck },
  { key: "riwayat", label: "Riwayat Mutasi", icon: History },
];

export default function StokModule() {
  const { user, isLoading: isAuthLoading } = useAuth();
  useExpiredStockSweep();

  const [activeTab, setActiveTab] = useState<StokTab>("saat_ini");
  const [filters, setFilters] = useState<RiwayatFilters>(EMPTY_RIWAYAT_FILTERS);
  const [page, setPage] = useState(0);

  // Modal opname: `product` terisi kalau dibuka dari baris tabel Stok Saat Ini.
  const [modal, setModal] = useState<{
    isOpen: boolean;
    product: ProductWithCategory | null;
  }>({ isOpen: false, product: null });

  const {
    movements,
    totalCount,
    summary,
    isLoading: isMovementsLoading,
    error: movementsError,
    refetch: refetchMovements,
    adjustStock,
  } = useStock({
    productId: filters.productId,
    userId: filters.userId,
    types: filters.types,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    page,
  });

  // User yang pernah membuat mutasi — pilihan filter "Oleh" di tab Riwayat.
  const { actors } = useStockActors();

  // includeInactive: produk nonaktif tetap punya stok fisik di rak dan tetap
  // perlu diopname — beda dengan layar Kasir yang hanya boleh menjual yang aktif.
  const {
    products,
    isLoading: isProductsLoading,
    error: productsError,
    refetch: refetchProducts,
  } = useProducts({ includeInactive: true });

  // Izin dinamis "stok" (migration 028/030), bukan role string.
  const canViewStock = hasPermission(user, "stok");
  // Opname dan penyesuaian punya gate sendiri (migration 031): role boleh melihat
  // stok tanpa boleh mengubahnya.
  const canAdjustStock = hasPermissionAction(user, "stok", "edit");

  const handleFiltersChange = (partial: Partial<RiwayatFilters>) => {
    setFilters((prev) => ({ ...prev, ...partial }));
    setPage(0);
  };

  const handleResetFilters = () => {
    setFilters(EMPTY_RIWAYAT_FILTERS);
    setPage(0);
  };

  const openHistoryForProduct = (product: ProductWithCategory) => {
    setFilters({ ...EMPTY_RIWAYAT_FILTERS, productId: product.id });
    setPage(0);
    setActiveTab("riwayat");
  };

  // Setelah opname sukses, kartu stok di-refetch oleh useStock sendiri; daftar
  // Stok Saat Ini perlu di-refetch juga supaya angkanya langsung ikut berubah.
  const handleAdjust = useCallback(
    async (params: {
      productId: string;
      type: ManualMovementType;
      value: number;
      reason: string;
    }): Promise<AdjustStockResult> => {
      const result = await adjustStock(params);
      refetchProducts();
      return result;
    },
    [adjustStock, refetchProducts],
  );

  // Sesi opname selesai / barang masuk dicatat atau dibatalkan = stok banyak
  // produk berubah sekaligus: segarkan daftar Stok Saat Ini dan kartu stok.
  const handleOpnameStockChanged = useCallback(() => {
    refetchProducts();
    refetchMovements();
  }, [refetchProducts, refetchMovements]);

  // Layar blokir untuk role tanpa akses.
  if (!isAuthLoading && !canViewStock) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-zinc-100 p-6 text-center dark:bg-zinc-950">
        <div className="mb-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <ShieldAlert className="h-6 w-6 text-lco-coral" />
        </div>
        <h3 className="text-sm font-semibold">Akses Ditolak</h3>
        <p className="mt-1 max-w-sm text-sm text-zinc-500 dark:text-zinc-400">
          Role Anda tidak punya akses ke menu Stok & Opname. Hubungi admin
          kalau Anda memang perlu melihat atau melakukan opname stok.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-zinc-100 p-4 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 md:p-6">
      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <TabSwitcher tabs={TABS} value={activeTab} onChange={setActiveTab} />
        {canAdjustStock && (
          <Button
            type="button"
            onClick={() => setModal({ isOpen: true, product: null })}
            size="lg"
          >
            <ClipboardCheck className="h-4 w-4" />
            Penyesuaian Cepat
          </Button>
        )}
      </div>

      {activeTab === "saat_ini" && (
        <StokSaatIniTab
          products={products}
          isLoading={isProductsLoading}
          error={productsError}
          canAdjust={canAdjustStock}
          onOpname={(product) => setModal({ isOpen: true, product })}
          onViewHistory={openHistoryForProduct}
        />
      )}

      {activeTab === "barang_masuk" && (
        <BarangMasukTab
          products={products}
          canEdit={canAdjustStock}
          onStockChanged={handleOpnameStockChanged}
        />
      )}

      {activeTab === "transfer" && (
        <TransferTab
          products={products}
          canEdit={canAdjustStock}
          onStockChanged={handleOpnameStockChanged}
        />
      )}

      {activeTab === "opname" && (
        <OpnameTab
          products={products}
          canEdit={canAdjustStock}
          onStockChanged={handleOpnameStockChanged}
        />
      )}

      {activeTab === "pemasok" && <PemasokModule canEdit={canAdjustStock} />}

      {activeTab === "riwayat" && (
        <StokRiwayatTab
          movements={movements}
          totalCount={totalCount}
          summary={summary}
          isLoading={isMovementsLoading}
          error={movementsError}
          filters={filters}
          onFiltersChange={handleFiltersChange}
          onResetFilters={handleResetFilters}
          page={page}
          pageSize={STOCK_PAGE_SIZE}
          onPageChange={setPage}
          products={products}
          actors={actors}
        />
      )}

      {modal.isOpen && (
        <AdjustStockModal
          products={products}
          initialProduct={modal.product}
          onClose={() => setModal({ isOpen: false, product: null })}
          onSubmit={handleAdjust}
        />
      )}
    </div>
  );
}
