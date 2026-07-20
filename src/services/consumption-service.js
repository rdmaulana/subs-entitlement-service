/**
 * Consumption service — atomic metered benefit consumption.
 *
 * The entire consume flow (read remaining, decide allocation, write records)
 * executes inside a single withLock call on (subscriberId, benefitType).
 *
 * Draw order: soonest-expiring-first. Grants with expiresAt: null sort LAST
 * (treated as infinity) — never-expiring grants are the last resort.
 *
 * Partial consumption is rejected: if the requested amount exceeds the total
 * available balance, the operation throws and no records are written.
 *
 * ASSUMPTION: the `now` clock supplied to consume() is monotonically
 * non-decreasing per (subscriberId, benefitType). This is NOT enforced.
 * If consume() is called with a timestamp earlier than a previously recorded
 * consumedAt for the same pair, the balance calculation will undercount
 * those future consumptions (since it filters consumedAt <= timestamp),
 * potentially allowing an overdraw relative to the "real" timeline.
 * In practice this holds as long as callers use a real wall clock or a
 * forward-only test clock.
 */

import { isGrantActive } from "../domain/grant.js";
import { createConsumption } from "../domain/consumption.js";
import {
  NoGrantsFoundError,
  BenefitNotMeteredError,
  NoActiveGrantsError,
  InsufficientBalanceError,
} from "../domain/errors.js";

/**
 * Compare function for soonest-expiring-first ordering.
 * null expiresAt (never expires) sorts LAST.
 *
 * @param {import('../domain/grant.js').Grant} a
 * @param {import('../domain/grant.js').Grant} b
 * @returns {number}
 */
function soonestExpiringFirst(a, b) {
  if (a.expiresAt === null && b.expiresAt === null) return 0;
  if (a.expiresAt === null) return 1;   // a after b
  if (b.expiresAt === null) return -1;  // a before b
  return a.expiresAt.getTime() - b.expiresAt.getTime();
}

/**
 * Consume a metered benefit.
 *
 * @param {import('../storage/memory-store.js').Store} store
 * @param {Object}     params
 * @param {string}     params.subscriberId
 * @param {string}     params.benefitType
 * @param {number}     params.amount        - positive integer to consume
 * @param {() => Date} [params.now]         - clock function, defaults to () => new Date()
 * @returns {Promise<{ consumed: number, remainingBalance: number, consumptions: import('../domain/consumption.js').Consumption[] }>}
 * @throws {NoGrantsFoundError}     if subscriber has no grants at all for this benefit type
 * @throws {BenefitNotMeteredError}  if the benefit type is boolean (use resolve() instead)
 * @throws {NoActiveGrantsError}     if grants exist but none are active at the given time
 * @throws {InsufficientBalanceError} if requested amount exceeds available balance
 */
export async function consumeBenefit(store, {
  subscriberId,
  benefitType,
  amount,
  now = () => new Date(),
}) {
  // Validate inputs before acquiring the lock
  if (!subscriberId || typeof subscriberId !== "string") {
    throw new Error("subscriberId is required and must be a non-empty string");
  }
  if (!benefitType || typeof benefitType !== "string") {
    throw new Error("benefitType is required and must be a non-empty string");
  }
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    throw new Error("amount must be a positive integer");
  }

  // Capture timestamp once — used for active-grant resolution AND as consumedAt
  const timestamp = now();

  return store.withLock(subscriberId, benefitType, () => {
    // -------------------------------------------------------------------------
    // 1. Gather grants for this (subscriber, benefit) and diagnose failures
    // -------------------------------------------------------------------------
    const grants = store.getGrantsBySubscriberAndBenefit(subscriberId, benefitType);

    // Case A: subscriber has never had any grant for this benefit type
    if (grants.length === 0) {
      throw new NoGrantsFoundError(subscriberId, benefitType);
    }

    // Case B: benefit exists but is boolean — can't consume, use resolve()
    // (The benefitKind registry guarantees all grants for a type share the same kind)
    if (grants[0].benefitKind !== "metered") {
      throw new BenefitNotMeteredError(benefitType);
    }

    // Case C: grants are metered but none are active at the requested time
    const activeGrants = grants.filter((g) => isGrantActive(g, timestamp));

    if (activeGrants.length === 0) {
      throw new NoActiveGrantsError(subscriberId, benefitType);
    }

    // -------------------------------------------------------------------------
    // 2. Sort: soonest-expiring first, never-expiring last
    // -------------------------------------------------------------------------
    activeGrants.sort(soonestExpiringFirst);

    // -------------------------------------------------------------------------
    // 3. Calculate remaining balance per grant
    // -------------------------------------------------------------------------
    const grantBalances = activeGrants.map((grant) => {
      const consumptions = store.getConsumptionsByGrant(grant.id);
      let consumed = 0;
      for (const c of consumptions) {
        if (c.consumedAt <= timestamp) {
          consumed += c.amount;
        }
      }
      return { grant, remaining: grant.quantity - consumed };
    });

    // -------------------------------------------------------------------------
    // 4. Check total available — reject if insufficient
    // -------------------------------------------------------------------------
    const totalRemaining = grantBalances.reduce(
      (sum, gb) => sum + gb.remaining,
      0,
    );

    if (amount > totalRemaining) {
      throw new InsufficientBalanceError(amount, totalRemaining);
    }

    // -------------------------------------------------------------------------
    // 5. Allocate across grants (soonest-expiring first)
    // -------------------------------------------------------------------------
    let left = amount;
    const consumptions = [];

    for (const { grant, remaining } of grantBalances) {
      if (left <= 0) break;
      if (remaining <= 0) continue;

      const drawAmount = Math.min(left, remaining);

      consumptions.push(
        createConsumption({
          grantId: grant.id,
          subscriberId,
          benefitType,
          amount: drawAmount,
          consumedAt: timestamp,
        }),
      );

      left -= drawAmount;
    }

    // -------------------------------------------------------------------------
    // 6. Write all consumption records atomically
    // -------------------------------------------------------------------------
    store.addConsumptions(consumptions);

    return {
      consumed: amount,
      remainingBalance: totalRemaining - amount,
      consumptions,
    };
  });
}

