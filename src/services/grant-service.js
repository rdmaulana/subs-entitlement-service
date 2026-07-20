/**
 * Grant service — issuing benefit grants.
 */

import { createGrant } from "../domain/grant.js";

/**
 * Grant a benefit to a subscriber.
 *
 * @param {import('../storage/memory-store.js').Store} store
 * @param {Object}   params
 * @param {string}   params.subscriberId
 * @param {string}   params.benefitType
 * @param {import('../domain/grant.js').BenefitKind} params.benefitKind
 * @param {number|null}  [params.quantity]
 * @param {import('../domain/grant.js').SourceType}  params.sourceType
 * @param {string|null}  [params.sourceId]
 * @param {Date}     [params.grantedAt]   - defaults to now()
 * @param {Date|null}[params.expiresAt]
 * @param {() => Date} [params.now]       - clock function, defaults to () => new Date()
 * @returns {import('../domain/grant.js').Grant}
 */
export function grantBenefit(store, {
  subscriberId,
  benefitType,
  benefitKind,
  quantity,
  sourceType,
  sourceId,
  grantedAt,
  expiresAt,
  now = () => new Date(),
}) {
  const grant = createGrant({
    subscriberId,
    benefitType,
    benefitKind,
    quantity,
    sourceType,
    sourceId,
    grantedAt: grantedAt ?? now(),
    expiresAt,
  });

  store.addGrant(grant);
  return grant;
}
