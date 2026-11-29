-- Tes migration 056. Jalankan di SQL Editor Supabase SETELAH migration 056.
-- Semua perubahan di-rollback di akhir. Dijalankan tanpa login (auth.uid() kosong),
-- jadi create_transaction tidak meminta shift kasir terbuka.

begin;

set local search_path = e_pos, public;

do $$
declare
  v_prod_cost uuid;
  v_prod_nocost uuid;
  v_cost bigint;
  v_cost_none bigint;
begin
  -- Stok awal wajib: create_transaction menolak penjualan barang fisik tanpa stok.
  -- Pola sama dengan tes 052 (kolom stock diisi saat insert).
  insert into e_pos.products (sku, name, type, is_service, sell_price, cost_price, stock, min_stock)
  values ('TES-HPP-1', 'TES Barang Modal', 'FASHION', false, 10000, 4000, 100, 0)
  returning id into v_prod_cost;

  insert into e_pos.products (sku, name, type, is_service, sell_price, cost_price, stock, min_stock)
  values ('TES-HPP-2', 'TES Tanpa Modal', 'FASHION', false, 5000, null, 100, 0)
  returning id into v_prod_nocost;

  -- 1. Item dengan cost_price terisi: snapshot = harga modal saat dijual
  perform e_pos.create_transaction(
    p_items := jsonb_build_array(jsonb_build_object(
      'product_id', v_prod_cost, 'qty', 2, 'unit_price', 10000, 'discount', 0, 'subtotal', 20000)),
    p_subtotal := 20000, p_total := 20000,
    p_payment_method := 'CASH', p_payment_amount := 20000, p_received_amount := 20000);

  select cost_snapshot into v_cost
    from e_pos.transaction_items
   where product_id = v_prod_cost
   order by created_at desc
   limit 1;
  if v_cost is distinct from 4000 then
    raise exception 'TES GAGAL: cost_snapshot harus 4000, dapat %', v_cost;
  end if;

  -- 2. Ubah harga modal produk, snapshot item lama TIDAK boleh ikut berubah
  update e_pos.products set cost_price = 6000 where id = v_prod_cost;
  select cost_snapshot into v_cost
    from e_pos.transaction_items
   where product_id = v_prod_cost
   order by created_at desc
   limit 1;
  if v_cost is distinct from 4000 then
    raise exception 'TES GAGAL: snapshot berubah ikut harga modal baru (dapat %)', v_cost;
  end if;

  -- 3. Produk tanpa harga modal: snapshot NULL (bukan 0)
  perform e_pos.create_transaction(
    p_items := jsonb_build_array(jsonb_build_object(
      'product_id', v_prod_nocost, 'qty', 1, 'unit_price', 5000, 'discount', 0, 'subtotal', 5000)),
    p_subtotal := 5000, p_total := 5000,
    p_payment_method := 'CASH', p_payment_amount := 5000, p_received_amount := 5000);

  select cost_snapshot into v_cost_none
    from e_pos.transaction_items
   where product_id = v_prod_nocost
   order by created_at desc
   limit 1;
  if v_cost_none is not null then
    raise exception 'TES GAGAL: produk tanpa harga modal harus NULL, dapat %', v_cost_none;
  end if;

  -- 4. Baris yang sudah punya snapshot tidak ditimpa trigger
  insert into e_pos.transaction_items (transaction_id, product_id, product_name, qty, unit_price, subtotal, cost_snapshot)
  select transaction_id, product_id, product_name, 1, unit_price, unit_price, 1234
    from e_pos.transaction_items
   where product_id = v_prod_cost
   limit 1;
  select cost_snapshot into v_cost
    from e_pos.transaction_items
   where product_id = v_prod_cost and cost_snapshot = 1234
   limit 1;
  if v_cost is distinct from 1234 then
    raise exception 'TES GAGAL: snapshot eksplisit ikut ditimpa trigger';
  end if;

  raise notice 'TES 056 LULUS: snapshot terisi, tidak berubah saat harga modal diubah, NULL untuk produk tanpa modal.';
end $$;

rollback;
