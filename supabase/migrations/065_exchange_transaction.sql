-- 065: Tukar barang (P6). Satu RPC yang menjalankan retur barang lama lalu
-- penjualan barang pengganti dalam SATU transaksi database. Kalau salah satu gagal,
-- keduanya dibatalkan.
--
-- Aturan selisih: refund retur dicatat seperti retur biasa (lewat return_transaction),
-- lalu barang pengganti dibayar penuh (lewat create_transaction, termasuk validasi
-- shift dan izin kasir). Belum ada pemotongan refund dari tagihan baru.
--
-- Bergantung pada: 060 (return_transaction) dan 062 (create_transaction, 16 argumen).

create or replace function e_pos.exchange_transaction(
  p_transaction_id uuid,
  p_return_items jsonb,
  p_reason text,
  p_new_items jsonb,
  p_new_total bigint,
  p_payments jsonb,
  p_customer_phone text default null::text,
  p_notes text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_return jsonb;
  v_sale jsonb;
begin
  if p_new_items is null or jsonb_typeof(p_new_items) <> 'array' or jsonb_array_length(p_new_items) = 0 then
    raise exception 'Pilih minimal 1 barang pengganti';
  end if;

  if p_new_total is null or p_new_total <= 0 then
    raise exception 'Total barang pengganti harus lebih dari 0';
  end if;

  -- 1) Retur barang lama. Izin retur_void dan aturan retur dicek di dalam fungsi ini.
  v_return := e_pos.return_transaction(p_transaction_id, p_return_items, p_reason);

  -- 2) Penjualan barang pengganti. Potongan, pajak, promo, dan poin tidak dipakai di tukar barang.
  v_sale := e_pos.create_transaction(
    p_new_items,
    p_new_total,
    0,
    0,
    p_new_total,
    null,
    p_notes,
    'CASH'::e_pos.payment_method,
    0,
    null,
    null,
    p_customer_phone,
    p_payments,
    null,
    0,
    null
  );

  return jsonb_build_object(
    'success', true,
    'return', v_return,
    'sale', v_sale
  );
end;
$function$;

grant execute on function e_pos.exchange_transaction(uuid, jsonb, text, jsonb, bigint, jsonb, text, text) to authenticated;
