---
title: Mobile app scorecard
---

# Mobile app - Scorecard

> **Dated snapshot (2026-08-13).** Since this audit the address-registry server was decommissioned: the config profile is now the only boot source and `packages/backend/address-registry` is the deployed-contracts ledger alone. The findings below describe the system as it was at the audit date.

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Mobile app
2. **Owner:** Niall
3. **Backup owner:** Porco
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-28

## Component Description

The iOS app (`packages/mobile/wallet-mobile`) and the nested workspace it requires. It runs a full
PXE on the device with native proving, holds the master key in the iOS keychain behind a biometric
gate, and is the primary product. It is also the only shipped client today.

**Parked (2026-07-29):** the launch is web-first. No work is planned from this card, and it is not
re-reviewed until mobile work resumes.

In scope:

- **The app** — the Expo Router pages, and the SwiftUI native UI hosted through Expo Modules.
- **The WebAssembly replacements** — `bb-rn.js`, `foundation`, `acvm_rn_js`, and `noirc_abi_rn`.
  They call native Rust directly from JavaScript, because WebAssembly does not work in React Native.
- **The standalone modules** — `aztec-react-native-prover`, `aztec-sqlite-store`, and
  `react-native-keys`.
- **The `@obsidion/*-mobile` wrappers**, which re-export the shared packages against the mobile
  dependencies.

`@obsidion/front-core` is **in scope as bundled**: the shipped app includes it, so its findings are
scored here, at the point of shipment.

**Out of scope:** `@obsidion/sdk` and the layers under it (`core`, `contracts`) — scored on the
[wallet contracts card](wallet-contracts-scorecard.md#component-description) as the contracts'
client-side calling surface — except where a mobile fork diverges from them, and the App Store
legal review items tracked outside this repo.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - The shipped iOS app and its SwiftUI screens
   - Universal links intercepted from `paylink.zk.money/claim*` and `/request*`
   - The `{name}.zk.money/connect` contact handshake, built by
     `src/utils/qrPayload.ts:buildHandshakeLink`. It is a QR payload, not a universal link: the host
     does not resolve and is not in the app's associated domains, so the scanner decodes it locally
   - [Passkey](glossary.md#passkey) ceremonies against `rpId = auth.zk.money`;
     [App Attest](glossary.md#app-attest) assertions, which prove to a backend that the request
     comes from a genuine build on real Apple hardware
   - The config values baked into the build (`EXPO_PUBLIC_*`), and `scripts/dev-up.sh` for local
     end-to-end runs

2. **Indirect:**
   - The on-device PXE store (notes, deposits, paylinks, transaction history) and the master key
     cached in the iOS keychain, released to the app only after a biometric or passcode check
   - Client-side proofs from the native Barretenberg build, and the trusted-setup data
     ([CRS](glossary.md#crs-common-reference-string)) bundled with the app to make them possible
   - The V4→V5 migration path and the state it must carry across generations
   - The published [XMTP](glossary.md#xmtp) binding written in the onboarding batch

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

All eleven journeys run through this client. It is the only shipped surface today.

## Tier

1. **Tier:** 0
2. **Justification:** It holds the master key material and the only copy of note, paylink, and
   deposit state. A bad Release build or a lost local store makes funds inaccessible, although the
   funds stay on-chain. No shipped backup or recovery path exists.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** manual, hours to build and upload; then App Store review
   2. **Status:** RED
   3. **Justification:** There is no `eas.json`, no Fastlane, and no documented TestFlight pipeline.
      The iOS build and upload are fully manual. `ci-mobile.yml` runs Vitest only.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** A rollback of a shipped build is a new binary through App Store review,
      which takes days. No phased release and no remote kill-switch are documented.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** occasional
   2. **Status:** RED
   3. **Justification:** CI has no app-level UI test. This is the highest-value gap: Debug builds do
      not bundle, and Metro does not typecheck, so missing generated artifacts and
      undefined-reference errors appear only in Release builds or at runtime.
      [Migration](glossary.md#migration) tests exist in CI but do not run through the app. Each
      migration therefore needs ~45 minutes of manual smoke testing.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** yes
   2. **Status:** GREEN
   3. **Justification:** There are no server-side secrets. The master key is derived from the
      passkey at onboarding through the WebAuthn [PRF](glossary.md#prf-extension) extension, so the
      passkey is its source of truth rather than anything stored. `react-native-keys` then caches it
      in the iOS keychain as a generic-password item behind a biometric gate, so a routine unlock is
      a Face ID prompt instead of a passkey ceremony. That cache is readable by the app once the
      gate passes, so the floor here is device unlock plus biometry, not hardware
      non-extractability — and the passkey remains the recovery path if the item is lost.
      The Release build fails closed on dangerous configurations: it crashes at config load if
      `IS_TEST_ACCOUNT=true`; it refuses a build whose oxide manifest resolves to `dev`/`sandbox`
      unless an explicit override is set; and it asserts that every non-enclave URL is HTTPS.
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** unknown — holders of the Apple Developer account and signing certificates
   2. **Status:** RED
   3. **Justification:** The repo has no inventory. A person who can sign and upload a build
      controls every user's client. No record shows who that is or what protects the account.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** 2026-07-27 (open); external reviewer in progress
   2. **Status:** RED
   3. **Justification:** About 27 issues stay active after triage, with open recovery-class items:
      no persistent store for incoming notes/deposits, so a cache clear breaks note discovery;
      deposits left unswept after an oxide portal freeze; paylink secrets that do not derive from
      the master key; and a wrong chain id in proof generation that caused a nullifier collision.
      Also, the App Store privacy manifest declares no collected data types while the store label
      claims Identifiers. Reconcile the two before submission.

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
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
   3. **Justification:** No crash or error reporting ships. A field failure is only ever a user
      report, reproduced by hand. A privacy-preserving usage-metrics branch exists but is unmerged.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** benchmarks exist, no gate
   2. **Status:** YELLOW
   3. **Justification:** `packages/mobile/wallet-mobile/benchmark/` and `packages/sdk/benchmark/`
      record proving times and gate counts. No per-release regression threshold turns a slowdown
      into a failing build.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** On-device proving is the bottleneck, and nothing measures it in the field.
      The app currently bundles both the V4 and V5 circuits plus the ~71MB of trusted-setup data.
      The V4 weight stays after the migration until the planned V4-stripping build flag lands.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** does not apply
   2. **Status:** GREEN
   3. **Justification:** All proving runs on the user's device.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** graceful for service outages; permanent loss on local-state loss
   2. **Status:** RED
   3. **Justification:** Because the PXE is on-device, backend outages degrade gracefully. But no
      backup ships: the iCloud Documents backup is a proof of concept behind a manual settings
      button. A lost or wiped device loses paylink and note-discovery state. Log-out must keep
      migration-critical state; that work is still open.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** No restore was ever done from the iCloud proof of concept. No drill exists
      for the reinstall-and-resync path that every user follows after a phone replacement.
   4. **Objectives**
      - **Recovery time objective**: minutes to reinstall and re-onboard from the passkey
      - **Recovery point objective**: zero for on-chain balance; currently total for local paylink
        and note-discovery state
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single passkey credential (no account recovery, by design); the
      on-device store with no shipped backup; and the manual release path: one person plus one Apple
      account.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. Apple - external - App Store review gates every fix; App Attest gates fee sponsorship, with its
   device key in the [Secure Enclave](glossary.md#secure-enclave); iCloud is the intended backup;
   the [AASA](glossary.md#aasa-apple-app-site-association) CDN gates universal links and passkeys;
   the keychain and Face ID gate the master key. That is five independent dependencies on one vendor
2. Aztec node RPC - external - when it fails: no sync, no sends
3. oxide manifest / env-registry, resolver, relayer,
   [TEE](glossary.md#tee-trusted-execution-environment) enclave - external - when they fail:
   deposits and withdrawals stall. If the manifest's recorded commit drifts from the pinned one, the
   app only logs a warning and continues
4. Account service - internal - when it fails: no onboarding, and no `updateUserL2Address` repoint
   after a migration
5. Backend services (email-registry, address-registry) - internal - when they fail: email paylink
   claims and contract resolution respectively
6. Wallet contracts - internal - when a contract's [class id](glossary.md#class-id) or
   [verification key](glossary.md#vk-verification-key) changes, the artifacts baked into the app
   bundle no longer match the deployed contract
7. Domains - internal - the passkey Relying Party host and the universal-link hosts
8. The native forks + trusted-setup data - internal - when a native build breaks: no proving, so no
   transactions at all

[← All scorecards](README.md#component-groupings)
