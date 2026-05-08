# Obsidion Wallet: Contract & Function Usage Map

Complete inventory of all Aztec (Noir) contracts and their functions that are called from the
mobile app, traced through the full stack: **Mobile UI -> front-core -> SDK -> Contract**.

---

## Summary


| Contract                  | Functions Called from Mobile                                                                                                                                                   | Layer                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| ObsidionAccountAlpha      | `entrypoint`, `entrypoint_with_intent`, `entrypoint_setup`, `entrypoint_setup_with_intent`, `verify_private_authwit`, `enable_key`, `recover_account`, `recover_account_setup` | SDK (account)                 |
| ObsidionToken (USDC)      | `transfer_private_to_private`, `mint_to_private`, `burn_private`, `balance_of_private`, `name`, `symbol`, `decimals`                                                           | SDK (TokenService)            |
| ObsidionTokenBridge       | `drip_to_private`, `exit_to_l1_private`                                                                                                                                        | SDK (TokenBridgeService)      |
| ObsidionFPC               | `fee_entrypoint_sponsor_zk`, `fee_entrypoint_quote`                                                                                                                            | SDK (fee payment methods)     |
| SponsorFPC                | `fee_entrypoint_private`, `fee_entrypoint_public`                                                                                                                              | SDK (fee payment methods)     |
| PaylinkDirect             | `deposit`, `claim`, `refund_pre_claim`, `refund_post_claim`                                                                                                                    | SDK (PaylinkService)          |
| PaylinkEmail              | `deposit`, `claim`, `refund_pre_claim`, `refund_post_claim`                                                                                                                    | SDK (PaylinkService)          |
| PaylinkTwitter            | `deposit`, `claim`, `refund_pre_claim`, `refund_post_claim`                                                                                                                    | SDK (PaylinkService)          |
| PaylinkZKPName            | `deposit`, `claim`, `refund_pre_claim`, `refund_post_claim`                                                                                                                    | SDK (PaylinkService)          |
| IdentityRegistry          | `verify_zkID`, `remove_zkID_with_address`, `is_valid_zkID`, `get_zkID_from_address`, `get_address_from_zkID`, `is_valid_address`                                               | SDK (IdentityRegistryService) |
| EmailRegistry             | `is_valid_jwk`, `is_aud_allowed`, `get_associated_address`                                                                                                                     | SDK (EmailRegistryService)    |
| FeeJuice (Aztec built-in) | `check_balance`                                                                                                                                                                | SDK (helper/empty tx)         |


**Not called from mobile** (backend-only or unused):

- `Deposit` contract (`deposit_private`, `shield_with_commitment`, `complete_shield`) — not referenced in SDK/mobile
- `Token` (WonderlandToken / ERC-4626 vault) — has 80+ functions, none called from mobile currently
- `EmailRegistry` admin functions (`add_jwk`, `remove_jwk`, `add_aud`, `remove_aud`, `add_email`, `change_email`, `remove_email`) — called from backend only

---

## Detailed Breakdown by User Action

### 1. Every Transaction (Account Entrypoint)

Every transaction the user initiates goes through the account contract's entrypoint. The
`ObsidionAccountEntrypoint` in the SDK selects the appropriate variant based on context.

**Contract:** `ObsidionAccountAlpha` (WebAuthn P256) or `ObsidionAccountAlphaTest` (ECDSA K256, test mode)


| Function                       | When Used                                                               |
| ------------------------------ | ----------------------------------------------------------------------- |
| `entrypoint`                   | Standard transaction (no intents, account already initialized)          |
| `entrypoint_with_intent`       | Transaction with intent hashes (e.g., paylink with authwit)             |
| `entrypoint_setup`             | First transaction after account creation (registers signing key)        |
| `entrypoint_setup_with_intent` | First transaction with intents                                          |
| `verify_private_authwit`       | Verifying authorization witnesses (called internally by Aztec protocol) |


**SDK files:**

- `packages/sdk/src/obsidion/alpha/account/ObsidionAccountEntrypoint.ts` — selects entrypoint variant
- `packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts` — wraps execution payload

**Mobile trigger:** Every user action that submits a transaction.

---

### 2. Send Tokens (Private Transfer)

**User action:** Tap contact -> Enter amount -> Confirm Send

**Contract:** `ObsidionToken` (the USDC token contract, or any registered token)


| Function                                               | Purpose                                  |
| ------------------------------------------------------ | ---------------------------------------- |
| `transfer_private_to_private(from, to, amount, nonce)` | Transfer tokens between private balances |


**Call chain:**

```
wallet-mobile/src/hooks/usePaymentFlow.ts       handleConfirmSend()
  -> front-core/src/hooks/useTokenAction.ts      sendToken()
    -> sdk/src/services/TokenService.ts           sendToken() -> .methods.transfer_private_to_private()
```

**SDK file:** `packages/sdk/src/services/TokenService.ts:179`

---

### 3. Get Balance / Token Info

**User action:** Home screen load, account switch, refresh

**Contract:** `ObsidionToken`


| Function                    | Purpose                                              |
| --------------------------- | ---------------------------------------------------- |
| `balance_of_private(owner)` | Read private token balance (unconstrained/simulated) |
| `name()`                    | Read token name                                      |
| `symbol()`                  | Read token symbol                                    |
| `decimals()`                | Read token decimals                                  |


**SDK file:** `packages/sdk/src/services/TokenService.ts:107-131`

---

### 4. Faucet / Drip (Get Test Tokens)

**User action:** Add Funds -> Faucet button

**Contract:** `ObsidionTokenBridge`


| Function                  | Purpose                                    |
| ------------------------- | ------------------------------------------ |
| `drip_to_private(amount)` | Mint test tokens to user's private balance |


**Call chain:**

```
wallet-mobile/src/components/AddFundsSheetNative.tsx   handleFaucetTap()
  -> front-core/src/hooks/useFaucetFlow.ts              requestFaucet()
    -> front-core/src/hooks/useFaucet.ts                 getFaucet()
      -> sdk/src/services/TokenBridgeService.ts           dripToken() -> .methods.drip_to_private()
```

**SDK file:** `packages/sdk/src/services/TokenBridgeService.ts:83`

---

### 5. Withdraw (L2 -> L1)

**User action:** Withdraw -> Enter L1 address + amount -> Confirm

**Contracts:** `ObsidionTokenBridge` + `ObsidionToken` (for burn authwit)


| Function                                                | Contract            | Purpose                                         |
| ------------------------------------------------------- | ------------------- | ----------------------------------------------- |
| `burn_private(from, amount, nonce)`                     | ObsidionToken       | Authwit: authorize bridge to burn user's tokens |
| `exit_to_l1_private(l1Recipient, amount, authwitNonce)` | ObsidionTokenBridge | Initiate L2->L1 withdrawal                      |


**Call chain:**

```
wallet-mobile/src/hooks/useWithdrawFlow.ts           submit()
  -> sdk/src/services/TokenBridgeService.ts            exitToL1Private()
    -> sdk/src/services/TokenService.ts                 constructBurnCallAuthwit() -> burn_private authwit
    -> bridge.methods.exit_to_l1_private()
```

**SDK file:** `packages/sdk/src/services/TokenBridgeService.ts:136`

---

### 6. Deposit (L1 -> L2)

**User action:** Add Funds -> WalletConnect -> Send from L1 wallet

**No direct L2 contract call from mobile.** The mobile app sends an L1 ERC20 transfer via
WalletConnect. The backend `bridge-relayer` sweeps deposits and claims on L2.

---

### 7. Create Paylink

**User action:** Send Funds Link -> Enter amount -> Create

**Contracts:** Paylink escrow contract + `ObsidionToken` (for transfer authwit)


| Function                                                 | Contract                            | Purpose                                          |
| -------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| `transfer_private_to_private(sender, escrow, amount, 0)` | ObsidionToken                       | Authwit: authorize escrow to pull tokens         |
| `deposit(amount, ...)`                                   | PaylinkDirect/Email/Twitter/ZKPName | Initialize escrow with tokens + claim conditions |


Paylink types and their `deposit` signatures:


| Type           | Constructor Args                                       |
| -------------- | ------------------------------------------------------ |
| PaylinkDirect  | `(amount, from_claimable, until_claimable)`            |
| PaylinkEmail   | `(amount, emailhash, from_claimable, until_claimable)` |
| PaylinkTwitter | `(amount, user_hash, from_claimable, until_claimable)` |
| PaylinkZKPName | `(amount, name_hash, from_claimable, until_claimable)` |


**Call chain:**

```
wallet-mobile/src/components/SendFundsLinkNative.tsx    create paylink
  -> front-core/src/hooks/usePaylink.ts                  createDirectPaylink()
    -> sdk/src/services/PaylinkService.ts                 createPaylinkContract()
      -> tokenService.constructTransferCallAuthwit()       transfer authwit
      -> contract.methods.deposit!(...)                    escrow deposit
```

**SDK file:** `packages/sdk/src/services/PaylinkService.ts:385`

---

### 8. Claim Paylink

**User action:** Open paylink URL -> Tap Claim

**Contract:** Paylink escrow contract (type-specific claim)


| Paylink Type | Claim Function                                                                        | Claim Args                     |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------ |
| Direct       | `claim()`                                                                             | (none)                         |
| Email        | `claim(vkey, proof, caller, emailHash, preEmailHash, audHash, iat, jwkId)`            | zkJWT proof of email ownership |
| Twitter      | `claim(pubKeyX, pubKeyY, hash, sig, requestUrl, allowedUrl, dataHash, plainJson, id)` | zkTLS attestation              |
| ZKPName      | `claim(circuitInputs)`                                                                | zkPassport name proof          |


Pre-claim step: `offchain_receive` (simulated, consumes the encrypted note from the paylink).

**Call chain:**

```
wallet-mobile/src/components/ClaimPaylinkNative.tsx      claim paylink
  -> front-core/src/hooks/usePaylink.ts                   claimDirectPaylink()
    -> sdk/src/services/PaylinkService.ts                  claimPaylink()
      -> contract.methods.offchain_receive!(...)            consume note
      -> sdk/src/services/paylink/claimServices/*           .methods.claim!(...)
```

**SDK files:**

- `packages/sdk/src/services/paylink/claimServices/PaylinkDirectClaimService.ts:35`
- `packages/sdk/src/services/paylink/claimServices/PaylinkEmailClaimService.ts:37`
- `packages/sdk/src/services/paylink/claimServices/PaylinkTwitterClaimService.ts:41`
- `packages/sdk/src/services/paylink/claimServices/PaylinkZKPNameClaimService.ts:37`

---

### 9. Refund Paylink

**User action:** Tap Refund on unclaimed paylink

**Contract:** Paylink escrow contract


| Function              | When Used                                       |
| --------------------- | ----------------------------------------------- |
| `refund_pre_claim()`  | During grace period (before claim window opens) |
| `refund_post_claim()` | After claim window expires                      |


**SDK file:** `packages/sdk/src/services/PaylinkService.ts:324-326`

---

### 10. Fee Payment (Transparent to User)

Every transaction includes a fee payment call. The fee method is selected automatically by
`ClientFeeService` with the following priority:


| Priority      | Method    | Contract    | Function                    | Mechanism                                   |
| ------------- | --------- | ----------- | --------------------------- | ------------------------------------------- |
| 1 (default)   | SponsorZk | ObsidionFPC | `fee_entrypoint_sponsor_zk` | App Attest ZK proof, free (up to 20 tx/day) |
| 2 (fallback)  | Quote     | ObsidionFPC | `fee_entrypoint_quote`      | USDC payment via signed backend quote       |
| 3 (simulator) | FeeJuice  | SponsorFPC  | `fee_entrypoint_private`    | Dev/simulator only                          |


**Fee payment method files:**

- `packages/sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.ts` — `fee_entrypoint_sponsor_zk`
- `packages/sdk/src/feePaymentMethod/quote_fee_payment_method.ts` — `fee_entrypoint_quote`
- `packages/sdk/src/feePaymentMethod/obsidion_feepayment_method.ts` — `fee_entrypoint_private`
- `packages/sdk/src/feePaymentMethod/private_fee_payment_method.ts` — `fee_entrypoint_private`
- `packages/sdk/src/feePaymentMethod/public_fee_payment_method.ts` — `fee_entrypoint_public`

**Mobile wiring:** `packages/mobile/wallet-mobile/src/contexts/FeeServiceContext.tsx`

---

### 11. Account Recovery

**User action:** Recovery flow (restore account with master keys)

**Contract:** `ObsidionAccountAlpha`


| Function                                                                                                        | When Used                                    |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `recover_account(fee_method, fee_call, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo, new_pub_key_x, new_pub_key_y)` | Re-key an already-initialized account        |
| `recover_account_setup(...)`                                                                                    | Re-key + initialize an uninitialized account |


**Call chain:**

```
front-core/src/hooks/useAccount.ts                     recoverAccount()
  -> sdk/src/obsidion/alpha/account/recovery.ts          buildRecoverAccountTxRequest()
```

**SDK file:** `packages/sdk/src/obsidion/alpha/account/recovery.ts:216-222`

---

### 12. Identity Registry (zkPassport)

**User action:** Verify identity with zkPassport

**Contract:** `IdentityRegistry`


| Function                                                | Purpose                                       |
| ------------------------------------------------------- | --------------------------------------------- |
| `verify_zkID(proofData, zk_id, add=true, remove=false)` | Register zkPassport identity                  |
| `verify_zkID(proofData, zk_id, add=false, remove=true)` | Remove identity with proof                    |
| `remove_zkID_with_address()`                            | Remove identity by address (no proof needed)  |
| `is_valid_zkID(zkID)`                                   | Check if a zkID is registered (view)          |
| `get_zkID_from_address(address)`                        | Lookup zkID by Aztec address (view)           |
| `get_address_from_zkID(zkID)`                           | Lookup address by zkID (view)                 |
| `is_valid_address(address)`                             | Check if address has a registered zkID (view) |


**SDK file:** `packages/sdk/src/services/IdentityRegistryService.ts`

---

### 13. Email Registry (Read-Only from Mobile)

**User action:** Email paylink verification lookups

**Contract:** `EmailRegistry`


| Function                            | Purpose                                      |
| ----------------------------------- | -------------------------------------------- |
| `is_valid_jwk(jwkId)`               | Check if a JWK signing key is trusted (view) |
| `is_aud_allowed(audHash)`           | Check if an audience claim is allowed (view) |
| `get_associated_address(emailHash)` | Lookup Aztec address by email hash (view)    |


**SDK file:** `packages/sdk/src/services/EmailRegistryService.ts`

Note: Admin functions (`add_jwk`, `remove_jwk`, `add_aud`, `remove_aud`, `add_email`, etc.) are
only called from the backend `email-registry` service, not from mobile.

---

### 14. Empty Transaction (Utility)

**Contract:** `FeeJuice` (Aztec built-in)


| Function           | Purpose                                             |
| ------------------ | --------------------------------------------------- |
| `check_balance(0)` | No-op transaction used to advance state or sync PXE |


**SDK file:** `packages/sdk/src/utils/helper.ts:122`

---

## Contract Inventory: All Noir Contracts


| #   | Contract                 | Source Path                           | External Functions | Used from Mobile?     |
| --- | ------------------------ | ------------------------------------- | ------------------ | --------------------- |
| 1   | ObsidionAccountAlpha     | `contracts/alpha/alpha_account/`      | 9                  | Yes (every tx)        |
| 2   | ObsidionAccountAlphaTest | `contracts/alpha/alpha_account_test/` | 9                  | Yes (test mode)       |
| 3   | Deposit                  | `contracts/deposit/`                  | 3                  | No                    |
| 4   | EmailRegistry            | `contracts/email_registry/`           | 15                 | Partial (3 read-only) |
| 5   | ObsidionFPC              | `contracts/fee_paying/obsidion_fpc/`  | 8                  | Yes (fee payment)     |
| 6   | SponsorFPC               | `contracts/fee_paying/sponsor_fpc/`   | 4                  | Yes (simulator fee)   |
| 7   | IdentityRegistry         | `contracts/identity_registry/`        | 9                 | Yes                   |
| 8   | ObsidionToken            | `contracts/obsidion_token/`           | 9                  | Yes                   |
| 9   | PaylinkDirect            | `contracts/paylink/paylink_direct/`   | 4                  | Yes                   |
| 10  | PaylinkEmail             | `contracts/paylink/paylink_email/`    | 4                  | Yes                   |
| 11  | PaylinkTwitter           | `contracts/paylink/paylink_twitter/`  | 4                  | Yes                   |
| 12  | PaylinkZKPName           | `contracts/paylink/paylink_zkp_name/` | 4                  | Yes                   |
| 13  | ObsidionTokenBridge      | `contracts/token_bridge/`             | 9                  | Yes                   |
| 14  | Token (WonderlandToken)  | `contracts/wonderland_token/`         | 80+                | No                    |


