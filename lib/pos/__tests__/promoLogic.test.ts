import { describe, expect, it } from "vitest";
import {
  eligiblePromos,
  promoDiscountFor,
  promoEligibility,
  type Promo,
} from "../promoLogic";

const base: Promo = {
  id: "p1",
  name: "Diskon 10%",
  type: "percent",
  value: 10,
  min_purchase: 0,
  starts_at: null,
  ends_at: null,
  is_active: true,
};
const NOW = new Date("2026-06-15T10:00:00Z");

describe("promoDiscountFor", () => {
  it("persen dibulatkan ke rupiah terdekat", () => {
    expect(promoDiscountFor(base, 15001)).toBe(1500);
    expect(promoDiscountFor({ ...base, value: 15 }, 10000)).toBe(1500);
  });

  it("nominal dibatasi subtotal", () => {
    const p: Promo = { ...base, type: "amount", value: 5000 };
    expect(promoDiscountFor(p, 3000)).toBe(3000);
    expect(promoDiscountFor(p, 20000)).toBe(5000);
  });
});

describe("promoEligibility", () => {
  it("promo nonaktif ditolak", () => {
    expect(promoEligibility({ ...base, is_active: false }, 10000, NOW).ok).toBe(false);
  });

  it("di luar rentang tanggal ditolak", () => {
    const future = { ...base, starts_at: "2026-07-01T00:00:00Z" };
    const past = { ...base, ends_at: "2026-06-01T00:00:00Z" };
    expect(promoEligibility(future, 10000, NOW).ok).toBe(false);
    expect(promoEligibility(past, 10000, NOW).ok).toBe(false);
  });

  it("belanja kurang dari minimal ditolak", () => {
    const p = { ...base, min_purchase: 50000 };
    expect(promoEligibility(p, 49999, NOW).ok).toBe(false);
    expect(promoEligibility(p, 50000, NOW).ok).toBe(true);
  });
});

describe("eligiblePromos", () => {
  it("hanya mengembalikan promo yang berlaku", () => {
    const list = [base, { ...base, id: "p2", is_active: false }];
    expect(eligiblePromos(list, 10000, NOW).map((p) => p.id)).toEqual(["p1"]);
  });
});
