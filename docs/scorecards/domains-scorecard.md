---
title: Domains scorecard
---

# Domains - Scorecard

[← All scorecards](README.md#component-groupings)

## Overview

1. **Component group:** Domains
2. **Owner:** Randy
3. **Backup owner:** Michael
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-27

## Component Description

The `zk.money` Route 53 hosted zone (in the isolated prod AWS account, managed by `iac/dns`) and
everything that hangs off a hostname: the delegated `dev` / `staging` subzones, the two Vercel
static origins that serve Apple's and WebAuthn's discovery files (`auth.zk.money` — the passkey
Relying Party; `paylink.zk.money` + `paylink.test.zk.money` — the universal-link landing), the
CloudFront-fronted service hostnames (`account.zk.money`, `addresses.zk.money`, and the deferred
`fees.zk.money` / `email-registry.zk.money`), the apex and `www` CloudFront aliases, the wildcard
ACM certs (us-east-1 for CloudFront, eu-west-2 for the ALB), and the zone's SPF / DMARC / `_ens` TXT
records. Excludes the services behind those hostnames — they have their own cards — and the ENS
registry contract itself.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `auth.zk.money/.well-known/apple-app-site-association` (`webcredentials`) and
     `/.well-known/webauthn` (related origins: `auth.zk.money`, `recovery.zk.money`)
   - `paylink.zk.money/.well-known/apple-app-site-association` (`applinks` for `/claim*`,
     `/request*`) plus the `/claim` and `/request` HTML fallback
   - The Route 53 record set in `iac/dns/records.tf` — TXT, CNAME, A/AAAA aliases, NS delegations
   - The wildcard ACM certs and the per-service CloudFront distributions and their aliases

2. **Indirect:**
   - `rpId = auth.zk.money`, baked into every issued passkey credential
   - iOS universal-link interception (the app opens instead of the browser) and the
     `{name}.zk.money/connect` contact handshake link
   - ENS ownership of `zk.money`, asserted through the `_ens` DNSSEC import anchor
   - Email deliverability for the domain (SPF, DMARC)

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
2. **Justification:** Paylink and request payloads ride in the URL fragment and the browser fallback
   is served from `paylink.zk.money`, so an origin compromise there lets injected JS read
   `location.hash` and drain the escrow. Separately, `auth.zk.money`'s two `.well-known` files
   govern which app IDs and origins may assert the passkeys that authorize spends.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to DNS: manual `terraform apply`, minutes; to static origins: Vercel auto-deploy on
      push, outside this repo's workflows
   2. **Status:** RED
   3. **Justification:** The DNS CICD workflow is drafted but not wired up, so every record change
      is an out-of-band apply by a prod-account admin with no review gate.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** A record revert is one PR plus an apply, but Apple caches AASA files for up
      to ~24h, so the AASA half of a rollback is slow and has never been exercised.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** occasional — 1 known defect live
   2. **Status:** YELLOW
   3. **Justification:** `_dmarc` carries a doubled `mailto:mailto:` replicated verbatim from the
      old zone, so aggregate/forensic reports do not deliver; separately the WebAuthn RP-ID 5-domain
      cap was caught pre-merge by Codex rather than by a gate.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** The zone holds no secrets and DNSSEC's key-signing key is a KMS key, but
      the two Vercel projects serving the RP and universal-link files are not in IaC, so their
      deploy credentials sit outside KMS/SSM.
2. Who can touch prod? Least-privilege behind SSO+MFA?
   1. **Value:** any Obsidion prod-account admin (Michael, Porco, Théo, Randy) for the zone; Vercel
      and registrar access not inventoried
   2. **Status:** RED
   3. **Justification:** Unknown for the registrar and Vercel — the two paths that do not go through
      AWS IAM, and the two that can take over every hostname.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No domain-scoped review has happened, which is not the same as clean — the
      AASA and related-origins files are an unaudited authorization surface.

## Observability

1. Does every critical user journey through this component/group have an SLO-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** Nothing checks that either AASA still serves 200 with
      `Content-Type: application/json`, that the related-origins list is unmodified, or that the
      aliases resolve.
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** A broken AASA presents as "passkeys stopped working" or "links open the web
      page", reported by users, and Apple's cache puts up to 24h between cause and symptom.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** doesn't apply
   2. **Status:** GREEN
   3. **Justification:** Route 53, CloudFront and Vercel static hosting absorb any realistic load.
2. Presumed bottleneck is named and monitored
   1. **Value:** doesn't apply
   2. **Status:** GREEN
   3. **Justification:** No origin compute sits behind the `.well-known` files.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** doesn't apply
   2. **Status:** GREEN
   3. **Justification:** The CDNs scale themselves.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** full outage (zone) / passkey ceremonies fail closed (AASA)
   2. **Status:** RED
   3. **Justification:** Losing the zone takes down every service hostname, passkey ceremony and
      universal link at once; losing only the AASA degrades links to the web fallback but hard-fails
      passkey ceremonies, and iOS caching makes both slow to heal.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** Records and `.well-known` files are in git so re-apply is minutes; the AASA
      propagation window and the untested registrar-recovery path are the real RTO.
   4. **Objectives**
      - **Recovery time objective**: minutes for records, up to 24h for AASA propagation
      - **Recovery point objective**: all recoverable from git
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single hosted zone; the single Vercel project serving the RP's
      `.well-known` files; and `rpId = auth.zk.money` itself, baked into every issued credential and
      unchangeable without re-enrolling every user.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. AWS Route 53 + ACM + CloudFront + KMS (DNSSEC KSK) - external - when it fails: no resolution and
   no certs; every service hostname goes dark
2. Vercel - external - when it fails: the AASA and related-origins files stop serving, breaking
   passkey ceremonies and universal links while the app itself keeps running
3. Apple AASA CDN - external - when stale: an AASA fix takes up to ~24h to take effect
4. Domain registrar - external - when compromised: full control of every hostname, cert issuance
   included
5. ENS + the `_ens` anchor - external - when wrong: ENS ownership of `zk.money` resolves to the
   wrong claimant (the anchor currently names the staging deployer on Sepolia and must be repointed
   at the mainnet Safe before the mainnet claim)
6. Deployments - internal - when it fails: no reviewed path to change a record; changes fall back to
   manual applies

[← All scorecards](README.md#component-groupings)
