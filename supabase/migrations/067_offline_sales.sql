-- 067: Penjualan offline (kasir tetap jalan saat internet atau listrik mati).
--
-- Perangkat kasir menyimpan penjualan di IndexedDB selama offline, lalu mengirimnya lewat
-- RPC save_sale saat koneksi kembali. RPC ini membungkus create_transaction (062/064):
--
-- 1. Idempoten. Setiap penjualan membawa client_id (UUID dari perangkat). Kalau client_id
--    sudah tersimpan, RPC mengembalikan transaksi yang ada, tidak membuat duplikat. Karena
--    itu penjualan online juga lewat RPC ini: kalau respons hilang di jalan, perangkat aman
--    mengirim ulang.
-- 2. Penjualan offline (p_offline terisi) memakai nomor struk yang sudah dicetak perangkat
--    (format LCO-OFF/YY/MM/KODE-0001) dan jam penjualan aslinya, bukan jam sinkron.
-- 3. Kalau stok outlet di server sudah tidak cukup, penjualan offline TETAP disimpan: stok
--    ditambah otomatis lewat mutasi 'adjustment' sebesar kekurangannya, lalu transaksi
--    ditandai needs_review supaya admin mencocokkan stok fisik (opname). Barang sudah
--    diserahkan dan uang sudah di laci, jadi menolak penjualan justru membuat kas selisih.
--    Penjualan online tetap ditolak kalau stok kurang, sama seperti sebelumnya.
-- 4. Penjualan offline hanya boleh Tunai dan Transfer manual, tanpa pemakaian poin, dan
--    harus masuk ke sesi kas yang sama dengan saat penjualan dibuat.
--
-- Bergantung pada: 047/052 (cabang & stok per outlet), 057 (TRANSFER), 062 (create_transaction 16 argumen).

alter table e_pos.transactions
  add column if not exists client_id uuid,
  add column if not exists offline_synced_at timestamptz,
  add column if not exists needs_review boolean not null default false,
  add column if not exists review_note text;

create unique index if not exists transactions_client_id_key
  on e_pos.transactions (client_id)
  where client_id is not null;

create index if not exists transactions_needs_review_idx
  on e_pos.transactions (created_at desc)
  where needs_review;

comment on column e_pos.transactions.client_id is
  'UUID dari perangkat kasir untuk mencegah transaksi ganda saat kirim ulang. Migration 067.';
comment on column e_pos.transactions.offline_synced_at is
  'Terisi kalau transaksi dibuat saat offline: waktu transaksi diterima server. created_at = jam penjualan asli. Migration 067.';
comment on column e_pos.transactions.needs_review is
  'True kalau penjualan offline melebihi stok sistem dan stok ditambah otomatis. Cocokkan dengan stok fisik. Migration 067.';

create or replace function e_pos.save_sale(
  p_client_id uuid,
  p_args jsonb,
  p_offline jsonb default null::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_uid uuid := auth.uid();
  v_is_offline boolean := p_offline is not null and jsonb_typeof(p_offline) = 'object';
  v_existing record;
  v_shift record;
  v_receipt text;
  v_created timestamptz;
  v_method text;
  v_line jsonb;
  v_item record;
  v_product record;
  v_stock integer;
  v_short integer;
  v_shortages jsonb := '[]'::jsonb;
  v_result jsonb;
  v_tx_id uuid;
  v_note text;
begin
  if v_uid is null then
    raise exception 'Harus login untuk menyimpan transaksi.';
  end if;
  if p_client_id is null then
    raise exception 'ID transaksi perangkat wajib diisi.';
  end if;
  if p_args is null or jsonb_typeof(p_args) <> 'object' then
    raise exception 'Data transaksi tidak valid.';
  end if;

  perform pg_advisory_xact_lock(hashtext('e_pos.save_sale'), hashtext(p_client_id::text));

  if v_is_offline then
    v_receipt := nullif(btrim(coalesce(p_offline->>'receipt_no', '')), '');
    if v_receipt is null or v_receipt not like 'LCO-OFF/%' then
      raise exception 'Nomor struk offline tidak valid.';
    end if;
  end if;

  -- Sudah pernah tersimpan: kembalikan apa adanya (kirim ulang setelah respons hilang).
  select t.id, t.receipt_no, t.cashier_id
    into v_existing
    from transactions t
   where t.client_id = p_client_id;

  if found then
    if v_existing.cashier_id is distinct from v_uid then
      raise exception 'ID transaksi perangkat sudah dipakai kasir lain.';
    end if;

    -- Respons penyimpanan online hilang lalu perangkat mencetak struk offline:
    -- samakan nomor di database dengan nomor yang sudah dicetak.
    if v_is_offline
       and v_existing.receipt_no <> v_receipt
       and not exists (select 1 from transactions where receipt_no = v_receipt) then
      update transactions set receipt_no = v_receipt where id = v_existing.id;
      v_existing.receipt_no := v_receipt;
    end if;

    return jsonb_build_object(
      'success', true,
      'already_saved', true,
      'transaction_id', v_existing.id,
      'receipt_no', v_existing.receipt_no,
      'payment_id', (
        select p.id from payments p
         where p.transaction_id = v_existing.id
         order by p.created_at, p.id limit 1
      ),
      'payments', coalesce((
        select jsonb_agg(jsonb_build_object('payment_id', p.id, 'method', p.method, 'amount', p.amount)
                         order by p.created_at, p.id)
          from payments p where p.transaction_id = v_existing.id
      ), '[]'::jsonb),
      'change_amount', coalesce((
        select sum(coalesce(p.change_amount, 0)) from payments p where p.transaction_id = v_existing.id
      ), 0),
      'points_redeemed', 0,
      'points_earned', 0,
      'points_balance', null
    );
  end if;

  if v_is_offline then
    -- Metode yang aman tanpa internet: Tunai dan Transfer manual.
    if jsonb_typeof(p_args->'p_payments') = 'array' then
      for v_line in select * from jsonb_array_elements(p_args->'p_payments') loop
        v_method := upper(coalesce(v_line->>'method', ''));
        if v_method not in ('CASH', 'TRANSFER') then
          raise exception 'Penjualan offline hanya boleh Tunai atau Transfer (struk %).', v_receipt;
        end if;
      end loop;
    else
      v_method := upper(coalesce(p_args->>'p_payment_method', 'CASH'));
      if v_method not in ('CASH', 'TRANSFER') then
        raise exception 'Penjualan offline hanya boleh Tunai atau Transfer (struk %).', v_receipt;
      end if;
    end if;

    if coalesce((p_args->>'p_points_redeemed')::integer, 0) <> 0 then
      raise exception 'Poin pelanggan tidak bisa dipakai pada penjualan offline (struk %).', v_receipt;
    end if;

    select s.id, s.branch_id, s.opened_at
      into v_shift
      from shift_sessions s
     where s.cashier_id = v_uid
       and s.status = 'OPEN'
     limit 1;

    if v_shift.id is null or v_shift.id::text is distinct from (p_offline->>'shift_id') then
      raise exception
        'Sesi kas tempat struk % dibuat sudah ditutup. Catat penjualan ini manual lalu hapus dari antrean offline.',
        v_receipt;
    end if;

    -- Dua perangkat bisa (sangat jarang) menghasilkan nomor yang sama.
    if exists (select 1 from transactions where receipt_no = v_receipt) then
      v_receipt := v_receipt || '-' || left(p_client_id::text, 4);
    end if;

    -- Jam penjualan asli, dibatasi ke rentang sesi kas (jam perangkat bisa salah).
    begin
      v_created := (p_offline->>'created_at')::timestamptz;
    exception when others then
      v_created := null;
    end;
    v_created := greatest(v_shift.opened_at, least(coalesce(v_created, now()), now()));

    -- Stok sistem kurang: tambah sebesar kekurangannya supaya penjualan bisa dicatat.
    for v_item in
      select (e->>'product_id')::uuid as product_id, sum((e->>'qty')::integer)::integer as qty
        from jsonb_array_elements(p_args->'p_items') e
       group by 1
    loop
      select p.id, p.name, p.stock, p.is_service, p.type
        into v_product
        from products p
       where p.id = v_item.product_id
         and p.deleted_at is null
       for update;

      if not found or coalesce(v_product.is_service, false) or v_product.type = 'JASA' then
        continue;
      end if;

      if v_shift.branch_id is not null then
        select pb.stock into v_stock
          from product_branches pb
         where pb.product_id = v_item.product_id
           and pb.branch_id = v_shift.branch_id
         for update;
        -- Produk tidak terpasang di outlet: biarkan create_transaction menolak dengan pesannya.
        if not found then
          continue;
        end if;
      else
        v_stock := v_product.stock;
      end if;

      v_short := v_item.qty - coalesce(v_stock, 0);
      if v_short > 0 then
        update products
           set stock = coalesce(stock, 0) + v_short,
               updated_at = now()
         where id = v_item.product_id;

        insert into stock_movements (product_id, type, qty_delta, reference_id, reason, created_by, branch_id)
        values (
          v_item.product_id, 'adjustment', v_short, null,
          'Koreksi otomatis: penjualan offline ' || v_receipt || ' melebihi stok sistem. Cocokkan dengan stok fisik.',
          v_uid, v_shift.branch_id
        );

        v_shortages := v_shortages || jsonb_build_object(
          'product_id', v_item.product_id,
          'product_name', v_product.name,
          'stock_before', coalesce(v_stock, 0),
          'qty_sold', v_item.qty,
          'added', v_short
        );
      end if;
    end loop;
  end if;

  v_result := e_pos.create_transaction(
    p_items => p_args->'p_items',
    p_subtotal => (p_args->>'p_subtotal')::bigint,
    p_discount => coalesce((p_args->>'p_discount')::bigint, 0),
    p_tax => coalesce((p_args->>'p_tax')::bigint, 0),
    p_total => (p_args->>'p_total')::bigint,
    p_customer_name => p_args->>'p_customer_name',
    p_notes => p_args->>'p_notes',
    p_payment_method => coalesce(p_args->>'p_payment_method', 'CASH')::e_pos.payment_method,
    p_payment_amount => coalesce((p_args->>'p_payment_amount')::bigint, 0),
    p_received_amount => (p_args->>'p_received_amount')::bigint,
    p_due_date => (p_args->>'p_due_date')::date,
    p_customer_phone => p_args->>'p_customer_phone',
    p_payments => case when jsonb_typeof(p_args->'p_payments') = 'array' then p_args->'p_payments' end,
    p_customer_id => (p_args->>'p_customer_id')::uuid,
    p_points_redeemed => coalesce((p_args->>'p_points_redeemed')::integer, 0),
    p_promo_id => (p_args->>'p_promo_id')::uuid
  );

  v_tx_id := (v_result->>'transaction_id')::uuid;

  update transactions set client_id = p_client_id where id = v_tx_id;

  if v_is_offline then
    if jsonb_array_length(v_shortages) > 0 then
      v_note := 'Penjualan offline melebihi stok sistem. Stok ditambah otomatis, cocokkan dengan stok fisik (opname).';
    end if;

    update transactions
       set receipt_no = v_receipt,
           created_at = v_created,
           offline_synced_at = now(),
           needs_review = v_note is not null,
           review_note = v_note
     where id = v_tx_id;

    update payments set created_at = v_created where transaction_id = v_tx_id;

    insert into activity_logs (user_id, action, entity, entity_id, meta)
    values (
      v_uid, 'offline_sale_synced', 'transaction', v_tx_id,
      jsonb_build_object(
        'receipt_no', v_receipt,
        'server_receipt_no', v_result->>'receipt_no',
        'sold_at', v_created,
        'shortages', v_shortages
      )
    );

    v_result := v_result || jsonb_build_object(
      'receipt_no', v_receipt,
      'offline', true,
      'shortages', v_shortages
    );
  end if;

  return v_result;
end;
$function$;

revoke all on function e_pos.save_sale(uuid, jsonb, jsonb) from public, anon;
grant execute on function e_pos.save_sale(uuid, jsonb, jsonb) to authenticated;

comment on function e_pos.save_sale(uuid, jsonb, jsonb) is
  'Simpan penjualan secara idempoten (client_id). p_args = argumen create_transaction. p_offline = {receipt_no, created_at, shift_id} untuk penjualan yang dibuat saat offline. Migration 067.';

-- Daftar penjualan offline yang perlu dicek admin:
--   select receipt_no, created_at, review_note
--     from e_pos.transactions
--    where needs_review
--    order by created_at desc;
