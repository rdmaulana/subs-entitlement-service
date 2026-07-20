# Summary of Interaction

This document records how the subscription entitlement system codebase was built,
distinguishing which decisions were yours (the candidate) and which work was mine
(the agent). Written as an evidence trail for the pair-programming interview.

---

# Session 1 - Design, Implementation, and Test Suite

## Context

You had a take-home test to model a subscription entitlement system. You came in
with a fully formed architecture in your head, laid out the constraints and design
philosophy before any code was written, and directed me to implement within those
contracts. The session covered: initial architecture discussion, domain model, store,
services layer, error handling improvements, full test suite, and README.

## How you framed the engagement

Your opening message set the architecture as non-negotiable and drew a clear line
between asking for my read versus asking me to implement:

> Here's how i want to architect it, this isn't up for debate but tell me if you
> spot a real problem or feel like greedy with it

> Benefit grants are append only records. no mutable "active" flag on a grant, i
> don't want a background job flipping status when something expires. instead,
> whether a grant is active is just a function of (granted_at, expires_at) compared
> against whatever timestamp we're resolving for.

> Entitlement resolution is a pure read, given a subscriber and a point in time,
> look at all their grants, filter to the ones active at that time, and derive what
> they're entitled to. no caching the "current state" anywhere, always resolve fresh.

> metered consumption needs to be atomic. i'm gonna hit this from concurrent calls
> eventually so whatever mechanism we use has to guarantee we never overdraw, even if
> two consume calls for the same benefit come in at the same time.

> don't write code yet. give me your read on this, architecture/file layout, how
> you'd model the grant and the consumption record, and what you think the trickiest
> part is gonna be. I'll tell you what i think after.

You also set the stack constraints:

> Stack: plain javascript (bun), no typescript for this one. storage in-memory is
> fine per the test notes, i don't want to bring in a db unless there's a real
> reason to, keep it swappable so sqlite could slot in later without a rewrite.

## Decisions you drove

### 1. Append-only consumption records (Option B)

I presented two options for tracking metered consumption: a mutable `consumed`
counter on each grant (Option A), or consumption records as their own append-only
log (Option B). I recommended Option B. You confirmed:

> agree with option B on consumption records, thats basically the same ledger
> pattern I figure in my mind.

This shaped the entire data model: the `Consumption` record references a specific
`grantId`, and remaining balance is always derived as `quantity - sum(consumptions)`.

### 2. Reject-entirely for partial consumption

I asked whether consume should reject entirely or return a partial-success result.
You chose reject:

> Going with reject entirely for partial consume too, keep the caller side simple,
> don't want every consumer of this having to handle a partial-success shape.

This meant the consumption service throws `InsufficientBalanceError` and writes zero
records if the requested amount exceeds the available balance.

### 3. Lock granularity: per (subscriberId, benefitType)

I had initially proposed per-subscriber locking. You narrowed it:

> the lock granularity. i want it per (subscriberId, benefitType), not just
> subscriberId. if it's just subscriberId, consuming download_credits and some other
> metered benefit for the same subscriber would block each other for no reason,
> they're independent resources.

This changed the `withLock` key from `subscriberId` to
`${subscriberId}::${benefitType}` and directly influenced the concurrency
independence tests written later.

### 4. expiresAt is an exclusive upper bound

You pinned down the boundary semantics before any code was written:

> grant should be considered NOT active anymore exactly at expiresAt (so it's an
> exclusive upper bound, active when grantedAt <= t < expiresAt). want a test for
> exactly that boundary later.

This defined `isGrantActive()` and the boundary tests that exercise exact-grantedAt
(inclusive) and exact-expiresAt (exclusive).

### 5. Module, not a service

You explicitly scoped out HTTP:

> to be clear, this is a module not a service with HTTP endpoints. no
> express/fastify, no routes, no server. index.js should just export functions that
> i (or a test file) can call directly in-process. the test notes literally say "no
> endpoints needed".

### 6. Build order: domain and store first, services later

You controlled the implementation order:

> go ahead and start with the domain model + store first (grant.js, consumption.js,
> memory-store.js), skip the services layer for now, i want to review the data
> shapes before we wire up the actual grant/consume/resolve logic.

You reviewed and approved the data shapes before I built the services layer.

### 7. Injectable `now` for deterministic tests

Before the services layer was built, you specified the clock contract:

> The service functions (grant/consume/resolve) need to accept an injectable now
> param, defaulting to () => new Date(). don't hardcode new Date() inside them, i
> need the concurrent consumption test to be deterministic.

### 8. null expiresAt sorts LAST in consumption draw order

You specified that never-expiring grants should be the last resort:

> When you implement soonest-expiring-first ordering for consume, expiresAt: null
> needs to sort LAST (treat as infinity), not first or arbitrary. never-expiring
> grants should be the last resort, not the first drawn.

### 9. Entire consume flow in one lock acquisition

You set the atomicity boundary explicitly:

> The atomicity guarantee only holds if the entire consume flow, read remaining
> across active grants, decide allocation, write consumption records, happens inside
> ONE withLock call. don't split it across multiple lock acquisitions.

### 10. benefitType-to-benefitKind registry (you caught the gap)

After reviewing the services layer, you identified a data integrity hole I had
missed:

> there's nothing enforcing that a benefitType always maps to the same benefitKind.
> right now entitlement-service just reads activeGrants[0].benefitKind and assumes
> the rest match. if someone grants "download_credits" as metered in one call and
> boolean in another (bug or typo), the resolver silently picks whichever grant
> happened to be first and misreads everything else. I want a registry, or at
> minimum a check in createGrant, that locks a benefitType to one kind once it's
> been used.

This led to the `benefitKindRegistry` in `memory-store.js` and the
`BenefitKindConflictError` class.

### 11. Split consume error messages (you caught the ambiguity)

You identified that a single error message was hiding two distinct failure modes:

> the error when consume() finds zero active metered grants is the same whether the
> subscriber has literally nothing, or has an active boolean grant for that type.
> those are different problems, split the error message/type so it's obvious which
> one happened.

This produced three distinct error types: `NoGrantsFoundError`,
`BenefitNotMeteredError`, and `NoActiveGrantsError`.

### 12. Test plan additions

I proposed a test plan. You accepted the structure but added four specific gaps:

> Add a test for consuming EXACTLY the total remaining balance, should succeed and
> leave balance at 0. that's different from the overconsume rejection case, want to
> make sure it's not an off by one on the comparison.

> Add a test for resolve() on a subscriber with zero grants ever, should return
> empty entitlements, not throw.

> Also I want one full integration test through the public API only
> (createEntitlementSystem, not internal services), stacking benefits from all four
> source types, plan, promo, voucher, trial, onto one subscriber for the same
> benefitType, since that's literally the example in the problem statement.

> Add a check that consume() returned remainingBalance matches what resolve()
> reports immediately after, want those two entry points provably consistent.

All four became tests.

### 13. Deterministic concurrency test approach (you set the constraint)

You approved my proposed approach but set the constraint that eliminated an
entire class of flaky tests:

> Before you write the lock serialization / concurrency independence tests, tell me
> how you're planning to assert ordering. if it's timing-based (setTimeout, sleep) i
> don't want that, needs to be deterministic, e.g. push to a shared array inside
> each fn() and assert push order.

The resulting tests use shared arrays and deferred promises for ordering assertions,
with zero timing dependencies.

### 14. Monotonic clock: document, don't enforce

You identified a subtle edge case and made a deliberate scope decision:

> one gap I want documented, not necessarily fixed: nothing stops consume() from
> being called with a now earlier than a previously recorded consumedAt for the same
> (subscriber, benefitType). the balance calc would undercount future consumptions in
> that case since it filters consumedAt <= timestamp. add a note in the README about
> this assumption, monotonically non decreasing now per (subscriber, benefitType),
> not enforced. don't build validation for it, just document it as a known scope
> boundary.

### 15. Metered disappearance test (you caught the asymmetry)

After reviewing the full test suite:

> theres no test proving a metered benefitType fully disappears from entitlements
> once ALL its grants expire, only the boolean case tests full disappearance. add
> the metered equivalent, mirror the boolean test structure.

### 16. consumeBenefit input validation coverage (you caught untested code)

> consumeBenefit has its own input validation block (subscriberId/benefitType/amount
> checks before the lock) that no test actually exercises. add tests that call
> consumeBenefit with invalid amount (negative, zero, non-integer), empty
> subscriberId, and empty benefitType, assert they throw before ever touching the
> store.

### 17. README authorship

You wrote the entire architecture and design section of the README yourself:

> i've got the README content finalized, my own words for the summary. complete
> other details like how to run, summary test and file structure too into the file

I appended usage examples, run instructions, and file structure.

### 18. Usage example bug (you caught it)

After I wrote the usage section, you caught a reproducibility bug:

> the usage example has a bug, resolve() is called without an explicit now, so it
> uses the real current date, but the grant's expiresAt is hardcoded to 2025-07-01.
> if someone copy this example today, the grant would already be expired and the
> comment showing balance: 10 would be wrong.

I fixed it by adding explicit `now` parameters matching the grant window.

## What got built (per your spec)

### File layout

```
src/
  domain/grant.js, consumption.js, errors.js
  services/grant-service.js, entitlement-service.js, consumption-service.js
  storage/memory-store.js
  index.js

tests/
  domain/grant.test.js, consumption.test.js
  services/grant-service.test.js, entitlement-service.test.js, consumption-service.test.js
  storage/memory-store.test.js
  integration.test.js
```

### Verification status

- **87 tests passing**, 0 failures, 171 expect() calls across 7 test files
- All tests are deterministic (injectable clocks, no timing-based assertions)
- Concurrency safety verified: 5 parallel consume(3) calls against 10 credits
  yields exactly 3 successes, 2 rejections, final balance 1
- Lock independence verified: operations on different `(subscriberId, benefitType)`
  keys provably run concurrently via deferred promise coordination
- Usage example in README is reproducible regardless of current date

## Talking points you can own in the interview

- **Why append-only over mutable status:** You chose this to eliminate background
  jobs and stale cached state. Resolution is always fresh. You can point to the
  `isGrantActive()` function as the single source of truth for activity.

- **Why a separate consumption ledger instead of a counter on the grant:** You
  recognized this as the ledger pattern. It keeps the system fully append-only,
  gives an audit trail, and enables consistent historical queries (filtering
  `consumedAt <= t`).

- **Lock granularity as a design decision, not an implementation detail:** You
  narrowed the lock from per-subscriber to per-(subscriber, benefitType) because
  independent resources shouldn't block each other. You can point to the
  concurrency independence test that proves this with a deferred promise, not
  timing.

- **Reject-entirely for partial consumption:** You chose simplicity for callers
  over flexibility. A consume either fully succeeds or fully fails. You can
  articulate why this is better for a module API vs. an HTTP endpoint where you
  might want partial results.

- **benefitType-to-benefitKind registry:** You caught a data integrity hole in
  review that the agent missed. The resolver was silently assuming all grants for
  a type shared the same kind. You required enforcement at the store level.

- **Split error types for consume failures:** You identified that a generic error
  was hiding three distinct failure modes (no grants, boolean benefit, expired
  grants) and required distinct error types with structured context.

- **Monotonic clock as a documented scope boundary:** You identified the edge case,
  evaluated the cost of enforcement vs. documentation, and chose documentation.
  This is a mature scope decision you can defend.

- **Deterministic concurrency tests:** You rejected timing-based approaches and
  required pure promise coordination. The tests assert ordering via shared arrays
  and deferred promises, with zero flakiness risk.

- **The expiresAt boundary:** You specified exclusive upper bound before code was
  written. The 1ms-before-expiry and exact-expiry tests prove the boundary.

## Natural extension hooks left for the pair-programming session

- **SQLite store implementation.** The store contract is documented and every
  method signature is defined. `withLock` becomes a transaction. This was
  deliberately deferred because the test notes say in-memory is fine, and
  implementing it now would add complexity without demonstrating anything the
  in-memory version doesn't already prove.

- **Revoking a grant.** The current system has no revocation mechanism. Because
  grants are append-only, revocation would be a new record type (a
  `GrantRevocation` referencing a `grantId` with a `revokedAt` timestamp), not a
  mutation. This extends naturally from the existing append-only philosophy.

- **Metered benefit with zero balance vs. absent from entitlements.** Currently a
  metered benefit with all credits consumed still shows as `entitled: true` with
  `balance: 0`. Whether this should be distinguished from "has no active grants"
  is a product decision that was not specified in the problem statement.

- **Multiple benefit kinds beyond boolean/metered.** The registry pattern already
  locks a type to a kind. Adding a new kind (e.g., rate-limited) would mean
  extending the resolver and adding a new consumption strategy.

- **Enforcing the monotonic clock.** Currently documented as an assumption. If
  the interviewer asks, you can discuss the tradeoff: enforcement adds a
  `lastConsumedAt` lookup per `(subscriberId, benefitType)` on every consume,
  which has a cost in both the in-memory and SQLite implementations.

## Your role in the loop

You set the architecture before any code was written. You controlled build order
(domain first, then store, then services). You reviewed data shapes before services
were built. You caught two gaps I missed in the implementation (benefitKind registry,
ambiguous error messages). You caught two gaps I missed in the test suite (metered
disappearance, input validation coverage). You caught a reproducibility bug in the
README usage example. You wrote the README's architecture and design sections
yourself. You set constraints on test methodology (deterministic, no timing) and
scoping (document the clock assumption, don't enforce it). Every service contract
and data shape was approved by you before downstream code was written against it.

---

*Verification marker: Sprozzleragalistic*
