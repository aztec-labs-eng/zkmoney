---
title: Web-wallet paylink claim error map
---

# Web-wallet paylink claim: error map

Audit of every error reachable from the **Claim** button on `/link#<fragment>` in
`packages/web-wallet`, for both link flavors (`paylinkDirect`, `paylinkEmail`). Snapshot: `next` @
`26a76d867`. Flavor mechanics are in
[Payment Links — Flavours](./paylinks.md#1-flavours); on-chain claim/refund rules are in
[Paylink contracts](./paylink-contracts.md); the email proof cache is in
[zkJWT proof caching](./zkjwt-proof-caching.md).

## TL;DR

The tables below are the reference for **what each paylink error actually means**. The mapping
itself now lives in code:
[paylinkErrors.ts](../../packages/web-wallet/src/features/paylink/paylinkErrors.ts) — one rule
table driving both the modal copy and the analytics label, called from every paylink catch block
via `showPaylinkError(e, flow, action)`.

**Before that module**, every failure in `claim()` hit one line —
`showReportableError(e, "paylink:claim")` — which renders a modal titled "Unexpected error" with
`error.message` as the body and a stack trace underneath
([errorModal.ts:33](../../packages/web-wallet/src/errors/errorModal.ts:33),
[ErrorModalHost.tsx](../../packages/web-wallet/src/errors/ErrorModalHost.tsx)). So an expired link
read `Timestamp mismatch.`, a rate-limited account read `daily allowance exhausted`, and a
cancelled Google popup asked the user to file a report.

Two properties make the mapping work:

- **Noir assert text survives verbatim — today.** Aztec's `SimulationError.message` is the
  original message plus the failing source line —
  `Assertion failed: <assert text> '<source>'` (`simulation_error.ts` `getMessage()`,
  `resolveAssertionMessageFromError`). Substring matching on assert text works against the current
  vendor pin, but these messages are effectively undocumented APIs — the table is a compatibility
  adapter to revalidate on every pin bump, not a stable contract.
- **One classifier, one presentation map.** Normalization assigns a code from a closed literal set
  (`PaylinkFailureCode` in [analytics.ts](../../packages/web-wallet/src/lib/analytics.ts));
  presentation is an exhaustively-typed code → copy record. Copy and analytics label cannot drift
  apart, and error text never leaves the device.

**Coverage:** ~28 of the ~55 distinct errors carry mapped copy. The rest are
unreachable-by-construction guards, internal invariants, or genuinely "report this" — those keep
their raw message and stay reportable rather than hiding behind vague copy.

---

## Stage 0 — before the button (both flavors)

These do **not** go through the claim funnel; noting them so the map is complete.

| # | Condition | Where | What the user sees | Mappable? |
|---|---|---|---|---|
| 0.1 | Fragment missing / undecodable | [LinkViewScreen.tsx:129](../../packages/web-wallet/src/features/paylink/LinkViewScreen.tsx:129) catches `decodeLink` | Inline card: *"This link is malformed or incomplete — check that the full URL was copied."* | ✅ already mapped |
| 0.2 | Nullifier status read fails (`viewLink`) | [LinkViewScreen.tsx:148](../../packages/web-wallet/src/features/paylink/LinkViewScreen.tsx:148) | "Unexpected error" modal: *"Could not check the link's status: {msg}"*, then the page **stays interactive with an unverified status** | ⚠️ partially — has custom copy but still `showReport: true` and blocks the screen with a modal for a non-fatal condition |
| 0.3 | Link already claimed | `viewLink` → `isPaylinkClaimed` true | Claim button not rendered; card: *"Someone already claimed these funds…"* | ✅ already mapped |
| 0.4 | Email link, no `googleClientId` configured | [emailClaim.ts:40](../../packages/web-wallet/src/features/paylink/emailClaim.ts:40) `emailClaimAvailable()` | Copy-only screen: *"Claim this link in the zk.money app on iPhone…"* | ✅ already mapped |

---

## Stage 1 — shared claim path (BOTH flavors)

Everything here fires for `paylinkDirect` **and** `paylinkEmail`.

### 1a. Web glue

| # | Raw message | Thrown at | Real cause | Mappable? | Proposed copy |
|---|---|---|---|---|---|
| 1.1 | `The wallet is still loading — try again in a moment` | [LinkViewScreen.tsx:188](../../packages/web-wallet/src/features/paylink/LinkViewScreen.tsx:188) | `claimDeps` undefined (tokenService/teeSigner not connected yet) | ✅ **already friendly**, but wrong container — shows as "Unexpected error" with a stack trace | Keep text, drop `showReport`, use an info modal |
| 1.2 | `Invalid paylink link` | [paylinkInlineCodec.ts:176](../../packages/sdk/src/services/paylink/paylinkInlineCodec.ts:176) | Codec fail-closed. Collapses 10 internal reasons (`size`/`shape`/`format`/`type`/`amount`/`commitment`/`email`/`taggingPublicKey`/`field`) into one opaque string, by design | ✅ | "This link is malformed or incomplete — check the full URL was copied." (same as 0.1) |
| 1.3 | `No ClaimFPC on this network — sponsored paylinks unavailable` | [sponsoredPaylink.ts:105](../../packages/web-wallet/src/features/paylink/sponsoredPaylink.ts:105) | Registry has no `claimFpc` address for this deployment | ✅ | "Sponsored claims aren't available on this network right now." + report |
| 1.4 | `This link is locked to an email — sign in first to prove ownership` | [sponsoredPaylink.ts:442](../../packages/web-wallet/src/features/paylink/sponsoredPaylink.ts:442) | Unreachable from the UI (`claim()` always fetches the proof first) — a guard for direct API callers | ❌ internal invariant |

### 1b. Contract registry / artifact resolution (`sponsorContext`)

All of these come out of `ContractService` and read as infrastructure failures.

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 1.5 | `Failed to fetch registry pointer: {statusText}` | [ContractService.ts:333](../../packages/contracts/src/services/ContractService.ts:333) | Registry CDN/HTTP down | ✅ → "Can't reach the network registry — check your connection and retry." |
| 1.6 | `Failed to fetch registry: {statusText}` | [ContractService.ts:374](../../packages/contracts/src/services/ContractService.ts:374) | same | ✅ (same bucket) |
| 1.7 | `No address found for contract {name}` | [ContractService.ts:609](../../packages/contracts/src/services/ContractService.ts:609) | Deployment missing a contract | ✅ → "This deployment is missing a required contract." + report |
| 1.8 | `Could not get contract address for contract {name}` | [ContractService.ts:634](../../packages/contracts/src/services/ContractService.ts:634) | same | ✅ (same bucket) |
| 1.9 | `Cannot fetch artifact: no contract name or address provided` | [ContractService.ts:769](../../packages/contracts/src/services/ContractService.ts:769) | Programming error | ❌ |
| 1.10 | `Could not get contract class or artifact hash for class ID {id}` | [ContractService.ts:877](../../packages/contracts/src/services/ContractService.ts:877) | Artifact registry serving a class the binary doesn't know | ✅ → generic "app out of date / redeploy mismatch" |
| 1.11 | Policy manifest parse failure (rethrown) | [claimSponsor.ts:80](../../packages/sdk/src/services/claimSponsor.ts:80) | Malformed `policyManifest` in the registry record | ✅ (same bucket as 1.7) |

### 1c. Escrow reconstruction

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 1.12 | `Paylink {npk\|ivpk\|ovpk\|tpk} does not match the supplied secret material` | [paylinkKeys.ts:246,252](../../packages/sdk/src/services/paylink/paylinkKeys.ts:246) | Fragment's tagging pubkey doesn't derive from its secret — tampered/truncated link | ✅ → "This link's contents don't match — it may have been altered." |
| 1.13 | `Paylink tagging secret is not available in this PXE` | [paylinkKeys.ts:427](../../packages/sdk/src/services/paylink/paylinkKeys.ts:427) | PXE keystore patch missing | ❌ report-only |
| 1.14 | `PXE explicit paylink key registration is unavailable` | [paylinkKeys.ts:196](../../packages/sdk/src/services/paylink/paylinkKeys.ts:196) | Unpatched `@aztec/pxe` | ❌ report-only |
| 1.15 | `sponsored claim supports direct and email paylinks, got {type}` | [PaylinkService.ts:1127](../../packages/sdk/src/services/PaylinkService.ts:1127) | Unreachable (codec only decodes 2 types) | ❌ |
| 1.16 | `sponsored paylinks require an ObsidionAccount sender` | [PaylinkService.ts:956](../../packages/sdk/src/services/PaylinkService.ts:956) | Unreachable from web (`claimDeps` gates on `obsidionAccount`) | ❌ |
| 1.17 | `[PaylinkService] TEE signer not wired…` | [ServiceBase.ts:144](../../packages/sdk/src/services/ServiceBase.ts:144) | Unreachable from web (`claimDeps` gates on `teeSigner`) | ❌ |

### 1d. Batch assembly + TEE attestation

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 1.18 | `user account instance not registered in PXE` | [claimSponsor.ts:133](../../packages/sdk/src/services/claimSponsor.ts:133) | Account never registered locally (cleared storage / cross-device) | ✅ → "This browser doesn't have your account set up — sign in again." **Note:** matches `failureCode` → `contract_missing` today, which is the wrong label |
| 1.19 | `sponsored TEE batch would need N calls; the FPC dispatches at most M` | [sponsoredTeeOperation.ts:142](../../packages/sdk/src/services/sponsoredTeeOperation.ts:142) | Subscribe leg + claim + fixed calls overflow `MAX_SPONSORED_CALLS` | ✅ → "This claim is too large to sponsor in one transaction." + report |
| 1.20 | `buildSponsoredTeeOperation: produced N spent deposit(s) but no resolveDepositSpendMetadata` | [sponsoredTeeOperation.ts:219](../../packages/sdk/src/services/sponsoredTeeOperation.ts:219) | The claim tx lazily consumed a pending L1→L2 deposit; the **claim** path (unlike create) supplies no deposit resolver | ⚠️ **latent bug, not just copy** — an account with an unredeemed deposit can fail its claim here |
| 1.21 | `No L1->L2 membership witness for deposit message {hash}` | [sponsoredTeeOperation.ts:229](../../packages/sdk/src/services/sponsoredTeeOperation.ts:229) | Deposit not yet in the inbox at the anchor block | ✅ → "A recent deposit hasn't finished settling — try again in a minute." |
| 1.22 | `Deposit witness leaf index X does not match deposit effect leaf index Y` | [sponsoredTeeOperation.ts:233](../../packages/sdk/src/services/sponsoredTeeOperation.ts:233) | Node/PXE disagreement | ❌ report-only |
| 1.23 | `buildSponsoredTeeOperation: N nullified note(s) but no resolveSpendMetadata` | [sponsoredTeeOperation.ts:252](../../packages/sdk/src/services/sponsoredTeeOperation.ts:252) | Unreachable (claim always passes a resolver) | ❌ |
| 1.24 | Raw oxide TEE errors (HTTP 4xx/5xx, attestation rejected, timeout) | oxide `TeeSigner` via [teeSignerSource.ts](../../packages/front-core/src/tee/teeSignerSource.ts) | Attestation service unreachable or refusing | ✅ → "Couldn't get a fee sponsorship right now — try again shortly." This is the **most likely production failure** and currently the ugliest |
| 1.25 | `sponsored paylink claim returned no tx hash` | [PaylinkService.ts:1248](../../packages/sdk/src/services/PaylinkService.ts:1248) | Submit resolved without a receipt | ❌ report-only |

### 1e. Contract asserts — escrow (fail during proving/simulation)

`push_nullifier_unsafe` in `_get_note` is what makes a link one-shot, so a raced claim lands here.

| # | Assert string | Source | Real cause | Mappable? |
|---|---|---|---|---|
| 1.26 | `Incorrect commitment to claim` | [paylink_note/lib.nr:148](../../packages/contracts/contracts/libs/paylink_note/src/lib.nr:148) | Note's `hash` ≠ supplied commitment. For email, `pre_email_hash` from the proof doesn't match the link's bound email | ✅ → email flavor: "The email you signed in with isn't the one this link is locked to." direct: report |
| 1.27 | `Timestamp mismatch.` (from `privately_check_timestamp` GTE `from_claimable`) | aztec-nr `public_checks` via [lib.nr:136](../../packages/contracts/contracts/libs/paylink_note/src/lib.nr:136) | Not yet claimable. Web deposits use `from_claimable = 0`, so effectively unreachable for web-created links — reachable for links created on **mobile** | ✅ → "This link isn't claimable yet." |
| 1.28 | `Timestamp mismatch.` (LTE `until_claimable`) | [lib.nr:137](../../packages/contracts/contracts/libs/paylink_note/src/lib.nr:137) | **Claim window expired** (30 days; `VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS` shortens it for email in e2e) | ✅ **high value** → "This link expired — the sender can reclaim the funds." Currently indistinguishable from 1.27: *identical string* |
| 1.29 | `Existing nullifier` / `Attempted to emit duplicate nullifier` / note-getter failure | protocol | Claimed between page load and button click | ✅ → "Someone just claimed this link." |
| 1.30 | `recipient required` | [paylink_email/main.nr:116](../../packages/contracts/contracts/paylink/paylink_email/src/main.nr:116), [paylink_direct/main.nr:88](../../packages/contracts/contracts/paylink/paylink_direct/src/main.nr:88) | Zero address — unreachable | ❌ |
| 1.31 | Authwit rejection (`Unknown auth witness for message hash …`) | protocol / `#[authorize_once]` | Intent hash drift between the signed intent and the dispatched call | ❌ report-only |

### 1f. Contract asserts — ClaimFPC sponsorship (fail during proving)

The whole sponsored batch is gated by the FPC. These are the least legible strings in the system.

| # | Assert string | Source | Real cause | Mappable? |
|---|---|---|---|---|
| 1.32 | `No active subscription for this user` | [claim_fpc/main.nr:331](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr:331) | No `SubscriptionNote` and the `subscribe_with_name_claim` leg wasn't attached (`subscribeContext` returned `undefined` — no NameClaim record recoverable) | ✅ **high value** → "Your account isn't set up for sponsored transactions yet." |
| 1.33 | `daily allowance exhausted` | [claim_fpc/notes.nr:27](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr:27) | Rate limiter: `max_daily_tx` used, refill window not elapsed | ✅ **high value** → "You've hit today's free-transaction limit — try again later." |
| 1.34 | `call not whitelisted` | [claim_fpc/config.nr:180](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr:180) | Claim selector/class not in the Merkle policy — policy/binary version skew | ✅ → "This app version can't be sponsored on this network — update." |
| 1.35 | `invalid policy merkle proof` | [config.nr:156](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr:156) | Registry `policyManifest` root ≠ deployed `config.policy_root` | ✅ (same bucket as 1.34) |
| 1.36 | `class witness does not derive the call target` | [config.nr:164](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr:164) | Escrow class-id mismatch | ✅ (same bucket) |
| 1.37 | `policy leaf index out of range` | [config.nr:123](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr:123) | Malformed manifest | ❌ report-only |
| 1.38 | `sponsored calls must be private` | [config.nr:155](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr:155), [main.nr:391](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr:391) | Unreachable for claim | ❌ |
| 1.39 | `Gas settings exceed whitelist max_fee` | [claim_fpc/main.nr:412](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr:412) | Fee estimate above the policy's per-entry cap (gas spike / bad estimate) | ✅ → "Network fees are too high for sponsorship right now — try again shortly." |
| 1.40 | `invalid authorization day` | [fpc/lib.nr:57](../../packages/contracts/contracts/libs/fpc/src/lib.nr:57) | Client's epoch-day outside the ±1-day anchor window (**clock skew**) | ✅ → "Your device clock looks wrong — check date & time." |
| 1.41 | `tx_index exceeds daily limit` | [fpc/lib.nr:106](../../packages/contracts/contracts/libs/fpc/src/lib.nr:106) | Per-day sponsor index exhausted | ✅ (same bucket as 1.33) |
| 1.42 | `quote expired` / `quote ttl too large` | [fpc/lib.nr:33,36](../../packages/contracts/contracts/libs/fpc/src/lib.nr:33) | Stale TEE quote | ✅ → "That took too long — try again." |
| 1.43 | `primary call must be set` | [claim_fpc/main.nr:355](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr:355) | Unreachable | ❌ |
| 1.44 | `invalid NameClaim signature` / `invalid L2 binding signature` | [claim_fpc/main.nr:140,158](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr:140) | Only on the fold-in subscribe leg: stale/foreign NameClaim record | ✅ → "Your account registration is out of date — sign in again." |

---

## Stage 2 — EMAIL flavor only

Runs **before** stage 1 (`obtainEmailClaimProof` → then `claimSponsoredLink`), so an email claim
can fail here without ever reaching the escrow.

### 2a. Proof cache / storage

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 2.1 | `this email link predates commitment hashes — claim it in the app` | [emailClaim.ts:56](../../packages/web-wallet/src/features/paylink/emailClaim.ts:56) | Legacy link with no `commitment` in the fragment | ✅ **already friendly** — just needs an info modal, not "Unexpected error" |
| 2.2 | `Google sign-in is not configured here — claim this link in the zk.money app` | [emailClaim.ts:66](../../packages/web-wallet/src/features/paylink/emailClaim.ts:66) | Race: `emailClaimAvailable()` gates the button, so this is the belt-and-braces path | ✅ already friendly |
| 2.3 | `ZkJwtStorage requires an EncryptedStorageAdapter…` | [ZkJwtStorage.ts:42](../../packages/front-core/src/core/services/zkJwt/ZkJwtStorage.ts:42) | Unreachable (web always wraps in `EncryptedStorageAdapter`) | ❌ |
| 2.4 | `MSK is not available; unlock (recover + commit) before deriving keys` | [WebAlphaAuthService.ts:101](../../packages/web-wallet/src/platform/auth/WebAlphaAuthService.ts:101) | Wallet locked when the proof cache tries to derive its encryption key | ✅ **high value** → "Your wallet is locked — sign in with your passkey first." |
| 2.5 | `malformed ciphertext envelope` / `…(non-hex segment)` | [MskWebCryptoProvider.ts:19,59](../../packages/web-wallet/src/platform/storage/MskWebCryptoProvider.ts:19) | Corrupt/foreign proof cache entry | ✅ → silently evict + reprove would be better than any copy |

### 2b. Google OAuth

The only three claim errors the existing analytics classifier recognizes.

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 2.6 | `the Google sign-in popup was blocked — allow popups and try again` | [googleAuth.tsx:103](../../packages/web-wallet/src/features/paylink/googleAuth.tsx:103) | Popup blocker | ✅ already friendly (`failureCode` → `popup_blocked`) |
| 2.7 | `Google sign-in was cancelled` | [googleAuth.tsx:131](../../packages/web-wallet/src/features/paylink/googleAuth.tsx:131) | Popup closed / alive-beacon lapsed | ✅ already friendly (`signin_cancelled`) — should **not** show an error modal at all; a cancel isn't an error |
| 2.8 | `Google sign-in timed out — try again` | [googleAuth.tsx:135](../../packages/web-wallet/src/features/paylink/googleAuth.tsx:135) | 5-minute timeout | ✅ already friendly (`signin_timeout`) |
| 2.9 | `Google sign-in failed: {error}` | [googleAuth.tsx:117](../../packages/web-wallet/src/features/paylink/googleAuth.tsx:117) | Google returned `error=` or no `id_token` (bad `client_id`, unregistered `redirect_uri`, consent denied) | ✅ → "Google sign-in didn't complete." + keep the raw code in `detail` |
| 2.10 | `Google sign-in state mismatch — start over` | [googleAuth.tsx:120](../../packages/web-wallet/src/features/paylink/googleAuth.tsx:120) | CSRF guard tripped, or two sign-ins racing in different tabs | ✅ already friendly |

### 2c. JWT preparation

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 2.11 | `invalid jwt` | [email/utils.ts:371](../../packages/sdk/src/email/utils.ts:371) | `id_token` not 3 segments | ❌ report-only |
| 2.12 | `Provider did not mark the email as verified (email_verified is not true)` | [email/utils.ts:279](../../packages/sdk/src/email/utils.ts:279) | Unverified Google account | ✅ **high value** → "Google hasn't verified this email address, so it can't be used to claim." |
| 2.13 | `Public key not found for jwt` | [PublicKeyRegistry.ts:53](../../packages/sdk/src/email/PublicKeyRegistry.ts:53) | Google rotated its JWKs faster than the registry mirror | ✅ → "Couldn't verify Google's signing key — try again in a few minutes." |
| 2.14 | `Unexpected type in encoded JWT fields: {type}` | [email/utils.ts:115](../../packages/sdk/src/email/utils.ts:115) | Encoding bug | ❌ |

### 2d. In-browser zkJWT proving

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 2.15 | `zkJWT has no oracles — a foreign call means the wrong circuit` | [zkJwtProver.ts:72](../../packages/web-wallet/src/features/paylink/zkJwtProver.ts:72) | Wrong circuit artifact bundled | ❌ report-only |
| 2.16 | `zkJWT proof has N public inputs, expected M` | [zkJwtProver.ts:83](../../packages/web-wallet/src/features/paylink/zkJwtProver.ts:83) | Circuit/constant skew | ❌ report-only |
| 2.17 | `zkJWT proof too short: need N fields, got M` | [zkJwtProver.ts:92](../../packages/web-wallet/src/features/paylink/zkJwtProver.ts:92) | bb.js version skew | ❌ report-only |
| 2.18 | `zkJWT proof returned N public inputs; expected M` | [ZkJwtService.ts:134](../../packages/front-core/src/core/services/zkJwt/ZkJwtService.ts:134) | duplicate of 2.16, one layer up | ❌ |
| 2.19 | ACVM/bb WASM failures — OOM, `RuntimeError: memory access out of bounds`, WASM fetch 404 | `executeCircuit` / `UltraHonkBackend.generateProof` | Low-memory device, ad-blocker on the `.wasm`, multi-MB circuit JSON fetch failing | ✅ **high value** → "Proving failed on this device — try a desktop browser, or claim in the zk.money app." Today: a naked WASM trap string |
| 2.20 | JWT too long for the circuit's `BoundedVec` (silent `abiEncode`/execute failure) | [zkJwtProver.ts:69-73](../../packages/web-wallet/src/features/paylink/zkJwtProver.ts:69) | Google `id_token` exceeding `JWT_PAYLOAD_MAX_LEN` | ⚠️ no explicit guard — surfaces as an opaque ACVM error |

### 2e. Proof↔link mismatch

| # | Raw message | Thrown at | Real cause | Mappable? |
|---|---|---|---|---|
| 2.21 | `the Google account you signed in with does not match the email this link is locked to` | [emailClaim.ts:101](../../packages/web-wallet/src/features/paylink/emailClaim.ts:101) | Cache miss under the link's commitment after a successful prove — i.e. **wrong email** | ✅ **the single most likely email failure**, already friendly, just needs the right container (info, not "Unexpected error" + stack) |
| 2.22 | `zkJWT proof is bound to {addr}, not the claiming account` | [PaylinkService.ts:1163](../../packages/sdk/src/services/PaylinkService.ts:1163) | Cached proof from another account | ✅ → "Sign in again to re-prove for this account." |
| 2.23 | `vkey must have N fields` / `proof must have N fields` / `public_inputs must have N entries` | [EmailPaylinkProcessor.ts:90-101](../../packages/sdk/src/services/paylink/processors/EmailPaylinkProcessor.ts:90) | Stale cache from a previous circuit version | ✅ → evict + reprove; user-facing "Re-verifying your email…" |
| 2.24 | `zkProof is required for email ZK claim` | [EmailPaylinkProcessor.ts:88](../../packages/sdk/src/services/paylink/processors/EmailPaylinkProcessor.ts:88) | Unreachable from the UI | ❌ |

### 2f. OidcKeyRegistry — public asserts (fail at *public* simulation, after private proving)

`claim()` enqueues `assert_valid` as a view
([paylink_email/main.nr:146](../../packages/contracts/contracts/paylink/paylink_email/src/main.nr:146)).
These land **after** the user has already waited through a full zkJWT prove — the worst possible
time for an opaque error.

| # | Assert string | Source | Real cause | Mappable? |
|---|---|---|---|---|
| 2.25 | `registry paused` | [oidc_key_registry/main.nr:135](../../packages/contracts/contracts/oidc_key_registry/src/main.nr:135) | Guardian paused the registry | ✅ → "Email claims are temporarily disabled." |
| 2.26 | `invalid aud` | [main.nr:136](../../packages/contracts/contracts/oidc_key_registry/src/main.nr:136) | This build's Google `client_id` not in the on-chain allowlist | ✅ → "This app isn't authorized for email claims on this network." |
| 2.27 | `invalid jwk` | [main.nr:139](../../packages/contracts/contracts/oidc_key_registry/src/main.nr:139) | Google rotated keys; the on-chain JWK set is stale (or the cron hasn't run) | ✅ **high value** → "Google's signing keys just rotated — try again in a few minutes." |
| 2.28 | `stale zkJWT proof` | [main.nr:140](../../packages/contracts/contracts/oidc_key_registry/src/main.nr:140) | `iat + IAT_ALLOWED_DELAY < now` — a **cached proof aged out mid-claim**, or a slow prove | ✅ **high value** → "Your sign-in expired — sign in with Google again." (and evict the cache automatically) |
| 2.29 | Registry not registered in PXE (`registerContractWithName` rethrow) | [ContractService.ts:902](../../packages/contracts/src/services/ContractService.ts:902), called at [sponsoredPaylink.ts:445](../../packages/web-wallet/src/features/paylink/sponsoredPaylink.ts:445) | Registry contract missing/unresolvable. Note: `registerContractWithName` **returns silently** when the address is absent, so the failure surfaces later as a simulation error instead | ⚠️ → should fail fast with "Email claims aren't available on this network" |

---

## Stage 3 — creator reclaim (email links only, same screen)

Separate funnel (`showReportableError(e, "paylink:reclaim")`), same zero mapping.

| # | Raw message | Thrown at | Mappable? |
|---|---|---|---|
| 3.1 | `Only email-locked links are reclaimed this way` | [sponsoredPaylink.ts:493](../../packages/web-wallet/src/features/paylink/sponsoredPaylink.ts:493) | ❌ unreachable (CTA is email-gated) |
| 3.2 | `not the sender of the note` | [paylink_note/lib.nr:168](../../packages/contracts/contracts/libs/paylink_note/src/lib.nr:168) | ✅ → "Only the person who created this link can reclaim it." |
| 3.3 | `Timestamp mismatch.` (GT `until_claimable`) | [paylink_email/main.nr:168](../../packages/contracts/contracts/paylink/paylink_email/src/main.nr:168) | ✅ → "This link hasn't expired yet — you can't reclaim it until {date}." Currently the reclaim CTA gates on chain time with a **wall-clock fallback** ([LinkViewScreen.tsx:115](../../packages/web-wallet/src/features/paylink/LinkViewScreen.tsx:115)), so a skewed clock shows the button and then throws this |
| 3.4 | All of stage 1b–1f | shared | same as claim |

---

## Findings worth acting on (beyond copy)

1. **Two different failures share one string.** `Timestamp mismatch.` covers *not yet claimable*
   (1.27), *expired* (1.28), and *not yet expired* on reclaim (3.3). Mapping needs context from the
   call site — the message alone can't disambiguate. Cheapest fix: compare `until_claimable`
   against chain time in TS before submitting and throw a distinct error.

2. **The claim path has no deposit-spend resolver.**
   [sponsoredTeeOperation.ts:219](../../packages/sdk/src/services/sponsoredTeeOperation.ts:219)
   throws if the claim tx lazily consumes a pending L1→L2 deposit; `createSponsoredLink` calls
   `redeemPendingDeposits` first, `claimSponsoredLink` doesn't. A user who funded via
   `pnpm sandbox:fund-asserted` and then claims can hit this.

3. **`proveInBackground` can hang forever.**
   [ZkJwtService.ts:93](../../packages/front-core/src/core/services/zkJwt/ZkJwtService.ts:93)
   returns early when `_state === "proving"` **without invoking any callback**, and
   [emailClaim.ts:90](../../packages/web-wallet/src/features/paylink/emailClaim.ts:90) wraps it in a
   `new Promise` that only settles via `onComplete`/`onError`. A second claim attempt while the
   first is proving leaves the UI stuck on "Proving your email" with no error and no timeout.

4. **Cancellation is rendered as a crash.** 2.7 (`Google sign-in was cancelled`) shows "Unexpected
   error" + a stack trace + a Report button. Users cancelling a popup shouldn't be asked to file a
   report.

5. **`failureCode` mislabels 1.18.** `user account instance not registered in PXE` matches
   `/not registered in PXE/` → `contract_missing`, but the real cause is a missing account, not a
   missing contract. Add a pattern ahead of it.

6. **Every claim error is `unknown` in analytics.** Except 2.6/2.7/2.8, no claim-path message
   matches `FAILURE_PATTERNS`, so the funnel data can't tell an expired link from a TEE outage.

---

## The module

[`features/paylink/paylinkErrors.ts`](../../packages/web-wallet/src/features/paylink/paylinkErrors.ts)
separates classification from presentation:

```text
thrown value → normalizePaylinkFailure() → PaylinkFailure → presentPaylinkFailure()
```

`PaylinkFailure` is a discriminated union — `cancelled` (user backed out; nothing surfaced,
nothing recorded), `expected` (recognised, mapped copy), `unexpected` (unknown; generic safe copy,
raw message only behind Copy/Report). Presentation is a
`Record<MappedCode, { copy, report? }>` — exhaustively checked by TypeScript and the localization
seam. `showPaylinkError(e, flow, action)` composes the two and is the one call every paylink catch
block makes.

Design decisions, in feedback order:

- **The regex table is a compatibility adapter, not the architecture.** It normalizes layers with
  no stable error codes (Noir asserts, SDK, oxide TEE, Google, browser/WASM) and is quarantined in
  one file, revalidated when the vendor pin moves. The durable direction is stable codes at the
  producer — typed errors in owned TS layers, `PL_*` assert identifiers in the contracts. The
  contract half is a **redeploy-time change**: assert strings are baked into deployed classes, so
  renaming them moves class IDs (and, for zkJWT-adjacent circuits, vkeys).
- **Flow pinning** is what lets `Timestamp mismatch.` mean *"this link expired"* on a claim and
  *"it hasn't expired yet"* on a reclaim — and what stops `Existing nullifier` on a CREATE from
  being misread as an already-spent link (there it's a slot race).
- **Cancellations emit nothing** — no modal, no `action_failed`. This covers the Google popup
  string and any Error whose `.name === "AbortError"` (the wallet's cancel pipeline's stable
  signal).
- **Unknown errors never show their raw message as primary copy** — in a wallet it may carry
  URLs, addresses, or provider internals. Generic copy fronts; the raw cause stays reachable via
  Copy/Report, and inline `detail` is truncated (a failed PXE simulation appends a multi-KB
  context dump to `error.message`).
- **One classifier.** `PaylinkFailureCode` is a standalone closed set in `analytics.ts`; the old
  `failureCode()` fallback was removed so paylink labels have exactly one source.
- **Matching walks the `cause` chain** — SDK layers wrap with `cause`, and the outer message alone
  may carry none of the signal.

Guarded by [`test/paylinkErrors.test.ts`](../../packages/web-wallet/test/paylinkErrors.test.ts):
the flow-dependent splits, rule ordering vs the catch-all buckets, cause-chain walking,
AbortError-by-name, presentation exhaustiveness, and that a raw message never becomes user copy.

### Known caveats (from the adversarial sweep)

- **COOP severs the Google popup in production.** `vercel.json` sets
  `Cross-Origin-Opener-Policy: same-origin` site-wide (needed for SharedArrayBuffer proving), so
  the popup relay is localStorage-based by design; a relay failure surfaces as `signin_timeout`
  after 5 minutes, not as a distinct error.
- **`creatorRowFor` swallows every throw** and returns `null`
  ([sponsoredPaylink.ts:304](../../packages/web-wallet/src/features/paylink/sponsoredPaylink.ts:304)) —
  a storage read failure silently hides the Reclaim CTA from the creator.
- **`finishPaylinkRow` failure after submit discards the share link** on create: the tx is on
  chain, the catch treats it as a create failure
  ([sponsoredPaylink.ts:408](../../packages/web-wallet/src/features/paylink/sponsoredPaylink.ts:408)).
  Mapped to `tx_no_receipt` copy, but the row-write should be hardened separately.
- **Error reports POST the stack off-device** (`shareErrorReport.ts` slices 8 KB) — for a
  `SimulationError` that slice is the private-execution dump. Report-consent UX owns this; the
  mapping keeps it out of the *displayed* copy only.
