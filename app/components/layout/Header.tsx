"use client";

// Topbar di atas konten utama. Menampilkan judul menu aktif dan keterangannya,
// berguna di mobile karena sidebar berupa drawer tersembunyi.
//
// Hanya menerima `activeMenu` dari page.tsx. Judul diambil dari `MENU_GROUPS`
// di Sidebar.tsx, jadi menu baru di sana otomatis tampil di sini.
//
// Kanan (kiri ke kanan): tombol tema, pemilih cabang, Buka Kasir, profil user.

import { Moon, ShoppingCart, Sun } from "lucide-react";
import { MENU_GROUPS } from "./Sidebar";
import UserMenu from "./UserMenu";
import IconButton from "@/app/components/ui/IconButton";
import { useSettings } from "@/hooks/useSettings";
// Preferensi tema PER-DEVICE (localStorage), bukan pengaturan toko — lihat
// catatan lengkap di hooks/useThemePreference.ts. Semua role boleh mengubahnya.
import { useThemePreference } from "@/hooks/useThemePreference";
// Pemilih cabang (migration 047), tampil di kiri tombol Buka Kasir.
import BranchSwitcher from "../branch/BranchSwitcher";

interface HeaderProps {
  activeMenu: string;
  // Kasir tidak ada di Sidebar. Tombol ini salah satu dari dua jalan masuk ke Kasir.
  onOpenKasir: () => void;
}

// Keterangan singkat di bawah judul setiap menu. Menu yang tidak terdaftar
// di sini tampil tanpa keterangan.
const MENU_DESCRIPTIONS: Record<string, string> = {
  dashboard: "Ringkasan penjualan dan kondisi toko hari ini.",
  produk: "Kelola produk & kategori yang tersedia di kasir.",
  riwayat: "Daftar penjualan, retur, dan pembatalan (void).",
  pelanggan: "Kelola pelanggan, poin member, dan riwayat belanja.",
  stok: "Pantau stok setiap produk dan telusuri semua perubahannya: penjualan, retur, void, opname, dan penyesuaian manual.",
  hadiah:
    "Catat produk toko yang diberikan sebagai oleh-oleh atau hadiah. Stok berkurang otomatis dan nilainya tercatat sebagai beban hadiah (harga modal).",
  "label-barcode":
    "Cetak label barcode / QR untuk ditempel di produk, supaya kasir tinggal scan.",
  kas: "Pantau uang laci, lalu cocokkan kas saat selesai bertugas.",
  promo:
    "TV yang menampilkan promosi toko. Tiap TV punya link akses dan daftar media sendiri.",
  pengeluaran: "Catat pengeluaran toko dan kelola kategorinya.",
  sampah:
    "Produk dan transaksi yang dihapus tetap tersimpan di sini dan bisa dipulihkan kapan saja.",
  laporan:
    "Omzet, jam ramai, retur, riwayat shift, dan piutang tempo. Tiap tab punya rentang tanggalnya sendiri.",
  "log-aktivitas":
    "Riwayat aksi sensitif (void, retur, opname, hapus dan pulihkan) beserta pelaku dan waktunya.",
  outlet:
    "Atur informasi toko, pajak, poin member, dan struk untuk setiap cabang.",
  pengaturan:
    "Kelola user, hak akses, dan printer. Pengaturan toko, pajak, dan struk ada di menu Outlet.",
};

/** Cari label menu aktif dari MENU_GROUPS. */
function findMenuLabel(key: string) {
  for (const group of MENU_GROUPS) {
    const item = group.items.find((menuItem) => menuItem.key === key);
    if (item) return item.label;
  }
  // Menu yang belum terdaftar di MENU_GROUPS tampil dengan judul generik.
  return null;
}

function ThemeToggle() {
  const { theme, toggleTheme } = useThemePreference();
  const isDark = theme === "dark";

  return (
    <IconButton
      type="button"
      onClick={toggleTheme}
      variant="soft"
      size="lg"
      aria-label={isDark ? "Ganti ke mode terang" : "Ganti ke mode gelap"}
      title={isDark ? "Mode terang" : "Mode gelap"}
    >
      {isDark ? (
        <Sun className="h-4.5 w-4.5" />
      ) : (
        <Moon className="h-4.5 w-4.5" />
      )}
    </IconButton>
  );
}

export default function Header({ activeMenu, onOpenKasir }: HeaderProps) {
  // Pakai DEFAULT_SETTINGS selagi loading supaya nama toko tidak kedip.
  const { settings } = useSettings();
  const title = findMenuLabel(activeMenu) ?? "LCO POS";

  return (
    // Tinggi h-17 harus sama dengan blok judul di Sidebar.tsx agar garis bawahnya lurus.
    <header className="sticky top-0 z-10 flex h-17 shrink-0 items-center justify-between gap-3 border-b border-zinc-200 bg-white pl-16 pr-4 dark:border-zinc-800 dark:bg-zinc-950 md:pl-6">
      <div className="min-w-0">
        <h2 className="truncate text-sm font-bold text-zinc-900 dark:text-zinc-100 md:text-base">
          {title}
        </h2>
        {MENU_DESCRIPTIONS[activeMenu] && (
          <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
            {MENU_DESCRIPTIONS[activeMenu]}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <ThemeToggle />
        {/* ── PERUBAHAN (migration 047) ── Badge nama toko statis diganti pemilih
            cabang. Tetap tampil sebagai badge biasa kalau cuma ada satu cabang.
            Disembunyikan di layar paling sempit (lihat BranchSwitcher.tsx). */}
        <BranchSwitcher fallbackName={settings.namaToko} />
        {/* ── TAMBAHAN (Kasir full-screen) ── Jalan masuk ke Kasir dari mana
            saja — begitu diklik, page.tsx pindah activeMenu="kasir" dan
            me-render KasirModule TANPA Sidebar/Header ini (full-screen).
            Di bawah `sm` tinggal ikon supaya judul menu & profil tetap muat. */}
        <button
          type="button"
          onClick={onOpenKasir}
          aria-label="Buka Kasir"
          className="flex shrink-0 items-center gap-1.5 rounded-full bg-lco-green px-3 py-1.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-lco-green-hover"
        >
          <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden sm:inline">Buka Kasir</span>
        </button>
        <UserMenu />
      </div>
    </header>
  );
}
