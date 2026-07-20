import { describe, test, expect } from "bun:test";
import {
  createEntitlementSystem,
  BenefitKindConflictError,
  InsufficientBalanceError,
} from "../src/index.js";

const t = (iso) => new Date(iso);
const clock = (iso) => () => t(iso);

// ---------------------------------------------------------------------------
// Full integration: stacking from all 4 source types through public API
// ---------------------------------------------------------------------------

describe("integration — stacking from all source types", () => {
  test("plan + promo + voucher + trial stack onto one subscriber for one benefitType", async () => {
    const sys = createEntitlementSystem();

    // Plan: 10 credits, expires July
    sys.grant({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      benefitKind: "metered",
      quantity: 10,
      sourceType: "plan",
      sourceId: "plan_pro",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-07-01"),
    });

    // Promo: 5 credits, expires sooner (June 15)
    sys.grant({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      benefitKind: "metered",
      quantity: 5,
      sourceType: "promo",
      sourceId: "summer_sale",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-15"),
    });

    // Voucher: 3 credits, never expires
    sys.grant({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      benefitKind: "metered",
      quantity: 3,
      sourceType: "voucher",
      sourceId: "loyalty_123",
      grantedAt: t("2025-06-01"),
      expiresAt: null,
    });

    // Trial: 2 credits, expires June 10 (soonest)
    sys.grant({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      benefitKind: "metered",
      quantity: 2,
      sourceType: "trial",
      sourceId: "trial_7day",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-10"),
    });

    // ---- Resolve: all 4 active, total = 20 ----
    const res1 = sys.resolve({
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });

    expect(res1.entitlements.download_credits.balance).toBe(20);
    expect(res1.entitlements.download_credits.totalGranted).toBe(20);
    expect(res1.entitlements.download_credits.entitled).toBe(true);

    // ---- Consume 8: should draw from trial(2) → promo(5) → plan(1) ----
    const c1 = await sys.consume({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 8,
      now: clock("2025-06-05"),
    });

    expect(c1.consumed).toBe(8);
    expect(c1.remainingBalance).toBe(12);
    // trial expires 6/10 (first), promo expires 6/15 (second), plan expires 7/01, voucher never
    expect(c1.consumptions[0].amount).toBe(2); // trial (soonest)
    expect(c1.consumptions[1].amount).toBe(5); // promo (next soonest)
    expect(c1.consumptions[2].amount).toBe(1); // plan (next)

    // ---- Verify consistency ----
    const res2 = sys.resolve({
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });
    expect(c1.remainingBalance).toBe(res2.entitlements.download_credits.balance);

    // ---- After trial + promo expire, only plan(9 left) + voucher(3) remain ----
    const res3 = sys.resolve({
      subscriberId: "sub_1",
      now: clock("2025-06-16"),
    });

    // plan had 10 granted, 1 consumed = 9 remaining
    // voucher had 3 granted, 0 consumed = 3 remaining
    // trial + promo are expired, their grants and consumptions drop out
    expect(res3.entitlements.download_credits.balance).toBe(12);
    expect(res3.entitlements.download_credits.totalGranted).toBe(13); // plan(10) + voucher(3)
    expect(res3.entitlements.download_credits.totalConsumed).toBe(1); // only plan's consumption
  });
});

// ---------------------------------------------------------------------------
// Integration: boolean benefit lifecycle
// ---------------------------------------------------------------------------

describe("integration — boolean benefit lifecycle", () => {
  test("boolean entitled during window, absent after expiry", () => {
    const sys = createEntitlementSystem();

    sys.grant({
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "trial",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-15"),
    });

    // During trial
    const during = sys.resolve({
      subscriberId: "sub_1",
      now: clock("2025-06-10"),
    });
    expect(during.entitlements.ad_free.entitled).toBe(true);

    // After trial
    const after = sys.resolve({
      subscriberId: "sub_1",
      now: clock("2025-06-15"),
    });
    expect(after.entitlements.ad_free).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Integration: mixed metered + boolean for same subscriber
// ---------------------------------------------------------------------------

describe("integration — mixed benefits", () => {
  test("metered and boolean resolve independently, consume only affects metered", async () => {
    const sys = createEntitlementSystem();

    sys.grant({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      benefitKind: "metered",
      quantity: 10,
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-07-01"),
    });

    sys.grant({
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-07-01"),
    });

    await sys.consume({
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 3,
      now: clock("2025-06-05"),
    });

    const res = sys.resolve({
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });

    expect(res.entitlements.download_credits.balance).toBe(7);
    expect(res.entitlements.ad_free.entitled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Integration: benefitKind conflict through public API
// ---------------------------------------------------------------------------

describe("integration — benefitKind conflict", () => {
  test("rejects granting same benefitType with different kind", () => {
    const sys = createEntitlementSystem();

    sys.grant({
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
    });

    expect(() =>
      sys.grant({
        subscriberId: "sub_2",
        benefitType: "ad_free",
        benefitKind: "metered",
        quantity: 5,
        sourceType: "promo",
        grantedAt: t("2025-06-01"),
      }),
    ).toThrow(BenefitKindConflictError);
  });
});

// ---------------------------------------------------------------------------
// Integration: empty subscriber
// ---------------------------------------------------------------------------

describe("integration — unknown subscriber", () => {
  test("resolve returns empty entitlements for unknown subscriber", () => {
    const sys = createEntitlementSystem();

    const res = sys.resolve({
      subscriberId: "sub_nobody",
      now: clock("2025-06-05"),
    });

    expect(res.subscriberId).toBe("sub_nobody");
    expect(res.entitlements).toEqual({});
  });
});
