// lib/pos/promoLogic.ts
// Logika promo murni (tanpa React/Supabase). Rumusnya harus sama dengan
// e_pos.promo_discount_for di migration 062; server yang menghitung ulang.

export type PromoType = "percent" | "amount";

export interface Promo {
  id: string;
  name: string;
  type: PromoType;
  value: number;
  min_purchase: number;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
}

export type PromoEligibility = { ok: true } | { ok: false; reason: string };

/** Potongan rupiah untuk subtotal tertentu. Persen dibulatkan ke rupiah terdekat. */
export function promoDiscountFor(promo: Promo, subtotal: number): number {
  if (promo.type === "percent") {
    return Math.round((subtotal * promo.value) / 100);
  }
  return Math.min(promo.value, subtotal);
}

export function promoEligibility(
  promo: Promo,
  subtotal: number,
  now: Date = new Date(),
): PromoEligibility {
  if (!promo.is_active) return { ok: false, reason: "Promo nonaktif" };
  if (promo.starts_at && now < new Date(promo.starts_at)) {
    return { ok: false, reason: "Belum berlaku" };
  }
  if (promo.ends_at && now > new Date(promo.ends_at)) {
    return { ok: false, reason: "Sudah berakhir" };
  }
  if (subtotal < promo.min_purchase) {
    return { ok: false, reason: "Belanja belum mencapai minimal" };
  }
  return { ok: true };
}

export function eligiblePromos(
  promos: Promo[],
  subtotal: number,
  now: Date = new Date(),
): Promo[] {
  return promos.filter((p) => promoEligibility(p, subtotal, now).ok);
}
