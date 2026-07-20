import { describe, test, expect } from "bun:test";
import { createConsumption } from "../../src/domain/consumption.js";

const t = (iso) => new Date(iso);

describe("createConsumption — validation", () => {
  const valid = {
    grantId: "grant_123",
    subscriberId: "sub_1",
    benefitType: "download_credits",
    amount: 3,
    consumedAt: t("2025-06-05"),
  };

  test("creates a valid consumption record", () => {
    const c = createConsumption(valid);
    expect(c.grantId).toBe("grant_123");
    expect(c.subscriberId).toBe("sub_1");
    expect(c.benefitType).toBe("download_credits");
    expect(c.amount).toBe(3);
    expect(c.consumedAt).toEqual(t("2025-06-05"));
    expect(typeof c.id).toBe("string");
  });

  test("rejects missing grantId", () => {
    expect(() => createConsumption({ ...valid, grantId: "" })).toThrow(
      /grantId/,
    );
  });

  test("rejects missing subscriberId", () => {
    expect(() => createConsumption({ ...valid, subscriberId: "" })).toThrow(
      /subscriberId/,
    );
  });

  test("rejects missing benefitType", () => {
    expect(() => createConsumption({ ...valid, benefitType: "" })).toThrow(
      /benefitType/,
    );
  });

  test("rejects zero amount", () => {
    expect(() => createConsumption({ ...valid, amount: 0 })).toThrow(
      /positive integer/,
    );
  });

  test("rejects negative amount", () => {
    expect(() => createConsumption({ ...valid, amount: -1 })).toThrow(
      /positive integer/,
    );
  });

  test("rejects non-integer amount", () => {
    expect(() => createConsumption({ ...valid, amount: 1.5 })).toThrow(
      /positive integer/,
    );
  });

  test("rejects invalid consumedAt", () => {
    expect(() =>
      createConsumption({ ...valid, consumedAt: "2025-06-05" }),
    ).toThrow(/consumedAt/);
  });

  test("generates unique ids", () => {
    const c1 = createConsumption(valid);
    const c2 = createConsumption(valid);
    expect(c1.id).not.toBe(c2.id);
  });

  test("Object.freeze prevents mutation", () => {
    const c = createConsumption(valid);
    expect(() => {
      c.amount = 999;
    }).toThrow();
    expect(c.amount).toBe(3);
  });
});
