-- Migration 061: hapus buku piutang TEMPO
-- Target schema: e_pos. WAJIB setelah 060. Aman dijalankan ulang.
--
-- Isi:
--   1. Kolom payments.written_off_at / written_off_by / write_off_reason.
--   2. RPC write_off_receivable: menghapus buku piutang yang tidak tertagih.
--      Piutang yang sudah dihapus buku keluar dari daftar piutang aktif dan
--      nilainya dihitung sebagai kerugian di laporan Laba Rugi pada tanggal
--      hapus buku.
--
-- Aturan:
--   - Hanya baris TEMPO yang belum lunas dan belum pernah dihapus buku.
--   - Izin: has_permission_action('laporan', 'edit'), sama dengan izin
--     pengaturan laporan. Tidak memakai role string.
--   - Alasan wajib diisi.
--   - Transaksi asli tidak diubah; yang berubah hanya baris payment.

begin;

set local search_path = e_pos, public;

alter table e_pos.payments
  add column if not exists written_off_at timestamptz,
  add column if not exists written_off_by uuid references e_pos.profiles(id) on delete set null,
  add column if not exists write_off_reason text;

comment on column e_pos.payments.written_off_at is
  'Waktu piutang TEMPO dihapus buku (tidak tertagih). NULL = belum dihapus buku.';
comment on column e_pos.payments.write_off_reason is
  'Alasan hapus buku piutang. Terisi bersama written_off_at.';

create or replace function e_pos.write_off_receivable(
  p_payment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_payment record;
begin
  if not e_pos.has_permission_action('laporan', 'edit') then
    raise exception 'Anda tidak punya izin untuk menghapus buku piutang';
  end if;

  if p_reason is null or trim(p_reason) = '' then
    raise exception 'Alasan hapus buku wajib diisi';
  end if;

  select id, method, amount, is_settled, written_off_at
  into v_payment
  from e_pos.payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'Data pembayaran tidak ditemukan';
  end if;

  if v_payment.method <> 'TEMPO' then
    raise exception 'Hanya piutang TEMPO yang bisa dihapus buku';
  end if;

  if v_payment.is_settled then
    raise exception 'Piutang yang sudah lunas tidak bisa dihapus buku';
  end if;

  if v_payment.written_off_at is not null then
    raise exception 'Piutang ini sudah dihapus buku sebelumnya';
  end if;

  update e_pos.payments
  set written_off_at = now(),
      written_off_by = auth.uid(),
      write_off_reason = trim(p_reason)
  where id = p_payment_id;

  insert into e_pos.activity_logs (user_id, action, entity, entity_id, meta)
  values (
    auth.uid(), 'write_off_receivable', 'payment', p_payment_id,
    jsonb_build_object('reason', trim(p_reason), 'amount', v_payment.amount)
  );

  return jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'written_off_at', now(),
    'amount', v_payment.amount
  );
end;
$function$;

revoke all on function e_pos.write_off_receivable(uuid, text) from public;
grant execute on function e_pos.write_off_receivable(uuid, text) to authenticated;

commit;
