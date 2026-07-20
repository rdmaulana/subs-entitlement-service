import { describe, test, expect } from "bun:test";
import { createGrant, isGrantActive } from "../../src/domain/grant.js";

const t = (iso) => new Date(iso);

// ---------------------------------------------------------------------------
// createGrant — validation
// ---------------------------------------------------------------------------

describe("createGrant — validation", () => {
  const validMetered = {
    subscriberId: "sub_1",
    benefitType: "download_credits",
    benefitKind: "metered",
    quantity: 10,
    sourceType: "plan",
    sourceId: "plan_pro",
    grantedAt: t("2025-06-01"),
    expiresAt: t("2025-07-01"),
  };

  const validBoolean = {
    subscriberId: "sub_1",
    benefitType: "ad_free",
    benefitKind: "boolean",
    sourceType: "plan",
    grantedAt: t("2025-06-01"),
    expiresAt: t("2025-07-01"),
  };

  test("creates a valid metered grant", () => {
    const g = createGrant(validMetered);
    expect(g.subscriberId).toBe("sub_1");
    expect(g.benefitType).toBe("download_credits");
    expect(g.benefitKind).toBe("metered");
    expect(g.quantity).toBe(10);
    expect(g.sourceType).toBe("plan");
    expect(g.sourceId).toBe("plan_pro");
    expect(g.grantedAt).toEqual(t("2025-06-01"));
    expect(g.expiresAt).toEqual(t("2025-07-01"));
    expect(typeof g.id).toBe("string");
  });

  test("creates a valid boolean grant", () => {
    const g = createGrant(validBoolean);
    expect(g.benefitKind).toBe("boolean");
    expect(g.quantity).toBeNull();
  });

  test("allows null expiresAt (never expires)", () => {
    const g = createGrant({ ...validBoolean, expiresAt: null });
    expect(g.expiresAt).toBeNull();
  });

  test("allows null sourceId", () => {
    const g = createGrant({ ...validBoolean, sourceId: null });
    expect(g.sourceId).toBeNull();
  });

  test("rejects missing subscriberId", () => {
    expect(() => createGrant({ ...validMetered, subscriberId: "" })).toThrow(
      /subscriberId/,
    );
  });

  test("rejects missing benefitType", () => {
    expect(() => createGrant({ ...validMetered, benefitType: "" })).toThrow(
      /benefitType/,
    );
  });

  test("rejects invalid benefitKind", () => {
    expect(() =>
      createGrant({ ...validMetered, benefitKind: "unlimited" }),
    ).toThrow(/benefitKind/);
  });

  test("rejects invalid sourceType", () => {
    expect(() =>
      createGrant({ ...validMetered, sourceType: "magic" }),
    ).toThrow(/sourceType/);
  });

  test("rejects non-Date grantedAt", () => {
    expect(() =>
      createGrant({ ...validMetered, grantedAt: "2025-06-01" }),
    ).toThrow(/grantedAt/);
  });

  test("rejects invalid Date grantedAt", () => {
    expect(() =>
      createGrant({ ...validMetered, grantedAt: new Date("nope") }),
    ).toThrow(/grantedAt/);
  });

  test("rejects non-Date expiresAt", () => {
    expect(() =>
      createGrant({ ...validMetered, expiresAt: "2025-07-01" }),
    ).toThrow(/expiresAt/);
  });

  test("rejects expiresAt <= grantedAt", () => {
    expect(() =>
      createGrant({ ...validMetered, expiresAt: t("2025-06-01") }),
    ).toThrow(/expiresAt must be after/);
    expect(() =>
      createGrant({ ...validMetered, expiresAt: t("2025-05-01") }),
    ).toThrow(/expiresAt must be after/);
  });

  test("rejects metered grant without quantity", () => {
    expect(() =>
      createGrant({ ...validMetered, quantity: null }),
    ).toThrow(/quantity is required/);
  });

  test("rejects metered grant with zero quantity", () => {
    expect(() => createGrant({ ...validMetered, quantity: 0 })).toThrow(
      /positive integer/,
    );
  });

  test("rejects metered grant with negative quantity", () => {
    expect(() => createGrant({ ...validMetered, quantity: -5 })).toThrow(
      /positive integer/,
    );
  });

  test("rejects metered grant with non-integer quantity", () => {
    expect(() => createGrant({ ...validMetered, quantity: 2.5 })).toThrow(
      /positive integer/,
    );
  });

  test("rejects boolean grant with non-null quantity", () => {
    expect(() =>
      createGrant({ ...validBoolean, quantity: 10 }),
    ).toThrow(/quantity must be null/);
  });

  test("generates unique ids", () => {
    const g1 = createGrant(validMetered);
    const g2 = createGrant(validMetered);
    expect(g1.id).not.toBe(g2.id);
  });
});

// ---------------------------------------------------------------------------
// isGrantActive — boundary semantics
// ---------------------------------------------------------------------------

describe("isGrantActive — boundary semantics", () => {
  const grant = createGrant({
    subscriberId: "sub_1",
    benefitType: "credits",
    benefitKind: "metered",
    quantity: 5,
    sourceType: "plan",
    grantedAt: t("2025-06-01T00:00:00Z"),
    expiresAt: t("2025-07-01T00:00:00Z"),
  });

  test("active at exact grantedAt (inclusive lower bound)", () => {
    expect(isGrantActive(grant, t("2025-06-01T00:00:00Z"))).toBe(true);
  });

  test("active in the middle of the window", () => {
    expect(isGrantActive(grant, t("2025-06-15T12:00:00Z"))).toBe(true);
  });

  test("active 1ms before expiresAt", () => {
    const oneBeforeExpiry = new Date(t("2025-07-01T00:00:00Z").getTime() - 1);
    expect(isGrantActive(grant, oneBeforeExpiry)).toBe(true);
  });

  test("NOT active at exact expiresAt (exclusive upper bound)", () => {
    expect(isGrantActive(grant, t("2025-07-01T00:00:00Z"))).toBe(false);
  });

  test("NOT active 1ms after expiresAt", () => {
    const oneAfterExpiry = new Date(t("2025-07-01T00:00:00Z").getTime() + 1);
    expect(isGrantActive(grant, oneAfterExpiry)).toBe(false);
  });

  test("NOT active before grantedAt", () => {
    expect(isGrantActive(grant, t("2025-05-31T23:59:59Z"))).toBe(false);
  });

  test("never-expiring grant is active indefinitely", () => {
    const neverExpires = createGrant({
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
      expiresAt: null,
    });
    expect(isGrantActive(neverExpires, t("2025-06-01"))).toBe(true);
    expect(isGrantActive(neverExpires, t("2099-12-31"))).toBe(true);
  });

  test("never-expiring grant still not active before grantedAt", () => {
    const neverExpires = createGrant({
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
      expiresAt: null,
    });
    expect(isGrantActive(neverExpires, t("2025-05-01"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Grant immutability
// ---------------------------------------------------------------------------

describe("Grant immutability", () => {
  test("Object.freeze prevents mutation", () => {
    const g = createGrant({
      subscriberId: "sub_1",
      benefitType: "ad_free",
      benefitKind: "boolean",
      sourceType: "plan",
      grantedAt: t("2025-06-01"),
    });

    expect(() => {
      g.subscriberId = "hacked";
    }).toThrow();

    expect(() => {
      g.newProp = "injected";
    }).toThrow();

    expect(g.subscriberId).toBe("sub_1");
  });
});
