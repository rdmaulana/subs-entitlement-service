import { describe, test, expect } from "bun:test";
import { createMemoryStore } from "../../src/storage/memory-store.js";
import { grantBenefit } from "../../src/services/grant-service.js";

const t = (iso) => new Date(iso);

describe("grantBenefit", () => {
  test("defaults grantedAt to now() when not provided", () => {
    const store = createMemoryStore();
    const fixedTime = t("2025-06-15T10:30:00Z");

    const grant = grantBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      now: () => fixedTime,
      // grantedAt intentionally omitted
    });

    expect(grant.grantedAt).toEqual(fixedTime);
  });

  test("uses explicit grantedAt over now() when provided", () => {
    const store = createMemoryStore();
    const explicit = t("2025-01-01T00:00:00Z");

    const grant = grantBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: explicit,
      now: () => t("2025-12-31T23:59:59Z"), // should be ignored
    });

    expect(grant.grantedAt).toEqual(explicit);
  });

  test("grant is stored and retrievable", () => {
    const store = createMemoryStore();
    const grant = grantBenefit(store, {
      subscriberId: "sub_1",
      benefitType: "credits",
      benefitKind: "metered",
      quantity: 10,
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
      expiresAt: t("2025-07-01"),
    });

    const stored = store.getGrantsBySubscriber("sub_1");
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(grant.id);
  });
});
