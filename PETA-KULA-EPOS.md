# Peta Fitur: Kula POS → E-POS

Dokumen ini memetakan fitur-fitur di Kula POS (acuan konsep) ke padanannya di E-POS, lengkap dengan status dan prioritas pengerjaan. Tujuannya: setiap penyesuaian punya acuan yang jelas, dan jelas juga fitur mana yang memang belum ada.

**Dasar penilaian:** pencarian kode (route, handler, halaman, migration) di kedua proyek per tanggal penyusunan. Status "Belum" berarti tidak ditemukan di kode. Status "Sebagian" berarti ada sebagian fungsinya.

**Legenda status**

- **Sama**: fungsi setara sudah ada.
- **Sebagian**: ada, tetapi belum lengkap dibanding Kula.
- **Belum**: belum ada di E-POS.
- **Khas E-POS**: ada di E-POS, tidak ada di Kula. Dipertahankan.

**Legenda effort (kasar):** S = beberapa jam, M = beberapa hari, L = lebih dari satu minggu.

---

## A. Penjualan dan kasir

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| A1 | Pesanan tertahan (hold, resume) | `held_orders` (migration 019), menu Kasir | Sama | |
| A2 | Promo dan diskon otomatis (`promos`, `apply-promo`, saran promo) | Promo persen dan nominal per transaksi (migration 062). Kasir memilihnya di layar Kasir PC. Promo otomatis, hadiah, dan BOGO belum ada | Sebagian | Hanya layar PC. Mode kasir ponsel belum punya pilihan promo |
| A3 | Poin pelanggan dan tukar poin | Poin pelanggan (migration 033), pemakaian poin di kasir | Sama | |
| A4 | Pembayaran digital | Midtrans Snap (create, status, cancel, notification) | Sebagian | Pembayaran QRIS terpisah di Kula belum dipastikan di E-POS |
| A5 | Biaya tambahan | Biaya Tambahan (`is_extra_charge`, migration 045) | Sama | |
| A6 | Cetak struk | Cetak thermal (browser, Bluetooth, USB) | Sama | |
| A7 | Kirim struk lewat WhatsApp | Hanya tautan berbagi di struk | Sebagian | Lihat P8 |
| A8 | Layar pelanggan | `/kasir-display` | Sama | |
| A9 | Harga bebas untuk jasa | `is_custom_price` (migration 055) | Khas E-POS | Kula tidak punya |

## B. Retur dan garansi

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| B1 | Retur dengan pengembalian dana | `return_transaction` | Sama | |
| B2 | Kondisi barang retur per baris: baik (masuk stok) atau rusak (tidak masuk stok) | Kolom `returned_damaged_qty` dan input Rusak di layar retur (migration 060) | Sama | Uang tetap kembali penuh; HPP barang rusak tetap beban |
| B3 | Tukar barang (`exchange`) | Tidak ada | Belum | Lihat P6 |
| B4 | Klaim garansi | Tidak ada | Belum | Lihat P9 |
| B5 | Batalkan retur (`returns/:id/cancel`) | Tidak ditemukan | Belum | Perlu dicek ulang sebelum dikerjakan |
| B6 | Void transaksi | `void_transaction` (soft delete) | Sama | |
| B7 | Refund tunai dari laci per shift | Tercatat di detail sesi kas | Sama | |

## C. Shift dan kas

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| C1 | Buka dan tutup shift | Buka dari layar Kasir, tutup lewat `close_shift` | Sama | |
| C2 | Pratinjau kas sebelum tutup (`preview-close`) | Tidak ada, penutupan dibuat "buta" | Belum | Ini keputusan desain pemilik (lihat PROGRESS.md). Lihat P3 |
| C3 | Kas masuk dan keluar | `add_cash_movement`, `void_cash_movement` | Sama | |

## D. Produk dan stok

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| D1 | Produk, kategori, impor dan ekspor | Impor Excel dengan validasi, barcode otomatis | Sama | Ekspor produk belum dipastikan |
| D2 | Varian atau modifier | Tidak ada | Belum | Perlu jika ada topping atau varian (P10) |
| D3 | Batch dan kedaluwarsa (`dispose-expired`) | Batch per penerimaan (`stock_batches`), FEFO saat jual, pembuangan otomatis (`dispose_expired_batches`) | Sama | Migration 064. Berlaku hanya untuk produk yang dicentang "Pakai tanggal kedaluwarsa" |
| D4 | Opname stok | Sesi opname (migration 041), guard snapshot dan Perbarui Stok Sistem (migration 066) | Sama | Satu sesi draft per outlet tidak dipaksa: overlap produk di start_stock_opname sudah mencegah hitung ganda |
| D5 | Transfer stok antar outlet | `transfer_stock` | Sama | |
| D6 | Penerimaan stok | `receive_stock` (ada kolom nama supplier sebagai teks) | Sama | |
| D7 | Penyesuaian stok | `adjust_stock` | Sama | |
| D8 | Serial number | Tidak ada | Belum | Lihat P9 |
| D9 | Label barcode | Cetak label stiker | Sama | |
| D10 | Pemasok per produk | Pemasok di barang masuk dan pesanan pembelian (`purchase_order_items`) | Sebagian | Pemasok per produk sebagai default belum ada |

## E. Pembelian dan pemasok

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| E1 | Data pemasok | Tabel `suppliers`, menu Stok > Pemasok & Utang | Sama | Migration 063 |
| E2 | Pesanan pembelian | `purchase_orders`, buat, batalkan, terima (otomatis mencatat barang masuk) | Sama | Migration 063, layar Pemasok & Utang |
| E3 | Utang ke pemasok (tagihan, bayar sebagian) | `supplier_bills`, `supplier_payments`, status Lunas, Jatuh tempo, Belum lunas | Sama | Batal bayar belum ada. Pembayaran utang tidak mengurangi kas laci dan tidak masuk Laba Rugi |

## F. Piutang

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| F1 | Piutang dan pelunasan | `settle_receivable` | Sama | |
| F2 | Jaminan (collateral) | Tidak ada | Belum | Tidak prioritas |
| F3 | Hapus buku piutang (`write-off`) | `write_off_receivable` (migration 061), kerugian di Laba Rugi | Sama | |
| F4 | Pengingat piutang lewat WhatsApp | Tidak ada | Belum | Lihat P8 |

## G. Laporan

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| G1 | Laporan harian | Harian/Bulanan dengan perbandingan dan bauran bayar | Sama | |
| G2 | Laba rugi | Tab Laba Rugi (baru), dengan HPP per item | Sama | HPP retur memakai periode penjualan asal (lihat catatan di `useProfitLoss.ts`) |
| G3 | Jam dan hari ramai | Tab Jam & Hari Ramai | Sama | |
| G4 | Retur | Tab Retur | Sebagian | Kondisi rusak sudah ada. Garansi belum |
| G5 | Produk terlaris | Di Harian dan Laba per produk | Sama | |
| G6 | Laporan per shift | Tab Per Shift | Sama | |
| G7 | Ekspor Excel dan PDF | Ada | Sama | Ekspor Excel untuk tab Laba Rugi belum ada |

## H. Pengeluaran

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| H1 | Pengeluaran dan kategorinya | Menu Pengeluaran (migration 051) | Sama | |

## I. Outlet, pengguna, dan hak akses

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| I1 | Outlet | Multi cabang, dengan pusat dan cabang, produk per outlet | Khas E-POS | Model pusat-cabang di E-POS lebih rinci |
| I2 | Terapkan template ke outlet | Tidak ada | Belum | Tidak prioritas |
| I3 | Role dan izin | Izin per pengguna dan matriks hak akses | Sama | Pendekatan E-POS lebih granular |
| I4 | Karyawan | Pengelolaan pengguna di Pengaturan | Sebagian | Tidak ada data karyawan terpisah dari akun |

## J. Pengaturan dan sistem

| # | Fitur Kula | Padanan di E-POS | Status | Catatan |
|---|---|---|---|---|
| J1 | Printer | Pengaturan Printer | Sama | |
| J2 | Pengaturan toko dan struk | Pengaturan Toko dan Struk | Sama | |
| J3 | Wizard setup awal | Dibuat manual lewat SQL Editor | Sebagian | Lihat README |
| J4 | Backup dan restore data dari aplikasi | Tidak ada di aplikasi | Belum | Backup bisa lewat dasbor Supabase. Lihat P11 |
| J5 | API eksternal | Tidak ada | Belum | Lihat P11 |
| J6 | Lisensi | Tidak ada | Tidak relevan | E-POS tidak memakai mekanisme lisensi |
| J7 | Layar promosi TV per layar | Layar Promosi TV dengan link dan QR per layar | Khas E-POS | Kula tidak punya |
| J8 | Login passkey | Passkey (sidik jari, Face ID) | Khas E-POS | Kula tidak punya |

---

## Urutan prioritas

Urutan ini memakai asumsi bahwa toko Anda menjual **jasa cetak dan oleh-oleh** (asumsi dari catatan PROGRESS.md). Kalau asumsi ini tidak tepat, urutannya perlu disesuaikan.

Prinsip urutan: **yang memengaruhi uang dan stok diutamakan, dan fitur yang hanya dibutuhkan jenis toko tertentu ditaruh setelahnya.**

### Prioritas 1: langsung berdampak ke uang dan stok

| Urutan | Item | Peta | Effort | Alasan |
|---|---|---|---|---|
| ~~P1~~ | ~~Kondisi retur per baris: baik atau rusak~~ | B2, G4 | M | **Selesai** (migration 060). |
| ~~P2~~ | ~~Hapus buku piutang~~ | F3 | M | **Selesai** (migration 061). |
| ~~P3~~ | ~~Pratinjau kas sebelum tutup shift~~ | C2 | S | **Dilewati.** Keputusan pemilik: penutupan tetap buta |
| ~~P4~~ | ~~Promo dan diskon otomatis~~ | A2 | L | **Versi pertama selesai** (migration 062): persen dan nominal. Promo otomatis, hadiah, dan BOGO belum |

### Prioritas 2: dibutuhkan jenis toko tertentu

| Urutan | Item | Peta | Effort | Alasan |
|---|---|---|---|---|
| ~~P5~~ | ~~Pemasok, pesanan pembelian, dan utang pemasok~~ | E1–E3, D10 | L | **Selesai** (migration 063 dan layar Pemasok & Utang). Sisa: batal bayar dan pemasok default per produk |
| ~~P6~~ | ~~Tukar barang~~ | B3 | M | **Selesai** (migration 065, tombol Tukar Barang di panel retur). Selisih: refund dicatat dulu, barang pengganti dibayar penuh. Pemotongan refund dari tagihan baru belum ada |
| ~~P7~~ | ~~Batch dan kedaluwarsa~~ | D3 | L | **Selesai** (migration 064): tanggal kedaluwarsa di barang masuk, FEFO saat jual, pembuangan otomatis |
| P8 | Kirim struk dan pengingat piutang lewat WhatsApp | A7, F4 | M | Mengurangi tagihan manual. Perlu integrasi WhatsApp |

### Prioritas 3: hanya kalau dibutuhkan

| Urutan | Item | Peta | Effort | Alasan |
|---|---|---|---|---|
| P9 | Garansi dan serial number | B4, D8 | L | Hanya relevan untuk produk yang bergaransi |
| P10 | Varian dan modifier | D2 | L | Hanya relevan kalau ada topping atau varian |
| P11 | Backup dari aplikasi dan API eksternal | J4, J5 | M | Backup sudah bisa lewat Supabase. Kebutuhan lain bisa menunggu |

---

## Yang sebaiknya tetap milik E-POS

Fitur berikut ada di E-POS dan tidak ada di Kula. Sebaiknya dipertahankan, dan tidak perlu diganti dengan konsep Kula:

- Layar promosi TV per layar (J7)
- Login passkey (J8)
- Harga bebas untuk jasa (A9)
- Model pusat-cabang dengan produk per outlet (I1)
- Izin per pengguna yang lebih granular (I3)
