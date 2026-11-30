-- 066: Guard snapshot opname (adopsi dari Kula).
--
-- 1. save_opname_count TIDAK lagi memperbarui system_qty setiap kali hitungan disimpan.
--    Stok sistem tetap = snapshot saat sesi dimulai atau saat "Perbarui stok sistem" ditekan.
--    Kalau stok produk sudah berubah dari snapshot, hitungan ditolak: hapus hitungan lama
--    (bila ada), tekan Perbarui stok sistem, lalu hitung ulang.
--    Penyelesaian sesi (finalize_stock_opname) tidak diubah: selisih snapshot diterapkan ke
--    stok terkini, jadi penjualan setelah hitungan disimpan tetap terjaga.
--
-- 2. refresh_stock_opname_snapshot: memperbarui stok sistem untuk baris yang BELUM dihitung
--    saja. Baris yang sudah dihitung tidak disentuh (hapus hitungannya dulu).
--
-- Satu sesi draft per outlet TIDAK ditambahkan: start_stock_opname sudah menolak produk yang
-- sama di dua sesi draft yang berjalan, sehingga risiko hitung ganda sudah tertutup.
--
-- Bergantung pada: 041 dan 052 (tabel dan fungsi sudah di schema e_pos).

create or replace function e_pos.save_opname_count(
  p_session_id uuid,
  p_product_id uuid,
  p_mode text,
  p_qty integer default null::integer,
  p_note text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_session e_pos.stock_opname_sessions%rowtype;
  v_item e_pos.stock_opname_items%rowtype;
  v_stock integer;
  v_new integer;
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin untuk melakukan opname stok';
  end if;

  if p_mode is null or p_mode not in ('set', 'add', 'clear', 'note') then
    raise exception 'Mode hitungan tidak valid';
  end if;

  select * into v_session
  from e_pos.stock_opname_sessions
  where id = p_session_id
  for share;
  if not found then
    raise exception 'Sesi opname tidak ditemukan';
  end if;
  if v_session.status <> 'draft' then
    raise exception 'Sesi opname #% sudah %, hitungan tidak bisa diubah lagi',
      v_session.number,
      case v_session.status when 'completed' then 'selesai' else 'dibatalkan' end;
  end if;

  select * into v_item
  from e_pos.stock_opname_items
  where session_id = p_session_id and product_id = p_product_id
  for update;
  if not found then
    raise exception 'Produk ini tidak termasuk dalam sesi opname';
  end if;

  if p_mode = 'note' then
    update e_pos.stock_opname_items
       set note = nullif(btrim(coalesce(p_note, '')), '')
     where id = v_item.id
    returning * into v_item;
  else
    select pb.stock into v_stock
    from e_pos.product_branches pb
    where pb.product_id = p_product_id and pb.branch_id = v_session.branch_id;
    v_stock := coalesce(v_stock, v_item.system_qty);

    if p_mode = 'clear' then
      update e_pos.stock_opname_items
         set counted_qty = null, counted_by = null, counted_at = null,
             note = case when p_note is null then note else nullif(btrim(p_note), '') end
       where id = v_item.id
      returning * into v_item;
    else
      if p_qty is null then
        raise exception 'Jumlah tidak boleh kosong';
      end if;

      v_new := case when p_mode = 'add' then coalesce(v_item.counted_qty, 0) + p_qty else p_qty end;
      if v_new < 0 then
        raise exception 'Hasil hitung fisik tidak boleh negatif';
      end if;

      -- Guard snapshot: stok sistem harus masih sama dengan snapshot sesi.
      if v_stock <> v_item.system_qty then
        raise exception 'Stok % berubah dari % menjadi % sejak snapshot. Hapus hitungan lama bila ada, tekan Perbarui stok sistem, lalu hitung ulang.',
          v_item.product_name, v_item.system_qty, v_stock;
      end if;

      update e_pos.stock_opname_items
         set counted_qty = v_new,
             counted_by = auth.uid(),
             counted_at = now(),
             note = case when p_note is null then note else nullif(btrim(p_note), '') end
       where id = v_item.id
      returning * into v_item;
    end if;
  end if;

  return jsonb_build_object(
    'success', true,
    'product_id', v_item.product_id,
    'system_qty', v_item.system_qty,
    'counted_qty', v_item.counted_qty,
    'note', v_item.note,
    'counted_at', v_item.counted_at
  );
end;
$function$;

create or replace function e_pos.refresh_stock_opname_snapshot(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_session e_pos.stock_opname_sessions%rowtype;
  v_item e_pos.stock_opname_items%rowtype;
  v_stock integer;
  v_updated integer := 0;
begin
  if not e_pos.has_permission_action('stok', 'edit') then
    raise exception 'Anda tidak punya izin untuk melakukan opname stok';
  end if;

  select * into v_session
  from e_pos.stock_opname_sessions
  where id = p_session_id
  for update;
  if not found then
    raise exception 'Sesi opname tidak ditemukan';
  end if;
  if v_session.status <> 'draft' then
    raise exception 'Sesi opname #% sudah %, stok sistem tidak bisa diperbarui',
      v_session.number,
      case v_session.status when 'completed' then 'selesai' else 'dibatalkan' end;
  end if;

  for v_item in
    select *
    from e_pos.stock_opname_items
    where session_id = p_session_id and counted_qty is null
    for update
  loop
    select pb.stock into v_stock
    from e_pos.product_branches pb
    where pb.product_id = v_item.product_id and pb.branch_id = v_session.branch_id;

    if v_stock is not null and v_stock <> v_item.system_qty then
      update e_pos.stock_opname_items
         set system_qty = v_stock
       where id = v_item.id;
      v_updated := v_updated + 1;
    end if;
  end loop;

  return jsonb_build_object('success', true, 'updated_count', v_updated);
end;
$function$;

revoke all on function e_pos.refresh_stock_opname_snapshot(uuid) from public, anon;
grant execute on function e_pos.refresh_stock_opname_snapshot(uuid) to authenticated, service_role;
