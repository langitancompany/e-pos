-- Migration 060: kondisi barang retur (baik / rusak) per item
-- Target schema: e_pos. WAJIB setelah 057 dan 058. Aman dijalankan ulang.
--
-- Isi:
--   1. Kolom transaction_items.returned_damaged_qty: jumlah qty yang diretur
--      dalam kondisi rusak. Bagian ini tetap dikembalikan dananya, tetapi
--      TIDAK masuk stok (tidak ada baris stock_movements untuknya). HPP-nya
--      tetap menjadi beban toko.
--   2. return_transaction menerima "damaged_qty" per item (opsional, default 0).
--      Seluruh definisi ditulis ulang dari versi live (sudah memuat 039 & 057).
--      Satu-satunya perubahan: pemisahan qty baik/rusak untuk stok dan kolom baru.

begin;

set local search_path = e_pos, public;

alter table e_pos.transaction_items
  add column if not exists returned_damaged_qty integer not null default 0
    check (returned_damaged_qty >= 0);

comment on column e_pos.transaction_items.returned_damaged_qty is
  'Bagian dari returned_qty yang kondisinya rusak. Tidak kembali ke stok, HPP-nya tetap beban.';

create or replace function e_pos.return_transaction(p_transaction_id uuid, p_items jsonb, p_reason text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'e_pos'
as $function$
declare
  v_status e_pos.transaction_status;
  v_related uuid;
  v_sale_subtotal bigint;
  v_sale_total bigint;
  v_factor numeric;
  v_prev_refunded bigint;
  v_item jsonb;
  v_ti record;
  v_qty integer;
  v_damaged integer;
  v_good integer;
  v_damaged_total integer := 0;
  v_refund_total bigint := 0;
  v_line_refund bigint;
  v_cap_left bigint;
  v_return_id uuid;
  v_sequence bigint;
  v_receipt_no text;
  v_shift_id uuid;
  v_paid_cash bigint := 0;
  v_paid_digital bigint := 0;
  v_paid_transfer bigint := 0;
  v_paid_all bigint := 0;
  v_refund_cash bigint := 0;
  v_refund_digital bigint := 0;
  v_refund_transfer bigint := 0;
  v_refund_unrecorded bigint := 0;
  v_customer_id uuid;
  v_points_earned integer;
  v_points_redeemed integer;
  v_gross_returned numeric;
  v_ratio numeric;
  v_target integer;
  v_already integer;
  v_balance integer;
  v_rev integer;
  v_back integer;
  v_points_reversed integer := 0;
  v_points_returned integer := 0;
begin
  if not e_pos.has_permission_action('retur_void', 'create') then
    raise exception 'Anda tidak punya izin untuk retur transaksi';
  end if;

  if p_reason is null or trim(p_reason) = '' then
    raise exception 'Alasan retur wajib diisi';
  end if;

  if p_items is null
     or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0
  then
    raise exception 'Pilih minimal 1 item untuk diretur';
  end if;

  select status, related_transaction_id, subtotal, total,
         customer_id, points_earned, points_redeemed
  into v_status, v_related, v_sale_subtotal, v_sale_total,
       v_customer_id, v_points_earned, v_points_redeemed
  from e_pos.transactions
  where id = p_transaction_id
  for update;

  if not found then
    raise exception 'Transaksi tidak ditemukan';
  end if;

  -- Baris retur itu sendiri (related_transaction_id terisi) tidak boleh
  -- diretur lagi. Transaksi penjualan boleh PAID atau sudah pernah diretur
  -- sebagian (RETURN) — sisa qty dijaga per item di bawah.
  if v_related is not null or v_status not in ('PAID', 'RETURN') then
    raise exception 'Hanya transaksi penjualan berstatus PAID atau RETURN (sebagian) yang bisa diretur';
  end if;

  -- Faktor proporsional: yang dibayar pelanggan dibanding jumlah subtotal item.
  v_factor := case
    when v_sale_subtotal is not null and v_sale_subtotal > 0
      then v_sale_total::numeric / v_sale_subtotal
    else 1
  end;

  -- Total refund dari retur-retur sebelumnya (kolom subtotal baris RETURN
  -- menyimpan nilai refund positif — lihat insert di bawah).
  select coalesce(sum(subtotal), 0)
  into v_prev_refunded
  from e_pos.transactions
  where related_transaction_id = p_transaction_id
    and status = 'RETURN';

  -- Nomor struk retur dibuat lebih awal supaya baris retur bisa dibuat
  -- sebelum item-itemnya (item butuh transaction_id baris retur).
  select coalesce(max(split_part(receipt_no, '/', 4)::bigint), 0) + 1
  into v_sequence
  from e_pos.transactions
  where receipt_no like
    'LCO-RTR/' || to_char(now(), 'YY') || '/' || to_char(now(), 'MM') || '/%';

  v_receipt_no :=
    'LCO-RTR/' || to_char(now(), 'YY') || '/' || to_char(now(), 'MM')
    || '/' || lpad(v_sequence::text, 6, '0');

  -- Shift kasir yang sedang buka (kalau ada).
  if auth.uid() is not null then
    select id into v_shift_id
    from e_pos.shift_sessions
    where cashier_id = auth.uid()
      and status = 'OPEN'
    limit 1;
  end if;

  -- Baris retur dibuat dulu dengan angka sementara 0; total diisi di akhir
  -- setelah semua item dihitung (dalam satu transaksi database, jadi aman).
  insert into e_pos.transactions (
    receipt_no, status, subtotal, discount, tax, total,
    cashier_id, shift_id, void_reason, related_transaction_id
  )
  values (
    v_receipt_no, 'RETURN', 0, 0, 0, 0,
    auth.uid(), v_shift_id, p_reason, p_transaction_id
  )
  returning id into v_return_id;

  for v_item in
    select value from jsonb_array_elements(p_items)
  loop
    select id, product_id, sku, product_name, unit, unit_price,
           qty, subtotal, returned_qty
    into v_ti
    from e_pos.transaction_items
    where id = (v_item->>'transaction_item_id')::uuid
      and transaction_id = p_transaction_id
    for update;

    if not found then
      raise exception 'Item transaksi tidak ditemukan: %', v_item->>'transaction_item_id';
    end if;

    v_qty := (v_item->>'qty')::integer;

    if v_qty is null or v_qty <= 0 then
      raise exception 'Qty retur tidak valid untuk item %', v_ti.id;
    end if;

    if v_ti.returned_qty + v_qty > v_ti.qty then
      raise exception 'Qty retur melebihi sisa qty yang bisa diretur untuk item %', v_ti.id;
    end if;

    -- (060) Qty rusak: 0 sampai qty retur. Sisanya (baik) masuk stok.
    v_damaged := coalesce((v_item->>'damaged_qty')::integer, 0);

    if v_damaged < 0 or v_damaged > v_qty then
      raise exception 'Qty rusak tidak valid untuk item % (harus 0 sampai qty retur)', v_ti.id;
    end if;

    v_good := v_qty - v_damaged;
    v_damaged_total := v_damaged_total + v_damaged;

    v_line_refund := round((v_ti.subtotal::numeric / v_ti.qty) * v_qty * v_factor);

    -- Batas atas: total semua retur tidak boleh melebihi total transaksi
    -- asli (menjaga dari selisih pembulatan rupiah).
    v_cap_left := greatest(v_sale_total - v_prev_refunded - v_refund_total, 0);
    v_line_refund := least(v_line_refund, v_cap_left);

    v_refund_total := v_refund_total + v_line_refund;

    update e_pos.transaction_items
    set returned_qty = returned_qty + v_qty,
        returned_damaged_qty = returned_damaged_qty + v_damaged
    where id = v_ti.id;

    insert into e_pos.transaction_items (
      transaction_id, product_id, sku, product_name, qty, unit,
      unit_price, discount, subtotal
    )
    values (
      v_return_id, v_ti.product_id, v_ti.sku, v_ti.product_name, v_qty,
      v_ti.unit, v_ti.unit_price, 0, v_line_refund
    );

    -- (060) Hanya qty baik yang kembali ke stok. Qty rusak tidak membuat
    -- baris stock_movements, supaya ledger stok tetap sesuai barang fisik.
    if v_ti.product_id is not null and v_good > 0 then
      update e_pos.products
      set stock = stock + v_good, updated_at = now()
      where id = v_ti.product_id and is_service = false;

      insert into e_pos.stock_movements (
        product_id, type, qty_delta, reference_id, reason, created_by
      )
      values (
        v_ti.product_id, 'return', v_good, p_transaction_id, p_reason, auth.uid()
      );
    end if;
  end loop;

  -- Pembagian refund menurut komposisi pembayaran asli.
  select
    coalesce(sum(amount) filter (where method = 'CASH'), 0),
    coalesce(sum(amount) filter (where method = 'DIGITAL'), 0),
    coalesce(sum(amount) filter (where method = 'TRANSFER'), 0),
    coalesce(sum(amount), 0)
  into v_paid_cash, v_paid_digital, v_paid_transfer, v_paid_all
  from e_pos.payments
  where transaction_id = p_transaction_id;

  if v_paid_all > 0 and v_refund_total > 0 then
    v_refund_cash := round(v_refund_total::numeric * v_paid_cash / v_paid_all);
    v_refund_digital := round(v_refund_total::numeric * v_paid_digital / v_paid_all);
    -- (057) dibatasi sisa supaya pembulatan tidak membuat total refund lebih besar.
    v_refund_transfer := least(
      round(v_refund_total::numeric * v_paid_transfer / v_paid_all),
      greatest(v_refund_total - v_refund_cash - v_refund_digital, 0));
    v_refund_unrecorded := v_refund_total - v_refund_cash - v_refund_digital - v_refund_transfer;
  else
    v_refund_unrecorded := v_refund_total;
  end if;

  if v_refund_cash > 0 and v_shift_id is null and auth.uid() is not null then
    raise exception 'Retur ini mengembalikan uang tunai. Buka shift kasir terlebih dahulu.';
  end if;

  if v_refund_cash > 0 then
    insert into e_pos.payments (transaction_id, method, amount, notes)
    values (v_return_id, 'CASH', -v_refund_cash, 'Refund tunai retur ' || v_receipt_no);
  end if;

  if v_refund_transfer > 0 then
    insert into e_pos.payments (transaction_id, method, amount, notes)
    values (
      v_return_id, 'TRANSFER', -v_refund_transfer,
      'Refund QRIS/transfer retur ' || v_receipt_no || ' (kembalikan manual ke rekening pelanggan)'
    );
  end if;

  if v_refund_digital > 0 then
    insert into e_pos.payments (transaction_id, method, amount, notes)
    values (
      v_return_id, 'DIGITAL', -v_refund_digital,
      'Refund digital retur ' || v_receipt_no || ' (pengembalian dana diproses manual)'
    );
  end if;

  -- Poin loyalti ikut retur.
  -- Porsi retur = nilai barang yang sudah diretur (KUMULATIF semua retur,
  -- termasuk yang sekarang) dibanding subtotal transaksi asli. Dengan hitungan
  -- kumulatif, retur sebagian berkali-kali tidak menumpuk selisih pembulatan:
  -- setelah semua barang diretur, total poin yang dicabut/dikembalikan pas
  -- sama dengan yang dulu didapat/dipakai.
  --   1. Poin yang DIDAPAT dari transaksi ini dicabut sebesar porsi retur.
  --      Kalau saldo pelanggan sudah lebih kecil (poinnya sudah terpakai),
  --      hanya sebesar saldo yang dicabut — saldo tidak pernah negatif.
  --      Sisanya dicoba lagi di retur berikutnya.
  --   2. Poin yang DIPAKAI sebagai potongan dikembalikan sebesar porsi retur.
  if v_customer_id is not null
     and (coalesce(v_points_earned, 0) > 0 or coalesce(v_points_redeemed, 0) > 0)
  then
    select coalesce(sum(subtotal::numeric / qty * returned_qty), 0)
    into v_gross_returned
    from e_pos.transaction_items
    where transaction_id = p_transaction_id;

    v_ratio := case
      when v_sale_subtotal > 0 then least(v_gross_returned / v_sale_subtotal, 1)
      else 0
    end;

    select loyalty_points into v_balance
    from e_pos.customers
    where id = v_customer_id
    for update;

    if found then

      if coalesce(v_points_earned, 0) > 0 then
        select coalesce(sum(-points_delta), 0) into v_already
        from e_pos.customer_point_logs
        where transaction_id = p_transaction_id and type = 'earn_return';

        v_target := round(v_points_earned * v_ratio);
        v_rev := least(greatest(v_target - v_already, 0), v_balance);

        if v_rev > 0 then
          v_balance := v_balance - v_rev;
          insert into e_pos.customer_point_logs (
            customer_id, type, points_delta, balance_after,
            reason, created_by, transaction_id
          )
          values (
            v_customer_id, 'earn_return', -v_rev, v_balance,
            'Poin belanja dicabut karena retur ' || v_receipt_no,
            auth.uid(), p_transaction_id
          );
          v_points_reversed := v_rev;
        end if;
      end if;

      if coalesce(v_points_redeemed, 0) > 0 then
        select coalesce(sum(points_delta), 0) into v_already
        from e_pos.customer_point_logs
        where transaction_id = p_transaction_id and type = 'redeem_return';

        v_target := round(v_points_redeemed * v_ratio);
        v_back := greatest(v_target - v_already, 0);

        if v_back > 0 then
          v_balance := v_balance + v_back;
          insert into e_pos.customer_point_logs (
            customer_id, type, points_delta, balance_after,
            reason, created_by, transaction_id
          )
          values (
            v_customer_id, 'redeem_return', v_back, v_balance,
            'Poin dipakai dikembalikan karena retur ' || v_receipt_no,
            auth.uid(), p_transaction_id
          );
          v_points_returned := v_back;
        end if;
      end if;

      if v_points_reversed > 0 or v_points_returned > 0 then
        update e_pos.customers
        set loyalty_points = v_balance, updated_at = now()
        where id = v_customer_id;
      end if;

    end if;
  end if;

  update e_pos.transactions
  set subtotal = v_refund_total,
      total = -v_refund_total,
      updated_at = now()
  where id = v_return_id;

  update e_pos.transactions
  set status = 'RETURN', updated_at = now()
  where id = p_transaction_id;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (
    auth.uid(), 'return_transaction', 'transaction', p_transaction_id,
    jsonb_build_object(
      'reason', p_reason,
      'return_transaction_id', v_return_id,
      'refund_amount', v_refund_total,
      'refund_cash', v_refund_cash,
      'refund_digital', v_refund_digital,
      'refund_transfer', v_refund_transfer,
      'refund_not_recorded', v_refund_unrecorded,
      'points_reversed', v_points_reversed,
      'points_returned', v_points_returned,
      'damaged_qty', v_damaged_total
    )
  );

  return jsonb_build_object(
    'success', true,
    'return_transaction_id', v_return_id,
    'receipt_no', v_receipt_no,
    'refund_amount', v_refund_total,
    'refund_cash', v_refund_cash,
    'refund_digital', v_refund_digital,
    'refund_transfer', v_refund_transfer,
    'refund_not_recorded', v_refund_unrecorded,
    'points_reversed', v_points_reversed,
    'points_returned', v_points_returned
  );
end;
$function$;

commit;
