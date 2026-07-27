---
title: Scorecards
---

# Scorecards

One `<component>-scorecard.md` per component group, built from
[`scorecard-template.md`](scorecard-template.md).

## Motivation

Maintain a complete view of the state of the whole system. Use it to see the weakest link and the
possible failure modes.

This set is the zk.money half of the same exercise oxide runs in its own repo (`scorecards/`). The
template and the five pillars are intentionally identical. This makes the two sets comparable and
shows the ownership boundary — which team owns which key, service, and contract — from both sides.
When a component belongs to oxide, this set names it as a dependency only. It does not score it
again.

## Component groupings

- Domains ([scorecard](domains-scorecard.md)) — the `zk.money` zone, the WebAuthn RP origin, the
  universal-link hosts, the `.well-known` files
- Deployments ([scorecard](deployments-scorecard.md)) — GitHub Actions, Terraform, the release
  train, secrets, contract deploys
- Account service ([scorecard](account-service-scorecard.md)) — the L1 ERC-4337 onboarding operator
  and its three signer roles
- Web wallet ([scorecard](web-wallet-scorecard.md)) — the browser wallet (in development; not
  merged)
- Mobile app ([scorecard](mobile-app-scorecard.md)) — the iOS app, on-device PXE, native proving,
  the App Store release path
- Wallet contracts ([scorecard](wallet-contracts-scorecard.md)) — zk.money's own L2 Noir set plus
  the L1 contracts we deploy ourselves
- Backend services ([scorecard](backend-services-scorecard.md)) — fees, email-registry,
  address-registry, the paylink store, config-service

Each card defines its own scope under **Component Description** and **Interfaces**.

**Docs / Recovery Kit** has no card yet. Several Tier-0 justifications on other cards depend on the
recovery kit as the last recovery path. This makes it the most important gap in this set.

## Filling out a card

- Five pillars: CI/CD, Security, Observability, Scalability, Resilience. No more than 3 checks per
  pillar.
- Every check gets a value, a status of GREEN, YELLOW or RED, and a one-line justification.
- Unknown is RED, never blank.
- Group status is the worst check, not the average.
- Review again on an agreed schedule and update **Last reviewed**.

## Reading the first pass (2026-07-27)

The owners on each card are **inferred** from git history and the 2026-07-27 engineering calls. Each
named person must confirm their entry. Every card is RED. The "unknown = RED" rule makes this the
expected result of a first pass. The value is in *which* checks are red, not in the total.

Four themes cut across every card:

1. **There is no observability.** `iac/` and the two clients contain no CloudWatch alarms, no SNS
   topics, no dashboards, no tracing, and no crash or error reporting. The only alert-like code is
   the account-service funding monitor. Its "alarm" is a `console.log` JSON line to a log group that
   nobody watches, and the committed staging config keeps its per-op cost anchor at the inert `0`
   default. All but two Observability checks across the seven cards are red for this one reason. One
   fix covers all seven cards.

2. **Nothing has been drilled.** No component has a tested rollback, restore, or failover. Most of
   the mechanisms exist: immutable ECR tags, ECS deployment circuit breakers, versioned tfstate,
   7-day RDS backups, and S3 object versioning. Because the mechanisms exist, these checks are cheap
   to turn green and expensive to leave red.

3. **Prod does not exist yet.** `iac/envs/prod` is written but not applied. The initial mainnet
   launch contains account-service only: `fees` and `email-registry` (with its JWK cron) are
   deferred and commented out of the workflow and the prod root. Several cards therefore score CI/CD
   against a pipeline that has run zero times.

4. **The deferrals cause user-visible gaps.** Without the JWK cron there is no Apple/Google JWKS
   rotation, and stale keys make email paylinks unclaimable over time (DESIGN.md §2.6). Without
   `sponsorFPC` on mainnet, `recoverSigningKey` is disabled, because its recovery transaction pays
   through that contract. Neither is a bug. Both are decisions whose downstream cost is easier to
   see on a card than in a runbook.

Three claims from the calls do not match the code. The cards record the code:

- The web wallet opens its PXE data store **without** an encryption key. `AztecSQLiteOPFSStore.open`
  accepts an optional 32-byte key for its ChaCha20 page cipher, and `createPxeStore` omits it. Notes
  and viewing keys are therefore plaintext in OPFS. The calls' description ("always encrypted at
  rest, weak key management") applies to the `WebCryptoProvider` record store, which *is*
  AES-256-GCM under an MSK-derived key. The two stores have two different protections. See
  [web-wallet Security](web-wallet-scorecard.md#security).
- DNSSEC **is** enabled on the apex `zk.money` zone (KMS KSK + `aws_route53_hosted_zone_dnssec` in
  `iac/dns/main.tf`), not only on the staging subzone.
- The calls describe Sentry as "in place but extremely bare-bones". No Sentry, and no other crash or
  error reporting, exists anywhere in the repo or on the web-wallet branch stack. We receive no
  failure data from users, and the calls' claim needs a source.
