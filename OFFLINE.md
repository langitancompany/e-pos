# Mode Offline Kasir

Kasir tetap bisa berjualan saat internet putus atau listrik mati (selama perangkat kasir dan
printer masih menyala dari baterai/UPS). Penjualan disimpan di perangkat, struk tetap dicetak,
lalu dikirim otomatis ke server begitu koneksi kembali.

## Cara memasang

1. **Database**: buka SQL Editor Supabase, jalankan
   `supabase/migrations/067_offline_sales.sql`. Setelah itu boleh jalankan
   `supabase/tests/067_offline_sales_test.sql` (semua perubahan tes di-rollback). Hasilnya
   harus `SEMUA TES 067 LULUS`.
2. **Aplikasi**: deploy seperti biasa. Urutan aman: migration dulu, baru aplikasi. Kalau
   aplikasi terlanjur jalan duluan, penjualan online tetap normal (jatuh ke jalur lama), hanya
   penjualan offline yang tertahan di antrean sampai migration dijalankan.
3. **Di tiap perangkat kasir**: buka aplikasi dan menu Kasir sekali saat online, lalu buka sesi
   kas. Itu yang menyimpan aplikasi, katalog produk, dan sesi kas ke perangkat.

## Yang bisa dan tidak bisa saat offline

| Bisa | Butuh internet |
|---|---|
| Jualan, scan barcode, cari produk & pelanggan | Buka sesi kas, tutup sesi kas |
| Bayar Tunai dan QRIS/Transfer (dicek manual) | Pembayaran Digital (Midtrans) |
| Promo, diskon manual, split Tunai + Transfer | Piutang, pakai poin pelanggan |
| Cetak struk, cetak ulang dari daftar antrean | Daftarkan pelanggan baru, Tunda (Pending) |
| Membuka ulang aplikasi tanpa internet | Kas masuk/keluar, menu selain Kasir |

Struk offline bernomor `LCO-OFF/YY/MM/KODE-0001` (KODE = 4 huruf pembeda perangkat). Nomor ini
juga yang tersimpan di server, jadi struk bisa dicari di Riwayat Transaksi setelah terkirim.

## Alur data

1. Saat bayar, aplikasi mencoba menyimpan ke server (RPC `save_sale`). Gagal jaringan atau
   menggantung lebih dari 15 detik: penjualan masuk antrean di IndexedDB.
2. Setiap penjualan punya `client_id` unik. Server menolak menyimpan dua kali untuk `client_id`
   yang sama, jadi kirim ulang tidak pernah membuat transaksi ganda.
3. Antrean dikirim berurutan saat koneksi kembali, saat aplikasi dibuka lagi, dan setiap 30 detik.
4. Jam transaksi di server = jam penjualan di perangkat (dibatasi ke rentang sesi kas).

### Kalau stok di server kurang

Stok dihitung per outlet, jadi penjualan di cabang lain tidak berpengaruh. Kekurangan hanya
terjadi kalau selama offline stok outlet yang sama berubah dari perangkat lain (kasir kedua,
opname, transfer keluar) atau angka stok memang sudah tidak cocok dengan rak.

Penjualan offline tetap disimpan. Server menambah stok sebesar kekurangannya (mutasi
`adjustment` berketerangan "Koreksi otomatis: penjualan offline ...") dan menandai transaksi
`needs_review`. Kasir mendapat pemberitahuan di daftar antrean. Admin bisa melihat semuanya:

```sql
select receipt_no, created_at, review_note
  from e_pos.transactions
 where needs_review
 order by created_at desc;
```

Cocokkan dengan stok fisik lewat opname. Penjualan online tetap ditolak kalau stok kurang.

### Kalau server menolak penjualan offline

Contoh: harga produk diubah admin selama offline, produk dinonaktifkan, atau sesi kas sudah
ditutup dari perangkat lain. Penjualan ditandai "Ditolak server" dengan alasannya. Kasir bisa
**Coba lagi** setelah masalahnya dibereskan, atau mencatatnya manual lalu **Hapus** dari antrean.

## Aturan pengaman

- Tutup sesi kas diblokir selama offline atau masih ada antrean, supaya hitungan kas seharusnya
  tidak meleset.
- Logout dengan antrean tersisa meminta konfirmasi. Antrean tidak dihapus; terkirim saat kasir
  yang sama login lagi di perangkat itu.
- Jangan hapus data browser/situs di perangkat kasir selama masih ada penjualan offline.

## Saran perangkat untuk listrik mati

- Laptop/tablet kasir dengan baterai, printer struk Bluetooth berbaterai atau tersambung UPS.
- Modem/router di UPS kecil membuat kasir tetap online selama ISP masih menyala.

## File terkait

- `lib/pos/offline/`: deteksi koneksi, IndexedDB, antrean & sinkron, aturan murni (dites).
- `public/sw.js`: menyimpan kerangka aplikasi supaya bisa dibuka tanpa internet.
- `supabase/migrations/067_offline_sales.sql`: RPC `save_sale` dan kolom transaksi baru.
