-- Migration 057: metode bayar QRIS statis / transfer bank (TRANSFER)
-- Target schema: e_pos. WAJIB setelah 056. Aman dijalankan ulang.
-- Satu transaksi: kalau ada langkah gagal, tidak ada yang berubah.
--
-- Latar belakang: toko menerima QRIS statis (stiker QRIS bank) dan transfer
-- bank di luar Midtrans. Tanpa metode sendiri, kasir terpaksa mencatatnya
-- sebagai Tunai, sehingga kas seharusnya di laci saat tutup shift ikut
-- bertambah padahal uangnya masuk ke rekening.
--
-- Isi:
--   1. Nilai enum baru payment_method 'TRANSFER'. Kasir memastikan dana sudah
--      masuk (notifikasi / mutasi rekening) sebelum menyimpan transaksi.
--   2. create_transaction TIDAK diubah. Sejak 056, metode selain CASH/TEMPO/
--      DIGITAL sudah diperlakukan benar: nominal tunggal wajib = total, tidak
--      masuk hitungan kas laci (shift_cash_totals hanya membaca CASH), dan
--      dapat poin seperti pembayaran lunas lainnya.
--   3. return_transaction: refund dibagi juga ke porsi TRANSFER (baris
--      pembayaran negatif TRANSFER, dikembalikan manual ke rekening
--      pelanggan). Sebelumnya porsi ini akan jatuh ke "bagian piutang".
--      Diubah lewat penggantian teks pada definisi LIVE (pola 048/055/056);
--      migration berhenti dengan error kalau teks yang dicari tidak ditemukan.
--
-- Catatan: ALTER TYPE ... ADD VALUE boleh di dalam transaksi (PostgreSQL 12+),
-- tetapi nilai barunya baru bisa DIPAKAI setelah commit. Migration ini tidak
-- memakainya; jalankan file tes 057 SETELAH migration ini selesai.

begin;

set local search_path = e_pos, public;

do $$
begin
  if position('digital_order_verified' in pg_get_functiondef('e_pos.create_transaction_digital'::regproc)) = 0 then
    raise exception 'Jalankan migration 056_secure_create_transaction.sql terlebih dulu.';
  end if;
end $$;

-- 1. Nilai enum baru
alter type e_pos.payment_method add value if not exists 'TRANSFER' after 'DIGITAL';

comment on type e_pos.payment_method is
  'Metode bayar: CASH = tunai, DIGITAL = pembayaran digital (Midtrans), TRANSFER = QRIS statis / transfer bank yang dicek manual oleh kasir, TEMPO = piutang.';


-- 2. return_transaction: porsi refund TRANSFER

do $$
declare
  v_oid oid;
  v_def text;

  -- Ganti `p_old` dengan `p_new` dan pastikan jumlah kemunculannya tepat `p_expected`.
  -- Pola dicari sebagai teks biasa (bukan regex).
  v_count integer;
begin
  select p.oid into v_oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'e_pos' and p.proname = 'return_transaction';

  if v_oid is null then
    raise exception 'Migration 057: return_transaction tidak ditemukan di schema e_pos.';
  end if;

  v_def := pg_get_functiondef(v_oid);

  if position('v_refund_transfer' in v_def) > 0 then
    raise notice 'Migration 057: return_transaction sudah dipatch, dilewati.';
    return;
  end if;

  -- a. Variabel baru
  v_count := (length(v_def) - length(replace(v_def, 'v_paid_digital bigint := 0;', ''))) / length('v_paid_digital bigint := 0;');
  if v_count <> 1 then
    raise exception 'Migration 057: deklarasi v_paid_digital ditemukan % kali (harus 1).', v_count;
  end if;
  v_def := replace(v_def, 'v_paid_digital bigint := 0;',
    E'v_paid_digital bigint := 0;\n  v_paid_transfer bigint := 0;');

  v_count := (length(v_def) - length(replace(v_def, 'v_refund_digital bigint := 0;', ''))) / length('v_refund_digital bigint := 0;');
  if v_count <> 1 then
    raise exception 'Migration 057: deklarasi v_refund_digital ditemukan % kali (harus 1).', v_count;
  end if;
  v_def := replace(v_def, 'v_refund_digital bigint := 0;',
    E'v_refund_digital bigint := 0;\n  v_refund_transfer bigint := 0;');

  -- b. Jumlah yang dibayar lewat TRANSFER pada transaksi asli
  v_count := (length(v_def) - length(replace(v_def, 'coalesce(sum(amount) filter (where method = ''DIGITAL''), 0),', '')))
             / length('coalesce(sum(amount) filter (where method = ''DIGITAL''), 0),');
  if v_count <> 1 then
    raise exception 'Migration 057: penjumlahan DIGITAL ditemukan % kali (harus 1).', v_count;
  end if;
  v_def := replace(v_def, 'coalesce(sum(amount) filter (where method = ''DIGITAL''), 0),',
    E'coalesce(sum(amount) filter (where method = ''DIGITAL''), 0),\n    coalesce(sum(amount) filter (where method = ''TRANSFER''), 0),');

  v_count := (length(v_def) - length(replace(v_def, 'into v_paid_cash, v_paid_digital, v_paid_all', '')))
             / length('into v_paid_cash, v_paid_digital, v_paid_all');
  if v_count <> 1 then
    raise exception 'Migration 057: INTO v_paid_cash, v_paid_digital, v_paid_all ditemukan % kali (harus 1).', v_count;
  end if;
  v_def := replace(v_def, 'into v_paid_cash, v_paid_digital, v_paid_all',
    'into v_paid_cash, v_paid_digital, v_paid_transfer, v_paid_all');

  -- c. Porsi refund TRANSFER
  v_count := (length(v_def) - length(replace(v_def, 'v_refund_unrecorded := v_refund_total - v_refund_cash - v_refund_digital;', '')))
             / length('v_refund_unrecorded := v_refund_total - v_refund_cash - v_refund_digital;');
  if v_count <> 1 then
    raise exception 'Migration 057: rumus v_refund_unrecorded ditemukan % kali (harus 1).', v_count;
  end if;
  v_def := replace(v_def, 'v_refund_unrecorded := v_refund_total - v_refund_cash - v_refund_digital;',
    E'-- (057) dibatasi sisa supaya pembulatan tidak membuat total refund lebih besar.\n'
    || E'    v_refund_transfer := least(\n'
    || E'      round(v_refund_total::numeric * v_paid_transfer / v_paid_all),\n'
    || E'      greatest(v_refund_total - v_refund_cash - v_refund_digital, 0));\n'
    || E'    v_refund_unrecorded := v_refund_total - v_refund_cash - v_refund_digital - v_refund_transfer;');

  -- d. Baris pembayaran negatif TRANSFER (sebelum blok refund digital)
  v_count := (length(v_def) - length(replace(v_def, 'if v_refund_digital > 0 then', '')))
             / length('if v_refund_digital > 0 then');
  if v_count <> 1 then
    raise exception 'Migration 057: blok refund digital ditemukan % kali (harus 1).', v_count;
  end if;
  v_def := replace(v_def, 'if v_refund_digital > 0 then',
    E'if v_refund_transfer > 0 then\n'
    || E'    insert into e_pos.payments (transaction_id, method, amount, notes)\n'
    || E'    values (\n'
    || E'      v_return_id, ''TRANSFER'', -v_refund_transfer,\n'
    || E'      ''Refund QRIS/transfer retur '' || v_receipt_no || '' (kembalikan manual ke rekening pelanggan)''\n'
    || E'    );\n'
    || E'  end if;\n\n'
    || E'  if v_refund_digital > 0 then');

  -- e. Hasil RPC ikut membawa refund_transfer
  v_count := (length(v_def) - length(replace(v_def, '''refund_digital'', v_refund_digital,', '')))
             / length('''refund_digital'', v_refund_digital,');
  if v_count < 1 then
    raise exception 'Migration 057: kunci refund_digital pada hasil RPC tidak ditemukan.';
  end if;
  v_def := replace(v_def, '''refund_digital'', v_refund_digital,',
    E'''refund_digital'', v_refund_digital,\n      ''refund_transfer'', v_refund_transfer,');

  execute v_def;
end $$;

commit;

-- Cek cepat (opsional):
--   select 'TRANSFER' = any(enum_range(null::e_pos.payment_method)::text[]);
--   select position('v_refund_transfer' in pg_get_functiondef('e_pos.return_transaction'::regproc)) > 0;
