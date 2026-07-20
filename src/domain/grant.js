/**
 * Benefit grant — an append-only record.
 *
 * A grant is never mutated after creation. Whether it is "active" is derived
 * at query time by comparing (grantedAt, expiresAt) against a resolve
 * timestamp:
 *
 *   active when  grantedAt <= t < expiresAt   (expiresAt is exclusive)
 *   active when  grantedAt <= t  AND  expiresAt is null   (never expires)
 */

/** @typedef {"boolean" | "metered"} BenefitKind */
/** @typedef {"plan" | "promo" | "voucher" | "trial"} SourceType */

/**
 * @typedef {Object} Grant
 * @property {string}      id
 * @property {string}      subscriberId
 * @property {string}      benefitType   - e.g. "ad_free", "download_credits"
 * @property {BenefitKind} benefitKind   - "boolean" or "metered"
 * @property {number|null} quantity      - null for boolean grants, positive integer for metered
 * @property {SourceType}  sourceType    - what originated this grant
 * @property {string|null} sourceId      - identifier of the specific plan/promo/voucher/trial
 * @property {Date}        grantedAt
 * @property {Date|null}   expiresAt     - null means never expires
 */

const VALID_BENEFIT_KINDS = new Set(["boolean", "metered"]);
const VALID_SOURCE_TYPES = new Set(["plan", "promo", "voucher", "trial"]);

let counter = 0;

/**
 * Generate a unique grant id.
 * Monotonic counter + timestamp is plenty for in-memory use;
 * swap for crypto.randomUUID() or similar when persistence lands.
 */
function generateId() {
  counter += 1;
  return `grant_${Date.now()}_${counter}`;
}

/**
 * Create a new Grant record.
 *
 * @param {Object} params
 * @param {string}        params.subscriberId
 * @param {string}        params.benefitType
 * @param {BenefitKind}   params.benefitKind
 * @param {number|null}   [params.quantity]    - required when benefitKind is "metered"
 * @param {SourceType}    params.sourceType
 * @param {string|null}   [params.sourceId]
 * @param {Date}          params.grantedAt
 * @param {Date|null}     [params.expiresAt]
 * @returns {Grant}
 */
export function createGrant({
  subscriberId,
  benefitType,
  benefitKind,
  quantity = null,
  sourceType,
  sourceId = null,
  grantedAt,
  expiresAt = null,
}) {
  // --- validation -----------------------------------------------------------

  if (!subscriberId || typeof subscriberId !== "string") {
    throw new Error("subscriberId is required and must be a non-empty string");
  }
  if (!benefitType || typeof benefitType !== "string") {
    throw new Error("benefitType is required and must be a non-empty string");
  }
  if (!VALID_BENEFIT_KINDS.has(benefitKind)) {
    throw new Error(
      `benefitKind must be one of: ${[...VALID_BENEFIT_KINDS].join(", ")}`,
    );
  }
  if (!VALID_SOURCE_TYPES.has(sourceType)) {
    throw new Error(
      `sourceType must be one of: ${[...VALID_SOURCE_TYPES].join(", ")}`,
    );
  }
  if (!(grantedAt instanceof Date) || Number.isNaN(grantedAt.getTime())) {
    throw new Error("grantedAt must be a valid Date");
  }
  if (
    expiresAt !== null &&
    (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime()))
  ) {
    throw new Error("expiresAt must be a valid Date or null");
  }
  if (expiresAt !== null && expiresAt <= grantedAt) {
    throw new Error("expiresAt must be after grantedAt");
  }

  // metered-specific
  if (benefitKind === "metered") {
    if (quantity === null || typeof quantity !== "number") {
      throw new Error("quantity is required for metered grants");
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new Error("quantity must be a positive integer for metered grants");
    }
  }

  // boolean-specific
  if (benefitKind === "boolean" && quantity !== null) {
    throw new Error("quantity must be null for boolean grants");
  }

  // --- construct frozen record -----------------------------------------------

  return Object.freeze({
    id: generateId(),
    subscriberId,
    benefitType,
    benefitKind,
    quantity,
    sourceType,
    sourceId,
    grantedAt,
    expiresAt,
  });
}

/**
 * Determine whether a grant is active at a given point in time.
 *
 * Active when:  grantedAt <= t < expiresAt   (expiresAt exclusive)
 * If expiresAt is null the grant never expires, so: grantedAt <= t
 *
 * @param {Grant} grant
 * @param {Date}  asOf
 * @returns {boolean}
 */
export function isGrantActive(grant, asOf) {
  if (asOf < grant.grantedAt) return false;
  if (grant.expiresAt === null) return true;
  return asOf < grant.expiresAt;
}
