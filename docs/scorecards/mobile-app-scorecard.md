---
title: Mobile app scorecard
---

# Mobile app - Scorecard

[← All scorecards](README.md#component-groupings)

## Overview

1. **Component group:** Mobile app
2. **Owner:** Niall
3. **Backup owner:** Porco
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-27

## Component Description

The iOS app (`packages/mobile/wallet-mobile`) plus the nested workspace it needs to exist at all:
the JSI forks that replace WASM with native Rust (`bb-rn.js`, `foundation`, `acvm_rn_js`,
`noirc_abi_rn`), the standalone modules (`aztec-react-native-prover`, `aztec-sqlite-store`,
`react-native-keys`), the `@obsidion/*-mobile` wrappers, and the SwiftUI native UI hosted through
Expo Modules. It runs a full PXE on-device with native proving, holds the master key in the Secure
Enclave / keychain, and is the primary product. Excludes the shared TS layers it composes (`core`,
`contracts`, `sdk`, `front-core`) except where a mobile fork diverges, and the App Store legal
review items tracked outside this repo.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - The shipped iOS app and its SwiftUI screens
   - Universal links intercepted from `paylink.zk.money/claim*` and `/request*`, and the
     `{name}.zk.money/connect` contact handshake
   - Passkey ceremonies against `rpId = auth.zk.money`; App Attest assertions for gated backends
   - The build-baked `EXPO_PUBLIC_*` config surface, and `scripts/dev-up.sh` for local end-to-end

2. **Indirect:**
   - The on-device PXE store (notes, deposits, paylinks, transaction history) and the Secure
     Enclave-held master key
   - Client-side proofs produced by the native Barretenberg slice, and the CRS bundled to make them
     possible
   - The V4→V5 migration path and the state it must carry across generations
   - The published XMTP binding written in the onboarding batch

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

All eleven journeys run through this client; it is the only shipped surface today.

## Tier

1. **Tier:** 0
2. **Justification:** It holds the master key material and the only copy of note, paylink and
   deposit state. A bad Release build or a lost local store makes funds inaccessible even though
   they remain on-chain, and there is no shipped backup or recovery path.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** manual, hours to build and upload; then App Store review
   2. **Status:** RED
   3. **Justification:** No `eas.json`, no Fastlane, no documented TestFlight pipeline — the iOS
      build and upload are entirely manual, and `ci-mobile.yml` runs Vitest only.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Rolling back a shipped build means a new binary through App Store review
      (days), and there is no phased release or remote kill-switch documented.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** occasional
   2. **Status:** RED
   3. **Justification:** There is no app-level UI test in CI — the single highest-value gap — so the
      Release-only failure class stays uncaught: Debug does not bundle and Metro does not typecheck,
      so missing generated artifacts and undefined-reference errors surface only in Release or at
      runtime. Migration tests exist in CI but do not run through the app, leaving ~45 minutes of
      manual smoke per migration.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** yes
   2. **Status:** GREEN
   3. **Justification:** No server-side secrets; the master key lives in the Secure Enclave /
      keychain via `react-native-keys`, derived from the passkey PRF. The Release build fails closed
      on the dangerous configurations — it crashes at config load if `IS_TEST_ACCOUNT=true`, refuses
      a Release build whose oxide manifest resolves to `dev`/`sandbox` without an explicit escape
      hatch, and asserts every non-enclave URL is HTTPS.
2. Who can touch prod? Least-privilege behind SSO+MFA?
   1. **Value:** unknown — holders of the Apple Developer account and signing certificates
   2. **Status:** RED
   3. **Justification:** Not inventoried in-repo; whoever can sign and upload a build owns every
      user's client, and there is no record of who that is or what protects the account.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** 2026-07-27 (open); external reviewer in progress
   2. **Status:** RED
   3. **Justification:** ~27 active issues after triage, with open recovery-class items: no
      persistent store for incoming notes/deposits, so clearing cache breaks note discovery;
      deposits stranded unswept after a freeze; paylink secrets not derivable from the master key;
      and a wrong chain id in proof generation that produced a nullifier collision. Separately, the
      App Store privacy manifest declares no collected data types while the store label claims
      Identifiers — an inconsistency to reconcile before the next submission.

## Observability

1. Does every critical user journey through this component/group have an SLO-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts, and no telemetry from the field at all
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No crash or error reporting ships, so a field failure is only ever a user
      report reproduced by hand; a privacy-preserving usage-metrics branch is in flight and
      unmerged.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** benchmarks exist, no gate
   2. **Status:** YELLOW
   3. **Justification:** `benchmark/` and `docs/account/benchmark.txt` record proving times and gate
      counts, but no per-release regression threshold turns a slowdown into a failing build.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** On-device proving is the bottleneck and nothing watches it in the field.
      Both V4 and V5 circuits are currently bundled, adding weight that survives the migration until
      the outstanding V4-stripping build flag lands, on top of the ~71MB CRS in the binary.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** doesn't apply
   2. **Status:** GREEN
   3. **Justification:** All proving is on the user's device.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** graceful for service outages; permanent loss on local-state loss
   2. **Status:** RED
   3. **Justification:** An on-device PXE means backend outages degrade gracefully, but there is no
      shipped backup — the iCloud Documents backup is a POC behind a manual settings button — so a
      lost or wiped device loses paylinks and note-discovery state. Log-out must preserve
      migration-critical state, which is still open work.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** No restore has ever been performed from the iCloud POC, and no drill exists
      for the reinstall-and-resync path every user hits after replacing a phone.
   4. **Objectives**
      - **Recovery time objective**: minutes to reinstall and re-onboard from the passkey
      - **Recovery point objective**: zero for on-chain balance; currently total for local paylink
        and note-discovery state
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single passkey credential (no account recovery by design); the
      on-device store with no shipped backup; and the manual release path — one person plus one
      Apple account.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. Apple - external - App Store review gates every fix, App Attest gates fee sponsorship, iCloud is
   the intended backup, the AASA CDN gates universal links and passkeys, and the Secure Enclave
   holds the key — five independent single points of dependency on one vendor
2. Aztec node RPC - external - when it fails: no sync, no sends
3. oxide manifest / env-registry, resolver, relayer, TEE enclave - external - when they fail:
   deposits and withdrawals stall; a manifest `gitSha` drift is warned about but non-blocking
4. Account service - internal - when it fails: no onboarding, and no `updateUserL2Address` repoint
   after a migration
5. Backend services (fees, email-registry, address-registry) - internal - when they fail: sponsored
   fees, email paylink claims, and contract resolution respectively
6. Wallet contracts - internal - a class-id or VK drift invalidates the artifacts baked into the
   bundle
7. Domains - internal - the passkey RP and the universal-link hosts
8. The JSI forks + CRS - internal - when a native build breaks: no proving, so no transactions at
   all

[← All scorecards](README.md#component-groupings)
