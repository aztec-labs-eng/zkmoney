---
title: Scorecards
---

# Scorecards

One `<component>-scorecard.md` per component group, built from
[`scorecard-template.md`](scorecard-template.md).

[`glossary.md`](glossary.md) defines every term the cards use that goes beyond basic Ethereum and
Aztec knowledge. A card that uses an unexplained term is defective; add the term to the glossary.

[`launch-gate.md`](launch-gate.md) defines what must hold before the web launch: three outcomes —
no lost funds, survives 1k users/day, quick detection and smooth recovery — plus the ability to
ship fixes fast. The gate, not green cards, is the readiness bar.

## Motivation

Maintain a complete view of the state of the whole system. Use it to see the weakest link and the
possible failure modes.

This set is the zk.money half of the same exercise oxide runs in its own repo (`scorecards/`). The
template and the five pillars are intentionally identical. This makes the two sets comparable and
shows the ownership boundary — which team owns which key, service, and contract — from both sides.
When a component belongs to oxide, this set names it as a dependency only. It does not score it
again.

## Component groupings

- Domains ([scorecard](domains-scorecard.md)) — the `zk.money` zone, the WebAuthn
  [RP](glossary.md#rp-relying-party) origin, the universal-link hosts, the `.well-known` files
- Deployments ([scorecard](deployments-scorecard.md)) — GitHub Actions,
  [Terraform](glossary.md#terraform-and-tfstate), the release train, secrets, contract deploys
- Account service ([scorecard](account-service-scorecard.md)) — the L1
  [ERC-4337](glossary.md#erc-4337-account-abstraction) onboarding operator and its three signer
  roles
- Web wallet ([scorecard](web-wallet-scorecard.md)) — the browser wallet (in development; not
  merged)
- Mobile app ([scorecard](mobile-app-scorecard.md)) — the iOS app, on-device PXE, native proving,
  the App Store release path
- Wallet contracts ([scorecard](wallet-contracts-scorecard.md)) — zk.money's own L2 Noir set plus
  the L1 contracts we deploy ourselves
- Backend services ([scorecard](backend-services-scorecard.md)) — config-service (the profile
  documents every wallet and service boots from), the [JWK](glossary.md#jwk-and-jwks) cron, and
  account-service

Each card defines its own scope under **Component Description** and **Interfaces**.

The shared TS packages have no card of their own. `@obsidion/sdk` (with the `core` and `contracts`
layers under it) is scored on the wallet-contracts card, as the contracts' client-side calling
surface. `@obsidion/front-core` is scored on each client card, as part of that client's shipped
bundle.

**Docs / Recovery Kit** has no card yet. Several Tier-0 justifications on other cards depend on the
recovery kit as the last recovery path. This makes it the most important gap in this set.

## Filling out a card

- Five pillars: CI/CD, Security, Observability, Scalability, Resilience. Up to 3 checks per pillar.
- A check that genuinely does not apply to a component gets `N/A — <one clause why>` as its value
  and counts GREEN. Do not force three checks per pillar. N/A is a judgment with a reason; an
  unknown is not N/A.
- Every check gets a value, a status of GREEN, YELLOW or RED, and a one-line justification.
- Unknown is RED, never blank.
- Group status is the worst check, not the average.
- Green is not the goal; [the launch gate](launch-gate.md) is. A red check outside the gate is
  worked at Medium/Low priority or consciously accepted with a named owner — never silently
  dropped.
- When a red check has work in flight, end the justification with a link to the tracking issue
  (`tracked: ULT-123`). When the work lands, replace the link with the new value and status. The
  card records status; the issue records the work. Never both.
- Re-review a card when its facts change, and update **Last reviewed**. Cards on the launch path
  get attention; parked cards (mobile) are not re-reviewed until they un-park.
  `ci-scorecards-freshness.yml` checks daily that no card links a closed Linear issue.

## Reading the first pass (2026-07-27)

The owners on each card are **inferred** from git history and the 2026-07-27 engineering calls. Each
named person must confirm their entry. Every card is RED. The "unknown = RED" rule makes this the
expected result of a first pass. The value is in *which* checks are red, not in the total.

Four themes cut across every card:

1. **There is no observability.** `iac/` and the two clients contain no
   [CloudWatch](glossary.md#cloudwatch) alarms, no [SNS](glossary.md#sns) topics, no dashboards, no
   tracing, and no crash or error reporting. The only alert-like code is the account-service funding
   monitor. Its "alarm" is a `console.log` JSON line to a log group that nobody watches, and the
   committed staging config keeps its per-op cost anchor at the inert `0` default. All but two
   Observability checks across the seven cards are red for this one reason. One fix covers all seven
   cards.

2. **Nothing has been drilled.** No component has a tested rollback, restore, or failover. Most of
   the mechanisms exist: immutable container image tags, automatic revert of a failed deploy,
   versioned Terraform state, 7-day database backups, and [S3](glossary.md#s3-and-cloudfront) object
   versioning. Because the mechanisms exist, these checks are cheap to turn green and expensive to
   leave red.

3. **Prod does not exist yet.** `iac/envs/prod/app` is written but not applied. The launch (decision
   2026-07-28) contains account-service and `email-registry` with its
   [JWK](glossary.md#jwk-and-jwks) cron; the `fees` service and the paylink store are removed from
   the product entirely. The `email-registry` prod path is still
   commented out of the workflow and the prod root, so the decided topology has no pipeline yet.
   Several cards therefore score CI/CD against a pipeline that has run zero times.

4. **The launch decisions have user-visible consequences.** Email paylinks are in the launch, so
   the key-publishing cron must run from day one: without it, nothing republishes Apple's and
   Google's login-token signing keys on-chain, the stored set goes stale, and email paylinks stop
   being claimable (DESIGN.md §2.6). Its transactions pay through `PasswordFPC`, deployed and
   funded with bridged [fee juice](glossary.md#fee-juice) at launch. `sponsorFPC` stays off mainnet
   — its unconditional sponsorship makes it drainable, and its reserve would be real money — so
   `recoverSigningKey` is disabled, because its recovery transaction pays its fee through that
   contract. Neither is a bug. Both are decisions whose downstream cost is easier to see on a card
   than in a runbook.

Three claims from the calls do not match the code. The cards record the code:

- The web wallet opens its PXE data store **without** an encryption key. `AztecSQLiteOPFSStore.open`
  accepts an optional 32-byte key for its page cipher, and `createPxeStore` omits it. Notes and
  viewing keys are therefore plaintext in the browser's private file area. The calls' description
  ("always encrypted at rest, weak key management") applies to the `WebCryptoProvider` record store,
  which *is* encrypted under a key derived from the wallet's master secret key. The two stores have
  two different protections. See [web-wallet Security](web-wallet-scorecard.md#security).
- [DNSSEC](glossary.md#dnssec-and-ksk-key-signing-key) **is** enabled on the apex `zk.money` zone (a
  key-signing key in AWS [KMS](glossary.md#kms-key-management-service) plus
  `aws_route53_hosted_zone_dnssec` in `iac/accounts/prod/dns.tf`), not only on the staging subzone.
- The calls describe Sentry as "in place but extremely bare-bones". No Sentry, and no other crash or
  error reporting, exists anywhere in the repo or on the web-wallet branch stack. We receive no
  failure data from users, and the calls' claim needs a source.
