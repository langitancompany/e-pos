"use client";

// Modul Pengaturan dengan tiga sub-tab. Setiap tab punya permission sendiri (lihat migration 028).
// Tab Role sudah digabung ke Pengguna (migration 038). Tab Toko & Struk pindah ke Outlet
// (migration 048). Tab Printer ada di luar daftar tab karena pengaturannya per device.
//
// Tab yang tampil mengikuti permission user yang login. Tab aktif dijaga tetap salah satu
// tab yang terlihat, karena permission bisa dicabut saat user masih login.
//
// Gate: cabang isAuthLoading dulu, lalu !canAccessSettings. Keduanya setelah semua hook.

import { useEffect, useState } from "react";
import { Loader2, Printer, ShieldAlert, Store, Users } from "lucide-react";
import { hasPermission, useAuth } from "@/hooks/useAuth";
import PengaturanAdminTab from "./PengaturanAdminTab";
import PengaturanPrinterTab from "./PengaturanPrinterTab";
import TabSwitcher from "@/app/components/ui/TabSwitcher";

type PengaturanTab = "admin" | "printer";

// Setiap tab membawa permission_key sendiri. visibleTabs memakai ini untuk menyaring.
const TABS: {
  key: PengaturanTab;
  label: string;
  icon: typeof Store;
  permission: string;
}[] = [
  // Tab "Pengguna": daftar user dan hak akses per user (migration 038).
  {
    key: "admin",
    label: "Pengguna",
    icon: Users,
    permission: "pengaturan_admin",
  },
];

// Tab Printer di luar TABS: pengaturan per device, jadi tidak lewat hasPermission.
// Siapa pun yang lolos gate halaman bisa mengatur printer di device yang dipakainya.
const PRINTER_TAB: { key: PengaturanTab; label: string; icon: typeof Store } = {
  key: "printer",
  label: "Printer",
  icon: Printer,
};

export default function PengaturanModule() {
  const { user, isLoading: isAuthLoading } = useAuth();

  const [activeTab, setActiveTab] = useState<PengaturanTab | null>(null);

  // Dihitung tiap render dari user.permissions, tidak disimpan di state.
  const visiblePermissionTabs = TABS.filter((tab) =>
    hasPermission(user, tab.permission),
  );
  // Pemegang pengaturan_toko tetap lolos gate supaya bisa membuka tab Printer.
  const canAccessSettings =
    visiblePermissionTabs.length > 0 || hasPermission(user, "pengaturan_toko");
  // Tab Printer ditempel di akhir. Hanya muncul kalau user lolos gate tiga permission lain.
  const visibleTabs = canAccessSettings
    ? [...visiblePermissionTabs, PRINTER_TAB]
    : [];

  // Jaga activeTab selalu salah satu tab yang terlihat. Pindah otomatis kalau tab aktif hilang.
  useEffect(() => {
    if (visibleTabs.length === 0) return;
    const stillVisible = visibleTabs.some((tab) => tab.key === activeTab);
    if (!stillVisible) {
      setActiveTab(visibleTabs[0].key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (isAuthLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-zinc-100 dark:bg-zinc-950">
        <div className="flex items-center gap-2 text-sm text-zinc-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Memuat...
        </div>
      </div>
    );
  }

  if (!canAccessSettings) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-zinc-100 p-6 text-center dark:bg-zinc-950">
        <div className="mb-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <ShieldAlert className="h-6 w-6 text-lco-coral" />
        </div>
        <h3 className="text-sm font-semibold">Akses Ditolak</h3>
        <p className="mt-1 max-w-sm text-sm text-zinc-500 dark:text-zinc-400">
          Akun Anda tidak punya akses ke satu pun menu Pengaturan. Hubungi admin
          kalau ini seharusnya tidak terjadi.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-zinc-100 p-4 dark:bg-zinc-950 md:p-6">
      {/* Tab switcher — cuma render tab yang memang terlihat untuk role
          user ini (lihat visibleTabs di atas). Gaya "segmented control":
          dibungkus kontainer beruas (bg-zinc-100/bg-zinc-900) supaya
          kelihatan seperti sekelompok tombol, bukan cuma teks bergaris
          bawah — tab aktif dapat latar putih + sedikit shadow untuk kesan
          "terangkat", mirip pola toggle switch lain di aplikasi ini. */}
      <TabSwitcher
        tabs={visibleTabs}
        value={activeTab ?? ""}
        onChange={(key: string) => setActiveTab(key as PengaturanTab)}
        className="mb-4"
      />

      {/* Render sub-tab sungguhan. Dirender kondisional dengan && (bukan
          CSS hidden), jadi tab yang tidak aktif memang UNMOUNT — state
          form di tiap tab otomatis reset tiap kali tab dibuka lagi.
          Konsisten dengan pola tab lain di project ini. */}
      {activeTab === "admin" && <PengaturanAdminTab />}
      {/* ── TAMBAHAN (Setting Printer) ── */}
      {activeTab === "printer" && <PengaturanPrinterTab />}
    </div>
  );
}
