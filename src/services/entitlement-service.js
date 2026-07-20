/**
 * Entitlement resolution — pure read, no side effects.
 *
 * Given a subscriber and a point in time, examines all grants and
 * consumption records to derive what the subscriber is entitled to.
 *
 * Return shape:
 * {
 *   subscriberId,
 *   asOf: Date,
 *   entitlements: {
 *     [benefitType]: {
 *       kind: "boolean",
 *       entitled: true,
 *     }
 *     // or
 *     [benefitType]: {
 *       kind: "metered",
 *       entitled: true,          // has at least one active grant
 *       balance: number,         // remaining usable quantity
 *       totalGranted: number,    // sum of all active grant quantities
 *       totalConsumed: number,   // sum of consumptions against active grants
 *     }
 *   }
 * }
 *
 * A benefit type only appears in entitlements if at least one grant for it
 * is active at asOf. Absence means "not entitled".
 */

import { isGrantActive } from "../domain/grant.js";

/**
 * Resolve a subscriber's entitlements at a point in time.
 *
 * @param {import('../storage/memory-store.js').Store} store
 * @param {Object}     params
 * @param {string}     params.subscriberId
 * @param {() => Date} [params.now]  - clock function, defaults to () => new Date()
 * @returns {{ subscriberId: string, asOf: Date, entitlements: Object }}
 */
export function resolveEntitlements(store, {
  subscriberId,
  now = () => new Date(),
}) {
  const asOf = now();
  const allGrants = store.getGrantsBySubscriber(subscriberId);

  // Group active grants by benefit type
  /** @type {Map<string, import('../domain/grant.js').Grant[]>} */
  const activeByType = new Map();

  for (const grant of allGrants) {
    if (!isGrantActive(grant, asOf)) continue;

    if (!activeByType.has(grant.benefitType)) {
      activeByType.set(grant.benefitType, []);
    }
    activeByType.get(grant.benefitType).push(grant);
  }

  // Derive entitlements per benefit type
  const entitlements = {};

  for (const [benefitType, activeGrants] of activeByType) {
    const kind = activeGrants[0].benefitKind;

    if (kind === "boolean") {
      // OR semantics: any active grant means entitled
      entitlements[benefitType] = {
        kind: "boolean",
        entitled: true,
      };
    } else {
      // metered: sum quantities, subtract consumptions
      let totalGranted = 0;
      let totalConsumed = 0;

      for (const grant of activeGrants) {
        totalGranted += grant.quantity;

        const consumptions = store.getConsumptionsByGrant(grant.id);
        // Only count consumptions that happened at or before the resolve time,
        // so historical point-in-time queries stay consistent.
        for (const c of consumptions) {
          if (c.consumedAt <= asOf) {
            totalConsumed += c.amount;
          }
        }
      }

      entitlements[benefitType] = {
        kind: "metered",
        entitled: true,
        balance: totalGranted - totalConsumed,
        totalGranted,
        totalConsumed,
      };
    }
  }

  return { subscriberId, asOf, entitlements };
}
