-- Migration 062: promo (persen / nominal) dan penjagaan potongan transaksi
-- Target schema: e_pos. WAJIB setelah 061. Aman dijalankan ulang.
--
-- Isi:
--   1. Tabel e_pos.promos + RPC save_promo (tulis hanya lewat RPC).
--   2. promo_discount_for(): menghitung potongan promo di server dan menolak
--      promo yang tidak aktif, di luar tanggal, atau belanja kurang dari minimal.
--   3. create_transaction & create_transaction_digital menerima p_promo_id.
--      Potongan total (p_discount) harus = promo + poin + diskon faktur manual,
--      dan tidak boleh melebihi subtotal. Sebelumnya nilai potongan dari client
--      tidak diperiksa sama sekali.
--   4. Diskon faktur manual (sisa potongan di luar promo & poin) dicatat di
--      activity_logs supaya bisa ditelusuri.
--
-- Catatan: definisi create_transaction di bawah ditulis ulang dari versi live
-- (yang dikirim pemilik), dengan perubahan hanya di bagian promo & potongan.

begin;

set local search_path = e_pos, public;

-- --------------------------------------------------------
-- 1. Tabel promo
-- --------------------------------------------------------

create table if not exists e_pos.promos (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 80),
  type text not null check (type in ('percent', 'amount')),
  value bigint not null check (value > 0),
  min_purchase bigint not null default 0 check (min_purchase >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint promos_percent_range check (type <> 'percent' or value <= 100)
);

alter table e_pos.promos enable row level security;

drop policy if exists promos_select on e_pos.promos;
create policy promos_select on e_pos.promos
  for select to authenticated using (true);

grant select on e_pos.promos to authenticated;

-- --------------------------------------------------------
-- 2. Kolom promo di transaksi
-- --------------------------------------------------------

alter table e_pos.transactions
  add column if not exists promo_id uuid references e_pos.promos(id) on delete set null,
  add column if not exists promo_name text,
  add column if not exists promo_discount bigint not null default 0 check (promo_discount >= 0);

-- --------------------------------------------------------
-- 3. Hitung potongan promo (dipakai server, sumber kebenaran)
-- --------------------------------------------------------

create or replace function e_pos.promo_discount_for(p_promo_id uuid, p_subtotal bigint)
returns bigint
language plpgsql
stable
security definer
set search_path to 'e_pos'
as $function$
declare
  v_promo e_pos.promos%rowtype;
  v_now timestamptz := now();
  v_discount bigint;
begin
  select * into v_promo
  from e_pos.promos
  where id = p_promo_id;

  if not found or not v_promo.is_active then
    raise exception 'Promo tidak ditemukan atau sudah dinonaktifkan.';
  end if;

  if v_promo.starts_at is not null and v_now < v_promo.starts_at then
    raise exception 'Promo "%" belum berlaku.', v_promo.name;
  end if;

  if v_promo.ends_at is not null and v_now > v_promo.ends_at then
    raise exception 'Promo "%" sudah berakhir.', v_promo.name;
  end if;

  if coalesce(p_subtotal, 0) < v_promo.min_purchase then
    raise exception 'Belanja minimal % untuk promo "%".', v_promo.min_purchase, v_promo.name;
  end if;

  if v_promo.type = 'percent' then
    v_discount := round(p_subtotal::numeric * v_promo.value / 100);
  else
    v_discount := least(v_promo.value, p_subtotal);
  end if;

  return v_discount;
end;
$function$;

revoke all on function e_pos.promo_discount_for(uuid, bigint) from public, anon;
grant execute on function e_pos.promo_discount_for(uuid, bigint) to authenticated;

-- --------------------------------------------------------
-- 4. RPC simpan promo (buat baru atau ubah)
-- --------------------------------------------------------

create or replace function e_pos.save_promo(
  p_id uuid,
  p_name text,
  p_type text,
  p_value bigint,
  p_min_purchase bigint,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_is_active boolean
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
    if not e_pos.has_permission_action('produk', 'create') then
      raise exception 'Anda tidak punya izin membuat promo';
    end if;
  else
    if not e_pos.has_permission_action('produk', 'edit') then
      raise exception 'Anda tidak punya izin mengubah promo';
    end if;
  end if;

  if p_name is null or char_length(trim(p_name)) = 0 then
    raise exception 'Nama promo wajib diisi';
  end if;

  if p_type is null or p_type not in ('percent', 'amount') then
    raise exception 'Jenis promo tidak valid';
  end if;

  if p_value is null or p_value <= 0 then
    raise exception 'Nilai promo harus lebih dari 0';
  end if;

  if p_type = 'percent' and p_value > 100 then
    raise exception 'Promo persen maksimal 100';
  end if;

  if coalesce(p_min_purchase, 0) < 0 then
    raise exception 'Minimal belanja tidak boleh negatif';
  end if;

  if p_starts_at is not null and p_ends_at is not null and p_ends_at < p_starts_at then
    raise exception 'Tanggal selesai harus sesudah tanggal mulai';
  end if;

  if p_id is null then
    insert into e_pos.promos (name, type, value, min_purchase, starts_at, ends_at, is_active)
    values (trim(p_name), p_type, p_value, coalesce(p_min_purchase, 0), p_starts_at, p_ends_at, coalesce(p_is_active, true))
    returning id into v_id;
  else
    update e_pos.promos
    set name = trim(p_name),
        type = p_type,
        value = p_value,
        min_purchase = coalesce(p_min_purchase, 0),
        starts_at = p_starts_at,
        ends_at = p_ends_at,
        is_active = coalesce(p_is_active, true),
        updated_at = now()
    where id = p_id
    returning id into v_id;

    if v_id is null then
      raise exception 'Promo tidak ditemukan';
    end if;
  end if;

  return v_id;
end;
$function$;

revoke all on function e_pos.save_promo(uuid, text, text, bigint, bigint, timestamptz, timestamptz, boolean) from public, anon;
grant execute on function e_pos.save_promo(uuid, text, text, bigint, bigint, timestamptz, timestamptz, boolean) to authenticated;

-- --------------------------------------------------------
-- 5. create_transaction (+ p_promo_id, + penjagaan potongan)
-- --------------------------------------------------------

drop function if exists e_pos.create_transaction_digital(text, jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer);
drop function if exists e_pos.create_transaction(jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer);

create or replace function e_pos.create_transaction(
  p_items jsonb,
  p_subtotal bigint,
  p_discount bigint default 0,
  p_tax bigint default 0,
  p_total bigint default 0,
  p_customer_name text default null::text,
  p_notes text default null::text,
  p_payment_method e_pos.payment_method default 'CASH'::e_pos.payment_method,
  p_payment_amount bigint default 0,
  p_received_amount bigint default null::bigint,
  p_due_date date default null::date,
  p_customer_phone text default null::text,
  p_payments jsonb default null::jsonb,
  p_customer_id uuid default null::uuid,
  p_points_redeemed integer default 0,
  p_promo_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
    v_transaction_id UUID;
    v_receipt_no TEXT;
    v_receipt_prefix TEXT;
    v_now_local TIMESTAMP;
    v_item JSONB;
    v_product_id UUID;
    v_product RECORD;
    v_qty INTEGER;
    v_unit_price BIGINT;
    v_client_price BIGINT;
    v_client_subtotal BIGINT;
    v_expected_price BIGINT;
    v_item_discount BIGINT;
    v_item_subtotal BIGINT;
    v_items_sum BIGINT := 0;
    v_item_name TEXT;
    v_item_desc TEXT;
    v_payment_id UUID;
    v_payment_amount BIGINT;
    v_change BIGINT := 0;
    v_sequence BIGINT;
    v_cashier_id UUID;
    v_shift_id UUID;
    v_branch_id UUID;
    v_digital_ok BOOLEAN;
    v_is_split BOOLEAN;
    v_split_line JSONB;
    v_line_method payment_method;
    v_line_amount BIGINT;
    v_line_received BIGINT;
    v_line_due_date DATE;
    v_line_change BIGINT;
    v_line_payment_id UUID;
    v_payments_sum BIGINT := 0;
    v_payments_result JSONB := '[]'::jsonb;
    v_seen_methods payment_method[] := array[]::payment_method[];
    v_customer RECORD;
    v_points_redeemed INTEGER := COALESCE(p_points_redeemed, 0);
    v_earnable BIGINT := 0;
    v_points_earned INTEGER := 0;
    v_balance INTEGER;
    -- ── (062) ── promo & potongan
    v_promo_name TEXT;
    v_promo_discount BIGINT := 0;
    v_points_discount BIGINT := 0;
    v_manual_discount BIGINT := 0;
begin

    v_cashier_id := auth.uid();

    IF v_cashier_id IS NOT NULL THEN
        IF NOT e_pos.has_permission('kasir') THEN
            RAISE EXCEPTION 'Anda tidak punya izin menu Kasir untuk menyimpan penjualan.';
        END IF;

        SELECT id, branch_id
        INTO v_shift_id, v_branch_id
        FROM shift_sessions
        WHERE cashier_id = v_cashier_id
          AND status = 'OPEN'
        LIMIT 1;

        IF v_shift_id IS NULL THEN
            RAISE EXCEPTION
                'Anda belum membuka shift kasir. Buka shift terlebih dahulu sebelum bertransaksi.';
        END IF;
    END IF;

    IF v_branch_id IS NULL THEN
        SELECT id INTO v_branch_id
        FROM branches
        WHERE is_active = TRUE
        ORDER BY sort_order, created_at
        LIMIT 1;
    END IF;

    v_digital_ok := COALESCE(current_setting('e_pos.digital_order_verified', TRUE), '') <> '';
    PERFORM set_config('e_pos.digital_order_verified', '', TRUE);

    IF p_items IS NULL
       OR jsonb_typeof(p_items) <> 'array'
       OR jsonb_array_length(p_items) = 0
    THEN
        RAISE EXCEPTION 'Transaction must contain at least one item';
    END IF;

    IF p_subtotal IS NULL
       OR p_total IS NULL
       OR p_subtotal < 0
       OR COALESCE(p_discount, 0) < 0
       OR COALESCE(p_tax, 0) < 0
       OR p_total < 0
    THEN
        RAISE EXCEPTION 'Transaction amounts cannot be negative';
    END IF;

    IF p_total <> p_subtotal - COALESCE(p_discount, 0) + COALESCE(p_tax, 0) THEN
        RAISE EXCEPTION
            'Total transaksi (%) tidak sama dengan subtotal - potongan + pajak (%). Muat ulang halaman Kasir lalu coba lagi.',
            p_total, p_subtotal - COALESCE(p_discount, 0) + COALESCE(p_tax, 0);
    END IF;

    IF p_payment_amount < 0 THEN
        RAISE EXCEPTION 'Payment amount cannot be negative';
    END IF;

    v_is_split :=
        p_payments IS NOT NULL
        AND jsonb_typeof(p_payments) = 'array'
        AND jsonb_array_length(p_payments) > 0;

    IF v_is_split THEN

        IF jsonb_array_length(p_payments) > 4 THEN
            RAISE EXCEPTION 'Maksimal 4 metode pembayaran per transaksi';
        END IF;

        FOR v_split_line IN
            SELECT value
            FROM jsonb_array_elements(p_payments)
        LOOP

            v_line_method := (v_split_line->>'method')::payment_method;
            v_line_amount := (v_split_line->>'amount')::BIGINT;

            IF v_line_method = ANY(v_seen_methods) THEN
                RAISE EXCEPTION
                    'Metode pembayaran % dipakai lebih dari sekali',
                    v_line_method;
            END IF;
            v_seen_methods := array_append(v_seen_methods, v_line_method);

            IF v_line_method = 'DIGITAL' AND NOT v_digital_ok THEN
                RAISE EXCEPTION
                    'Pembayaran Digital harus diselesaikan lewat Midtrans terlebih dahulu.';
            END IF;

            IF v_line_amount IS NULL OR v_line_amount <= 0 THEN
                RAISE EXCEPTION
                    'Nominal pembayaran metode % tidak valid',
                    v_line_method;
            END IF;
            v_payments_sum := v_payments_sum + v_line_amount;

            IF v_line_method = 'CASH' THEN
                v_line_received := (v_split_line->>'received_amount')::BIGINT;
                IF v_line_received IS NULL OR v_line_received < v_line_amount THEN
                    RAISE EXCEPTION
                        'Uang tunai yang diterima kurang dari porsi tunai';
                END IF;
            END IF;

            IF v_line_method = 'TEMPO' THEN
                IF (v_split_line->>'due_date') IS NULL THEN
                    RAISE EXCEPTION
                        'Tanggal jatuh tempo wajib diisi untuk pembayaran TEMPO';
                END IF;
                IF p_customer_name IS NULL OR trim(p_customer_name) = '' THEN
                    RAISE EXCEPTION
                        'Nama pelanggan wajib diisi untuk pembayaran TEMPO';
                END IF;
            END IF;

        END LOOP;

        IF v_payments_sum <> p_total THEN
            RAISE EXCEPTION
                'Jumlah pembayaran (%) tidak sama dengan total transaksi (%)',
                v_payments_sum, p_total;
        END IF;

    ELSE

        IF p_payment_method = 'DIGITAL' AND NOT v_digital_ok THEN
            RAISE EXCEPTION
                'Pembayaran Digital harus diselesaikan lewat Midtrans terlebih dahulu.';
        END IF;

        IF p_payment_method = 'TEMPO' THEN
            IF p_customer_name IS NULL OR trim(p_customer_name) = '' THEN
                RAISE EXCEPTION 'Nama pelanggan wajib diisi untuk pembayaran TEMPO';
            END IF;

            IF p_due_date IS NULL THEN
                RAISE EXCEPTION 'Tanggal jatuh tempo wajib diisi untuk pembayaran TEMPO';
            END IF;
        END IF;

        IF p_payment_method <> 'CASH'
           AND COALESCE(p_payment_amount, 0) <> p_total
        THEN
            RAISE EXCEPTION
                'Nominal pembayaran (%) tidak sama dengan total transaksi (%)',
                COALESCE(p_payment_amount, 0), p_total;
        END IF;

    END IF;

    IF v_points_redeemed < 0 THEN
        RAISE EXCEPTION 'Jumlah poin yang dipakai tidak valid';
    END IF;

    IF p_customer_id IS NOT NULL THEN
        SELECT id, loyalty_points, is_active
        INTO v_customer
        FROM customers
        WHERE id = p_customer_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Pelanggan tidak ditemukan.';
        END IF;

        IF NOT v_customer.is_active THEN
            RAISE EXCEPTION 'Pelanggan ini sudah dinonaktifkan.';
        END IF;
    END IF;

    IF v_points_redeemed > 0 THEN
        IF p_customer_id IS NULL THEN
            RAISE EXCEPTION 'Pilih pelanggan terlebih dahulu untuk memakai poin.';
        END IF;

        IF v_customer.loyalty_points < v_points_redeemed THEN
            RAISE EXCEPTION
                'Poin tidak cukup. Tersedia %, diminta %',
                v_customer.loyalty_points, v_points_redeemed;
        END IF;
    END IF;

    -- ── (062) ── Potongan wajib = promo + poin + diskon manual.
    -- Promo dihitung ulang di server dari tabel promos. Diskon manual adalah
    -- sisanya dan tidak boleh negatif.
    v_points_discount := v_points_redeemed::BIGINT * e_pos.loyalty_point_value_for_user();

    IF p_promo_id IS NOT NULL THEN
        SELECT name INTO v_promo_name
        FROM e_pos.promos
        WHERE id = p_promo_id;

        v_promo_discount := e_pos.promo_discount_for(p_promo_id, p_subtotal);
    END IF;

    v_manual_discount := COALESCE(p_discount, 0) - v_promo_discount - v_points_discount;

    IF v_manual_discount < 0 THEN
        RAISE EXCEPTION
            'Potongan transaksi (%) lebih kecil dari promo (%) ditambah poin (%). Muat ulang halaman Kasir lalu coba lagi.',
            COALESCE(p_discount, 0), v_promo_discount, v_points_discount;
    END IF;

    -- Batas atas sama dengan kalkulator kasir (calcDiscount): subtotal + pajak.
    IF COALESCE(p_discount, 0) > p_subtotal + COALESCE(p_tax, 0) THEN
        RAISE EXCEPTION 'Potongan transaksi melebihi subtotal ditambah pajak.';
    END IF;

    v_now_local := NOW() AT TIME ZONE 'Asia/Jakarta';
    v_receipt_prefix :=
        'LCO-STR/'
        || TO_CHAR(v_now_local, 'YY')
        || '/'
        || TO_CHAR(v_now_local, 'MM')
        || '/';

    PERFORM pg_advisory_xact_lock(hashtext('e_pos.receipt_no'), hashtext(v_receipt_prefix));

    SELECT COALESCE(
        MAX(
            split_part(receipt_no, '/', 4)::BIGINT
        ),
        0
    ) + 1
    INTO v_sequence
    FROM transactions
    WHERE receipt_no LIKE v_receipt_prefix || '%';

    v_receipt_no := v_receipt_prefix || LPAD(v_sequence::TEXT, 6, '0');

    INSERT INTO transactions (
        receipt_no,
        status,
        subtotal,
        discount,
        tax,
        total,
        customer_name,
        customer_phone,
        notes,
        cashier_id,
        shift_id,
        customer_id,
        points_redeemed,
        promo_id,
        promo_name,
        promo_discount
    )
    VALUES (
        v_receipt_no,
        'PAID',
        p_subtotal,
        COALESCE(p_discount, 0),
        COALESCE(p_tax, 0),
        p_total,
        p_customer_name,
        p_customer_phone,
        p_notes,
        v_cashier_id,
        v_shift_id,
        p_customer_id,
        v_points_redeemed,
        CASE WHEN v_promo_discount > 0 THEN p_promo_id ELSE NULL END,
        CASE WHEN v_promo_discount > 0 THEN v_promo_name ELSE NULL END,
        v_promo_discount
    )
    RETURNING id INTO v_transaction_id;

    FOR v_item IN
        SELECT value
        FROM jsonb_array_elements(p_items)
    LOOP

        v_product_id :=
            (v_item->>'product_id')::UUID;

        v_qty :=
            (v_item->>'qty')::INTEGER;

        IF v_qty IS NULL OR v_qty <= 0 THEN
            RAISE EXCEPTION
                'Invalid quantity for product %',
                v_product_id;
        END IF;

        SELECT *
        INTO v_product
        FROM products
        WHERE id = v_product_id
          AND is_active = TRUE
          AND deleted_at IS NULL
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'Product % is not available',
                v_product_id;
        END IF;

        IF NOT (
            v_product.is_service = TRUE
            OR v_product.type = 'JASA'
        ) THEN

            IF COALESCE(v_product.stock, 0) < v_qty THEN
                RAISE EXCEPTION
                    'Insufficient stock for product "%". Available: %, requested: %',
                    v_product.name,
                    COALESCE(v_product.stock, 0),
                    v_qty;
            END IF;

            UPDATE products
            SET
                stock = stock - v_qty,
                updated_at = NOW()
            WHERE id = v_product_id;

            INSERT INTO stock_movements (
                product_id, type, qty_delta, reference_id, reason, created_by
            )
            VALUES (
                v_product_id, 'sale', -v_qty, v_transaction_id, NULL, v_cashier_id
            );

        END IF;

        v_client_price := (v_item->>'unit_price')::BIGINT;
        v_client_subtotal := (v_item->>'subtotal')::BIGINT;
        v_item_name := v_product.name;

        IF COALESCE(v_product.is_custom_price, FALSE) THEN
            v_unit_price := v_client_price;

            v_item_desc := NULLIF(btrim(COALESCE(v_item->>'description', '')), '');
            IF v_item_desc IS NULL THEN
                RAISE EXCEPTION 'Produk "%" butuh deskripsi pesanan', v_product.name;
            END IF;
            IF v_unit_price IS NULL OR v_unit_price <= 0 THEN
                RAISE EXCEPTION 'Harga untuk "%" harus lebih dari 0', v_product.name;
            END IF;
            IF v_product.min_price IS NOT NULL AND v_unit_price < v_product.min_price THEN
                RAISE EXCEPTION 'Harga untuk "%" di bawah batas minimum (%)',
                    v_product.name, v_product.min_price;
            END IF;
            v_item_name := left(v_product.name || ': ' || v_item_desc, 200);
        ELSE
            v_expected_price := NULL;
            IF v_branch_id IS NOT NULL THEN
                SELECT price_override INTO v_expected_price
                FROM product_branches
                WHERE product_id = v_product.id
                  AND branch_id = v_branch_id;
            END IF;
            v_expected_price := COALESCE(v_expected_price, v_product.sell_price);

            IF v_client_price IS NOT NULL AND v_client_price <> v_expected_price THEN
                RAISE EXCEPTION
                    'Harga "%" sudah berubah menjadi %. Hapus produk itu dari keranjang, tambahkan lagi, lalu bayar ulang.',
                    v_product.name, v_expected_price;
            END IF;

            v_unit_price := v_expected_price;
        END IF;

        v_item_discount := COALESCE((v_item->>'discount')::BIGINT, 0);
        IF v_item_discount < 0 OR v_item_discount > v_unit_price * v_qty THEN
            RAISE EXCEPTION 'Potongan item "%" tidak valid', v_product.name;
        END IF;

        v_item_subtotal := (v_unit_price * v_qty) - v_item_discount;

        IF v_client_subtotal IS NOT NULL AND v_client_subtotal <> v_item_subtotal THEN
            RAISE EXCEPTION
                'Subtotal item "%" (%) tidak sama dengan harga x jumlah (%).',
                v_product.name, v_client_subtotal, v_item_subtotal;
        END IF;

        v_items_sum := v_items_sum + v_item_subtotal;

        INSERT INTO transaction_items (
            transaction_id,
            product_id,
            product_name,
            sku,
            unit,
            qty,
            unit_price,
            discount,
            subtotal
        )
        VALUES (
            v_transaction_id,
            v_product.id,
            v_item_name,
            v_product.sku,
            v_product.unit,
            v_qty,
            v_unit_price,
            v_item_discount,
            v_item_subtotal
        );

    END LOOP;

    IF v_items_sum <> p_subtotal THEN
        RAISE EXCEPTION
            'Subtotal transaksi (%) tidak sama dengan jumlah item (%). Muat ulang halaman Kasir lalu coba lagi.',
            p_subtotal, v_items_sum;
    END IF;

    IF v_is_split THEN

        FOR v_split_line IN
            SELECT value
            FROM jsonb_array_elements(p_payments)
        LOOP

            v_line_method := (v_split_line->>'method')::payment_method;
            v_line_amount := (v_split_line->>'amount')::BIGINT;

            v_line_received :=
                CASE WHEN v_line_method = 'CASH'
                     THEN (v_split_line->>'received_amount')::BIGINT
                     ELSE NULL
                END;

            v_line_due_date :=
                CASE WHEN v_line_method = 'TEMPO'
                     THEN (v_split_line->>'due_date')::DATE
                     ELSE NULL
                END;

            v_line_change := 0;
            IF v_line_method = 'CASH' THEN
                v_line_change := v_line_received - v_line_amount;
                v_change := v_change + v_line_change;
            END IF;

            INSERT INTO payments (
                transaction_id,
                method,
                amount,
                received_amount,
                change_amount,
                due_date
            )
            VALUES (
                v_transaction_id,
                v_line_method,
                v_line_amount,
                v_line_received,
                v_line_change,
                v_line_due_date
            )
            RETURNING id INTO v_line_payment_id;

            IF v_payment_id IS NULL THEN
                v_payment_id := v_line_payment_id;
            END IF;

            v_payments_result := v_payments_result || jsonb_build_array(
                jsonb_build_object(
                    'payment_id', v_line_payment_id,
                    'method', v_line_method,
                    'amount', v_line_amount
                )
            );

        END LOOP;

    ELSE

        v_payment_amount := p_total;

        IF p_payment_method = 'CASH' THEN

            IF p_received_amount IS NULL THEN
                RAISE EXCEPTION
                    'Received amount is required for cash payment';
            END IF;

            IF p_received_amount < p_total THEN
                RAISE EXCEPTION
                    'Cash received is insufficient';
            END IF;

            v_change :=
                p_received_amount - p_total;

        END IF;

        INSERT INTO payments (
            transaction_id,
            method,
            amount,
            received_amount,
            change_amount,
            due_date
        )
        VALUES (
            v_transaction_id,
            p_payment_method,
            v_payment_amount,
            CASE WHEN p_payment_method = 'CASH' THEN p_received_amount ELSE NULL END,
            v_change,
            CASE WHEN p_payment_method = 'TEMPO' THEN p_due_date ELSE NULL END
        )
        RETURNING id INTO v_payment_id;

        v_payments_result := jsonb_build_array(
            jsonb_build_object(
                'payment_id', v_payment_id,
                'method', p_payment_method,
                'amount', v_payment_amount
            )
        );

    END IF;

    IF p_customer_id IS NOT NULL THEN

        v_balance := v_customer.loyalty_points;

        IF v_points_redeemed > 0 THEN
            v_balance := v_balance - v_points_redeemed;

            INSERT INTO customer_point_logs (
                customer_id, type, points_delta, balance_after,
                reason, created_by, transaction_id
            )
            VALUES (
                p_customer_id, 'redeem', -v_points_redeemed, v_balance,
                'Dipakai sebagai potongan di ' || v_receipt_no,
                v_cashier_id, v_transaction_id
            );
        END IF;

        IF v_is_split THEN
            SELECT COALESCE(SUM((line->>'amount')::BIGINT), 0)
            INTO v_earnable
            FROM jsonb_array_elements(p_payments) AS line
            WHERE (line->>'method') <> 'TEMPO';
        ELSIF p_payment_method <> 'TEMPO' THEN
            v_earnable := v_payment_amount;
        END IF;

        v_points_earned := (v_earnable / e_pos.loyalty_earn_unit_for_user())::INTEGER;

        IF v_points_earned > 0 THEN
            v_balance := v_balance + v_points_earned;

            INSERT INTO customer_point_logs (
                customer_id, type, points_delta, balance_after,
                reason, created_by, transaction_id
            )
            VALUES (
                p_customer_id, 'earn', v_points_earned, v_balance,
                'Belanja ' || v_receipt_no,
                v_cashier_id, v_transaction_id
            );

            UPDATE transactions
            SET points_earned = v_points_earned
            WHERE id = v_transaction_id;
        END IF;

        IF v_points_redeemed > 0 OR v_points_earned > 0 THEN
            UPDATE customers
            SET loyalty_points = v_balance,
                updated_at = NOW()
            WHERE id = p_customer_id;
        END IF;

    END IF;

    -- ── (062) ── Diskon faktur manual dicatat supaya bisa ditelusuri.
    IF v_manual_discount > 0 THEN
        INSERT INTO activity_logs (user_id, action, entity, entity_id, meta)
        VALUES (
            v_cashier_id, 'manual_discount', 'transaction', v_transaction_id,
            jsonb_build_object(
                'receipt_no', v_receipt_no,
                'manual_discount', v_manual_discount,
                'subtotal', p_subtotal
            )
        );
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'transaction_id', v_transaction_id,
        'receipt_no', v_receipt_no,
        'payment_id', v_payment_id,
        'payments', v_payments_result,
        'change_amount', v_change,
        'shift_id', v_shift_id,
        'points_redeemed', v_points_redeemed,
        'points_earned', v_points_earned,
        'points_balance', v_balance,
        'promo_discount', v_promo_discount
    );

EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION
            'Failed to generate unique receipt number. Please retry the transaction';

    WHEN OTHERS THEN
        RAISE;
END;
$function$;

revoke all on function e_pos.create_transaction(jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer, uuid) from public, anon;
grant execute on function e_pos.create_transaction(jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer, uuid) to authenticated;

-- --------------------------------------------------------
-- 6. create_transaction_digital: teruskan p_promo_id
-- --------------------------------------------------------

create or replace function e_pos.create_transaction_digital(
  p_order_id text,
  p_items jsonb,
  p_subtotal bigint,
  p_discount bigint default 0,
  p_tax bigint default 0,
  p_total bigint default 0,
  p_customer_name text default null::text,
  p_notes text default null::text,
  p_payment_method e_pos.payment_method default 'DIGITAL'::e_pos.payment_method,
  p_payment_amount bigint default 0,
  p_received_amount bigint default null::bigint,
  p_due_date date default null::date,
  p_customer_phone text default null::text,
  p_payments jsonb default null::jsonb,
  p_customer_id uuid default null::uuid,
  p_points_redeemed integer default 0,
  p_promo_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'e_pos'
as $function$
declare
  v_dp          e_pos.digital_payments%rowtype;
  v_digital_amt bigint;
  v_result      jsonb;
  v_txn_id      uuid;
begin
  if auth.uid() is null then
    raise exception 'Harus login untuk menyimpan transaksi.';
  end if;

  if p_order_id is null or trim(p_order_id) = '' then
    raise exception 'Order ID pembayaran digital wajib diisi.';
  end if;

  select * into v_dp
  from e_pos.digital_payments
  where order_id = p_order_id
  for update;

  if not found then
    raise exception 'Order pembayaran digital % tidak ditemukan.', p_order_id;
  end if;

  if v_dp.cashier_id <> auth.uid() then
    raise exception 'Order pembayaran digital ini dibuat oleh kasir lain.';
  end if;

  if v_dp.status <> 'paid' then
    raise exception
      'Pembayaran digital belum lunas (status: %). Transaksi tidak disimpan.',
      v_dp.status;
  end if;

  if v_dp.transaction_id is not null then
    raise exception 'Order pembayaran digital ini sudah dipakai untuk transaksi lain.';
  end if;

  if p_payments is not null then
    select (l->>'amount')::bigint into v_digital_amt
    from jsonb_array_elements(p_payments) as l
    where l->>'method' = 'DIGITAL'
    limit 1;
  elsif p_payment_method = 'DIGITAL' then
    v_digital_amt := p_total;
  end if;

  if v_digital_amt is null then
    raise exception 'Transaksi ini tidak memiliki pembayaran DIGITAL.';
  end if;

  if v_digital_amt <> v_dp.gross_amount then
    raise exception
      'Nominal digital transaksi (%) tidak sama dengan yang dibayar (%).',
      v_digital_amt, v_dp.gross_amount;
  end if;

  perform set_config('e_pos.digital_order_verified', p_order_id, true);

  v_result := e_pos.create_transaction(
    p_items           => p_items,
    p_subtotal        => p_subtotal,
    p_discount        => p_discount,
    p_tax             => p_tax,
    p_total           => p_total,
    p_customer_name   => p_customer_name,
    p_notes           => p_notes,
    p_payment_method  => p_payment_method,
    p_payment_amount  => p_payment_amount,
    p_received_amount => p_received_amount,
    p_due_date        => p_due_date,
    p_customer_phone  => p_customer_phone,
    p_payments        => p_payments,
    p_customer_id     => p_customer_id,
    p_points_redeemed => p_points_redeemed,
    p_promo_id        => p_promo_id
  );

  v_txn_id := (v_result->>'transaction_id')::uuid;

  update e_pos.payments
     set reference_no = p_order_id
   where transaction_id = v_txn_id
     and method = 'DIGITAL';

  update e_pos.digital_payments
     set transaction_id = v_txn_id,
         used_at = now(),
         updated_at = now()
   where id = v_dp.id;

  return v_result;
end;
$function$;

revoke all on function e_pos.create_transaction_digital(text, jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer, uuid) from public, anon;
grant execute on function e_pos.create_transaction_digital(text, jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer, uuid) to authenticated;

commit;
