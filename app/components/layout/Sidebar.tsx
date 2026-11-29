"use client";

// Sidebar hanya berisi menu. Komponen ini dikontrol dari luar lewat activeMenu dan onMenuChange,
// tanpa state menu sendiri. Menu baru cukup ditambahkan ke MENU_GROUPS.

import { useEffect, useState } from "react";
import {
  LayoutDashboard,
  // ShoppingCart tidak dipakai di sini lagi. Tombol Buka Kasir di Header dan Dashboard memakainya.
  ReceiptText,
  Package,
  Users,
  Wallet,
  Boxes,
  Gift,
  HandCoins,
  Tags,
  Monitor,
  TrendingUp,
  Trash2,
  ClipboardList,
  Settings,
  Store,
  Menu,
  X,
  type LucideIcon,
} from "lucide-react";
import { useAuth, hasPermission, type AuthUser } from "@/hooks/useAuth";

export interface SidebarMenuItem {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Permission yang boleh melihat menu (salah satu). Kosong berarti semua role aktif boleh melihat. */
  permissions?: string[];
}

export interface SidebarMenuGroup {
  label: string;
  items: SidebarMenuItem[];
}

// Grup mengikuti PRD §4.1. Jangan tambahkan menu untuk modul yang belum ada.
// Dipakai juga oleh Header.tsx, supaya judul menu selalu sama dengan daftar ini.
// Kasir tidak ada di daftar ini. Masuknya lewat tombol Buka Kasir di Header dan Dashboard.
export const MENU_GROUPS: SidebarMenuGroup[] = [
  {
    label: "Utama",
    items: [
      { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
      { key: "produk", label: "Produk", icon: Package },
      { key: "riwayat", label: "Riwayat Transaksi", icon: ReceiptText },
      // Pelanggan: daftar, riwayat belanja, poin, dan piutang. Permission "pelanggan".
      {
        key: "pelanggan",
        label: "Pelanggan",
        icon: Users,
        permissions: ["pelanggan"],
      },
    ],
  },
  {
    label: "Alat Kasir",
    items: [
      // Stok & Opname di grup Alat Kasir (PRD §4.1). Permission "stok" (migration 028/030).
      {
        key: "stok",
        label: "Stok & Opname",
        icon: Boxes,
        permissions: ["stok"],
      },
      // Hadiah & Oleh-oleh: stok berkurang dan tercatat sebagai beban hadiah. Permission "hadiah".
      {
        key: "hadiah",
        label: "Hadiah & Oleh-oleh",
        icon: Gift,
        permissions: ["hadiah"],
      },
      // Semua role boleh melihat Kas & Shift (PRD §5).
      { key: "kas", label: "Kas & Shift", icon: Wallet },
      // Label Barcode memakai permission "produk". Siapa pun yang boleh membuka Produk boleh mencetak label.
      {
        key: "label-barcode",
        label: "Label Barcode",
        icon: Tags,
        permissions: ["produk"],
      },
      // Layar Promosi: admin dan supervisor, sejalan dengan RLS promo_media (migration 026).
      {
        key: "promo",
        label: "Layar Promosi",
        icon: Monitor,
        permissions: ["promo"],
      },
    ],
  },
  {
    // Biaya operasional outlet. Terpisah dari Kas & Shift: tidak menyentuh kas laci.
    label: "Keuangan",
    items: [
      {
        key: "pengeluaran",
        label: "Pengeluaran",
        icon: HandCoins,
        permissions: ["pengeluaran"],
      },
    ],
  },
  {
    // Laporan dibatasi permission "laporan". Grupnya dipisah dari Alat Kasir karena konteksnya beda.
    label: "Laporan",
    items: [
      {
        key: "laporan",
        label: "Laporan",
        icon: TrendingUp,
        permissions: ["laporan"],
      },
    ],
  },
  {
    // Grup Lainnya: Sampah dan Log Aktivitas, admin dan supervisor (migration 015).
    label: "Lainnya",
    items: [
      {
        key: "sampah",
        label: "Sampah",
        icon: Trash2,
        permissions: ["sampah"],
      },
      {
        key: "log-aktivitas",
        label: "Log Aktivitas",
        icon: ClipboardList,
        permissions: ["log_aktivitas"],
      },
    ],
  },
  {
    // Grup Administrasi khusus Pengaturan, sesuai PRD §4.1.
    //
    // Pengaturan tampil kalau user punya salah satu permission tab-nya, sama dengan canAccessSettings.
    label: "Administrasi",
    items: [
      // Kelola outlet. Permission "pengaturan_toko" (migration 048).
      {
        key: "outlet",
        label: "Outlet",
        icon: Store,
        permissions: ["pengaturan_toko"],
      },
      {
        key: "pengaturan",
        label: "Pengaturan",
        icon: Settings,
        permissions: ["pengaturan_toko", "pengaturan_admin"],
      },
    ],
  },
];

/** Saring MENU_GROUPS sesuai permission user. Item tanpa permissions selalu tampil. Grup yang kosong setelah disaring tidak dirender. Saat user null, item ber-permission disembunyikan dulu agar menu tidak berkedip. */
function filterMenuGroups(groups: SidebarMenuGroup[], user: AuthUser | null) {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          !item.permissions ||
          item.permissions.some((key) => hasPermission(user, key)),
      ),
    }))
    .filter((group) => group.items.length > 0);
}

// Tombol tema pindah ke Header. Identitas user dan tombol Keluar ada di UserMenu.

interface SidebarProps {
  activeMenu: string;
  onMenuChange: (menu: string) => void;
  // Dipakai saat Kasir full-screen. Kalau kedua prop diberikan, drawer dikendalikan dari luar
  // dan hamburger bawaan disembunyikan, supaya tidak ada dua pemicu buka-tutup.
  forceOpen?: boolean;
  onForceOpenChange?: (open: boolean) => void;
}

export default function Sidebar({
  activeMenu,
  onMenuChange,
  forceOpen,
  onForceOpenChange,
}: SidebarProps) {
  // Sidebar hanya menerima activeMenu dan onMenuChange. Role dibaca langsung di sini, jadi page.tsx tidak perlu berubah.
  const { user } = useAuth();
  const visibleGroups = filterMenuGroups(MENU_GROUPS, user);

  // Di bawah breakpoint md, sidebar menjadi drawer off-canvas. Di md ke atas tampil statis.
  const [mobileOpenState, setMobileOpenState] = useState(false);
  // Kalau forceOpen dari page.tsx dikirim, drawer mengikuti nilai itu.
  const isControlled = forceOpen !== undefined;
  const mobileOpen = isControlled ? forceOpen : mobileOpenState;
  const setMobileOpen = (open: boolean) => {
    if (isControlled) onForceOpenChange?.(open);
    else setMobileOpenState(open);
  };

  // Kunci scroll body selagi drawer terbuka di mobile.
  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen]);

  // Tutup drawer otomatis setelah menu dipilih di mobile.
  function handleMenuSelect(key: string) {
    onMenuChange(key);
    setMobileOpen(false);
  }

  return (
    <>
      {/* Tombol hamburger untuk membuka drawer di mobile. */}
      {/* Tombol hamburger bawaan, hanya tampil kalau drawer tidak dikendalikan dari luar. */}
      {!mobileOpen && !isControlled && (
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label="Buka menu"
          className="fixed left-3 top-3 z-30 inline-flex h-10 w-10 items-center justify-center rounded-lg  border-zinc-200 bg-white text-zinc-700  active:scale-95 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 md:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
      )}

        {/* Overlay gelap di belakang drawer. */}
      {mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
          className={`fixed inset-0 z-30 bg-black/50 ${isControlled ? "" : "md:hidden"}`}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-zinc-200 bg-white transition-transform duration-200 ease-in-out dark:border-zinc-800 dark:bg-zinc-950 ${
          isControlled
            ? ""
            : "md:static md:z-auto md:w-64 md:translate-x-0 md:transition-none"
        } ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        {/* Judul sidebar: teks saja. */}
        <div className="flex h-17 shrink-0 items-center justify-between border-b border-zinc-200 px-5 dark:border-zinc-800">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold leading-tight tracking-tight text-zinc-900 dark:text-zinc-100">
              LCO POS
            </h1>
            <p className="mt-0.5 truncate text-[10px] font-semibold uppercase leading-none tracking-[0.12em] text-zinc-400">
              Kasir Langitan.co
            </p>
          </div>
          {/* Tombol tutup drawer (mobile). */}
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Tutup menu"
            className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100 ${isControlled ? "" : "md:hidden"}`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Daftar menu — scroll sendiri kalau kepanjangan. */}
        <div className="flex-1 overflow-y-auto pb-3">
          {visibleGroups.map((group) => (
            <div key={group.label} className="p-3 pt-3 first:pt-3">
              <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
                {group.label}
              </p>

              <nav className="flex flex-col gap-1">
                {group.items.map(({ key, label, icon: Icon }) => (
                  <button
                    key={key}
                    onClick={() => handleMenuSelect(key)}
                    className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors duration-150 ${
                      // Item aktif memakai warna brand dan font semibold (theme-guide §6.6).
                      activeMenu === key
                        ? "bg-lco-green/10 font-semibold text-lco-green dark:bg-lco-teal/15 dark:text-lco-teal"
                        : "font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </button>
                ))}
              </nav>
            </div>
          ))}
        </div>
      </aside>
    </>
  );
}
