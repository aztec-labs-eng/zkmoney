---
title: Scorecards
---

# Scorecards

One `<component>-scorecard.md` per component group, built from
[`scorecard-template.md`](scorecard-template.md).

## Motivation

Maintain a comprehensive view of the state of the whole system, so we can see what the weakest link
is and what the different failure modes are.

This set is the zk.money half of the same exercise oxide runs in its own repo (`scorecards/` there).
The template and the five pillars are deliberately identical so the two sets are comparable and the
seam between them — who owns which key, which service, which contract — is visible from either side.
Where a component is oxide's, this set names it as a dependency and stops; it does not re-score it.

## Component groupings

- Domains ([scorecard](domains-scorecard.md)) — the `zk.money` zone, the WebAuthn RP origin, the
  universal-link hosts, the `.well-known` files
- Deployments ([scorecard](deployments-scorecard.md)) — GitHub Actions, Terraform, the release
  train, secrets, contract deploys
- Account service ([scorecard](account-service-scorecard.md)) — the L1 ERC-4337 onboarding operator
  and its three signer roles
- Web wallet ([scorecard](web-wallet-scorecard.md)) — the browser wallet (in-flight; unmerged)
- Mobile app ([scorecard](mobile-app-scorecard.md)) — the iOS app, on-device PXE, native proving,
  the App Store release path
- Wallet contracts ([scorecard](wallet-contracts-scorecard.md)) — zk.money's own L2 Noir set plus
  the L1 pieces we self-deploy
- Backend services ([scorecard](backend-services-scorecard.md)) — fees, email-registry,
  address-registry, the paylink store, config-service

Each card defines its own scope under **Component Description** and **Interfaces**.

Not yet carded: **Docs / Recovery Kit**. The recovery kit is the escape hatch behind several Tier-0
justifications on other cards, so it is the most load-bearing gap in this set.

## Filling out a card

- Five pillars: CI/CD, Security, Observability, Scalability, Resilience. No more than 3 checks per
  pillar.
- Every check gets a value, a status of GREEN, YELLOW or RED, and a one line justification.
- Unknown is RED, never blank.
- Group status is the worst check, not the average.
- Re-review on an agreed cadence and update **Last reviewed**.

## Reading the first pass (2026-07-27)

Owners on each card are **inferred** from git history plus the 2026-07-27 engineering calls and need
confirming by the named person. Every card is RED, which is what the "unknown = RED" rule produces
on a first pass — the value is in *which* checks are red, not in the aggregate.

Four themes cut across every card:

1. **There is no observability.** No CloudWatch alarms, no SNS topics, no dashboards, no tracing,
   and no crash/error reporting exist anywhere in `iac/` or in either client. The only
   alerting-shaped code in the repo is account-service's funding monitor, whose "alarm" is a
   `console.log` JSON line to a log group nobody watches, and the committed staging config leaves
   its per-op cost anchor at the inert `0` default. All but two Observability checks across the
   seven cards are red for the same reason, so this is one fix, not seven.

2. **Nothing has been drilled.** Rollback, restore, and failover are untested on every component.
   The mechanisms mostly exist — immutable ECR tags, ECS deployment circuit breakers, versioned
   tfstate, 7-day RDS backups, S3 object versioning — which makes this cheap to turn green and
   expensive to leave red.

3. **Prod does not exist yet.** `iac/envs/prod` is written but unapplied, and the initial mainnet
   launch is account-service only: `fees` and `email-registry` (with its JWK cron) are deferred and
   commented out of both the workflow and the prod root. Several cards therefore score CI/CD against
   a pipeline that has run zero times.

4. **The deferrals compound into user-visible gaps.** Deferring the JWK cron stops Apple/Google JWKS
   rotation, which is exactly what makes email paylinks unclaimable over time (DESIGN.md §2.6).
   Skipping `sponsorFPC` on mainnet disables `recoverSigningKey`, because its recovery tx pays
   through a contract that will not be deployed. Neither is a bug; both are decisions whose
   downstream cost is easier to see on a card than in a runbook.

Three claims from the calls did not survive contact with the code, and the cards record the code:

- The web wallet's PXE data store is opened **without** an encryption key —
  `AztecSQLiteOPFSStore.open` takes an optional 32-byte key for its ChaCha20 page cipher and
  `createPxeStore` omits it — so notes and viewing keys sit in plaintext in OPFS. The call's framing
  ("always encrypted at rest, weak key management") describes the `WebCryptoProvider` record store,
  which *is* AES-256-GCM under an MSK-derived key. Two stores, two different postures. See
  [web-wallet Security](web-wallet-scorecard.md#security).
- DNSSEC **is** enabled on the apex `zk.money` zone (KMS KSK + `aws_route53_hosted_zone_dnssec` in
  `iac/dns/main.tf`), not just on the staging subzone.
- The calls describe Sentry as "in place but extremely bare-bones"; no Sentry — or any other
  crash/error reporting — is wired anywhere in the repo or on the web-wallet branch stack, so the
  field is completely dark and the calls' claim needs a source.
