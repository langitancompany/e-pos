-- Tes migration 056. Jalankan di SQL Editor Supabase SETELAH migration 056.
-- Semua perubahan di-rollback di akhir, jadi data asli aman.
-- Butuh minimal satu Super Admin aktif dan minimal satu outlet aktif.
-- Setiap pemeriksaan gagal memunculkan exception "TES GAGAL: ...".
-- Kalau Super Admin itu sedang punya shift terbuka, shift itu dipakai
-- (perubahan tetap di-rollback); kalau tidak, shift tes dibuka sementara.

begin;

set local search_path = e_pos, public;

do $$
declare
  v_uid uuid;
  v_noperm uuid := gen_random_uuid();
  v_shift uuid;
  v_branch uuid;
  v_product uuid;
  v_custom uuid;
  v_res jsonb;
  v_failed boolean;
  v_msg text;
  v_pay record;
  v_receipt text;
  v_expected_prefix text;

  -- Satu item produk biasa (harga 20.000) siap kirim.
  v_item jsonb;
begin
  select id into v_uid from e_pos.profiles
   where is_active and 'super_admin' = any(roles) limit 1;
  if v_uid is null then
    raise exception 'TES GAGAL: tidak ada Super Admin aktif untuk menjalankan tes';
  end if;

  perform set_config('request.jwt.claim.sub', v_uid::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);

  select id, branch_id into v_shift, v_branch
    from e_pos.shift_sessions
   where cashier_id = v_uid and status = 'OPEN'
   limit 1;
  if v_shift is null then
    insert into e_pos.shift_sessions (cashier_id, opening_cash)
    values (v_uid, 0)
    returning id, branch_id into v_shift, v_branch;
  end if;
  if v_branch is null then
    raise exception 'TES GAGAL: shift tes tidak punya outlet';
  end if;

  insert into e_pos.products (sku, name, type, sell_price, stock, min_stock)
  values ('TES-056-A', 'Produk Tes 056', 'MERCHANDISE', 20000, 0, 0)
  returning id into v_product;
  perform e_pos.assign_product_branch(v_product, v_branch, 50, 0, null, null);

  insert into e_pos.products (sku, name, type, is_service, sell_price, is_custom_price, min_price)
  values ('TES-056-H', 'Cetak Tes 056', 'JASA', true, 10000, true, 5000)
  returning id into v_custom;
  perform e_pos.bulk_assign_product_branch(v_branch, array[v_custom]);

  v_item := jsonb_build_object(
    'product_id', v_product, 'qty', 1, 'unit_price', 20000, 'discount', 0, 'subtotal', 20000);

  -- 1. Tunai normal: dibayar 50.000 untuk total 20.000.
  --    payments.amount = total, uang diterima & kembalian tercatat terpisah.
  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(v_item),
    p_subtotal := 20000, p_total := 20000,
    p_payment_method := 'CASH', p_payment_amount := 50000, p_received_amount := 50000);

  select amount, received_amount, change_amount into v_pay
    from e_pos.payments where transaction_id = (v_res->>'transaction_id')::uuid;
  if v_pay.amount <> 20000 or v_pay.received_amount <> 50000 or v_pay.change_amount <> 30000 then
    raise exception 'TES GAGAL: pembayaran tunai tersimpan amount=%, diterima=%, kembali=% (seharusnya 20000/50000/30000)',
      v_pay.amount, v_pay.received_amount, v_pay.change_amount;
  end if;
  if (v_res->>'change_amount')::bigint <> 30000 then
    raise exception 'TES GAGAL: change_amount hasil RPC = %, seharusnya 30000', v_res->>'change_amount';
  end if;

  -- 2. Nomor struk memakai bulan WIB.
  v_receipt := v_res->>'receipt_no';
  v_expected_prefix := 'LCO-STR/' || to_char(now() at time zone 'Asia/Jakarta', 'YY/MM') || '/';
  if v_receipt not like v_expected_prefix || '%' then
    raise exception 'TES GAGAL: nomor struk % tidak berawalan %', v_receipt, v_expected_prefix;
  end if;

  -- 3. Harga satuan diubah dari browser ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(jsonb_build_object(
        'product_id', v_product, 'qty', 1, 'unit_price', 1, 'discount', 0, 'subtotal', 1)),
      p_subtotal := 1, p_total := 1,
      p_payment_method := 'CASH', p_payment_amount := 1, p_received_amount := 1);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: harga Rp1 untuk produk 20.000 lolos'; end if;

  -- 4. Subtotal item tidak sama dengan harga x jumlah ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(jsonb_build_object(
        'product_id', v_product, 'qty', 2, 'unit_price', 20000, 'discount', 0, 'subtotal', 20000)),
      p_subtotal := 20000, p_total := 20000,
      p_payment_method := 'CASH', p_payment_amount := 20000, p_received_amount := 20000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: subtotal item palsu lolos'; end if;

  -- 5. p_subtotal tidak sama dengan jumlah item ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 5000, p_total := 5000,
      p_payment_method := 'CASH', p_payment_amount := 5000, p_received_amount := 5000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: subtotal transaksi palsu lolos'; end if;

  -- 6. Total tidak sama dengan subtotal - potongan + pajak ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 1000,
      p_payment_method := 'CASH', p_payment_amount := 1000, p_received_amount := 1000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: total palsu lolos'; end if;

  -- 7. Potongan + pajak yang konsisten tetap diterima.
  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(v_item),
    p_subtotal := 20000, p_discount := 2000, p_tax := 1980, p_total := 19980,
    p_payment_method := 'CASH', p_payment_amount := 20000, p_received_amount := 20000);
  if (select amount from e_pos.payments where transaction_id = (v_res->>'transaction_id')::uuid) <> 19980 then
    raise exception 'TES GAGAL: pembayaran dengan potongan & pajak tidak tercatat 19980';
  end if;

  -- 8. DIGITAL langsung lewat create_transaction ditolak (tunggal dan split).
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 20000,
      p_payment_method := 'DIGITAL', p_payment_amount := 20000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: DIGITAL tanpa Midtrans lolos (tunggal)'; end if;

  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 20000,
      p_payments := jsonb_build_array(
        jsonb_build_object('method', 'CASH', 'amount', 10000, 'received_amount', 10000),
        jsonb_build_object('method', 'DIGITAL', 'amount', 10000)));
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: DIGITAL tanpa Midtrans lolos (split)'; end if;

  -- 9. Penanda digital dipasang manual lalu create_transaction dipanggil dua kali:
  --    panggilan kedua harus ditolak (penanda hanya berlaku sekali).
  perform set_config('e_pos.digital_order_verified', 'TES-ORDER', true);
  perform e_pos.create_transaction(
    p_items := jsonb_build_array(v_item),
    p_subtotal := 20000, p_total := 20000,
    p_payment_method := 'DIGITAL', p_payment_amount := 20000);
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 20000,
      p_payment_method := 'DIGITAL', p_payment_amount := 20000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: penanda digital bisa dipakai dua kali'; end if;

  -- 10. TEMPO dengan nominal bayar tidak sama dengan total ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 20000,
      p_customer_name := 'Pelanggan Tes',
      p_payment_method := 'TEMPO', p_payment_amount := 5000,
      p_due_date := current_date + 7);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: TEMPO dengan nominal tidak sama total lolos'; end if;

  -- 11. Harga khusus outlet: harga lama ditolak, harga outlet diterima.
  perform e_pos.update_product_branch(v_product, v_branch, true, 0, 25000, false);
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 20000,
      p_payment_method := 'CASH', p_payment_amount := 20000, p_received_amount := 20000);
  exception when raise_exception then
    v_failed := true;
    get stacked diagnostics v_msg = message_text;
  end;
  if not v_failed then raise exception 'TES GAGAL: harga lama lolos padahal outlet punya harga khusus'; end if;
  if v_msg not like '%sudah berubah%' then
    raise exception 'TES GAGAL: pesan harga berubah tidak jelas: %', v_msg;
  end if;

  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(jsonb_build_object(
      'product_id', v_product, 'qty', 1, 'unit_price', 25000, 'discount', 0, 'subtotal', 25000)),
    p_subtotal := 25000, p_total := 25000,
    p_payment_method := 'CASH', p_payment_amount := 25000, p_received_amount := 25000);
  if (select unit_price from e_pos.transaction_items
       where transaction_id = (v_res->>'transaction_id')::uuid) <> 25000 then
    raise exception 'TES GAGAL: harga outlet tidak tersimpan';
  end if;
  perform e_pos.update_product_branch(v_product, v_branch, true, 0, null, true);

  -- 12. Harga bebas: subtotal kecil dengan unit_price di atas minimum ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(jsonb_build_object(
        'product_id', v_custom, 'qty', 1, 'unit_price', 8000, 'discount', 0,
        'subtotal', 1000, 'description', 'Cetak A4')),
      p_subtotal := 1000, p_total := 1000,
      p_payment_method := 'CASH', p_payment_amount := 1000, p_received_amount := 1000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: batas minimum harga bebas bisa dilewati lewat subtotal'; end if;

  -- 13. Harga bebas yang valid tetap diterima.
  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(jsonb_build_object(
      'product_id', v_custom, 'qty', 3, 'unit_price', 8000, 'discount', 0,
      'subtotal', 24000, 'description', 'Cetak A4')),
    p_subtotal := 24000, p_total := 24000,
    p_payment_method := 'CASH', p_payment_amount := 24000, p_received_amount := 30000);
  if not exists (select 1 from e_pos.transaction_items
                  where transaction_id = (v_res->>'transaction_id')::uuid
                    and unit_price = 8000 and qty = 3 and subtotal = 24000) then
    raise exception 'TES GAGAL: item harga bebas valid tidak tersimpan benar';
  end if;

  -- 14. User tanpa izin Kasir ditolak.
  insert into e_pos.profiles (id, full_name, roles, permissions, is_active)
  values (v_noperm, 'TES 056 Tanpa Kasir', array['qc'], '{}'::jsonb, true);
  perform set_config('request.jwt.claim.sub', v_noperm::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_noperm, 'role', 'authenticated')::text, true);

  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 20000, p_total := 20000,
      p_payment_method := 'CASH', p_payment_amount := 20000, p_received_amount := 20000);
  exception when raise_exception then
    v_failed := true;
    get stacked diagnostics v_msg = message_text;
  end;
  if not v_failed then raise exception 'TES GAGAL: user tanpa izin Kasir bisa menyimpan penjualan'; end if;
  if v_msg not like '%izin menu Kasir%' then
    raise exception 'TES GAGAL: user tanpa izin ditolak dengan pesan lain: %', v_msg;
  end if;

  raise notice 'SEMUA TES 056 LULUS';
end $$;

rollback;
