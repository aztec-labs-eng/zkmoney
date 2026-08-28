---
title: Fee Sponsorship
---

# Fee sponsorship

zk.money uses several fee-sponsorship mechanisms, but they are not interchangeable. ObsidionFPC is the mobile wallet's Aztec L2 fee payer for the App Attest flow and is **excluded from the current default build and deploy** (section 1); ClaimFPC is the web wallet's claim-gated Aztec L2 transaction entrypoint; the account-service paymaster sponsors ERC-4337 operations on L1 during onboarding; and SponsorFPC is an unrestricted Aztec L2 fee payer reserved for development and sandbox use.

| Mechanism | Layer and client | Eligibility and scope | Production role |
| --- | --- | --- | --- |
| ObsidionFPC | Aztec L2; mobile wallet | A recursive proof of an Apple App Attest certificate chain, built with circuit components adapted from zkPassport, plus a per-transaction Schnorr approval | Legacy deployments only; newly generated profiles omit it, leaving mobile without a fee payer |
| ClaimFPC | Aztec L2; web wallet | An L1 NameClaim creates a per-account subscription; later batches consume a use from that subscription and every dispatched call must satisfy an immutable Merkle policy | Web fee payment |
| L1 onboarding paymaster | Ethereum L1; account-service | A gated ERC-4337 `PackedUserOperation`; production uses Pimlico's verifying paymaster and bundler | Gasless L1 account onboarding and allowed account updates; not an Aztec FPC |
| SponsorFPC | Aztec L2; simulator and explicit development mode | No credential, quota, call policy, or fee ceiling in the contract | Development and sandbox only; never a production sponsorship policy |

`oidc-jwk-cron` uses the password-gated PasswordFPC to pay for OidcKeyRegistry updates, and on testnet+ PasswordFPC also pays for the contract deploy itself — bootstrapped ahead of the deploy graph so the deploy admin, a governance key, never holds fee juice (DESIGN.md §5.2). PasswordFPC is otherwise outside the scope of this document. See the [JWK cron fee setup](../../packages/backend/oidc-jwk-cron/jwk-cron.ts#L113) and [PasswordFPC contract](../../packages/contracts/contracts/fee_paying/password_fpc/src/main.nr).

These files show how each mechanism is used: [mobile fee-service setup](../../packages/mobile/wallet-mobile/src/contexts/FeeServiceContext.tsx), [web ClaimFPC onboarding](../../packages/web-wallet/src/features/onboarding/accountSetup.ts), the [account-service paymaster](../../packages/backend/account-service/src/services/paymaster/paymaster_service.ts), and the [SponsorFPC contract](../../packages/contracts/contracts/fee_paying/sponsor_fpc/src/main.nr).

## 1. ObsidionFPC: mobile App Attest sponsorship

> **Excluded from the current default build and deploy.** `obsidion_fpc` and the `app_attest_chain` circuit are both excluded from the default contract build and no deploy step publishes the FPC, so newly generated profiles omit it and mobile cannot pay L2 fees against such a deployment. That includes sandbox `USE_SPONSOR_FPC` mode, because `getDefaultSendOptions` resolves the ObsidionFPC address before it reaches `SimulatorFeeProvider`. Profile versions published earlier are immutable and still carry their shipped addresses — `staging-v4` and `staging-v5` both do. Mobile is deprioritized and gets a replacement FPC when it resumes. The sources and the TypeScript binding remain in the tree. Reviving the runtime path takes `pnpm build-contracts -c obsidion_fpc -c app_attest_chain`, plus restoring by hand: `src/artifacts/lazy/obsidion_fpc.ts`, its `HARDCODED_ARTIFACT_IMPORTS` entry, and the v5 manifest import in mobile's `appAttestCircuit.ts`. Fresh App Attest enrollment is unsupported on v5 meanwhile — including against `staging-v5`, which still publishes an ObsidionFPC address. The rest of this section describes that source.

### 1.1 Entrypoint and call topology

ObsidionFPC exposes one sponsorship entrypoint, `fee_entrypoint_sponsor_zk`. It is a private fee-payment call attached to a normal account transaction: the user's account remains the transaction entrypoint and ObsidionFPC becomes the fee payer. The contract does not contain an FPC-as-entrypoint dispatcher. See [ObsidionFPC `main.nr`](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L103) and the SDK's [`ZKAppAttestFeePaymentMethod`](../../packages/sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.ts#L14).

```noir
fn fee_entrypoint_sponsor_zk(
    cert_chain_vkey: [Field; 115],
    cert_chain_proof: [Field; 458],
    grumpkin_pk_x: Field,
    grumpkin_pk_y: Field,
    root_ca_hash: Field,
    tpk_m_hash: Field,
    signature: [Field; 4],
    date: u64,
    tx_index: u16,
)
```

The on-chain proof size is exactly **458 fields**, and the verification key is 115 fields. The signature string, contract constants, and SDK payload encoding agree on those sizes. See [ObsidionFPC proof constants and signature](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L31) and [SDK proof conversion](../../packages/sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.ts#L31).

### 1.2 What the App Attest proof establishes

Enrollment generates and caches a recursive proof of the Apple App Attest certificate chain. The circuit verifies the root-to-intermediate and intermediate-to-credential signatures and binds four public outputs: `[grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash]`. The reusable App Attest circuit code is vendored and adapted from zkPassport's circuits. Here, “zkPassport” refers to the source of the circuit code, not a separate user credential or a second ObsidionFPC entrypoint. See the [App Attest circuit](../../packages/contracts/circuits/app_attest_chain/src/main.nr), [adapted zkPassport library](../../packages/contracts/contracts/libs/app_attest_chain/src/lib.nr), and [mobile enrollment service](../../packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts#L1).

The contract checks only the certificate chain, public outputs, registered key, trusted root and vkey, curve, signature, freshness, quota, and replay protection implemented in the cited code.

`computeAppAttestVkeyHash()` computes the mobile verification-key hash from the 115 bundled key fields with Poseidon2. It caches the result in memory, stores it with the cached proof, and invalidates stale caches when the computed hash changes. ObsidionFPC independently hashes the vkey supplied to the entrypoint and compares it with the delayed trusted config. See [`appAttestCircuit.ts`](../../packages/mobile/wallet-mobile/src/platform/appAttest/appAttestCircuit.ts#L36), [`SponsorZkService` cache validation](../../packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts#L212), and [ObsidionFPC vkey verification](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L131).

### 1.3 Per-transaction approval, date window, quota, and replay protection

For each transaction, the derived Grumpkin key signs a domain-separated Poseidon2 hash of `(date, tx_index, tpk_m_hash)`. ObsidionFPC verifies that signature, checks that the proof's `tpk_m_hash` equals the sending account's registered tagging-key hash, and pushes a nullifier over the same day/index/account binding so the approval cannot be replayed. See [ObsidionFPC verification](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L125) and the [shared FPC approval library](../../packages/contracts/contracts/libs/fpc/src/lib.nr#L87).

The date check is a **plus/minus one-hour midnight-skew window**, not strict equality with the block's UTC date:

- The anchor block's UTC date is accepted throughout the day.
- Tomorrow's date is accepted only during the final hour of the anchor day.
- Yesterday's date is accepted only during the first hour of the anchor day.
- Transaction expiration is capped at the earlier of one hour after the anchor or the end of the anchor day.

The shared implementation is [`assert_fresh_day_window`](../../packages/contracts/contracts/libs/fpc/src/lib.nr#L41), with boundary coverage in [`freshness.nr`](../../packages/contracts/contracts/libs/fpc/src/tests/freshness.nr).

`MAX_DAILY_TX` is **100**, so the valid zero-based indices are 0 through 99. The Noir circuit rejects `tx_index >= 100`; the mobile service mirrors the same value, advances its stored index, and refuses to create another payment method once the quota is exhausted. See [`MAX_DAILY_TX`](../../packages/contracts/contracts/libs/fpc/src/lib.nr#L10), [`MAX_DAILY_SPONSOR_ZK_TX`](../../packages/mobile/wallet-mobile/src/platform/appAttest/appAttestConstants.ts#L44), and [the mobile counter](../../packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts#L186).

### 1.4 Fee limits, failure behavior, and configuration

ObsidionFPC reads one delayed configuration containing `max_fee`, `trusted_vkey`, and `trusted_root`. Before proving can succeed it computes the transaction's maximum possible fee from the declared DA and L2 gas limits and rejects values above `max_fee`. The admin can schedule whole-config updates through the three setters; they activate after the one-hour delay. See [ObsidionFPC storage and setters](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L37) and [private fee-cap enforcement](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L225).

There is no fee-token fallback. Missing enrollment, a missing or stale cached proof, quota exhaustion, or any other provider failure leaves no payment method; `ClientFeeService` then throws `FeeUnavailableError` with reason `sponsor-zk-unavailable` (or `feeService-not-configured` when no provider is installed). The transaction does not fall back to paying fees in USDC or another token. See [`ClientFeeService`](../../packages/sdk/src/services/ClientFeeService.ts#L19) and [`SponsorZkFeeProvider`](../../packages/mobile/wallet-mobile/src/platform/fees/SponsorZkFeeProvider.ts#L17).

### 1.5 Mobile lifecycle

On a supported device, enrollment creates the App Attest key and attestation, generates the certificate-chain proof on the native prover, and caches the 115-field vkey, proof, four public inputs, and computed vkey hash. Later transactions reuse that proof and add a fresh day/index Schnorr approval. App startup clears an interrupted enrollment or proof from a different circuit version so enrollment can run again. See [`SponsorZkService`](../../packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts) and [`ZKAppAttestFeePaymentMethod`](../../packages/sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.ts).

## 2. ClaimFPC: web claim-gated sponsorship

ClaimFPC is the web wallet's FPC and transaction entrypoint. Transactions are sent with `from: NO_FROM`; ClaimFPC validates a batch, becomes the fee payer, and dispatches the allowed private calls. Its configuration is immutable, so changing the eligibility configuration, quota parameters, SIPA pins, fee prices, or policy root requires deployment and funding of a new instance. See [ClaimFPC contract overview and storage](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L8) and [ClaimFPC config](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L36).

ClaimFPC has exactly two sponsorship entrypoints:

1. `subscribe_with_name_claim` verifies eligibility, creates the account's subscription note, pays for the first batch, and dispatches it.
2. `sponsor` consumes an existing subscription use, pays for a later batch, and dispatches it.

The SDK builds those payloads in [`claimSponsoredCall.ts`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L419), and the web wallet decides whether the current ClaimFPC instance needs a subscription in [`accountSetup.ts`](../../packages/web-wallet/src/features/onboarding/accountSetup.ts#L71).

### 2.1 `subscribe_with_name_claim`

The first entrypoint verifies two signatures. The configured domain owner must have signed the L1 `NameClaim` for the CREATE2-derived OxideAccount, and the bootstrap key must sign a binding to the specific L2 user address. A nullifier keyed by the derived L1 account permits one subscription per claimed account in that ClaimFPC/rollup instance. The entrypoint inserts a private `SubscriptionNote`, makes ClaimFPC the fee payer, ends setup, and dispatches the first whitelisted batch. ClaimFPC does not initialize the account itself. The client may include the account's whitelisted setup call in the same batch. See [`subscribe_with_name_claim`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L94) and [`buildClaimSubscribePayload`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L419).

### 2.2 General `sponsor` batches

After subscription, `sponsor` is the general fee-sponsorship entrypoint. It accepts up to four private calls, consumes one subscription use for the transaction, applies the batch's policy-derived fee ceiling, sets a one-hour expiration, becomes the fee payer, and dispatches the calls in order. A batch consumes one quota use regardless of how many allowed calls it carries. Public calls, an empty primary call, a non-top-level invocation, a missing subscription, an invalid policy witness, or an excessive declared fee are rejected. See [`sponsor`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L199), [entrypoint preamble and dispatch](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L339), and [SDK batch construction](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L380).

### 2.3 Per-account quota and refill

Production deployment config sets `max_daily_tx` to **100** and `refill_period` to **86,400 seconds**. The initial `subscribe_with_name_claim` transaction consumes the first use, so its inserted note starts with 99 remaining uses. Every later `sponsor` transaction pops the account's note and either decrements it or, if it is exhausted and at least one refill period has elapsed since `refilled_at`, refills it to 99 after consuming the current transaction. If uses remain, elapsed time alone does not reset the note; the existing allowance continues to decrement. See [production ClaimFPC constants](../../packages/backend/src/claimFpcConfig.ts#L60), [first-use insertion](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L176), and [`refresh_subscription_note`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr#L17).

Each deployed ClaimFPC instance stores an account's quota in its subscription note. `has_subscription` distinguishes an absent note from an exhausted note, while `get_subscription_uses` reports zero for either case; clients must not try to subscribe again merely because remaining uses are zero. See [ClaimFPC subscription utilities](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L415).

### 2.4 Immutable 64-leaf sponsorable-call policy

Every non-empty call needs a six-sibling inclusion proof in a fixed depth-6, 64-leaf Poseidon2 Merkle tree whose root is stored in ClaimFPC's immutable config. Each policy leaf describes one sponsorable private function call as `(kind, target, selector, max_fee)`. The `kind` field selects how ClaimFPC checks the call target:

- `BY_ADDRESS` (`kind = 1`): `target` is an exact Aztec contract address. The call's address and function selector must match the leaf. This is used for a specific deployed contract, such as the configured token contract.
- `BY_CLASS` (`kind = 2`): `target` is a contract class ID. The caller supplies the class ID, salted initialization hash, and public keys. ClaimFPC derives the contract instance address from that data and requires it to equal the call's address. The function selector must also match the leaf. This allows sponsorship of separate instances of the same class, such as paylink contracts and user account contracts.
- `BY_SELF` (`kind = 3`): the leaf's `target` is zero, and the call's address must be the ClaimFPC address. The function selector must match the leaf. The kind is retained in-circuit for ClaimFPC's own `#[only_self]` functions, but the shipped policy currently has no `BY_SELF` entry.

The contract rejects public calls and sums the matched leaves' marginal fee ceilings with its fixed entrypoint overhead to cap the batch. See [Noir policy definitions and verifier](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L10), [TypeScript tree builder](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L22), and [deployed policy construction](../../packages/backend/src/claimFpcConfig.ts#L163).

The public policy manifest is not trusted by itself: the SDK parses it, rebuilds the tree, and rejects it unless the computed root matches the declared root; the on-chain inclusion proof must then match the immutable root. Cross-language and malformed-policy tests are in [`claimFpcPolicy.test.ts`](../../packages/sdk/test/feePaymentMethod/claimFpcPolicy.test.ts).

### 2.5 Subscription-gated SIPA self-broadcast

ClaimFPC contains no SIPA code. The self-broadcast is a plain whitelisted call to the deployed `SIPABroadcaster` contract's `broadcast_sipa` — a `BY_ADDRESS` policy leaf targeting the broadcaster address, exactly like the token's `transfer`. The broadcaster's function is permissionless (no msg_sender gate, no authwit, no nullifier), so the leaf needs no class witness and no signature; the ClaimFPC entrypoint only pays. A first web receive can include account setup, `subscribe_with_name_claim`, and the SIPA broadcast in one transaction; later broadcasts use `sponsor`. The web implementation is in [`sipaGateway.ts`](../../packages/web-wallet/src/features/deposit/sipaGateway.ts#L10); the call is built through the ordinary typed contract-call path.

No separate user signature authorizes the broadcast. Authorization comes from the policy witness and the dispatching entrypoint's gate: an existing subscription for `sponsor`, or NameClaim eligibility for `subscribe_with_name_claim` on the first transaction. Nothing dedups re-broadcasts of the same resolution — identical notes are deduplicated client-side by the discovery/store layers. See [`claimFpcSipaBroadcast.test.ts`](../../packages/sdk/test/fpc/claimFpcSipaBroadcast.test.ts).

A SIPA broadcast consumes one use from the account's ClaimFPC quota, like any other sponsored batch. A deployment omits the broadcaster's policy entry only by failing the SIPA-pin resolution, which fails the deploy loudly. See [deployment-time SIPA policy construction](../../packages/backend/src/claimFpcConfig.ts#L270).

## 3. Other sponsorship mechanisms

### 3.1 L1 onboarding paymaster

The account-service paymaster handles Ethereum L1 ERC-4337 `PackedUserOperation`s for the OxideAccount onboarding flow. It is not an Aztec fee-paying contract and does not share ObsidionFPC or ClaimFPC entrypoints, proofs, quotas, or policies. Production selects Pimlico's verifying paymaster and bundler when `OXIDE_ACCOUNT_PIMLICO_API_KEY` is configured. The self-hosted OxidePaymaster and raw-key bundler are for development, anvil, and sandbox environments only. See [account-service configuration](../../packages/backend/account-service/src/config.ts#L1), [paymaster selection](../../packages/backend/account-service/src/services/paymaster/paymaster_service.ts#L1), and [sponsored-operation allowlist](../../packages/backend/account-service/src/services/opAllowlist.ts).

### 3.2 SponsorFPC

SponsorFPC is unrestricted: its private and public fee entrypoints only set the contract as fee payer and end setup. It has no attestation verification, NameClaim eligibility, daily counter, Merkle call policy, or max-fee assertion. The mobile wallet selects it automatically on the simulator or when `EXPO_PUBLIC_USE_SPONSOR_FPC=true` is explicitly set, bypassing App Attest enrollment — but that selection is unreachable on a profile without an ObsidionFPC address, because `getDefaultSendOptions` resolves that address before consulting the provider (section 1). SponsorFPC is for development and sandbox use only, not as a production fallback. See [SponsorFPC](../../packages/contracts/contracts/fee_paying/sponsor_fpc/src/main.nr), [mobile development flag](../../packages/mobile/wallet-mobile/src/config.ts#L81), and [fee-service selection](../../packages/mobile/wallet-mobile/src/contexts/FeeServiceContext.tsx#L26).

## 4. Verification map

| Invariant | Authoritative implementation | Existing coverage |
| --- | --- | --- |
| ObsidionFPC has one 115-field-vkey/458-field-proof sponsor entrypoint | [`obsidion_fpc/src/main.nr`](../../packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr#L31) | [`sponsorZk.integration.test.ts`](../../packages/backend/test/fpc/ObsidionFPC/sponsorZk.integration.test.ts) (skipped; needs `pnpm build-contracts -c obsidion_fpc`) |
| App Attest quota is 100 and date freshness allows the one-hour midnight skew | [`libs/fpc/src/lib.nr`](../../packages/contracts/contracts/libs/fpc/src/lib.nr#L10) | [`happyPath.nr`](../../packages/contracts/contracts/libs/fpc/src/tests/happyPath.nr), [`freshness.nr`](../../packages/contracts/contracts/libs/fpc/src/tests/freshness.nr) |
| Mobile computes the bundled vkey hash and throws when sponsorship is unavailable | [`appAttestCircuit.ts`](../../packages/mobile/wallet-mobile/src/platform/appAttest/appAttestCircuit.ts#L60), [`ClientFeeService.ts`](../../packages/sdk/src/services/ClientFeeService.ts#L19) | Cache mismatch behavior is implemented in [`SponsorZkService.ts`](../../packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts#L212) |
| ClaimFPC subscription, sponsorship, quota consumption, and refill | [`claim_fpc/src/main.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr#L94), [`notes.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr) | [`claimFpc.test.ts`](../../packages/sdk/test/fpc/claimFpc.test.ts) |
| ClaimFPC fixed depth-6/64-leaf policy | [`claim_fpc/src/config.nr`](../../packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr#L10), [`claimSponsoredCall.ts`](../../packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts#L22) | [`claimFpcPolicy.test.ts`](../../packages/sdk/test/feePaymentMethod/claimFpcPolicy.test.ts) |
| Subscription-gated SIPA self-broadcast is a `BY_ADDRESS` call to the SIPABroadcaster that consumes one quota use | [`claimFpcConfig.ts`](../../packages/backend/src/claimFpcConfig.ts#L270) | [`claimFpcSipaBroadcast.test.ts`](../../packages/sdk/test/fpc/claimFpcSipaBroadcast.test.ts) |
