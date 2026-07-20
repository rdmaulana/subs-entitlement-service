/**
 * Subscription Entitlement System
 *
 * Public API — in-process module, no HTTP endpoints.
 *
 * Usage:
 *   import { createEntitlementSystem } from './src/index.js';
 *
 *   const system = createEntitlementSystem();
 *
 *   // Grant a benefit
 *   const grant = system.grant({ subscriberId, benefitType, ... });
 *
 *   // Resolve entitlements at a point in time
 *   const { entitlements } = system.resolve({ subscriberId });
 *
 *   // Consume a metered benefit (async — acquires lock)
 *   const result = await system.consume({ subscriberId, benefitType, amount });
 *
 * The store is injectable for testing. Defaults to an in-memory store.
 * A `now` clock function can be passed per-call for deterministic tests.
 */

import { createMemoryStore } from "./storage/memory-store.js";
import { grantBenefit } from "./services/grant-service.js";
import { resolveEntitlements } from "./services/entitlement-service.js";
import { consumeBenefit } from "./services/consumption-service.js";

// Re-export error types for consumer/test use
export {
  BenefitKindConflictError,
  NoGrantsFoundError,
  BenefitNotMeteredError,
  NoActiveGrantsError,
  InsufficientBalanceError,
} from "./domain/errors.js";


/**
 * Create an entitlement system instance.
 *
 * @param {Object}  [options]
 * @param {Object}  [options.store]  - storage backend; defaults to in-memory
 * @returns {{
 *   grant:   (params: Object) => import('./domain/grant.js').Grant,
 *   resolve: (params: Object) => { subscriberId: string, asOf: Date, entitlements: Object },
 *   consume: (params: Object) => Promise<{ consumed: number, remainingBalance: number, consumptions: Object[] }>,
 *   store:   Object,
 * }}
 */
export function createEntitlementSystem({ store } = {}) {
  store = store ?? createMemoryStore();

  return {
    /**
     * Grant a benefit to a subscriber.
     *
     * @param {Object} params
     * @param {string}        params.subscriberId
     * @param {string}        params.benefitType    - e.g. "ad_free", "download_credits"
     * @param {"boolean"|"metered"} params.benefitKind
     * @param {number|null}   [params.quantity]      - required for metered
     * @param {"plan"|"promo"|"voucher"|"trial"} params.sourceType
     * @param {string|null}   [params.sourceId]
     * @param {Date}          [params.grantedAt]     - defaults to now()
     * @param {Date|null}     [params.expiresAt]
     * @param {() => Date}    [params.now]           - injectable clock
     */
    grant: (params) => grantBenefit(store, params),

    /**
     * Resolve a subscriber's entitlements at a point in time.
     *
     * @param {Object} params
     * @param {string}     params.subscriberId
     * @param {() => Date} [params.now]  - injectable clock, defaults to () => new Date()
     */
    resolve: (params) => resolveEntitlements(store, params),

    /**
     * Consume a metered benefit. Async because it acquires a lock.
     * Rejects entirely if requested amount exceeds available balance.
     *
     * @param {Object} params
     * @param {string}     params.subscriberId
     * @param {string}     params.benefitType
     * @param {number}     params.amount         - positive integer
     * @param {() => Date} [params.now]          - injectable clock
     */
    consume: (params) => consumeBenefit(store, params),

    /** Exposed for tests that need direct store access. */
    store,
  };
}
