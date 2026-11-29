-- Tes migration 057. Jalankan di SQL Editor Supabase SETELAH migration 057
-- selesai (nilai enum baru baru bisa dipakai setelah migration di-commit).
-- Semua perubahan di-rollback di akhir, jadi data asli aman.
-- Butuh minimal satu Super Admin aktif dan minimal satu outlet aktif.
-- Setiap pemeriksaan gagal memunculkan exception "TES GAGAL: ...".

begin;

set local search_path = e_pos, public;

do $$
declare
  v_uid uuid;
  v_shift uuid;
  v_branch uuid;
  v_product uuid;
  v_customer uuid;
  v_res jsonb;
  v_ret jsonb;
  v_failed boolean;
  v_cash_before bigint;
  v_cash_after bigint;
  v_item_id uuid;
  v_expected_points integer;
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

  insert into e_pos.products (sku, name, type, sell_price, stock, min_stock)
  values ('TES-057-A', 'Produk Tes 057', 'MERCHANDISE', 20000, 0, 0)
  returning id into v_product;
  perform e_pos.assign_product_branch(v_product, v_branch, 50, 0, null, null);

  insert into e_pos.customers (name, phone) values ('Pelanggan Tes 057', null)
  returning id into v_customer;

  v_item := jsonb_build_object(
    'product_id', v_product, 'qty', 2, 'unit_price', 20000, 'discount', 0, 'subtotal', 40000);

  v_cash_before := (e_pos.shift_cash_totals(v_shift)->>'expected_cash')::bigint;

  -- 1. QRIS/Transfer tunggal tersimpan, tidak menambah kas laci, dapat poin.
  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(v_item),
    p_subtotal := 40000, p_total := 40000,
    p_payment_method := 'TRANSFER', p_payment_amount := 40000,
    p_customer_id := v_customer);

  if not exists (select 1 from e_pos.payments
                  where transaction_id = (v_res->>'transaction_id')::uuid
                    and method = 'TRANSFER' and amount = 40000
                    and received_amount is null and change_amount = 0) then
    raise exception 'TES GAGAL: pembayaran TRANSFER tidak tersimpan benar';
  end if;

  v_cash_after := (e_pos.shift_cash_totals(v_shift)->>'expected_cash')::bigint;
  if v_cash_after <> v_cash_before then
    raise exception 'TES GAGAL: TRANSFER menambah kas laci (% -> %)', v_cash_before, v_cash_after;
  end if;

  v_expected_points := (40000 / e_pos.loyalty_earn_unit_for_user())::integer;
  if (v_res->>'points_earned')::integer <> v_expected_points then
    raise exception 'TES GAGAL: poin TRANSFER = %, seharusnya %', v_res->>'points_earned', v_expected_points;
  end if;

  -- 2. Nominal TRANSFER tidak sama dengan total ditolak.
  v_failed := false;
  begin
    perform e_pos.create_transaction(
      p_items := jsonb_build_array(v_item),
      p_subtotal := 40000, p_total := 40000,
      p_payment_method := 'TRANSFER', p_payment_amount := 10000);
  exception when raise_exception then v_failed := true;
  end;
  if not v_failed then raise exception 'TES GAGAL: TRANSFER dengan nominal kurang lolos'; end if;

  -- 3. Retur sebagian transaksi TRANSFER: refund tercatat sebagai TRANSFER negatif.
  select id into v_item_id from e_pos.transaction_items
   where transaction_id = (v_res->>'transaction_id')::uuid limit 1;

  v_ret := e_pos.return_transaction(
    (v_res->>'transaction_id')::uuid,
    jsonb_build_array(jsonb_build_object('transaction_item_id', v_item_id, 'qty', 1)),
    'Tes retur transfer');

  if (v_ret->>'refund_transfer')::bigint <> 20000
     or (v_ret->>'refund_cash')::bigint <> 0
     or (v_ret->>'refund_not_recorded')::bigint <> 0 then
    raise exception 'TES GAGAL: pembagian refund retur TRANSFER salah: %', v_ret;
  end if;

  if not exists (select 1 from e_pos.payments p
                   join e_pos.transactions t on t.id = p.transaction_id
                  where t.related_transaction_id = (v_res->>'transaction_id')::uuid
                    and p.method = 'TRANSFER' and p.amount = -20000) then
    raise exception 'TES GAGAL: baris refund TRANSFER negatif tidak ada';
  end if;

  if (e_pos.shift_cash_totals(v_shift)->>'expected_cash')::bigint <> v_cash_before then
    raise exception 'TES GAGAL: retur TRANSFER mengubah kas laci';
  end if;

  -- 4. Split tunai + QRIS/Transfer: hanya porsi tunai yang masuk laci.
  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(v_item),
    p_subtotal := 40000, p_total := 40000,
    p_payments := jsonb_build_array(
      jsonb_build_object('method', 'CASH', 'amount', 10000, 'received_amount', 20000),
      jsonb_build_object('method', 'TRANSFER', 'amount', 30000)));

  v_cash_after := (e_pos.shift_cash_totals(v_shift)->>'expected_cash')::bigint;
  if v_cash_after <> v_cash_before + 10000 then
    raise exception 'TES GAGAL: split tunai+transfer menambah kas % (seharusnya 10000)', v_cash_after - v_cash_before;
  end if;

  -- 5. Retur penuh transaksi split: refund dibagi 1/4 tunai, 3/4 transfer.
  select id into v_item_id from e_pos.transaction_items
   where transaction_id = (v_res->>'transaction_id')::uuid limit 1;

  v_ret := e_pos.return_transaction(
    (v_res->>'transaction_id')::uuid,
    jsonb_build_array(jsonb_build_object('transaction_item_id', v_item_id, 'qty', 2)),
    'Tes retur split');

  if (v_ret->>'refund_cash')::bigint <> 10000
     or (v_ret->>'refund_transfer')::bigint <> 30000
     or (v_ret->>'refund_not_recorded')::bigint <> 0 then
    raise exception 'TES GAGAL: pembagian refund retur split salah: %', v_ret;
  end if;

  -- 6. Retur transaksi tunai lama tetap seperti sebelumnya.
  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(v_item),
    p_subtotal := 40000, p_total := 40000,
    p_payment_method := 'CASH', p_payment_amount := 50000, p_received_amount := 50000);
  select id into v_item_id from e_pos.transaction_items
   where transaction_id = (v_res->>'transaction_id')::uuid limit 1;
  v_ret := e_pos.return_transaction(
    (v_res->>'transaction_id')::uuid,
    jsonb_build_array(jsonb_build_object('transaction_item_id', v_item_id, 'qty', 1)),
    'Tes retur tunai');
  if (v_ret->>'refund_cash')::bigint <> 20000 or (v_ret->>'refund_transfer')::bigint <> 0 then
    raise exception 'TES GAGAL: retur tunai berubah: %', v_ret;
  end if;

  -- 7. Pembulatan: refund 3 dibagi tunai 1/2 dan transfer 1/2 tidak boleh jadi 4.
  insert into e_pos.products (sku, name, type, sell_price, stock, min_stock)
  values ('TES-057-B', 'Produk Murah Tes 057', 'MERCHANDISE', 3, 0, 0)
  returning id into v_product;
  perform e_pos.assign_product_branch(v_product, v_branch, 10, 0, null, null);

  v_res := e_pos.create_transaction(
    p_items := jsonb_build_array(jsonb_build_object(
      'product_id', v_product, 'qty', 2, 'unit_price', 3, 'discount', 0, 'subtotal', 6)),
    p_subtotal := 6, p_total := 6,
    p_payments := jsonb_build_array(
      jsonb_build_object('method', 'CASH', 'amount', 3, 'received_amount', 3),
      jsonb_build_object('method', 'TRANSFER', 'amount', 3)));
  select id into v_item_id from e_pos.transaction_items
   where transaction_id = (v_res->>'transaction_id')::uuid limit 1;
  v_ret := e_pos.return_transaction(
    (v_res->>'transaction_id')::uuid,
    jsonb_build_array(jsonb_build_object('transaction_item_id', v_item_id, 'qty', 1)),
    'Tes pembulatan');
  if (v_ret->>'refund_cash')::bigint + (v_ret->>'refund_transfer')::bigint <> 3
     or (v_ret->>'refund_not_recorded')::bigint <> 0 then
    raise exception 'TES GAGAL: pembulatan refund melebihi total: %', v_ret;
  end if;

  raise notice 'SEMUA TES 057 LULUS';
end $$;

rollback;
