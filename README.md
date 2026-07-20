# Subscription Entitlement System

An in process module (no HTTP endpoints — per the test's constraints) that models a
subscriber's access as the sum of benefits they currently hold, rather than a single
plan flag. Benefits can come from a plan, a promo, a voucher, or a free trial. Some
are simple on/off switches (`ad_free`), others are metered and get consumed
(`download_credits`).

## Architecture decisions

**Grants are append-only, activity is derived, not stored.** A `Grant` record is
never mutated after creation. There's no `active` flag that gets flipped by a
background job when something expires. Whether a grant is active is just a function
of `(grantedAt, expiresAt)` compared against whatever timestamp you're resolving for
(`grantedAt <= t < expiresAt`, exclusive upper bound). This means resolution is
always a fresh read, there's no cached "current state" to go stale.

**Consumption is its own append-only ledger, not a counter on the grant.** Rather
than mutating a `consumed` field on each grant, every consumption is a separate
record referencing a specific grant. Remaining balance is derived as
`quantity - sum(consumptions)`. This keeps the whole system append-only, gives a
full audit trail for free, and plays well with point-in-time resolution — a
historical query at time `t` only counts consumptions where `consumedAt <= t`, so
past resolutions stay consistent even as new consumptions are recorded later.

**Consumption is atomic per `(subscriberId, benefitType)`.** The full flow — check
remaining balance across active grants, decide allocation, write consumption
records — runs inside a single lock acquisition keyed on `(subscriberId,
benefitType)`, not just `subscriberId`. This means consuming two different metered
benefits for the same subscriber never blocks each other. Verified under
concurrency: N parallel `consume()` calls against a shared balance never overdraw,
and operations on independent keys run truly concurrently (not just interleaved).

**Draw order is soonest-expiring-first.** When a consume spans multiple active
grants, it draws from the one expiring soonest before touching grants that expire
later or never expire. This minimizes wasted balance from credits that would
otherwise expire unused.

**Partial consumption is rejected, not partially fulfilled.** If a requested amount
exceeds the total available balance, the whole operation throws and no consumption
records are written. This keeps the contract simple for callers — a consume either
fully succeeds or fully fails, never a partial/ambiguous result.

## Known scope boundaries

**Monotonic clock assumption.** `consume()` and `resolve()` take an injectable `now`.
The system assumes `now()` is non-decreasing per `(subscriberId, benefitType)` — this
isn't enforced. Calling `consume()` with a timestamp earlier than a previously
recorded `consumedAt` for the same pair would cause the balance calculation to
undercount that later consumption (since it filters `consumedAt <= timestamp`). This
holds in practice for a real wall clock or a forward-only test clock; it's a
documented assumption rather than a validated one, since the exercise doesn't call
for backdating support.

**`benefitType` → `benefitKind` is enforced globally, once set.** The first grant
for a given `benefitType` locks it to a `benefitKind` (`boolean` or `metered`) for
every subscriber. This is deliberate — `download_credits` should mean the same thing
system-wide, not vary by whoever happens to grant it first per subscriber.

**Storage is in-memory, but swappable by design.** The store contract
(`addGrant`, `getGrantsBySubscriber`, `withLock`, etc.) is documented in
`memory-store.js`. A SQLite-backed store implementing the same contract could be
substituted without touching the domain or service layers — `withLock` would become
a transaction.

## Usage

Requires [Bun](https://bun.sh).

```js
import { createEntitlementSystem } from './src/index.js';

const sys = createEntitlementSystem();

// Grant a metered benefit from a plan
sys.grant({
  subscriberId: 'sub_1',
  benefitType: 'download_credits',
  benefitKind: 'metered',
  quantity: 10,
  sourceType: 'plan',
  sourceId: 'plan_pro',
  grantedAt: new Date('2025-06-01'),
  expiresAt: new Date('2025-07-01'),
});

// Grant a boolean benefit from a trial
sys.grant({
  subscriberId: 'sub_1',
  benefitType: 'ad_free',
  benefitKind: 'boolean',
  sourceType: 'trial',
  grantedAt: new Date('2025-06-01'),
  expiresAt: new Date('2025-06-15'),
});

// Resolve entitlements at a point in time
const { entitlements } = sys.resolve({
  subscriberId: 'sub_1',
  now: () => new Date('2025-06-10'),
});
// entitlements.download_credits => { kind: 'metered', entitled: true, balance: 10, ... }
// entitlements.ad_free           => { kind: 'boolean', entitled: true }

// Consume a metered benefit (async — acquires a lock)
const result = await sys.consume({
  subscriberId: 'sub_1',
  benefitType: 'download_credits',
  amount: 3,
  now: () => new Date('2025-06-10'),
});
// result => { consumed: 3, remainingBalance: 7, consumptions: [...] }
```

All three methods accept an optional `now` parameter (`() => Date`) for
deterministic testing. Defaults to `() => new Date()`.

## Running tests

```bash
bun install
bun test
```

87 tests across 7 files, covering domain validation, store indexing and locking,
service logic, and full integration through the public API.

## Project structure

```
src/
  domain/
    grant.js              Grant record — factory, validation, isGrantActive()
    consumption.js        Consumption ledger entry — factory, validation
    errors.js             Typed error classes (BenefitKindConflictError, etc.)
  services/
    grant-service.js      Issuing grants (thin orchestration over domain + store)
    entitlement-service.js  Resolving entitlements — pure read, no side effects
    consumption-service.js  Atomic metered consumption with locking
  storage/
    memory-store.js       In-memory store — implements the storage contract
  index.js                Public API — createEntitlementSystem()

tests/
  domain/
    grant.test.js         Grant validation, isGrantActive boundary, immutability
    consumption.test.js   Consumption validation, immutability
  services/
    grant-service.test.js       grantedAt defaults, store writes
    entitlement-service.test.js Boolean OR, metered stacking, point-in-time, disappearance
    consumption-service.test.js Input validation, draw order, exact balance, error types, concurrency
  storage/
    memory-store.test.js  Registry enforcement, index correctness, lock serialization + independence
  integration.test.js     Full lifecycle through public API — all 4 source types stacking
```
