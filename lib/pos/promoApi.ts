// lib/pos/promoApi.ts
// Akses data promo. Baca lewat tabel (RLS: semua user login), tulis lewat RPC save_promo.

import { createClient } from "@/lib/supabase/client";
import type { Promo, PromoType } from "./promoLogic";

const supabase = createClient();

export async function listPromos(): Promise<Promo[]> {
  const { data, error } = await supabase
    .from("promos")
    .select("id, name, type, value, min_purchase, starts_at, ends_at, is_active")
    .order("created_at", { ascending: false });

  if (error) throw new Error(error.message);
  return (data ?? []) as Promo[];
}

export interface SavePromoInput {
  id?: string | null;
  name: string;
  type: PromoType;
  value: number;
  minPurchase: number;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
}

export async function savePromo(input: SavePromoInput): Promise<string> {
  const { data, error } = await supabase.rpc("save_promo", {
    p_id: input.id ?? null,
    p_name: input.name,
    p_type: input.type,
    p_value: input.value,
    p_min_purchase: input.minPurchase,
    p_starts_at: input.startsAt,
    p_ends_at: input.endsAt,
    p_is_active: input.isActive,
  });

  if (error) throw new Error(error.message || "Gagal menyimpan promo.");
  return data as string;
}
