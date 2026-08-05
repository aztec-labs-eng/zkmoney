---
title: Domains scorecard
---

# Domains - Scorecard

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Domains
2. **Owner:** Randy
3. **Backup owner:** Michael
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-28

## Component Description

The `zk.money` Route 53 hosted zone, and everything served under its hostnames. The zone is in the
isolated prod AWS account, and `iac/envs/shared/dns` manages it.

In scope:

- **The delegated `dev` and `staging` subzones.**
- **`auth.zk.money`** — a Vercel static origin. It is the passkey Relying Party, the domain every
  passkey is bound to, and it serves the two `.well-known` files that Apple and browsers read.
- **`paylink.zk.money`** and **`paylink.test.zk.money`** — a second Vercel static origin. It serves
  the file that makes a paylink open the app instead of the browser, plus the fallback page for a
  browser with no app installed.
- **The [CloudFront](glossary.md#s3-and-cloudfront) service hostnames** — `account.zk.money`,
  `addresses.zk.money`, and `email-registry.zk.money` (not created yet; its service is in the
  launch).
- **The apex and `www` CloudFront aliases.**
- **The wildcard certificates** — one in us-east-1 for CloudFront, one in eu-west-2 for the load
  balancer.
- **The zone's TXT records** — [SPF](glossary.md#spf-and-dmarc), DMARC, and the `_ens` anchor.

**Out of scope:** the services behind those hostnames, which have their own cards, and the
[ENS](glossary.md#ens-ethereum-name-service) registry contract.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `auth.zk.money/.well-known/apple-app-site-association` (`webcredentials`) and
     `/.well-known/webauthn` (related origins: `auth.zk.money`, `recovery.zk.money`)
   - `paylink.zk.money/.well-known/apple-app-site-association` (`applinks` for `/claim*`,
     `/request*`) plus the `/claim` and `/request` HTML fallback
   - The Route 53 record set in `iac/envs/shared/dns/records.tf` — TXT, CNAME, A/AAAA aliases, NS delegations
   - The wildcard [ACM](glossary.md#acm) certificates and the per-service CloudFront distributions
     and their aliases

2. **Indirect:**
   - `rpId = auth.zk.money`, which is part of every issued passkey credential
   - iOS universal-link interception on the paylink hosts: the app opens instead of the browser
   - The `{name}.zk.money/connect` handshake link. This occupies the namespace but is **not a live
     hostname**: the zone has no wildcard record, and the app claims no `applinks:*.zk.money`, so
     the host does not resolve and iOS never intercepts it. It works today only as a QR payload the
     app parses locally. The name is carried for the registry cross-check, and for a web fallback
     that is deliberately deferred (DESIGN.md §2.7)
   - ENS ownership of `zk.money`, claimed by proving the `_ens` TXT record through
     [DNSSEC](glossary.md#dnssec-and-ksk-key-signing-key)
   - Email deliverability for the domain (the SPF and DMARC records)

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Onboard and claim a tag
- Create and share a paylink
- Claim an email paylink
- Request a payment
- Add a contact by QR / link
- Recover onto a new device

## Tier

1. **Tier:** 0
2. **Justification:** [Paylink](glossary.md#paylink) and request payloads travel in the URL
   fragment, the part after `#` that a browser never sends to a server. `paylink.zk.money` serves
   the browser fallback page. If that origin is compromised, injected JavaScript can read the
   fragment and claim the escrow. Also, the two `.well-known` files on `auth.zk.money` control which
   app IDs and origins can assert the passkeys that authorize spends.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to DNS: manual `terraform apply`, minutes; to static origins: Vercel auto-deploy on
      push, outside this repo's workflows
   2. **Status:** RED
   3. **Justification:** The DNS CI/CD workflow is drafted but not connected. Every record change is
      a manual apply by a prod-account admin, with no review gate.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** A record revert is one PR plus one apply. But Apple caches
      [AASA](glossary.md#aasa-apple-app-site-association) files for up to ~24h, so the AASA part of
      a rollback is slow. No rollback was ever done.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** occasional — 1 known defect live
   2. **Status:** YELLOW
   3. **Justification:** The `_dmarc` record contains a doubled `mailto:mailto:`, copied unchanged
      from the old zone, so DMARC reports on rejected mail do not deliver. Also, WebAuthn allows at
      most five related origins per [RP](glossary.md#rp-relying-party); Codex found that limit
      before merge, and no gate checks it.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** The zone holds no secrets, and the DNSSEC key-signing key — the top key
      that signs DNS answers — is in AWS [KMS](glossary.md#kms-key-management-service). But the two
      Vercel projects that serve the passkey and universal-link files are not in
      [Terraform](glossary.md#terraform-and-tfstate). Their deploy credentials are outside KMS and
      SSM.
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** any Obsidion prod-account admin (Michael, Porco, Théo, Randy) for the zone; Vercel
      and registrar access not inventoried
   2. **Status:** RED
   3. **Justification:** Registrar and Vercel access is unknown. These two paths do not go through
      AWS [IAM](glossary.md#iam-and-github-oidc-role), and each one can take control of every
      hostname.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No domain-scoped review has happened. That is not the same as clean: the
      AASA and related-origins files are an unaudited authorization surface.

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No check confirms that each AASA serves 200 with
      `Content-Type: application/json`, that the related-origins list is unchanged, or that the
      aliases resolve.
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** A broken AASA appears as "passkeys stopped working" or "links open the web
      page", and users report it. Apple's cache puts up to 24h between cause and symptom.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** does not apply
   2. **Status:** GREEN
   3. **Justification:** Route 53, CloudFront, and Vercel static hosting absorb any realistic load.
2. Presumed bottleneck is named and monitored
   1. **Value:** does not apply
   2. **Status:** GREEN
   3. **Justification:** No origin compute is behind the `.well-known` files.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** does not apply
   2. **Status:** GREEN
   3. **Justification:** The CDNs scale themselves.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** full outage (zone) / passkey ceremonies fail closed (AASA)
   2. **Status:** RED
   3. **Justification:** If the zone is lost, every service hostname, passkey ceremony, and
      universal link stops at the same time. If only the AASA is lost, links fall back to the web
      page and passkey ceremonies fail. Apple's cache makes both repairs slow.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** Records and `.well-known` files are in git, so a re-apply takes minutes.
      The real RTO is the AASA propagation window and the untested registrar-recovery path.
   4. **Objectives**
      - **Recovery time objective**: minutes for records, up to 24h for AASA propagation
      - **Recovery point objective**: all recoverable from git
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single hosted zone; the single Vercel project that serves the RP's
      `.well-known` files; and `rpId = auth.zk.money` itself, which is in every issued credential
      and cannot change without re-enrolling every user.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. AWS Route 53 + ACM + CloudFront + KMS (the DNSSEC key-signing key) - external - when it fails: no
   DNS resolution and no TLS certificates; every service hostname stops
2. Vercel - external - when it fails: the AASA and related-origins files stop serving; passkey
   ceremonies and universal links break while the app itself keeps running
3. Apple AASA CDN - external - when stale: an AASA fix takes up to ~24h to take effect
4. Domain registrar - external - when compromised: the attacker controls every hostname and can
   issue certificates
5. ENS + the `_ens` anchor - external - when wrong: ENS ownership of `zk.money` resolves to the
   wrong claimant. The anchor currently names the staging deployer on Sepolia; point it at the
   mainnet Safe before the mainnet claim
6. Deployments - internal - when it fails: no reviewed path to change a record; changes fall back to
   manual applies

[← All scorecards](README.md#component-groupings)
