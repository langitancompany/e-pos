-- Migration 056: snapshot harga modal (HPP) per item transaksi.
-- Wajib setelah 055. Aman dijalankan ulang.
--
-- Trigger BEFORE INSERT mengisi cost_snapshot dari products.cost_price. Dipilih
-- dibanding mengubah create_transaction karena semua jalur penjualan lewat INSERT
-- yang sama, dan fungsi itu tidak perlu ditulis ulang.
--
-- Data lama tidak dibackfill, karena harga modal lama tidak bisa dipulihkan dengan jujur.
-- Item lama dan produk tanpa harga modal bernilai NULL.

begin;

set local search_path = e_pos, public;

alter table e_pos.transaction_items
  add column if not exists cost_snapshot bigint;

alter table e_pos.transaction_items drop constraint if exists transaction_items_cost_snapshot_check;
alter table e_pos.transaction_items add constraint transaction_items_cost_snapshot_check
  check (cost_snapshot is null or cost_snapshot >= 0);

comment on column e_pos.transaction_items.cost_snapshot is
  'Harga modal satuan saat item dijual (salinan products.cost_price). NULL = belum tercatat (data sebelum migration 056, atau produk tanpa harga modal). Migration 056.';

create or replace function e_pos.fill_transaction_item_cost()
returns trigger
language plpgsql
security definer
set search_path = e_pos, public
as $$
begin
  if new.cost_snapshot is null and new.product_id is not null then
    select p.cost_price into new.cost_snapshot
      from e_pos.products p
     where p.id = new.product_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_fill_transaction_item_cost on e_pos.transaction_items;
create trigger trg_fill_transaction_item_cost
  before insert on e_pos.transaction_items
  for each row execute function e_pos.fill_transaction_item_cost();

commit;
