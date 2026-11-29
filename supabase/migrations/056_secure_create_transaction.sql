-- Migration 056: create_transaction diperketat sebelum live production
-- Target schema: e_pos. WAJIB setelah 052, 053, 054, dan 055. Aman dijalankan ulang.
-- Satu transaksi: kalau ada langkah gagal, tidak ada yang berubah.
--
-- Masalah di versi sebelumnya (definisi LIVE per 2026-11-26):
--   1. Harga satuan, subtotal item, subtotal, dan total diambil dari browser
--      tanpa dicocokkan dengan database. Harga Rp1 bisa disimpan.
--   2. Metode DIGITAL bisa dipakai lewat create_transaction biasa tanpa
--      verifikasi Midtrans (create_transaction_digital terlewati).
--   3. Tidak ada cek izin menu Kasir. User mana pun yang punya shift terbuka
--      bisa menyimpan penjualan.
--   4. Pembayaran tunggal: payments.amount diisi p_payment_amount apa adanya.
--      Aplikasi mengirim UANG DITERIMA untuk tunai, sehingga:
--        - kas seharusnya saat tutup shift (shift_cash_totals menjumlahkan
--          payments.amount tunai) ikut menghitung uang kembalian, dan
--        - poin loyalti dihitung dari uang diterima, bukan total belanja.
--   5. Produk harga bebas: min_price dicek pada unit_price, tetapi subtotal
--      item diambil dari browser, jadi batas minimum bisa dilewati.
--   6. Nomor struk: MAX + 1 tanpa kunci (dua kasir bersamaan bisa bentrok)
--      dan bulan memakai jam server UTC, bukan WIB.
--
-- Perubahan:
--   - Login + izin 'kasir' wajib untuk pemanggil yang login.
--     Pemanggil tanpa auth.uid() (postgres / service_role, mis. tes SQL) tetap
--     diizinkan seperti sebelumnya; anon tidak punya hak EXECUTE.
--   - Harga produk biasa = harga khusus outlet (product_branches.price_override)
--     atau products.sell_price. Harga dari browser yang berbeda DITOLAK dengan
--     pesan yang meminta kasir memasukkan ulang produk ke keranjang.
--   - Produk harga bebas: harga dari browser tetap dipakai (dengan cek > 0 dan
--     >= min_price), tetapi subtotal dihitung server.
--   - Subtotal item, p_subtotal, dan p_total dicek: total = subtotal - diskon + pajak.
--   - DIGITAL hanya boleh lewat create_transaction_digital (penanda transaksi
--     lokal yang dipasang pembungkus itu sesaat sebelum memanggil fungsi ini).
--   - Pembayaran tunggal: payments.amount selalu = p_total. Untuk tunai, uang
--     diterima tetap di received_amount dan kembalian di change_amount (sama
--     seperti split payment). Selain tunai, p_payment_amount wajib = p_total.
--   - Nomor struk dibuat di bawah advisory lock, bulan menurut Asia/Jakarta.
--
-- Tidak mengubah tanda tangan fungsi, jadi aplikasi tidak perlu diubah.
-- Pajak (p_tax) tidak dicek terhadap pengaturan PPN: nilainya hanya bisa
-- menambah total yang harus dibayar pelanggan.

begin;

set local search_path = e_pos, public;

do $$
begin
  if to_regclass('e_pos.product_branches') is null then
    raise exception 'Jalankan migration 052_branch_inventory.sql terlebih dulu.';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'e_pos' and table_name = 'products' and column_name = 'is_custom_price'
  ) then
    raise exception 'Jalankan migration 055_custom_price_products.sql terlebih dulu.';
  end if;
  if to_regproc('e_pos.loyalty_point_value_for_user') is null
     or to_regproc('e_pos.loyalty_earn_unit_for_user') is null then
    raise exception 'Jalankan migration 048_outlet_settings.sql terlebih dulu.';
  end if;
end $$;


CREATE OR REPLACE FUNCTION e_pos.create_transaction(
    p_items jsonb,
    p_subtotal bigint,
    p_discount bigint DEFAULT 0,
    p_tax bigint DEFAULT 0,
    p_total bigint DEFAULT 0,
    p_customer_name text DEFAULT NULL::text,
    p_notes text DEFAULT NULL::text,
    p_payment_method e_pos.payment_method DEFAULT 'CASH'::e_pos.payment_method,
    p_payment_amount bigint DEFAULT 0,
    p_received_amount bigint DEFAULT NULL::bigint,
    p_due_date date DEFAULT NULL::date,
    p_customer_phone text DEFAULT NULL::text,
    p_payments jsonb DEFAULT NULL::jsonb,
    p_customer_id uuid DEFAULT NULL::uuid,
    p_points_redeemed integer DEFAULT 0
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'e_pos'
AS $function$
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
    -- ── (021) ── variabel khusus split payment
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
    -- ── TAMBAHAN (036) ── pelanggan & poin
    v_customer RECORD;
    v_points_redeemed INTEGER := COALESCE(p_points_redeemed, 0);
    v_earnable BIGINT := 0;
    v_points_earned INTEGER := 0;
    v_balance INTEGER;
begin

    -- --------------------------------------------------------
    -- ── (056) ── Pemanggil: izin Kasir + shift terbuka + outlet
    -- --------------------------------------------------------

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

    -- Sama dengan trigger set_branch_from_shift: tanpa shift -> outlet aktif pertama.
    IF v_branch_id IS NULL THEN
        SELECT id INTO v_branch_id
        FROM branches
        WHERE is_active = TRUE
        ORDER BY sort_order, created_at
        LIMIT 1;
    END IF;

    -- ── (056) ── Penanda dari create_transaction_digital. Langsung dihapus
    -- supaya tidak bisa dipakai ulang oleh panggilan lain di transaksi yang sama.
    v_digital_ok := COALESCE(current_setting('e_pos.digital_order_verified', TRUE), '') <> '';
    PERFORM set_config('e_pos.digital_order_verified', '', TRUE);

    -- --------------------------------------------------------
    -- Basic validation
    -- --------------------------------------------------------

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

    -- ── (056) ── Total harus konsisten dengan komponennya.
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

            -- ── (056) ── DIGITAL wajib lewat verifikasi Midtrans.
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

        -- ── (056) ── Selain tunai, nominal bayar harus sama dengan total.
        -- Untuk tunai, p_payment_amount diabaikan (aplikasi mengirim uang
        -- diterima di sana); yang dicatat sebagai pembayaran adalah p_total.
        IF p_payment_method <> 'CASH'
           AND COALESCE(p_payment_amount, 0) <> p_total
        THEN
            RAISE EXCEPTION
                'Nominal pembayaran (%) tidak sama dengan total transaksi (%)',
                COALESCE(p_payment_amount, 0), p_total;
        END IF;

    END IF;

    -- --------------------------------------------------------
    -- ── TAMBAHAN (036) ── Validasi pelanggan & poin. Baris pelanggan
    -- dikunci (FOR UPDATE) supaya dua transaksi bersamaan tidak bisa
    -- memakai poin yang sama dua kali.
    -- --------------------------------------------------------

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

        IF p_discount < v_points_redeemed::BIGINT * e_pos.loyalty_point_value_for_user() THEN
            RAISE EXCEPTION
                'Potongan transaksi lebih kecil dari nilai poin yang dipakai';
        END IF;
    END IF;


    -- --------------------------------------------------------
    -- ── (056) ── Nomor struk: bulan menurut WIB, dibuat di bawah kunci
    -- supaya dua kasir yang menyimpan bersamaan tidak mendapat nomor sama.
    -- Kunci dilepas otomatis saat transaksi database selesai.
    -- --------------------------------------------------------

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


    -- --------------------------------------------------------
    -- Create transaction header
    -- --------------------------------------------------------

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
        points_redeemed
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
        v_points_redeemed
    )
    RETURNING id INTO v_transaction_id;


    -- --------------------------------------------------------
    -- Process transaction items
    -- --------------------------------------------------------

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


        -- ── (056) ── Harga dan subtotal ditentukan server.
        v_client_price := (v_item->>'unit_price')::BIGINT;
        v_client_subtotal := (v_item->>'subtotal')::BIGINT;
        v_item_name := v_product.name;

        IF COALESCE(v_product.is_custom_price, FALSE) THEN
            -- Harga bebas: harga dari kasir dipakai, dengan batas yang ada.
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
            -- Produk biasa: harga khusus outlet, atau harga jual produk.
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

    -- ── (056) ── Subtotal transaksi = jumlah subtotal item.
    IF v_items_sum <> p_subtotal THEN
        RAISE EXCEPTION
            'Subtotal transaksi (%) tidak sama dengan jumlah item (%). Muat ulang halaman Kasir lalu coba lagi.',
            p_subtotal, v_items_sum;
    END IF;


    -- --------------------------------------------------------
    -- Save payment(s)
    -- --------------------------------------------------------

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

        -- ── (056) ── Yang dicatat sebagai pembayaran selalu total belanja.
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


    -- --------------------------------------------------------
    -- ── TAMBAHAN (036) ── Poin: pakai (kalau ada) lalu tambah dari belanja.
    -- Semua di transaksi database yang sama dengan penjualan.
    -- --------------------------------------------------------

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

        -- Dasar perolehan poin: hanya bagian yang dibayar TUNAI/DIGITAL.
        IF v_is_split THEN
            SELECT COALESCE(SUM((line->>'amount')::BIGINT), 0)
            INTO v_earnable
            FROM jsonb_array_elements(p_payments) AS line
            WHERE (line->>'method') <> 'TEMPO';
        ELSIF p_payment_method <> 'TEMPO' THEN
            -- ── (056) ── total belanja, bukan uang yang diterima.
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


    -- --------------------------------------------------------
    -- Return result
    -- --------------------------------------------------------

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
        'points_balance', v_balance
    );

EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION
            'Failed to generate unique receipt number. Please retry the transaction';

    WHEN OTHERS THEN
        RAISE;
END;
$function$;

COMMENT ON FUNCTION e_pos.create_transaction(jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer) IS
  'Buat transaksi penjualan. Migration 056: izin kasir wajib; harga produk biasa dari database (harga outlet atau harga jual), harga bebas dari kasir dengan batas minimum; subtotal item, subtotal, dan total dicek server; DIGITAL hanya lewat create_transaction_digital; pembayaran tunggal dicatat sebesar total (tunai: uang diterima di received_amount); nomor struk dikunci dan memakai bulan WIB.';

REVOKE ALL ON FUNCTION e_pos.create_transaction(jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION e_pos.create_transaction(jsonb, bigint, bigint, bigint, bigint, text, text, e_pos.payment_method, bigint, bigint, date, text, jsonb, uuid, integer) TO authenticated, service_role;


-- --------------------------------------------------------
-- create_transaction_digital: pasang penanda "order Midtrans sudah
-- diverifikasi" tepat sebelum memanggil create_transaction. Diubah lewat
-- penggantian teks pada definisi LIVE (pola migration 048/055), karena
-- isinya yang lain tidak berubah.
-- --------------------------------------------------------

do $$
declare
  v_oid oid;
  v_def text;
  v_new text;
begin
  select p.oid into v_oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'e_pos' and p.proname = 'create_transaction_digital';

  if v_oid is null then
    raise exception 'Migration 056: create_transaction_digital tidak ditemukan di schema e_pos.';
  end if;

  v_def := pg_get_functiondef(v_oid);

  if position('e_pos.digital_order_verified' in v_def) > 0 then
    raise notice 'Migration 056: create_transaction_digital sudah dipatch, dilewati.';
    return;
  end if;

  v_new := regexp_replace(
    v_def,
    '(v_result\s*:=\s*e_pos\.create_transaction\s*\()',
    E'-- (056) penanda untuk create_transaction: order Midtrans sudah diverifikasi di atas.\n  PERFORM set_config(''e_pos.digital_order_verified'', p_order_id, true);\n\n  \\1'
  );

  if v_new = v_def then
    raise exception 'Migration 056: pemanggilan e_pos.create_transaction tidak ditemukan di create_transaction_digital.';
  end if;

  execute v_new;
end $$;

commit;

-- Cek cepat (opsional), keduanya harus mengembalikan true:
--   select position('e_pos.digital_order_verified' in pg_get_functiondef('e_pos.create_transaction_digital'::regproc)) > 0;
--   select position('has_permission(''kasir'')' in pg_get_functiondef('e_pos.create_transaction'::regproc)) > 0;
