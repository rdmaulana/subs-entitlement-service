/**
 * In-memory storage implementation.
 *
 * Implements the store contract that the services layer will depend on.
 * Designed to be swapped for a SQLite-backed store without changing any
 * upstream code — the contract is the set of methods exported here.
 *
 * Storage contract:
 *   addGrant(grant)                                     → void  (throws BenefitKindConflictError)
 *   getGrantsBySubscriber(subscriberId)                  → Grant[]
 *   getGrantsBySubscriberAndBenefit(subscriberId, type)  → Grant[]
 *   getGrantById(grantId)                                → Grant | undefined
 *
 *   addConsumption(consumption)                          → void
 *   addConsumptions(consumptions)                        → void
 *   getConsumptionsByGrant(grantId)                      → Consumption[]
 *   getConsumptionsBySubscriberAndBenefit(subId, type)   → Consumption[]
 *
 *   withLock(subscriberId, benefitType, fn)              → Promise<T>
 *       Serialize concurrent access to a (subscriber, benefit) pair.
 *       In-memory: promise-based mutex.
 *       SQLite: would become a serialized transaction.
 */

import { BenefitKindConflictError } from "../domain/errors.js";

export function createMemoryStore() {
  /**
   * Primary storage — Maps keyed for the access patterns we actually use.
   *
   * grants:       Map<subscriberId, Grant[]>
   * consumptions: Map<grantId, Consumption[]>
   *
   * We also maintain a secondary index for consumptions by
   * (subscriberId, benefitType) to support the resolution query
   * without scanning every grant's consumptions.
   */
  const grantsBySubscriber = new Map();
  const grantsById = new Map();
  const consumptionsByGrant = new Map();
  const consumptionsBySubscriberBenefit = new Map(); // key: `${subscriberId}::${benefitType}`

  /**
   * Registry that locks each benefitType to a single benefitKind.
   * Once "download_credits" is granted as "metered", any attempt to
   * grant it as "boolean" will throw BenefitKindConflictError.
   *
   * Map<benefitType, benefitKind>
   */
  const benefitKindRegistry = new Map();

  /**
   * Promise-based mutex per (subscriberId, benefitType).
   *
   * We chain operations via promises so that concurrent consume calls
   * for the same (subscriber, benefit) pair are serialized, while
   * operations on different pairs run concurrently.
   */
  const locks = new Map(); // key: `${subscriberId}::${benefitType}` → Promise

  // ---------------------------------------------------------------------------
  // Grants
  // ---------------------------------------------------------------------------

  function addGrant(grant) {
    // Enforce benefitType → benefitKind consistency
    const registered = benefitKindRegistry.get(grant.benefitType);
    if (registered !== undefined && registered !== grant.benefitKind) {
      throw new BenefitKindConflictError(
        grant.benefitType,
        registered,
        grant.benefitKind,
      );
    }
    benefitKindRegistry.set(grant.benefitType, grant.benefitKind);

    // primary index: by subscriber
    if (!grantsBySubscriber.has(grant.subscriberId)) {
      grantsBySubscriber.set(grant.subscriberId, []);
    }
    grantsBySubscriber.get(grant.subscriberId).push(grant);

    // lookup by id
    grantsById.set(grant.id, grant);
  }

  function getGrantsBySubscriber(subscriberId) {
    return grantsBySubscriber.get(subscriberId) ?? [];
  }

  function getGrantsBySubscriberAndBenefit(subscriberId, benefitType) {
    return getGrantsBySubscriber(subscriberId).filter(
      (g) => g.benefitType === benefitType,
    );
  }

  function getGrantById(grantId) {
    return grantsById.get(grantId);
  }

  // ---------------------------------------------------------------------------
  // Consumptions
  // ---------------------------------------------------------------------------

  function addConsumption(consumption) {
    // by grant
    if (!consumptionsByGrant.has(consumption.grantId)) {
      consumptionsByGrant.set(consumption.grantId, []);
    }
    consumptionsByGrant.get(consumption.grantId).push(consumption);

    // by (subscriber, benefit)
    const key = `${consumption.subscriberId}::${consumption.benefitType}`;
    if (!consumptionsBySubscriberBenefit.has(key)) {
      consumptionsBySubscriberBenefit.set(key, []);
    }
    consumptionsBySubscriberBenefit.get(key).push(consumption);
  }

  function addConsumptions(consumptions) {
    for (const c of consumptions) {
      addConsumption(c);
    }
  }

  function getConsumptionsByGrant(grantId) {
    return consumptionsByGrant.get(grantId) ?? [];
  }

  function getConsumptionsBySubscriberAndBenefit(subscriberId, benefitType) {
    const key = `${subscriberId}::${benefitType}`;
    return consumptionsBySubscriberBenefit.get(key) ?? [];
  }

  // ---------------------------------------------------------------------------
  // Locking
  // ---------------------------------------------------------------------------

  /**
   * Serialize access to a (subscriberId, benefitType) pair.
   *
   * Callers await this and get exclusive access for the duration of `fn`.
   * Under the hood it's a simple promise chain — each call appends to the
   * chain for its key, so they execute one at a time in arrival order.
   *
   * @template T
   * @param {string}   subscriberId
   * @param {string}   benefitType
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function withLock(subscriberId, benefitType, fn) {
    const key = `${subscriberId}::${benefitType}`;
    const prev = locks.get(key) ?? Promise.resolve();

    let resolve;
    const next = new Promise((r) => {
      resolve = r;
    });
    locks.set(key, next);

    // Wait for any preceding operation on this key to finish,
    // then run ours, then release.
    try {
      await prev;
      return await fn();
    } finally {
      resolve();
      // Clean up if nothing else is queued (avoids unbounded Map growth)
      if (locks.get(key) === next) {
        locks.delete(key);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Public interface
  // ---------------------------------------------------------------------------

  return {
    // Grants
    addGrant,
    getGrantsBySubscriber,
    getGrantsBySubscriberAndBenefit,
    getGrantById,

    // Consumptions
    addConsumption,
    addConsumptions,
    getConsumptionsByGrant,
    getConsumptionsBySubscriberAndBenefit,

    // Concurrency
    withLock,
  };
}
