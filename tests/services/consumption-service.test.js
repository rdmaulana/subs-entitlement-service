import { describe, test, expect } from "bun:test";
import { createMemoryStore } from "../../src/storage/memory-store.js";
import { grantBenefit } from "../../src/services/grant-service.js";
import { consumeBenefit } from "../../src/services/consumption-service.js";
import { resolveEntitlements } from "../../src/services/entitlement-service.js";
import {
  NoGrantsFoundError,
  BenefitNotMeteredError,
  NoActiveGrantsError,
  InsufficientBalanceError,
} from "../../src/domain/errors.js";

const t = (iso) => new Date(iso);
const clock = (iso) => () => t(iso);

/** Convenience: grant a metered benefit to sub_1. */
function grantMetered(store, overrides = {}) {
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
// Input validation (pre-lock, before touching the store)
// ---------------------------------------------------------------------------

describe("consume — input validation", () => {
  test("rejects empty subscriberId", async () => {
    const store = createMemoryStore();
    await expect(
      consumeBenefit(store, {
        subscriberId: "",
        benefitType: "credits",
        amount: 1,
        now: clock("2025-06-05"),
      }),
    ).rejects.toThrow(/subscriberId/);
  });

  test("rejects empty benefitType", async () => {
    const store = createMemoryStore();
    await expect(
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "",
        amount: 1,
        now: clock("2025-06-05"),
      }),
    ).rejects.toThrow(/benefitType/);
  });

  test("rejects zero amount", async () => {
    const store = createMemoryStore();
    await expect(
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "credits",
        amount: 0,
        now: clock("2025-06-05"),
      }),
    ).rejects.toThrow(/positive integer/);
  });

  test("rejects negative amount", async () => {
    const store = createMemoryStore();
    await expect(
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "credits",
        amount: -3,
        now: clock("2025-06-05"),
      }),
    ).rejects.toThrow(/positive integer/);
  });

  test("rejects non-integer amount", async () => {
    const store = createMemoryStore();
    await expect(
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "credits",
        amount: 2.5,
        now: clock("2025-06-05"),
      }),
    ).rejects.toThrow(/positive integer/);
  });
});

// ---------------------------------------------------------------------------
// Soonest-expiring-first draw order
// ---------------------------------------------------------------------------

describe("consume — draw order", () => {
  test("draws from soonest-expiring grant first", async () => {
    const store = createMemoryStore();

    // Grant A: 5 credits, expires June 10
    const gA = grantMetered(store, {
      quantity: 5,
      expiresAt: t("2025-06-10"),
      sourceType: "plan",
    });
    // Grant B: 10 credits, expires July 1
    const gB = grantMetered(store, {
      quantity: 10,
      expiresAt: t("2025-07-01"),
      sourceType: "promo",
    });

    const result = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 7,
      now: clock("2025-06-05"),
    });

    // Should draw 5 from A (fully), 2 from B
    expect(result.consumptions).toHaveLength(2);
    expect(result.consumptions[0].grantId).toBe(gA.id);
    expect(result.consumptions[0].amount).toBe(5);
    expect(result.consumptions[1].grantId).toBe(gB.id);
    expect(result.consumptions[1].amount).toBe(2);
  });

  test("never-expiring grants drawn last", async () => {
    const store = createMemoryStore();

    // Grant A: never expires
    const gA = grantMetered(store, {
      quantity: 10,
      expiresAt: null,
      sourceType: "voucher",
    });
    // Grant B: expires June 15
    const gB = grantMetered(store, {
      quantity: 5,
      expiresAt: t("2025-06-15"),
      sourceType: "plan",
    });

    const result = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 7,
      now: clock("2025-06-05"),
    });

    // Should draw 5 from B first (expires soonest), 2 from A (never expires)
    expect(result.consumptions).toHaveLength(2);
    expect(result.consumptions[0].grantId).toBe(gB.id);
    expect(result.consumptions[0].amount).toBe(5);
    expect(result.consumptions[1].grantId).toBe(gA.id);
    expect(result.consumptions[1].amount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Cross-grant split
// ---------------------------------------------------------------------------

describe("consume — cross-grant split", () => {
  test("single consume produces multiple consumption records when spanning grants", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 3, expiresAt: t("2025-06-10") });
    grantMetered(store, { quantity: 3, expiresAt: t("2025-06-20") });
    grantMetered(store, { quantity: 3, expiresAt: t("2025-07-01") });

    const result = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 7,
      now: clock("2025-06-05"),
    });

    // 3 + 3 + 1 across three grants
    expect(result.consumptions).toHaveLength(3);
    expect(result.consumptions[0].amount).toBe(3);
    expect(result.consumptions[1].amount).toBe(3);
    expect(result.consumptions[2].amount).toBe(1);
    expect(result.consumed).toBe(7);
    expect(result.remainingBalance).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Exact balance consumption (no off-by-one)
// ---------------------------------------------------------------------------

describe("consume — exact balance", () => {
  test("consuming exactly the remaining balance succeeds and leaves 0", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 5 });

    const result = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 5,
      now: clock("2025-06-05"),
    });

    expect(result.consumed).toBe(5);
    expect(result.remainingBalance).toBe(0);

    // Verify via resolve
    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });
    expect(res.entitlements.download_credits.balance).toBe(0);
  });

  test("consuming exactly balance across multiple grants succeeds", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 3, expiresAt: t("2025-06-10") });
    grantMetered(store, { quantity: 4, expiresAt: t("2025-07-01") });

    const result = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 7, // exactly 3 + 4
      now: clock("2025-06-05"),
    });

    expect(result.consumed).toBe(7);
    expect(result.remainingBalance).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// consume() + resolve() consistency
// ---------------------------------------------------------------------------

describe("consume — consistency with resolve", () => {
  test("remainingBalance from consume matches balance from resolve", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 10 });

    const consumeResult = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 4,
      now: clock("2025-06-05"),
    });

    const resolveResult = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });

    expect(consumeResult.remainingBalance).toBe(
      resolveResult.entitlements.download_credits.balance,
    );
  });

  test("consistency holds after multiple consumes", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 20, expiresAt: t("2025-06-15") });
    grantMetered(store, { quantity: 10, expiresAt: t("2025-07-01") });

    await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 8,
      now: clock("2025-06-05"),
    });

    const c2 = await consumeBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "download_credits",
      amount: 5,
      now: clock("2025-06-06"),
    });

    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-06"),
    });

    expect(c2.remainingBalance).toBe(
      res.entitlements.download_credits.balance,
    );
    expect(c2.remainingBalance).toBe(17); // 30 - 8 - 5
  });
});

// ---------------------------------------------------------------------------
// Reject overconsume — InsufficientBalanceError
// ---------------------------------------------------------------------------

describe("consume — overconsume rejection", () => {
  test("throws InsufficientBalanceError when amount exceeds balance", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 3 });

    try {
      await consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 5,
        now: clock("2025-06-05"),
      });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(InsufficientBalanceError);
      expect(e.code).toBe("INSUFFICIENT_BALANCE");
      expect(e.requested).toBe(5);
      expect(e.available).toBe(3);
    }
  });

  test("no consumption records written after rejection", async () => {
    const store = createMemoryStore();
    const g = grantMetered(store, { quantity: 3 });

    try {
      await consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 5,
        now: clock("2025-06-05"),
      });
    } catch {
      // expected
    }

    // Balance should be unchanged
    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });
    expect(res.entitlements.download_credits.balance).toBe(3);

    // No consumption records
    expect(store.getConsumptionsByGrant(g.id)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Reject boolean consume — BenefitNotMeteredError
// ---------------------------------------------------------------------------

describe("consume — boolean benefit rejection", () => {
  test("throws BenefitNotMeteredError for boolean benefits", async () => {
    const store = createMemoryStore();
    grantBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-07-01"),
    });

    try {
      await consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "ad_free",
        amount: 1,
        now: clock("2025-06-05"),
      });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(BenefitNotMeteredError);
      expect(e.code).toBe("BENEFIT_NOT_METERED");
      expect(e.benefitType).toBe("ad_free");
    }
  });
});

// ---------------------------------------------------------------------------
// Reject no grants — NoGrantsFoundError
// ---------------------------------------------------------------------------

describe("consume — no grants rejection", () => {
  test("throws NoGrantsFoundError when subscriber has no grants for benefit", async () => {
    const store = createMemoryStore();

    try {
      await consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "nonexistent",
        amount: 1,
        now: clock("2025-06-05"),
      });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(NoGrantsFoundError);
      expect(e.code).toBe("NO_GRANTS_FOUND");
    }
  });
});

// ---------------------------------------------------------------------------
// Reject expired — NoActiveGrantsError
// ---------------------------------------------------------------------------

describe("consume — expired grants rejection", () => {
  test("throws NoActiveGrantsError when all grants have expired", async () => {
    const store = createMemoryStore();
    grantMetered(store, {
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-06-10"),
    });

    try {
      await consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 1,
        now: clock("2025-06-15"), // after expiry
      });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(NoActiveGrantsError);
      expect(e.code).toBe("NO_ACTIVE_GRANTS");
    }
  });

  test("throws NoActiveGrantsError when grants haven't started yet", async () => {
    const store = createMemoryStore();
    grantMetered(store, {
      grantedAt: t("2025-07-01"),
      expiresAt: t("2025-08-01"),
    });

    try {
      await consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 1,
        now: clock("2025-06-15"), // before grantedAt
      });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(NoActiveGrantsError);
      expect(e.code).toBe("NO_ACTIVE_GRANTS");
    }
  });
});

// ---------------------------------------------------------------------------
// Concurrency — balance never goes negative
// ---------------------------------------------------------------------------

describe("consume — concurrency safety", () => {
  test("N parallel consumes never overdraw", async () => {
    const store = createMemoryStore();
    grantMetered(store, { quantity: 10 });

    // Fire 5 concurrent consume(3) — only 3 should succeed (9 consumed, 1 left)
    const results = await Promise.allSettled([
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 3,
        now: clock("2025-06-05"),
      }),
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 3,
        now: clock("2025-06-05"),
      }),
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 3,
        now: clock("2025-06-05"),
      }),
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 3,
        now: clock("2025-06-05"),
      }),
      consumeBenefit(store, {
        subscriberId: "sub_1",
        benefitType: "download_credits",
        amount: 3,
        now: clock("2025-06-05"),
      }),
    ]);

    const succeeded = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");

    expect(succeeded).toHaveLength(3);
    expect(failed).toHaveLength(2);

    // Verify balance is exactly 1, never negative
    const res = resolveEntitlements(store, {
      subscriberId: "sub_1",
      now: clock("2025-06-05"),
    });
    expect(res.entitlements.download_credits.balance).toBe(1);
  });
});
