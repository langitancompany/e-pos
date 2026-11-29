-- Migration 063: pemasok, utang pemasok, dan pesanan pembelian (P5)
-- Target schema: e_pos. WAJIB setelah 062. Aman dijalankan ulang.
--
-- Isi:
--   1. Pemasok (suppliers).
--   2. Tagihan pemasok = utang (supplier_bills) dan pembayarannya (supplier_payments).
--   3. Pesanan pembelian (purchase_orders + purchase_order_items).
--   4. RPC: save_supplier, record_supplier_bill, pay_supplier_bill,
--      create_purchase_order, cancel_purchase_order, receive_purchase_order.
--
-- Keputusan:
--   - Pembayaran pemasok TIDAK mengurangi kas laci. Ini utang dagang, bukan
--     pengeluaran operasional, jadi tidak masuk Laba Rugi (HPP dihitung dari
--     barang yang terjual).
--   - Menerima pesanan = memanggil receive_stock (barang masuk biasa), lalu
--     mengaitkan pesanan dengan barang masuk itu. Kalau nominal tagihan diisi,
--     tagihan utang dibuat otomatis.
--   - Semua tulis lewat RPC. Baca lewat RLS: izin stok (lihat).

begin;

set local search_path = e_pos, public;

-- --------------------------------------------------------
-- 1. Pemasok
-- --------------------------------------------------------

create table if not exists e_pos.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  phone text,
  address text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists suppliers_name_active_uidx
  on e_pos.suppliers (lower(trim(name)))
  where is_active;

alter table e_pos.suppliers enable row level security;

drop policy if exists suppliers_select on e_pos.suppliers;
create policy suppliers_select on e_pos.suppliers
  for select to authenticated
  using (e_pos.has_permission_action('stok', 'view'));

grant select on e_pos.suppliers to authenticated;

-- --------------------------------------------------------
-- 2. Tagihan pemasok (utang)
-- --------------------------------------------------------

create table if not exists e_pos.supplier_bills (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references e_pos.suppliers(id) on delete restrict,
  branch_id uuid references e_pos.branches(id) on delete restrict,
  bill_no text,
  bill_date date not null,
  due_date date,
  amount bigint not null check (amount > 0),
  paid_amount bigint not null default 0 check (paid_amount >= 0),
  note text,
  purchase_order_id uuid,
  created_by uuid references e_pos.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint supplier_bills_paid_le_amount check (paid_amount <= amount)
);

-- Perbaikan untuk database yang sudah memakai 063 versi awal (tanpa kolom ini).
-- `create table if not exists` di atas melewati tabel yang sudah ada, jadi kolom ditambahkan di sini.
alter table e_pos.supplier_bills add column if not exists purchase_order_id uuid;

create index if not exists supplier_bills_open_idx
  on e_pos.supplier_bills (branch_id, due_date)
  where paid_amount < amount;

alter table e_pos.supplier_bills enable row level security;

drop policy if exists supplier_bills_select on e_pos.supplier_bills;
create policy supplier_bills_select on e_pos.supplier_bills
  for select to authenticated
  using (e_pos.has_permission_action('stok', 'view'));

grant select on e_pos.supplier_bills to authenticated;

-- --------------------------------------------------------
-- 3. Pembayaran tagihan
-- --------------------------------------------------------

create table if not exists e_pos.supplier_payments (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references e_pos.supplier_bills(id) on delete restrict,
  amount bigint not null check (amount > 0),
  method text not null check (method in ('CASH', 'TRANSFER', 'DIGITAL', 'OTHER')),
  paid_at timestamptz not null default now(),
  note text,
  created_by uuid references e_pos.profiles(id) on delete set null
);

create index if not exists supplier_payments_bill_idx
  on e_pos.supplier_payments (bill_id);

alter table e_pos.supplier_payments enable row level security;

drop policy if exists supplier_payments_select on e_pos.supplier_payments;
create policy supplier_payments_select on e_pos.supplier_payments
  for select to authenticated
  using (e_pos.has_permission_action('stok', 'view'));

grant select on e_pos.supplier_payments to authenticated;

-- --------------------------------------------------------
-- 4. Pesanan pembelian
-- --------------------------------------------------------

create table if not exists e_pos.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  po_no text not null unique,
  supplier_id uuid not null references e_pos.suppliers(id) on delete restrict,
  branch_id uuid references e_pos.branches(id) on delete restrict,
  status text not null default 'OPEN' check (status in ('OPEN', 'RECEIVED', 'CANCELLED')),
  order_date date not null,
  expected_date date,
  note text,
  receipt_id uuid,
  received_at timestamptz,
  cancel_reason text,
  created_by uuid references e_pos.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists e_pos.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references e_pos.purchase_orders(id) on delete cascade,
  product_id uuid not null references e_pos.products(id) on delete restrict,
  product_name text not null,
  qty_ordered integer not null check (qty_ordered > 0),
  unit_cost bigint check (unit_cost is null or unit_cost >= 0)
);

create index if not exists purchase_order_items_po_idx
  on e_pos.purchase_order_items (po_id);

alter table e_pos.purchase_orders enable row level security;
alter table e_pos.purchase_order_items enable row level security;

drop policy if exists purchase_orders_select on e_pos.purchase_orders;
create policy purchase_orders_select on e_pos.purchase_orders
  for select to authenticated
  using (e_pos.has_permission_action('stok', 'view'));

drop policy if exists purchase_order_items_select on e_pos.purchase_order_items;
create policy purchase_order_items_select on e_pos.purchase_order_items
  for select to authenticated
  using (e_pos.has_permission_action('stok', 'view'));

grant select on e_pos.purchase_orders to authenticated;
grant select on e_pos.purchase_order_items to authenticated;

-- --------------------------------------------------------
-- 5. RPC: simpan pemasok
-- --------------------------------------------------------

create or replace function e_pos.save_supplier(
  p_id uuid,
  p_name text,
  p_phone text,
  p_address text,
  p_notes text
)
returns uuid
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_id uuid;
begin
  if p_id is null then
    if not e_pos.has_permission_action('stok', 'create') then
      raise exception 'Anda tidak punya izin menambah pemasok';
    end if;
  else
    if not e_pos.has_permission_action('stok', 'edit') then
      raise exception 'Anda tidak punya izin mengubah pemasok';
    end if;
  end if;

  if p_name is null or char_length(trim(p_name)) = 0 then
    raise exception 'Nama pemasok wajib diisi';
  end if;

  if p_id is null then
    insert into e_pos.suppliers (name, phone, address, notes)
    values (trim(p_name), nullif(trim(coalesce(p_phone, '')), ''),
            nullif(trim(coalesce(p_address, '')), ''), nullif(trim(coalesce(p_notes, '')), ''))
    returning id into v_id;
  else
    update e_pos.suppliers
       set name = trim(p_name),
           phone = nullif(trim(coalesce(p_phone, '')), ''),
           address = nullif(trim(coalesce(p_address, '')), ''),
           notes = nullif(trim(coalesce(p_notes, '')), ''),
           updated_at = now()
     where id = p_id
    returning id into v_id;

    if v_id is null then
      raise exception 'Pemasok tidak ditemukan';
    end if;
  end if;

  return v_id;
end;
$function$;

revoke all on function e_pos.save_supplier(uuid, text, text, text, text) from public, anon;
grant execute on function e_pos.save_supplier(uuid, text, text, text, text) to authenticated;

-- --------------------------------------------------------
-- 6. RPC: catat tagihan pemasok (utang)
-- --------------------------------------------------------

create or replace function e_pos.record_supplier_bill(
  p_supplier_id uuid,
  p_bill_no text,
  p_bill_date date,
  p_due_date date,
  p_amount bigint,
  p_note text,
  p_branch_id uuid default null::uuid
)
returns uuid
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_id uuid;
  v_branch_id uuid;
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin mencatat tagihan pemasok';
  end if;

  if not exists (select 1 from e_pos.suppliers where id = p_supplier_id and is_active) then
    raise exception 'Pemasok tidak ditemukan atau sudah nonaktif';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Nominal tagihan harus lebih dari 0';
  end if;

  if p_bill_date is null then
    raise exception 'Tanggal tagihan wajib diisi';
  end if;

  if p_due_date is not null and p_due_date < p_bill_date then
    raise exception 'Jatuh tempo tidak boleh sebelum tanggal tagihan';
  end if;

  v_branch_id := e_pos.resolve_branch(p_branch_id);

  insert into e_pos.supplier_bills (
    supplier_id, branch_id, bill_no, bill_date, due_date, amount, note, created_by
  )
  values (
    p_supplier_id, v_branch_id, nullif(trim(coalesce(p_bill_no, '')), ''),
    p_bill_date, p_due_date, p_amount, nullif(trim(coalesce(p_note, '')), ''), auth.uid()
  )
  returning id into v_id;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (
    auth.uid(), 'supplier_bill_create', 'supplier_bill', v_id,
    jsonb_build_object('supplier_id', p_supplier_id, 'amount', p_amount, 'bill_no', p_bill_no)
  );

  return v_id;
end;
$function$;

revoke all on function e_pos.record_supplier_bill(uuid, text, date, date, bigint, text, uuid) from public, anon;
grant execute on function e_pos.record_supplier_bill(uuid, text, date, date, bigint, text, uuid) to authenticated;

-- --------------------------------------------------------
-- 7. RPC: bayar tagihan pemasok (boleh sebagian)
-- --------------------------------------------------------

create or replace function e_pos.pay_supplier_bill(
  p_bill_id uuid,
  p_amount bigint,
  p_method text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_bill e_pos.supplier_bills%rowtype;
  v_remaining bigint;
  v_payment_id uuid;
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin membayar tagihan pemasok';
  end if;

  select * into v_bill
  from e_pos.supplier_bills
  where id = p_bill_id
  for update;

  if not found then
    raise exception 'Tagihan tidak ditemukan';
  end if;

  v_remaining := v_bill.amount - v_bill.paid_amount;

  if v_remaining <= 0 then
    raise exception 'Tagihan ini sudah lunas';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Nominal pembayaran harus lebih dari 0';
  end if;

  if p_amount > v_remaining then
    raise exception 'Pembayaran (%) melebihi sisa tagihan (%)', p_amount, v_remaining;
  end if;

  if p_method is null or p_method not in ('CASH', 'TRANSFER', 'DIGITAL', 'OTHER') then
    raise exception 'Metode pembayaran tidak valid';
  end if;

  insert into e_pos.supplier_payments (bill_id, amount, method, note, created_by)
  values (p_bill_id, p_amount, p_method, nullif(trim(coalesce(p_note, '')), ''), auth.uid())
  returning id into v_payment_id;

  update e_pos.supplier_bills
     set paid_amount = paid_amount + p_amount
   where id = p_bill_id;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (
    auth.uid(), 'supplier_bill_pay', 'supplier_bill', p_bill_id,
    jsonb_build_object('amount', p_amount, 'method', p_method, 'payment_id', v_payment_id)
  );

  return jsonb_build_object(
    'success', true,
    'payment_id', v_payment_id,
    'remaining', v_remaining - p_amount
  );
end;
$function$;

revoke all on function e_pos.pay_supplier_bill(uuid, bigint, text, text) from public, anon;
grant execute on function e_pos.pay_supplier_bill(uuid, bigint, text, text) to authenticated;

-- --------------------------------------------------------
-- 8. RPC: pesanan pembelian
-- --------------------------------------------------------

create or replace function e_pos.create_purchase_order(
  p_supplier_id uuid,
  p_branch_id uuid,
  p_order_date date,
  p_expected_date date,
  p_note text,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_branch_id uuid;
  v_po_id uuid;
  v_po_no text;
  v_prefix text;
  v_sequence bigint;
  v_item record;
  v_product e_pos.products%rowtype;
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin membuat pesanan pembelian';
  end if;

  if not exists (select 1 from e_pos.suppliers where id = p_supplier_id and is_active) then
    raise exception 'Pemasok tidak ditemukan atau sudah nonaktif';
  end if;

  if p_order_date is null then
    raise exception 'Tanggal pesanan wajib diisi';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Isi minimal satu produk di pesanan';
  end if;

  if jsonb_array_length(p_items) > 500 then
    raise exception 'Maksimal 500 produk per pesanan';
  end if;

  if exists (select 1 from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint) where qty is null or qty <= 0) then
    raise exception 'Jumlah pesanan harus berupa angka bulat lebih dari 0';
  end if;

  if exists (select 1 from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint) where unit_cost is not null and unit_cost < 0) then
    raise exception 'Harga beli tidak boleh negatif';
  end if;

  v_branch_id := e_pos.resolve_branch(p_branch_id);

  v_prefix := 'PO/' || to_char(p_order_date, 'YY') || '/' || to_char(p_order_date, 'MM') || '/';
  perform pg_advisory_xact_lock(hashtext('e_pos.po_no'), hashtext(v_prefix));

  select coalesce(max(split_part(po_no, '/', 4)::bigint), 0) + 1
    into v_sequence
    from e_pos.purchase_orders
   where po_no like v_prefix || '%';

  v_po_no := v_prefix || lpad(v_sequence::text, 6, '0');

  insert into e_pos.purchase_orders (po_no, supplier_id, branch_id, order_date, expected_date, note, created_by)
  values (v_po_no, p_supplier_id, v_branch_id, p_order_date, p_expected_date,
          nullif(trim(coalesce(p_note, '')), ''), auth.uid())
  returning id into v_po_id;

  for v_item in
    select * from jsonb_to_recordset(p_items) as x(product_id uuid, qty integer, unit_cost bigint)
  loop
    select * into v_product
    from e_pos.products
    where id = v_item.product_id and deleted_at is null;

    if not found then
      raise exception 'Produk tidak ditemukan atau sudah dihapus';
    end if;
    if v_product.is_service = true or v_product.type = 'JASA' then
      raise exception 'Produk "%" adalah jasa, tidak bisa dipesan dari pemasok', v_product.name;
    end if;

    insert into e_pos.purchase_order_items (po_id, product_id, product_name, qty_ordered, unit_cost)
    values (v_po_id, v_product.id, v_product.name, v_item.qty, v_item.unit_cost);
  end loop;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (auth.uid(), 'purchase_order_create', 'purchase_order', v_po_id,
          jsonb_build_object('po_no', v_po_no, 'supplier_id', p_supplier_id));

  return jsonb_build_object('success', true, 'purchase_order_id', v_po_id, 'po_no', v_po_no);
end;
$function$;

revoke all on function e_pos.create_purchase_order(uuid, uuid, date, date, text, jsonb) from public, anon;
grant execute on function e_pos.create_purchase_order(uuid, uuid, date, date, text, jsonb) to authenticated;

create or replace function e_pos.cancel_purchase_order(p_po_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin membatalkan pesanan pembelian';
  end if;

  if p_reason is null or trim(p_reason) = '' then
    raise exception 'Alasan pembatalan wajib diisi';
  end if;

  update e_pos.purchase_orders
     set status = 'CANCELLED', cancel_reason = trim(p_reason)
   where id = p_po_id and status = 'OPEN';

  if not found then
    raise exception 'Pesanan tidak ditemukan atau sudah diterima/dibatalkan';
  end if;

  return jsonb_build_object('success', true);
end;
$function$;

revoke all on function e_pos.cancel_purchase_order(uuid, text) from public, anon;
grant execute on function e_pos.cancel_purchase_order(uuid, text) to authenticated;

-- Terima pesanan: barang masuk lewat receive_stock, lalu tagihan (opsional).
-- p_items: [{product_id, qty, unit_cost, expires_on}]. expires_on dibaca oleh receive_stock (064).
create or replace function e_pos.receive_purchase_order(
  p_po_id uuid,
  p_received_at date,
  p_items jsonb,
  p_update_cost boolean,
  p_bill_no text,
  p_bill_amount bigint,
  p_bill_due_date date
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_po e_pos.purchase_orders%rowtype;
  v_supplier_name text;
  v_result jsonb;
  v_receipt_id uuid;
  v_bill_id uuid;
  v_date date := coalesce(p_received_at, (now() at time zone 'Asia/Jakarta')::date);
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin menerima pesanan pembelian';
  end if;

  select * into v_po
  from e_pos.purchase_orders
  where id = p_po_id
  for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan';
  end if;

  if v_po.status <> 'OPEN' then
    raise exception 'Pesanan % sudah diterima atau dibatalkan', v_po.po_no;
  end if;

  select name into v_supplier_name from e_pos.suppliers where id = v_po.supplier_id;

  v_result := e_pos.receive_stock(
    v_date,
    v_supplier_name,
    v_po.po_no,
    'Diterima dari pesanan ' || v_po.po_no,
    p_items,
    coalesce(p_update_cost, false),
    v_po.branch_id
  );

  v_receipt_id := (v_result->>'receipt_id')::uuid;

  update e_pos.purchase_orders
     set status = 'RECEIVED',
         receipt_id = v_receipt_id,
         received_at = now()
   where id = p_po_id;

  if p_bill_amount is not null and p_bill_amount > 0 then
    if p_bill_due_date is not null and p_bill_due_date < v_date then
      raise exception 'Jatuh tempo tagihan tidak boleh sebelum tanggal terima';
    end if;

    insert into e_pos.supplier_bills (
      supplier_id, branch_id, bill_no, bill_date, due_date, amount, note,
      purchase_order_id, created_by
    )
    values (
      v_po.supplier_id, v_po.branch_id, nullif(trim(coalesce(p_bill_no, '')), ''),
      v_date, p_bill_due_date, p_bill_amount, 'Dari pesanan ' || v_po.po_no,
      v_po.id, auth.uid()
    )
    returning id into v_bill_id;
  end if;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (auth.uid(), 'purchase_order_receive', 'purchase_order', p_po_id,
          jsonb_build_object('po_no', v_po.po_no, 'receipt_id', v_receipt_id, 'bill_id', v_bill_id));

  return jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'bill_id', v_bill_id,
    'po_no', v_po.po_no
  );
end;
$function$;

revoke all on function e_pos.receive_purchase_order(uuid, date, jsonb, boolean, text, bigint, date) from public, anon;
grant execute on function e_pos.receive_purchase_order(uuid, date, jsonb, boolean, text, bigint, date) to authenticated;

commit;
