-- Migration 064: tanggal kedaluwarsa per batch (P7)
-- Target schema: e_pos. WAJIB setelah 063. Aman dijalankan ulang.
--
-- Isi:
--   1. products.has_expiry: produk yang memakai tanggal kedaluwarsa.
--   2. Tabel stock_batches: satu baris per penerimaan barang (per outlet).
--   3. receive_stock: menerima expires_on per item. Produk has_expiry wajib diisi.
--      Ditulis ulang dari versi live; perubahan hanya di bagian batch.
--   4. create_transaction: penjualan produk has_expiry mengambil batch yang
--      paling dekat kedaluwarsa lebih dulu (FEFO). Disisipkan lewat penggantian
--      teks pada definisi live (pola 057); migration berhenti kalau teks tidak ketemu.
--   5. dispose_expired_batches: membuang batch yang sudah lewat tanggal,
--      dicatat sebagai pergerakan stok 'dispose'. Idempotent.
--
-- Catatan:
--   - Stok tanpa batch (stok lama, atau hasil penyesuaian/retur) tidak dibuang.
--     Batch hanya mencatat barang yang masuk setelah migration ini.
--   - Penyesuaian manual, opname, dan retur tidak mengubah batch. Sisa batch
--     bisa lebih besar dari stok nyata; dispose memakai batas stok produk.

begin;

set local search_path = e_pos, public;

-- --------------------------------------------------------
-- 1. Flag produk
-- --------------------------------------------------------

alter table e_pos.products
  add column if not exists has_expiry boolean not null default false;

-- --------------------------------------------------------
-- 2. Batch
-- --------------------------------------------------------

create table if not exists e_pos.stock_batches (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references e_pos.products(id) on delete cascade,
  branch_id uuid references e_pos.branches(id) on delete restrict,
  receipt_id uuid,
  expires_on date not null,
  qty_received integer not null check (qty_received > 0),
  qty_remaining integer not null check (qty_remaining >= 0),
  unit_cost bigint check (unit_cost is null or unit_cost >= 0),
  received_at timestamptz not null default now(),
  disposed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint stock_batches_remaining_le_received check (qty_remaining <= qty_received)
);

create index if not exists stock_batches_fefo_idx
  on e_pos.stock_batches (product_id, branch_id, expires_on, received_at)
  where qty_remaining > 0;

alter table e_pos.stock_batches enable row level security;

drop policy if exists stock_batches_select on e_pos.stock_batches;
create policy stock_batches_select on e_pos.stock_batches
  for select to authenticated
  using (e_pos.has_permission_action('stok', 'view'));

grant select on e_pos.stock_batches to authenticated;

-- --------------------------------------------------------
-- 3. Jenis pergerakan stok: tambah 'dispose'
-- --------------------------------------------------------

alter table e_pos.stock_movements drop constraint if exists stock_movements_type_check;
alter table e_pos.stock_movements
  add constraint stock_movements_type_check check (type = any (array[
    'sale', 'return', 'opname', 'adjustment', 'void', 'stock_in', 'initial', 'gift',
    'transfer_out', 'transfer_in', 'dispose'
  ]));

-- --------------------------------------------------------
-- 4. receive_stock (ditulis ulang: + expires_on, + batch)
-- --------------------------------------------------------

create or replace function e_pos.receive_stock(
  p_received_at date,
  p_supplier text,
  p_reference_no text,
  p_note text,
  p_items jsonb,
  p_update_cost boolean default false,
  p_branch_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_date date := coalesce(p_received_at, (now() at time zone 'Asia/Jakarta')::date);
  v_supplier text := nullif(btrim(coalesce(p_supplier, '')), '');
  v_dup uuid;
  v_receipt_id uuid;
  v_number bigint;
  v_item record;
  v_product e_pos.products%rowtype;
  v_old integer;
  v_movement_id uuid;
  v_item_count integer;
  v_total_qty bigint;
  v_total_cost bigint;
  v_branch_id uuid;
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin untuk mencatat barang masuk';
  end if;

  v_branch_id := e_pos.resolve_branch(p_branch_id);

  if v_date > v_today then
    raise exception 'Tanggal terima tidak boleh di masa depan';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Isi minimal satu produk yang masuk';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'Maksimal 500 produk per barang masuk';
  end if;

  if exists (select 1 from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint, expires_on date) where product_id is null) then
    raise exception 'Ada baris tanpa produk';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint, expires_on date) where qty is null or qty <= 0) then
    raise exception 'Jumlah barang masuk harus berupa angka bulat lebih dari 0';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint, expires_on date) where unit_cost is not null and unit_cost < 0) then
    raise exception 'Harga beli tidak boleh negatif';
  end if;

  select product_id into v_dup from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint, expires_on date) group by product_id having count(*) > 1 limit 1;
  if v_dup is not null then
    raise exception 'Produk yang sama muncul lebih dari satu kali. Gabungkan jumlahnya jadi satu baris.';
  end if;

  select count(*), sum(qty), coalesce(sum(qty::bigint * coalesce(unit_cost, 0)), 0)
    into v_item_count, v_total_qty, v_total_cost
  from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint, expires_on date);

  insert into e_pos.stock_receipts
    (received_at, supplier, reference_no, note, item_count, total_qty, total_cost, cost_updated, created_by, branch_id)
  values (
    v_date, v_supplier,
    nullif(btrim(coalesce(p_reference_no, '')), ''),
    nullif(btrim(coalesce(p_note, '')), ''),
    v_item_count, v_total_qty, v_total_cost, coalesce(p_update_cost, false), auth.uid(), v_branch_id
  )
  returning id, number into v_receipt_id, v_number;

  -- Urut per product_id: urutan kunci baris konsisten (anti-deadlock dengan penjualan / sesi lain).
  for v_item in select * from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint, expires_on date) order by product_id loop
    select * into v_product
    from e_pos.products
    where id = v_item.product_id and deleted_at is null
    for update;

    if not found then
      raise exception 'Produk tidak ditemukan atau sudah dihapus';
    end if;
    if v_product.is_service = true or v_product.type = 'JASA' then
      raise exception 'Produk "%" adalah jasa — tidak punya stok', v_product.name;
    end if;

    if not exists (
      select 1 from e_pos.product_branches pb
      where pb.product_id = v_item.product_id and pb.branch_id = v_branch_id
    ) then
      raise exception 'Produk "%" belum diaktifkan di outlet ini', v_product.name;
    end if;

    -- (064) Produk kedaluwarsa wajib punya tanggal yang belum lewat.
    if v_product.has_expiry then
      if v_item.expires_on is null then
        raise exception 'Produk "%" wajib diisi tanggal kedaluwarsanya', v_product.name;
      end if;
      if v_item.expires_on <= v_today then
        raise exception 'Tanggal kedaluwarsa "%" sudah lewat', v_product.name;
      end if;
    end if;

    v_old := coalesce(v_product.stock, 0);

    update e_pos.products
       set stock = v_old + v_item.qty,
           cost_price = case
             when coalesce(p_update_cost, false) and v_item.unit_cost is not null then v_item.unit_cost
             else cost_price
           end,
           updated_at = now()
     where id = v_item.product_id;

    insert into e_pos.stock_movements (product_id, type, qty_delta, reference_id, reason, created_by, branch_id)
    values (
      v_item.product_id, 'stock_in', v_item.qty, null,
      'Barang masuk #' || v_number || coalesce(' — ' || v_supplier, ''),
      auth.uid(),
      v_branch_id
    )
    returning id into v_movement_id;

    if v_product.has_expiry then
      insert into e_pos.stock_batches
        (product_id, branch_id, receipt_id, expires_on, qty_received, qty_remaining, unit_cost)
      values
        (v_item.product_id, v_branch_id, v_receipt_id, v_item.expires_on, v_item.qty, v_item.qty, v_item.unit_cost);
    end if;

    insert into e_pos.stock_receipt_items
      (receipt_id, product_id, product_name, product_sku, product_unit, qty, unit_cost, movement_id)
    values
      (v_receipt_id, v_item.product_id, v_product.name, v_product.sku, v_product.unit,
       v_item.qty, v_item.unit_cost, v_movement_id);
  end loop;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (
    auth.uid(), 'stock_receive', 'stock_receipt', v_receipt_id,
    jsonb_build_object(
      'receipt_number', v_number,
      'supplier', v_supplier,
      'item_count', v_item_count,
      'total_qty', v_total_qty,
      'total_cost', v_total_cost,
      'note', format('Barang masuk #%s%s: %s produk, %s unit', v_number,
                     coalesce(' (' || v_supplier || ')', ''), v_item_count, v_total_qty)
    )
  );

  return jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'number', v_number,
    'item_count', v_item_count,
    'total_qty', v_total_qty,
    'total_cost', v_total_cost
  );
end;
$function$;

-- --------------------------------------------------------
-- 5. FEFO: ambil dari batch yang paling dekat kedaluwarsa
-- --------------------------------------------------------

create or replace function e_pos.consume_batches(p_product_id uuid, p_branch_id uuid, p_qty integer)
returns void
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_left integer := p_qty;
  v_take integer;
  v_b record;
begin
  for v_b in
    select id, qty_remaining
    from e_pos.stock_batches
    where product_id = p_product_id
      and branch_id is not distinct from p_branch_id
      and qty_remaining > 0
    order by expires_on asc, received_at asc
    for update
  loop
    exit when v_left <= 0;
    v_take := least(v_b.qty_remaining, v_left);
    update e_pos.stock_batches
       set qty_remaining = qty_remaining - v_take
     where id = v_b.id;
    v_left := v_left - v_take;
  end loop;
end;
$function$;

revoke all on function e_pos.consume_batches(uuid, uuid, integer) from public, anon, authenticated;

-- --------------------------------------------------------
-- 6. create_transaction: panggil FEFO untuk produk has_expiry
-- --------------------------------------------------------

do $$
declare
  v_oid oid;
  v_def text;
  v_anchor constant text := E'            UPDATE products\n            SET\n                stock = stock - v_qty,';
  v_count integer;
begin
  select p.oid into v_oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'e_pos' and p.proname = 'create_transaction';

  if v_oid is null then
    raise exception 'Migration 064: create_transaction tidak ditemukan.';
  end if;

  v_def := pg_get_functiondef(v_oid);

  if position('consume_batches' in v_def) > 0 then
    raise notice 'Migration 064: create_transaction sudah dipatch, dilewati.';
    return;
  end if;

  v_count := (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor);
  if v_count <> 1 then
    raise exception 'Migration 064: penanda stok create_transaction ditemukan % kali (harus 1).', v_count;
  end if;

  v_def := replace(v_def, v_anchor,
    E'            IF v_product.has_expiry THEN\n'
    || E'              PERFORM e_pos.consume_batches(v_product_id, v_branch_id, v_qty);\n'
    || E'            END IF;\n\n'
    || v_anchor);

  execute v_def;
end $$;

-- --------------------------------------------------------
-- 7. Pembuangan batch kedaluwarsa
-- --------------------------------------------------------

create or replace function e_pos.dispose_expired_batches()
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_b record;
  v_batches integer := 0;
  v_qty bigint := 0;
begin
  if auth.uid() is null then
    raise exception 'Harus login untuk membuang stok kedaluwarsa.';
  end if;

  for v_b in
    select id, product_id, branch_id, qty_remaining
    from e_pos.stock_batches
    where qty_remaining > 0
      and expires_on < v_today
    order by expires_on asc
    for update
  loop
    update e_pos.products
       set stock = greatest(coalesce(stock, 0) - v_b.qty_remaining, 0),
           updated_at = now()
     where id = v_b.product_id;

    insert into e_pos.stock_movements (product_id, type, qty_delta, reference_id, reason, created_by, branch_id)
    values (v_b.product_id, 'dispose', -v_b.qty_remaining, v_b.id, 'Kedaluwarsa', auth.uid(), v_b.branch_id);

    update e_pos.stock_batches
       set qty_remaining = 0,
           disposed_at = now()
     where id = v_b.id;

    v_batches := v_batches + 1;
    v_qty := v_qty + v_b.qty_remaining;
  end loop;

  if v_batches > 0 then
    insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
    values (auth.uid(), 'stock_dispose_expired', 'stock', null,
            jsonb_build_object('batches', v_batches, 'qty', v_qty));
  end if;

  return jsonb_build_object('success', true, 'batches', v_batches, 'qty', v_qty);
end;
$function$;

revoke all on function e_pos.dispose_expired_batches() from public, anon;
grant execute on function e_pos.dispose_expired_batches() to authenticated;

commit;
