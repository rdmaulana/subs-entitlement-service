import { describe, test, expect } from "bun:test";
import { createMemoryStore } from "../../src/storage/memory-store.js";
import { createGrant } from "../../src/domain/grant.js";
import { createConsumption } from "../../src/domain/consumption.js";
import { BenefitKindConflictError } from "../../src/domain/errors.js";

const t = (iso) => new Date(iso);

function makeGrant(overrides = {}) {
  return createGrant({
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
// BenefitKind registry enforcement
// ---------------------------------------------------------------------------

describe("benefitKind registry", () => {
  test("allows same benefitType with same kind", () => {
    const store = createMemoryStore();
    store.addGrant(makeGrant({ subscriberId: "sub_1" }));
    expect(() =>
      store.addGrant(makeGrant({ subscriberId: "sub_2" })),
    ).not.toThrow();
  });

  test("rejects same benefitType with different kind", () => {
    const store = createMemoryStore();
    store.addGrant(makeGrant({ benefitKind: "metered", quantity: 5 }));

    expect(() =>
      store.addGrant(
        createGrant({
          subscriberId: "sub_2",
          benefitType: "download_credits", // same type
          benefitKind: "boolean", // different kind
          sourceType: "promo",
          grantedAt: t("2025-06-01"),
        }),
      ),
    ).toThrow(BenefitKindConflictError);
  });

  test("conflict error carries structured context", () => {
    const store = createMemoryStore();
    store.addGrant(makeGrant());

    try {
      store.addGrant(
        createGrant({
          subscriberId: "sub_2",
          benefitType: "download_credits",
          benefitKind: "boolean",
          sourceType: "promo",
          grantedAt: t("2025-06-01"),
        }),
      );
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e.code).toBe("BENEFIT_KIND_CONFLICT");
      expect(e.registeredKind).toBe("metered");
      expect(e.attemptedKind).toBe("boolean");
      expect(e.benefitType).toBe("download_credits");
    }
  });

  test("different benefitTypes can have different kinds", () => {
    const store = createMemoryStore();
    store.addGrant(makeGrant({ benefitType: "credits", benefitKind: "metered", quantity: 5 }));
    expect(() =>
      store.addGrant(
        createGrant({
          subscriberId: "sub_1",
          benefitType: "ad_free",
          benefitKind: "boolean",
          sourceType: "plan",
          grantedAt: t("2025-06-01"),
        }),
      ),
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Index correctness
// ---------------------------------------------------------------------------

describe("grant indexes", () => {
  test("getGrantsBySubscriber returns all grants for a subscriber", () => {
    const store = createMemoryStore();
    store.addGrant(makeGrant({ subscriberId: "sub_1", benefitType: "a" }));
    store.addGrant(makeGrant({ subscriberId: "sub_1", benefitType: "b" }));
    store.addGrant(makeGrant({ subscriberId: "sub_2", benefitType: "a" }));

    expect(store.getGrantsBySubscriber("sub_1")).toHaveLength(2);
    expect(store.getGrantsBySubscriber("sub_2")).toHaveLength(1);
    expect(store.getGrantsBySubscriber("sub_3")).toHaveLength(0);
  });

  test("getGrantsBySubscriberAndBenefit filters by both", () => {
    const store = createMemoryStore();
    store.addGrant(makeGrant({ subscriberId: "sub_1", benefitType: "a" }));
    store.addGrant(makeGrant({ subscriberId: "sub_1", benefitType: "b" }));
    store.addGrant(makeGrant({ subscriberId: "sub_1", benefitType: "a" }));

    expect(
      store.getGrantsBySubscriberAndBenefit("sub_1", "a"),
    ).toHaveLength(2);
    expect(
      store.getGrantsBySubscriberAndBenefit("sub_1", "b"),
    ).toHaveLength(1);
    expect(
      store.getGrantsBySubscriberAndBenefit("sub_1", "c"),
    ).toHaveLength(0);
  });

  test("getGrantById returns the correct grant", () => {
    const store = createMemoryStore();
    const g = makeGrant();
    store.addGrant(g);

    expect(store.getGrantById(g.id)).toBe(g);
    expect(store.getGrantById("nonexistent")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Consumption indexes
// ---------------------------------------------------------------------------

describe("consumption indexes", () => {
  test("getConsumptionsByGrant returns consumptions for a specific grant", () => {
    const store = createMemoryStore();
    const c1 = createConsumption({
      grantId: "g1",
      subscriberId: "sub_1",
      benefitType: "credits",
      amount: 3,
      consumedAt: t("2025-06-05"),
    });
    const c2 = createConsumption({
      grantId: "g2",
      subscriberId: "sub_1",
      benefitType: "credits",
      amount: 2,
      consumedAt: t("2025-06-05"),
    });

    store.addConsumption(c1);
    store.addConsumption(c2);

    expect(store.getConsumptionsByGrant("g1")).toHaveLength(1);
    expect(store.getConsumptionsByGrant("g1")[0].amount).toBe(3);
    expect(store.getConsumptionsByGrant("g2")).toHaveLength(1);
    expect(store.getConsumptionsByGrant("nonexistent")).toHaveLength(0);
  });

  test("getConsumptionsBySubscriberAndBenefit returns scoped results", () => {
    const store = createMemoryStore();
    store.addConsumption(
      createConsumption({
        grantId: "g1",
        subscriberId: "sub_1",
        benefitType: "credits",
        amount: 3,
        consumedAt: t("2025-06-05"),
      }),
    );
    store.addConsumption(
      createConsumption({
        grantId: "g2",
        subscriberId: "sub_1",
        benefitType: "tokens",
        amount: 1,
        consumedAt: t("2025-06-05"),
      }),
    );

    expect(
      store.getConsumptionsBySubscriberAndBenefit("sub_1", "credits"),
    ).toHaveLength(1);
    expect(
      store.getConsumptionsBySubscriberAndBenefit("sub_1", "tokens"),
    ).toHaveLength(1);
    expect(
      store.getConsumptionsBySubscriberAndBenefit("sub_1", "other"),
    ).toHaveLength(0);
  });

  test("addConsumptions batch inserts all records", () => {
    const store = createMemoryStore();
    const records = [
      createConsumption({
        grantId: "g1",
        subscriberId: "sub_1",
        benefitType: "credits",
        amount: 2,
        consumedAt: t("2025-06-05"),
      }),
      createConsumption({
        grantId: "g1",
        subscriberId: "sub_1",
        benefitType: "credits",
        amount: 3,
        consumedAt: t("2025-06-05"),
      }),
    ];

    store.addConsumptions(records);
    expect(store.getConsumptionsByGrant("g1")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Lock serialization — same (subscriberId, benefitType) key
// ---------------------------------------------------------------------------

describe("withLock — serialization", () => {
  test("operations on the same key run in FIFO order", async () => {
    const store = createMemoryStore();
    const order = [];

    // Both operations target the same key. The promise chain guarantees
    // A runs before B since A is queued first.
    await Promise.all([
      store.withLock("sub_1", "credits", async () => {
        order.push("A");
      }),
      store.withLock("sub_1", "credits", async () => {
        order.push("B");
      }),
    ]);

    expect(order).toEqual(["A", "B"]);
  });

  test("three operations on the same key serialize in arrival order", async () => {
    const store = createMemoryStore();
    const order = [];

    await Promise.all([
      store.withLock("sub_1", "credits", async () => {
        order.push("A");
      }),
      store.withLock("sub_1", "credits", async () => {
        order.push("B");
      }),
      store.withLock("sub_1", "credits", async () => {
        order.push("C");
      }),
    ]);

    expect(order).toEqual(["A", "B", "C"]);
  });
});

// ---------------------------------------------------------------------------
// Lock independence — different (subscriberId, benefitType) keys
// ---------------------------------------------------------------------------

describe("withLock — concurrency independence", () => {
  test("operations on different keys run concurrently, not serialized", async () => {
    const store = createMemoryStore();
    const order = [];

    // Deferred promise: A will block on this until B resolves it.
    // If the two keys were serialized, B could never start (A would hold
    // the lock), and the test would deadlock / timeout.
    let unblockA;
    const aBlocker = new Promise((resolve) => {
      unblockA = resolve;
    });

    await Promise.all([
      // Operation A: key ('sub_1', 'credits')
      store.withLock("sub_1", "credits", async () => {
        order.push("A-start");
        await aBlocker; // wait for B to unblock us
        order.push("A-end");
      }),

      // Operation B: key ('sub_1', 'tokens') — different benefitType
      store.withLock("sub_1", "tokens", async () => {
        order.push("B-start");
        unblockA(); // unblock A — proves B started while A was waiting
        order.push("B-end");
      }),
    ]);

    // B started while A was blocked → they ran concurrently
    expect(order).toEqual(["A-start", "B-start", "B-end", "A-end"]);
  });

  test("different subscribers with same benefitType run concurrently", async () => {
    const store = createMemoryStore();
    const order = [];

    let unblockA;
    const aBlocker = new Promise((resolve) => {
      unblockA = resolve;
    });

    await Promise.all([
      store.withLock("sub_1", "credits", async () => {
        order.push("A-start");
        await aBlocker;
        order.push("A-end");
      }),
      store.withLock("sub_2", "credits", async () => {
        order.push("B-start");
        unblockA();
        order.push("B-end");
      }),
    ]);

    expect(order).toEqual(["A-start", "B-start", "B-end", "A-end"]);
  });
});
