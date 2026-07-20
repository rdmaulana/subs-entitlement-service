/**
 * Consumption record — an append-only ledger entry.
 *
 * Each consumption is pinned to a specific grant so we can:
 *  1. calculate remaining balance per-grant  (grant.quantity - sum of its consumptions)
 *  2. enforce soonest-expiring-first draw order
 *  3. maintain a full audit trail
 *
 * A single user-facing "consume" call may produce multiple consumption records
 * if the requested amount spans across grants (e.g. 3 from grant A expiring
 * tomorrow, 2 from grant B expiring next week).
 */

/**
 * @typedef {Object} Consumption
 * @property {string} id
 * @property {string} grantId        - the specific grant this draws from
 * @property {string} subscriberId   - denormalized for efficient queries
 * @property {string} benefitType    - denormalized for efficient queries
 * @property {number} amount         - positive integer, how much was consumed
 * @property {Date}   consumedAt
 */

let counter = 0;

/**
 * Generate a unique consumption id.
 */
function generateId() {
  counter += 1;
  return `cons_${Date.now()}_${counter}`;
}

/**
 * Create a new Consumption record.
 *
 * @param {Object} params
 * @param {string} params.grantId
 * @param {string} params.subscriberId
 * @param {string} params.benefitType
 * @param {number} params.amount
 * @param {Date}   params.consumedAt
 * @returns {Consumption}
 */
export function createConsumption({
  grantId,
  subscriberId,
  benefitType,
  amount,
  consumedAt,
}) {
  // --- validation -----------------------------------------------------------

  if (!grantId || typeof grantId !== "string") {
    throw new Error("grantId is required and must be a non-empty string");
  }
  if (!subscriberId || typeof subscriberId !== "string") {
    throw new Error("subscriberId is required and must be a non-empty string");
  }
  if (!benefitType || typeof benefitType !== "string") {
    throw new Error("benefitType is required and must be a non-empty string");
  }
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    throw new Error("amount must be a positive integer");
  }
  if (!(consumedAt instanceof Date) || Number.isNaN(consumedAt.getTime())) {
    throw new Error("consumedAt must be a valid Date");
  }

  // --- construct frozen record -----------------------------------------------

  return Object.freeze({
    id: generateId(),
    grantId,
    subscriberId,
    benefitType,
    amount,
    consumedAt,
  });
}
