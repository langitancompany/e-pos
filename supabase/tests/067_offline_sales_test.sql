-- Tes migration 067 (penjualan offline). Jalankan di SQL Editor Supabase SETELAH migration 067.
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
  v_opened timestamptz;
  v_product uuid;
  v_item jsonb;
  v_args jsonb;
  v_res jsonb;
  v_res2 jsonb;
  v_client uuid;
  v_tx record;
  v_count integer;
  v_stock integer;
  v_failed boolean;
  v_msg text;
  v_off_receipt text := 'LCO-OFF/26/12/TES1-0001';
begin
  select id into v_uid from e_pos.profiles
   where is_active and 'super_admin' = any(roles) limit 1;
  if v_uid is null then
    raise exception 'TES GAGAL: tidak ada Super Admin aktif untuk menjalankan tes';
  end if;

  perform set_config('request.jwt.claim.sub', v_uid::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);

  select id, branch_id, opened_at into v_shift, v_branch, v_opened
    from e_pos.shift_sessions
   where cashier_id = v_uid and status = 'OPEN'
   limit 1;
  if v_shift is null then
    insert into e_pos.shift_sessions (cashier_id, opening_cash)
    values (v_uid, 0)
    returning id, branch_id, opened_at into v_shift, v_branch, v_opened;
  end if;
  if v_branch is null then
    raise exception 'TES GAGAL: shift tes tidak punya outlet';
  end if;
  -- Di dalam satu transaksi now() = jam buka shift tes; mundurkan supaya ada rentang jam.
  update e_pos.shift_sessions set opened_at = opened_at - interval '1 hour'
   where id = v_shift
   returning opened_at into v_opened;

  insert into e_pos.products (sku, name, type, sell_price, stock, min_stock)
  values ('TES-067-A', 'Produk Tes 067', 'MERCHANDISE', 20000, 0, 0)
  returning id into v_product;
  perform e_pos.assign_product_branch(v_product, v_branch, 5, 0, null, null);

  -- 1) Online: tersimpan dengan nomor LCO-STR dan client_id.
  v_item := jsonb_build_object('product_id', v_product, 'qty', 1, 'unit_price', 20000, 'discount', 0, 'subtotal', 20000);
  v_args := jsonb_build_object(
    'p_items', jsonb_build_array(v_item),
    'p_subtotal', 20000, 'p_discount', 0, 'p_tax', 0, 'p_total', 20000,
    'p_payment_method', 'CASH', 'p_payment_amount', 20000, 'p_received_amount', 20000,
    'p_points_redeemed', 0
  );
  v_client := gen_random_uuid();
  v_res := e_pos.save_sale(v_client, v_args);
  if (v_res->>'receipt_no') not like 'LCO-STR/%' then
    raise exception 'TES GAGAL: penjualan online harus bernomor LCO-STR, dapat %', v_res->>'receipt_no';
  end if;
  select * into v_tx from e_pos.transactions where id = (v_res->>'transaction_id')::uuid;
  if v_tx.client_id is distinct from v_client or v_tx.offline_synced_at is not null or v_tx.needs_review then
    raise exception 'TES GAGAL: kolom 067 transaksi online salah';
  end if;

  -- 2) Kirim ulang dengan client_id sama: tidak ada transaksi/stok ganda.
  v_res2 := e_pos.save_sale(v_client, v_args);
  if not coalesce((v_res2->>'already_saved')::boolean, false)
     or v_res2->>'transaction_id' <> v_res->>'transaction_id'
     or v_res2->>'payment_id' is null then
    raise exception 'TES GAGAL: kirim ulang harus mengembalikan transaksi yang sama, dapat %', v_res2;
  end if;
  select count(*) into v_count from e_pos.transactions where client_id = v_client;
  select stock into v_stock from e_pos.product_branches where product_id = v_product and branch_id = v_branch;
  if v_count <> 1 or v_stock <> 4 then
    raise exception 'TES GAGAL: kirim ulang membuat dobel (transaksi %, stok %)', v_count, v_stock;
  end if;

  -- 3) Offline: nomor struk & jam penjualan dari perangkat dipakai.
  v_client := gen_random_uuid();
  v_res := e_pos.save_sale(v_client, v_args, jsonb_build_object(
    'receipt_no', v_off_receipt,
    'created_at', v_opened + interval '1 second',
    'shift_id', v_shift
  ));
  select * into v_tx from e_pos.transactions where id = (v_res->>'transaction_id')::uuid;
  if v_tx.receipt_no <> v_off_receipt
     or v_tx.created_at <> v_opened + interval '1 second'
     or v_tx.offline_synced_at is null
     or v_tx.needs_review then
    raise exception 'TES GAGAL: penjualan offline tersimpan salah (%, %, %)', v_tx.receipt_no, v_tx.created_at, v_tx.needs_review;
  end if;
  if exists (select 1 from e_pos.payments where transaction_id = v_tx.id and created_at <> v_tx.created_at) then
    raise exception 'TES GAGAL: jam pembayaran offline harus sama dengan jam penjualan';
  end if;
  if (v_res->>'receipt_no') <> v_off_receipt then
    raise exception 'TES GAGAL: hasil RPC harus memuat nomor struk offline';
  end if;

  -- 4) Offline melebihi stok: tetap tersimpan, stok dikoreksi, ditandai perlu dicek.
  --    Stok sekarang 3, jual 5.
  v_client := gen_random_uuid();
  v_res := e_pos.save_sale(
    v_client,
    v_args
      || jsonb_build_object(
        'p_items', jsonb_build_array(v_item || jsonb_build_object('qty', 5, 'subtotal', 100000)),
        'p_subtotal', 100000, 'p_total', 100000, 'p_payment_amount', 100000, 'p_received_amount', 100000
      ),
    jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0002', 'created_at', now(), 'shift_id', v_shift)
  );
  select * into v_tx from e_pos.transactions where id = (v_res->>'transaction_id')::uuid;
  select stock into v_stock from e_pos.product_branches where product_id = v_product and branch_id = v_branch;
  if not v_tx.needs_review or v_tx.review_note is null or v_stock <> 0 then
    raise exception 'TES GAGAL: penjualan offline melebihi stok (review %, stok %)', v_tx.needs_review, v_stock;
  end if;
  if jsonb_array_length(v_res->'shortages') <> 1 or (v_res->'shortages'->0->>'added')::int <> 2 then
    raise exception 'TES GAGAL: rincian kekurangan stok salah: %', v_res->'shortages';
  end if;
  if not exists (
    select 1 from e_pos.stock_movements
     where product_id = v_product and type = 'adjustment' and qty_delta = 2
       and reason like 'Koreksi otomatis: penjualan offline LCO-OFF/26/12/TES1-0002%'
  ) then
    raise exception 'TES GAGAL: mutasi koreksi stok tidak tercatat';
  end if;
  if (select p.stock from e_pos.products p where p.id = v_product) <> 0 then
    raise exception 'TES GAGAL: products.stock (total outlet) tidak sinkron';
  end if;

  -- 5) Online melebihi stok tetap ditolak (perilaku lama).
  v_failed := false;
  begin
    perform e_pos.save_sale(gen_random_uuid(), v_args);
  exception when others then
    v_failed := true;
  end;
  if not v_failed then
    raise exception 'TES GAGAL: penjualan online tanpa stok harus ditolak';
  end if;

  -- Stok untuk tes berikutnya.
  perform e_pos.adjust_stock(v_product, 'adjustment', 20, 'Tes 067', v_branch);

  -- 6) Offline: Digital, Piutang, dan poin ditolak.
  foreach v_msg in array array['DIGITAL', 'TEMPO'] loop
    v_failed := false;
    begin
      perform e_pos.save_sale(gen_random_uuid(), v_args || jsonb_build_object('p_payment_method', v_msg),
        jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0099', 'created_at', now(), 'shift_id', v_shift));
    exception when others then
      v_failed := sqlerrm like 'Penjualan offline hanya boleh Tunai atau Transfer%';
    end;
    if not v_failed then
      raise exception 'TES GAGAL: metode % harus ditolak saat offline', v_msg;
    end if;
  end loop;

  v_failed := false;
  begin
    perform e_pos.save_sale(gen_random_uuid(), v_args || jsonb_build_object(
        'p_payments', jsonb_build_array(
          jsonb_build_object('method', 'CASH', 'amount', 10000, 'received_amount', 10000),
          jsonb_build_object('method', 'DIGITAL', 'amount', 10000)
        )),
      jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0099', 'created_at', now(), 'shift_id', v_shift));
  exception when others then
    v_failed := sqlerrm like 'Penjualan offline hanya boleh Tunai atau Transfer%';
  end;
  if not v_failed then
    raise exception 'TES GAGAL: split dengan Digital harus ditolak saat offline';
  end if;

  v_failed := false;
  begin
    perform e_pos.save_sale(gen_random_uuid(), v_args || jsonb_build_object('p_points_redeemed', 3),
      jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0099', 'created_at', now(), 'shift_id', v_shift));
  exception when others then
    v_failed := sqlerrm like 'Poin pelanggan tidak bisa dipakai%';
  end;
  if not v_failed then
    raise exception 'TES GAGAL: poin harus ditolak saat offline';
  end if;

  -- 7) Sesi kas berbeda / sudah ditutup ditolak.
  v_failed := false;
  begin
    perform e_pos.save_sale(gen_random_uuid(), v_args,
      jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0099', 'created_at', now(), 'shift_id', gen_random_uuid()));
  exception when others then
    v_failed := sqlerrm like 'Sesi kas tempat struk%';
  end;
  if not v_failed then
    raise exception 'TES GAGAL: shift berbeda harus ditolak';
  end if;

  -- 8) Format nomor struk offline wajib LCO-OFF/.
  v_failed := false;
  begin
    perform e_pos.save_sale(gen_random_uuid(), v_args,
      jsonb_build_object('receipt_no', 'LCO-STR/26/12/000001', 'created_at', now(), 'shift_id', v_shift));
  exception when others then
    v_failed := sqlerrm = 'Nomor struk offline tidak valid.';
  end;
  if not v_failed then
    raise exception 'TES GAGAL: nomor struk offline palsu harus ditolak';
  end if;

  -- 9) Nomor offline bentrok dengan transaksi lain: diberi akhiran, tidak gagal.
  v_client := gen_random_uuid();
  v_res := e_pos.save_sale(v_client, v_args,
    jsonb_build_object('receipt_no', v_off_receipt, 'created_at', now(), 'shift_id', v_shift));
  if (v_res->>'receipt_no') <> v_off_receipt || '-' || left(v_client::text, 4) then
    raise exception 'TES GAGAL: nomor bentrok harus diberi akhiran, dapat %', v_res->>'receipt_no';
  end if;

  -- 10) Jam perangkat salah: dibatasi ke rentang sesi kas.
  v_res := e_pos.save_sale(gen_random_uuid(), v_args,
    jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0010', 'created_at', '2099-01-01T00:00:00Z', 'shift_id', v_shift));
  if (select created_at from e_pos.transactions where id = (v_res->>'transaction_id')::uuid) > now() then
    raise exception 'TES GAGAL: jam masa depan harus dibatasi ke sekarang';
  end if;
  v_res := e_pos.save_sale(gen_random_uuid(), v_args,
    jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0011', 'created_at', '2000-01-01T00:00:00Z', 'shift_id', v_shift));
  if (select created_at from e_pos.transactions where id = (v_res->>'transaction_id')::uuid) <> v_opened then
    raise exception 'TES GAGAL: jam sebelum sesi dibuka harus dibatasi ke jam buka sesi';
  end if;

  -- 11) Respons online hilang, lalu dikirim lagi sebagai offline: nomor disamakan dengan struk cetak.
  v_client := gen_random_uuid();
  v_res := e_pos.save_sale(v_client, v_args);
  v_res2 := e_pos.save_sale(v_client, v_args,
    jsonb_build_object('receipt_no', 'LCO-OFF/26/12/TES1-0012', 'created_at', now(), 'shift_id', v_shift));
  if v_res2->>'transaction_id' <> v_res->>'transaction_id'
     or (select receipt_no from e_pos.transactions where id = (v_res->>'transaction_id')::uuid) <> 'LCO-OFF/26/12/TES1-0012' then
    raise exception 'TES GAGAL: kirim ulang offline harus memakai nomor struk yang dicetak';
  end if;

  -- 12) client_id milik kasir lain ditolak.
  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  v_failed := false;
  begin
    perform e_pos.save_sale(v_client, v_args);
  exception when others then
    v_failed := sqlerrm = 'ID transaksi perangkat sudah dipakai kasir lain.';
  end;
  if not v_failed then
    raise exception 'TES GAGAL: client_id kasir lain harus ditolak';
  end if;

  raise notice 'SEMUA TES 067 LULUS';
end;
$$;

rollback;
