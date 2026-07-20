/**
 * Domain-specific error types.
 *
 * Each error has a `code` string for programmatic matching and carries
 * structured context on the instance so callers don't have to parse messages.
 */

/**
 * Thrown when a grant attempts to register a benefitType with a different
 * benefitKind than a previous grant already established.
 */
export class BenefitKindConflictError extends Error {
  /**
   * @param {string} benefitType
   * @param {string} registeredKind  - the kind already on record
   * @param {string} attemptedKind   - the kind the caller tried to use
   */
  constructor(benefitType, registeredKind, attemptedKind) {
    super(
      `Benefit type "${benefitType}" is registered as "${registeredKind}" ` +
      `and cannot be granted as "${attemptedKind}"`,
    );
    this.name = "BenefitKindConflictError";
    this.code = "BENEFIT_KIND_CONFLICT";
    this.benefitType = benefitType;
    this.registeredKind = registeredKind;
    this.attemptedKind = attemptedKind;
  }
}

/**
 * Thrown when consume() is called but the subscriber has no grants at all
 * for the requested benefit type.
 */
export class NoGrantsFoundError extends Error {
  /**
   * @param {string} subscriberId
   * @param {string} benefitType
   */
  constructor(subscriberId, benefitType) {
    super(
      `No grants found for subscriber "${subscriberId}", ` +
      `benefit "${benefitType}"`,
    );
    this.name = "NoGrantsFoundError";
    this.code = "NO_GRANTS_FOUND";
    this.subscriberId = subscriberId;
    this.benefitType = benefitType;
  }
}

/**
 * Thrown when consume() is called on a boolean benefit.
 * Boolean benefits are not consumable — use resolve() instead.
 */
export class BenefitNotMeteredError extends Error {
  /**
   * @param {string} benefitType
   */
  constructor(benefitType) {
    super(
      `Benefit "${benefitType}" is boolean and cannot be consumed — ` +
      `use resolve() to check boolean entitlements`,
    );
    this.name = "BenefitNotMeteredError";
    this.code = "BENEFIT_NOT_METERED";
    this.benefitType = benefitType;
  }
}

/**
 * Thrown when consume() is called but all metered grants for the benefit
 * have expired or haven't started yet at the requested time.
 */
export class NoActiveGrantsError extends Error {
  /**
   * @param {string} subscriberId
   * @param {string} benefitType
   */
  constructor(subscriberId, benefitType) {
    super(
      `No active grants for subscriber "${subscriberId}", ` +
      `benefit "${benefitType}" at the given time`,
    );
    this.name = "NoActiveGrantsError";
    this.code = "NO_ACTIVE_GRANTS";
    this.subscriberId = subscriberId;
    this.benefitType = benefitType;
  }
}

/**
 * Thrown when consume() is called with an amount exceeding the available
 * balance. No partial consumption is performed.
 */
export class InsufficientBalanceError extends Error {
  /**
   * @param {number} requested
   * @param {number} available
   */
  constructor(requested, available) {
    super(
      `Insufficient balance: requested ${requested}, available ${available}`,
    );
    this.name = "InsufficientBalanceError";
    this.code = "INSUFFICIENT_BALANCE";
    this.requested = requested;
    this.available = available;
  }
}
