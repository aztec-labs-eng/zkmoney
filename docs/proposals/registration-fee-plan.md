---
title: Registration by deposit — implementation plan
description: Stacked-PR delivery plan for the deposit-gated name registration feature
status: Draft
---

# Registration by deposit — implementation plan

> **Superseded in part by the generic-intent rebuild.** The anchor is now [sipa-intents.md](./sipa-intents.md); [registration-fee.md](./registration-fee.md) reframes registration as the first SIPA intent. The claim-server, campaign, and fee tracks below still stand; the SIPA-shape and broadcast tracks do not.
>
> **Superseded:** the SIPA `registration` arg and sweep overload (A2/A3), D3a's broadcast-note extension, D2's "add the registration word" client derivation, B1's A-series vendoring framing, the H1 3-arg-revert security item, and the A6/Cutover L1 deploy steps.
>
> **Survives:** all of Track C, all of Track E, the B0/A1 beneficiary allowlist, A4 Router, A5 waiver, and D1/D3/D4 (minus the D3a coupling). The body below is kept as historical delivery detail until a rebuilt plan lands.

Delivery plan for [registration-fee.md](./registration-fee.md), as a series of small stacked PRs across two repos (`../oxide` L1 contracts, then `obsidion-wallet` backend + client). Each PR is independently reviewable and ordered by dependency. File cites are from a direct read of both repos.

## Repos and flow

- **oxide** (`../oxide`, branch `v5`, `aztec-labs-eng/oxide`): all L1 Solidity. Uses Linear for issues (see its `.claude/skills/linear-issues`). Foundry tests in `l1-contracts/test/`.
- **obsidion-wallet**: consumes oxide via `vendor/oxide/`. Backend (`packages/backend/account-service`), client (`packages/front-core`, `packages/web-wallet`, `packages/sdk`, `packages/mobile`), shared types (`packages/core`, `packages/contracts`).
- **Order**: oxide PRs land + tag → vendor bump in obsidion → client PRs derive against the new contracts. Backend deletions are independent and can run in parallel from day one.

## B0 — Fee beneficiary (LANDED: operator-curated allowlist, per-registration selection)

oxide's funding is immutable at two levels: `OxidePortal.FPC_FUNDER` (`OxidePortal.sol:57,129`) and
`FPCFunderDAI.L2_BENEFICIARY` (`FPCFunderDAI.sol:56,61`). A new ClaimFPC address ⇒ new
`L2_BENEFICIARY` ⇒ new funder ⇒ (FPC_FUNDER immutable) new portal.

**Landed design (oxide #504): the registry holds an operator-curated add-only allowlist of
beneficiaries (funders); each registration selects one by `beneficiaryId`.** The id is part of
`registrationData`, so it is committed to the SIPA address and bound by `consentSig` — the client
selects, a relayer cannot swap. `register` reverts on an un-allowlisted id and transfers the fee
straight to the selected funder (fee → funder → L2). There is **no Drip and no per-day rate**: the rate
was the one redundant part, since the funder meters its own conversion to Fee Juice
(`MIN_FUNDABLE_BALANCE` + a permissionless bounty). On an FPC roll the operator `addBeneficiary(funder)`
for the new funder and new registrations select it — no registry redeploy. Every listed beneficiary is
a real funder, so a mis-selection funds the wrong FPC at worst, never an arbitrary address.

## Track A — oxide L1 (stacked branches)

Mirrors `AccountRegistry` / `SIPA` / `SIPAFactory` conventions. Each PR carries Foundry tests under `l1-contracts/test/periphery/`. The registration record's routing keys, the fee token, and the Drip/funder are all constructor args or deploy-time constants — **no cross-repo value is baked into A-series source**, so these PRs land independently of the obsidion salt (see Cutover).

- **A1 · Beneficiary allowlist (no Drip).** In `AccountRegistry`: a `mapping(uint256 => address) beneficiaries` + `nextBeneficiaryId`, `addBeneficiary(address)` (`onlyDomainOwner`, add-only, emits `BeneficiaryAdded`), constructor seeds the initial funder as id 0. No separate contract — the fee transfers directly to the selected funder. (The Drip contract + per-day rate were dropped as redundant.)
- **A2 · `register()` on `AccountRegistry` (not a fresh contract).** Verification forces this: `_consumeDomainAuth` is `internal` (`AccountRegistry.sol:345`) so only an in-contract method can reuse it, and the Pool binds exactly one registry, so registration and normal-signup SIPAs must share one registry. Add `register(token, registrationData, consentSig, domainAuth)` (the 9 MUST steps) to `AccountRegistry`. **Security-critical (red-team C1):** `registrationData` is the **full** record `abi.encode(nameHash, owner, publicKey, l2Address, resolver, rollupVersion, beneficiaryId)`; `consentSig` must verify over `keccak256(registrationData, chainId, registryAddress)` and recover to a key whose `predictAccountAddress == owner`; step 9 writes the **whole `User` struct** so the name resolves immediately and no swapped-routing-key (or swapped-beneficiary) variant can be swept; step 10 deploys the owner's 4337 account (idempotent) so it's live for XMTP. Also: pin `FEE_TOKEN` (**= DAI on mainnet, H5** — the funder's only consumable, else the fee strands), floor+fee, revert on an un-allowlisted `beneficiaryId` then transfer the fee to that funder (B0), consume domainAuth (reuses `_consumeDomainAuth`). **Factory (red-team H7):** reference the **existing, ClaimFPC-pinned** `OxideAccountFactory` from the manifest as an immutable — **never deploy a new one** (a new factory moves every `predictAccountAddress`, breaking the ClaimFPC pin and the consent-sig owner check). EIP-170: measured ~11.4KB headroom, not a real risk. Tests in `test/periphery/account_registry/`: happy path, each revert, consent forgery, **routing-key-swap front-run rejected**, fee-token mismatch, name-mismatch, double-register.
- **A3 · SIPA `registration` arg + sweep overload + stack redeploy.** `SIPA.Args` gains `bytes32 registration` (`SIPA.sol:23`); thread through `SIPAFactory._args` (`SIPAFactory.sol:46`) and both `computeSIPA`/`deploy`. New 6-arg `sweep(token, relayer, subsidyManager, registrationData, consentSig, domainAuth)` that hashes-checks `registrationData`, approves+calls `register`, forwards remainder to `Pool.relayedDeposit`. **Security-critical (red-team H1):** on a nonzero `registration` the **3-arg `sweep` MUST revert** — else a front-runner marks the SIPA `swept` with a plain sweep and permanently bricks the name (and pockets the relayer fee). **"Pool untouched" is source-only, not deploy:** adding the field changes the SIPA impl bytecode ⇒ new `sipaImplementation` address ⇒ the live Pool's immutable `SIPA_IMPLEMENTATION`/`ACCOUNT_REGISTRY` (`Pool.sol:57-58,105-111`) no longer match, so **the Pool must be redeployed** even though `Pool.sol` isn't edited. So A2+A3 are a single **stack redeploy** (registry → SIPA impl → Pool). Tests: zero-registration path byte-identical to today; 3-arg-on-registration reverts; nonzero path end-to-end against the redeployed stack.
- **A4 · Router.** New `periphery/RegistrationRouter.sol` — permissionless, one-tx self-custody: pull tokens, `deploySIPAContract`, `sweep`. Holds no authority. Tests: one-tx registration, caller-as-relayer fee return.
- **A5 · Fee waiver (separate signature).** An operator-signed waiver over `(nameHash, owner)` — distinct from `domainAuth`, since a flag cannot ride the NameClaim (that struct is in ClaimFPC's circuit) — passed alongside `domainAuth` in the sweep. When valid, `register` neither requires nor pulls the fee (drops the FEE term from step 5's floor check and skips step 6); the floor + bridge still apply, so the user deposits their own minimum and lands funded, fee-free. The claim server issues it beside the NameClaim (C-track), gated by campaign policy. Tests: valid waiver skips fee, forged/reused waiver reverts, floor still enforced.
- **A6 · Deploy wiring + constants.** Extend `script/DeployOxide.s.sol`: deploy the fee token before the registry, deploy the registry stack injecting the **existing** `OxideAccountFactory` + the initial funder as beneficiary id 0, set `FEE_TOKEN` / `REGISTRATION_MIN` / `REGISTRATION_FEE` (7-arg constructor), seed further funders via `addBeneficiary`, publish registry + addresses into the oxide manifest obsidion reads. Executed as part of the coordinated Cutover, not standalone.

## Track B — vendor bump (obsidion)

- **B1 · Vendor the A-series.** Pull tagged oxide into `vendor/oxide/`, refresh generated artifacts + address manifests. Gates every Track-D client PR. Pure mechanical bump + typecheck.

## Track C — backend (account-service → claim server), parallel with A/B

Shrinks `packages/backend/account-service` to the domain signer + reservation ledger. **Verified against the code** (agent pass). Keep `services/domain/`, `signers/`, the `domain_claims` ledger, and the shared rate-limit/identity-hash stores. Delete the a1 (paymaster/bundler/Pimlico), the X/OAuth stack, and the App Attest gate (**App Attest is unused — confirmed by the owner — so it is deleted, not kept**).

- **C1 · Delete Pimlico + paymaster + bundler.** Delete `pimlico_client.ts`, `services/paymaster/`, `services/bundler/`, `services/opAllowlist.ts`, `services/userOp.ts`, `stores/PgSponsorshipQuotaStore.ts`; drop-migration for the sponsorship ledger. **Also trim shared files** the agent flagged: remove the a1 exports from `clients.ts` (keep `createL1PublicClient` — the domain path's chain clock needs it), and remove the paymaster timing-constant imports from `config.ts:21-22`. Strip a1 wiring from `app.ts`. Domain signer keeps booting.
- **C2 · Delete X / OAuth + App Attest (atomic with C4).** Delete `services/xauth/`, `stores/PgXSessionStore.ts`, `gating/xSessionCredential.ts`, and `services/domain/wireNameHash.ts` (dead once X is gone); the App Attest gate (`gating/AppAttestVerifier.ts`, `appAttestCredential.ts`, `stores/PgAppAttestStore.ts`, `services/attest/`); drop-migrations for `x_sessions`, `x_session_bound_name`, `app_attest_keys`. Drop the x-session `boundName` branch in `services/domain/router.ts:88-95`, and the `XAuthConfig`/`ensDomain`/paired-validation config. **Flag (owner): app-attest is not used at this stage** — but the code defaults `acceptedCredentials` to `["app-attest"]` and `requireCredential` returns **503** on an empty verifier set (confirmed in `config.ts`), so deleting the gate without a replacement takes `/domain/sign` **down**, not merely ungated. Therefore **C2 lands atomically with C4** (one PR: remove the old gate + add bootstrap-key auth), and no ungated/downed state ever ships.
- **C3 · Name blocklist + reservation (new schema).** The `002` ledger keys on `(key_id, name_hash)` (per device+name) and conflicts only within a row, so it **cannot** answer "is this name reserved by anyone" — global uniqueness is delegated on-chain today. Add: a name-hash-unique reservation (new table or `decideRow` reworked to conflict across devices) and a **blocklist** table (none exists). Lands as new migrations (011+), not edits to `002`. The signer refuses reserved/blocked names.
- **C4 · Bootstrap-key request auth.** Add a `"bootstrap-key"` `CredentialVerifier` (templated on the deleted `xSessionCredential.ts`; extend `CredentialKind`) so `/domain/sign` is gated by a bootstrap-key signature. NB this request-auth signature is distinct from the spec's on-chain `consentSig`.
- **C5 · Registry repoint + infra shrink.** The signer repoints to the new registry via the `OXIDE_ACCOUNT_REGISTRY` env alone (`buildNameClaimTypedData` binds `verifyingContract` — no code change). Trim `iac`/SSM/ECS for removed services; keep the domainOwner KMS key. Must agree with D4 on the registry address.
- **C6 · Waiver issuance.** The claim server issues the fee waiver (A5) beside the NameClaim for eligible users (first-Y / campaign policy), signed by the same domainOwner key, gated by the same reservation/blocklist policy as issuance (C3). No operator funds move.

## Track D — client + ClaimFPC (needs B1)

- **D1 · Constants + types.** `@obsidion/core` gains `FEE_TOKEN`/`REGISTRATION_MIN`/`REGISTRATION_FEE` and the new registry address/types; `@obsidion/contracts` carries the new artifacts.
- **D2 · Registration-SIPA derivation.** Add the `registration` word to the client SIPA arg tuple in `front-core/src/core/services/deposits/sipa/sipaAddress.ts` (`:55-87`), matched by the anvil parity test. Thread the field through the sdk `predictSIPA` callers too (`sipaSelfResolve.ts:93-110`, `sipaResolve.ts`, `sipaClaim.ts`). Compute `registration = keccak256(registrationData)` where `registrationData` is the **full record** `(nameHash, owner, publicKey, l2Address, resolver, rollupVersion)`, and add `signRegistrationConsent(masterSecret, registrationData, chainId, registryAddress)` in `front-core/src/oxide/oxideAccountKeys.ts` (deterministic ECDSA so the address re-derives; bootstrap `.sign()` precedent at `oxideOnboarding.ts:404-411`). `owner` = predicted OxideAccount via the **pinned** factory (`oxideRegistration.ts:78`).
- **D3 · Registration session rewrite (large, red-team H6).** This is a ground-up rewrite, not a trim: today's `oxideRegistration.ts` is a sponsored 4337 pipeline (`buildSignupUserOp` → sponsor → `postBundle` → `waitForUserOpReceipt`) with a durable record whose custody = "userOp receipt seen." The new custody is "L1 deposit landed + swept," a different state machine. Scope: derive SIPA → request `signDomain` claim → broadcast, plus a **new** `PendingRegistrationRecord` + resume/detection tick keyed on the SIPA address and deposit/sweep state (retiring the entire 4337/bundler machine and shrinking `OxideAccountServiceRoutes` to `signDomain`). Splittable for review (D3-session / D3-record / D3-resume). E3/E4 consume this machine for UI.
- **D3a · Broadcast-note extension.** `broadcast_sipa` carries only the 6 SIPA fields today (`sipaGateway.ts:504-511`); extend the SIPABroadcaster L2 note to carry `registrationData` + `consentSig` + `domainAuth` for relayers. A `contracts`-layer change — and (Cutover) its selector change forces the same ClaimFPC salt bump as D4, so it ships in that roll.
- **D4 · ClaimFPC salt bump + re-pin.** The ClaimFPC L2 address does **not** derive from the registry address — `configure()` is one-shot immutable (the `claimFpc:configure` step in `deploy.ts`), so pointing at the new registry's EIP-712 separator means bumping `CLAIM_FPC_SALT` (v3→v4) or the password, which moves the address (`claimFpcRefuel.ts:20-22`). Update `claimFpcConfig.ts` (the `verifyingContract: registry` domain, `:167-171`) and `CLAIM_FPC_ADDRESS_PINS` (`core/src/constants:200-229`), re-share the new address with oxide, re-subscribe. **This is what drags the portal+funder redeploy** (moved address → new `L2_BENEFICIARY`), so coordinate with A6 + adding the fresh funder to the beneficiary allowlist (B0).

## Track E — UI + campaign (the user-facing surface; needs D2–D3)

The web-wallet already has a full onboarding machine — these PRs repurpose it. Existing files: `ui/onboarding/{OnboardingScreen,LandingStep,XCallbackScreen,xAuthRelay,LostRegistrationNoticeCard}.tsx`, `steps/`.

- **E1 · Remove X sign-in UI.** Strip the "Sign in with X" path from `steps/LandingStep.tsx` and `OnboardingScreen.tsx`; delete `XCallbackScreen.tsx` and `xAuthRelay.ts`. Landing becomes "create wallet / enter with passkey" only. This lands the passkey-first funnel (spec Campaign: the passkey ceremony moves to the front).
- **E2 · Name-pick + deposit screen.** New onboarding step: pick a name (availability via the claim server), show the derived deposit address + minimum + fee. This is the core new screen.
- **E3 · Campaign — reserve.** Reserve-a-name state: the claim server records the reservation, UI shows "reserved, deposit before <deadline>". Reuses the pending-registration presentation (`LostRegistrationNoticeCard`, the `step === "pending"` surface, `webRegistration.ts` detection machine). **Not pure UI (agent):** that machine's custody model is bundler/userOp-shaped (`webRegistration.ts:361`, receipt poll `oxideRegistration.ts:799-839`) — E3/E4 must **re-base `PendingRegistrationRecord` + the detection tick onto L1 deposit/sweep detection** (custody = "deposit seen / sweep landed", not a userOp receipt). Real work, not a repaint.
- **E4 · Campaign — instant access.** Deposit-above-minimum activates immediately; wire the L1 deposit poll → sweep-detected → in-app, over the re-based detection from E3.
- **E5 · Campaign — free names.** First-Y-free path: the claim server issues a fee waiver (A5) beside the claim; UI shows "free" and skips the fee line. Old zk.money users get a free name through the **same** waiver (no `migrate()` — dropped). Gamification hooks (waitlist place) live here.
- **E6 · Waitlist / share polish.** Place-in-line and share-on-X affordances per the campaign goals.

## Mobile — out of scope

Mobile UI is excluded (owner decision). The front-core changes (D2–D3) still flow to mobile through the `front-core-mobile`/`sdk-mobile` wrappers since it shares that path, but no mobile SwiftUI onboarding work is planned here. Note if revisited: mobile has **no name-pick screen today** (`app/onboarding.tsx:54` TODO), so it would be net-new, not a repaint.

## Landing order

Code PRs are independent — no A-series source bakes a cross-repo value, so they land and merge on their own branches:

1. **A1–A5** in oxide (beneficiary allowlist → register()+full-record → SIPA+sweep-lock → router → waiver) — **landed green in #504**.
2. **C1, C3, C6** backend in parallel from day one; **C2+C4 as one atomic PR** (gate swap); **C5** at cutover.
3. **B1** vendor bump once A-series is tagged.
4. **D1–D2**, then **D3** (the large session rewrite), then **E1–E6** (E1 removing X can land early).

## Cutover (the actual deploy — one coordinated operation, both networks)

The red-team's key correction (H2): the re-pin is not "land A then D" — it is a single coordinated cross-repo deploy, and testnet+mainnet move together (they share one ClaimFPC address). Because the funder is an allowlist entry (not a baked codehash), A-series *source* has no backwards dependency on the obsidion salt; only this deploy step is ordered:

1. Pick the new `CLAIM_FPC_SALT` (v4) → compute the new ClaimFPC L2 address (D4). D3a's note-selector change rides this same bump.
2. oxide deploys the new **funder** → `addBeneficiary(funder)` on the registry (or seed it as id 0 at deploy).
3. Deploy the registration stack (registry+SIPA-impl+Pool), injecting the **existing** `OxideAccountFactory` + seeding the funder as a beneficiary (A6).
4. `configure()` the new ClaimFPC against the new registry; wire the new portal's `FPC_FUNDER` skim; publish the manifest; update `CLAIM_FPC_ADDRESS_PINS` (D4) + account-service `OXIDE_ACCOUNT_REGISTRY` (C5).

**Strategic question still worth asking oxide before committing:** the *only* thing forcing this whole funder/portal/two-network cascade is the registry's EIP-712 `verifyingContract` moving. If ClaimFPC could reconfigure in place (or the registry keep its address behind a proxy), the separator wouldn't move and the cascade dissolves. Raise it; if it's a no, the coordinated cutover above stands.

## Decided

- **Track A**: whole-stack redeploy on `AccountRegistry` (register() added in-place).
- **Security fixes (red-team)**: consentSig binds the full routing record + chain + registry, register() writes the whole User struct (C1); 3-arg sweep reverts on a registration SIPA (H1).
- **Fee beneficiary**: operator-curated add-only allowlist in the registry; per-registration `beneficiaryId` (committed, consent-bound); fee transfers directly to the selected funder; no Drip, no per-day rate. Account deploys at register() step 10 (for XMTP). **All landed in oxide #504.**
- **FEE_TOKEN = DAI** on mainnet (registration is DAI-only) so the fee doesn't strand (H5).
- **Factory**: reference the existing ClaimFPC-pinned `OxideAccountFactory`; never deploy a new one (H7).
- **migrate()/legacy migration: dropped.** Old zk.money users get names via the campaign waiver; cutover protection is the claim server reservation.
- **Free names**: separate operator-signed waiver (A5), fee-only. Issued by the claim server (C6).
- **App Attest**: unused per owner, deleted — but C2 lands atomically with C4 (503-on-empty-verifiers).

## Open questions to settle

- Ask oxide whether ClaimFPC can reconfigure in place / registry can keep its address (would dissolve the cutover cascade).
- EIP-170 headroom on `AccountRegistry` after `register()` (measured ~11.4KB free — low risk, confirm during implementation).
- Campaign launch surge vs. the portal's global deposit rate-cap (`Caps`) — size for the burst (red-team M3).
