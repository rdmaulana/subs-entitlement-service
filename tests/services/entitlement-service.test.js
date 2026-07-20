import { describe, test, expect } from "bun:test";
import { createMemoryStore } from "../../src/storage/memory-store.js";
import { grantBenefit } from "../../src/services/grant-service.js";
import { resolveEntitlements } from "../../src/services/entitlement-service.js";
import { consumeBenefit } from "../../src/services/consumption-service.js";

const t = (iso) => new Date(iso);
const clock = (iso) => () => t(iso);

/** Convenience: grant + store in one call. */
function grantTo(store, overrides) {
  return grantBenefit(store, {
    subscriberId: "sub_1",
    benefitType: "download_credits",
    benefitKind: "metered",
    quantity: 10,
    sourceType: "plan",
    grantedAt: t("2025-06-01"),
    expiresAt: t("2025-07-01"),
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Boolean OR semantics
// ---------------------------------------------------------------------------

describe("resolve — boolean benefits", () => {
  test("entitled when at least one active grant exists", () => {
    const store = createMemoryStore();
    grantTo(store, {
      benefitType: "ad_free",
      benefitKind: "boolean",
      quantity: undefined,
      expiresAt: t("2025-06-15"),
    });
    grantTo(store, {
      benefitType: "ad_free",
      benefitKind: "boolean",
      quantity: undefined,
      expiresAt: t("2025-06-20"),
    });

    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-10"),
    });

    expect(res.entitlements.ad_free).toEqual({
      kind: "boolean",
      entitled: true,
    });
  });

  test("not entitled when all boolean grants have expired", () => {
    const store = createMemoryStore();
    grantTo(store, {
      benefitType: "ad_free",
      benefitKind: "boolean",
      quantity: undefined,
      expiresAt: t("2025-06-15"),
    });

    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-16"),
    });

    expect(res.entitlements.ad_free).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Metered stacking + consumption subtraction
// ---------------------------------------------------------------------------

describe("resolve — metered benefits", () => {
  test("stacks quantities from multiple active grants", () => {
    const store = createMemoryStore();
    grantTo(store, { quantity: 5, sourceType: "plan" });
    grantTo(store, { quantity: 10, sourceType: "promo" });

    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-10"),
    });

    expect(res.entitlements.download_credits.balance).toBe(15);
    expect(res.entitlements.download_credits.totalGranted).toBe(15);
    expect(res.entitlements.download_credits.totalConsumed).toBe(0);
  });

  test("subtracts consumption records from balance", async () => {
    const store = createMemoryStore();
    grantTo(store, { quantity: 10 });

    // Consume 3
    await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 3,
      now: clock("2025-06-05"),
    });

    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });

    expect(res.entitlements.download_credits.balance).toBe(7);
    expect(res.entitlements.download_credits.totalConsumed).toBe(3);
  });

  test("not present in entitlements when all metered grants have expired", () => {
    const store = createMemoryStore();
    grantTo(store, {
      quantity: 5,
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-10"),
    });
    grantTo(store, {
      quantity: 10,
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-15"),
    });

    // Both expired
    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-16"),
    });

    expect(res.entitlements.download_credits).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Point-in-time consistency
// ---------------------------------------------------------------------------

describe("resolve — point-in-time", () => {
  test("only counts grants active at asOf", () => {
    const store = createMemoryStore();
    grantTo(store, {
      quantity: 5,
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-10"),
    });
    grantTo(store, {
      quantity: 10,
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-07-01"),
    });

    // Resolve after first grant expired
    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-11"),
    });

    expect(res.entitlements.download_credits.totalGranted).toBe(10);
    expect(res.entitlements.download_credits.balance).toBe(10);
  });

  test("only counts consumptions at or before asOf", async () => {
    const store = createMemoryStore();
    grantTo(store, { quantity: 10 });

    // Consume 3 on June 5
    await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 3,
      now: clock("2025-06-05"),
    });

    // Consume 2 more on June 10
    await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 2,
      now: clock("2025-06-10"),
    });

    // Resolve as of June 7 — should only see the first consumption
    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-07"),
    });

    expect(res.entitlements.download_credits.totalConsumed).toBe(3);
    expect(res.entitlements.download_credits.balance).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// Mixed benefit types
// ---------------------------------------------------------------------------

describe("resolve — mixed benefit types", () => {
  test("resolves multiple benefit types independently", () => {
    const store = createMemoryStore();

    grantTo(store, {
      benefitType: "download_credits",
      benefitKind: "metered",
      quantity: 10,
    });
    grantTo(store, {
      benefitType: "ad_free",
      benefitKind: "boolean",
      quantity: undefined,
    });

    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-10"),
    });

    expect(res.entitlements.download_credits.kind).toBe("metered");
    expect(res.entitlements.download_credits.balance).toBe(10);
    expect(res.entitlements.ad_free.kind).toBe("boolean");
    expect(res.entitlements.ad_free.entitled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Zero grants — empty entitlements
// ---------------------------------------------------------------------------

describe("resolve — subscriber with no grants", () => {
  test("returns empty entitlements without throwing", () => {
    const store = createMemoryStore();

    const res = resolveEntitlements(store, {
      subscriberId: "sub_unknown",
      now: clock("2025-06-10"),
    });

    expect(res.subscriberId).toBe("sub_unknown");
    expect(res.entitlements).toEqual({});
  });
});
