# Plan: Merge send_to_email + l1_send_to_email into PaylinkEmail

## Context

We have two nearly identical email paylink contracts:
- `send_to_email` (L2-only: tokens stay on L2)
- `l1_send_to_email` (L1 bridge: tokens exit to L1 via bridge)

Plus duplicated TS services (`PaylinkService`/`L1PaylinkService`, `PayToEmailService`/`L1PayToEmailService`).

Goal: create a single `PaylinkEmail` contract with 6 methods (deposit/claim/refund x L1/L2),
update the TS service layer to use it, and update the token bridge.

Keep old files as reference (don't delete send_to_email, l1_send_to_email, L1PaylinkService, L1PayToEmailService).

---

## Phase 1: Noir Contract - `contracts/paylink/paylink_email/`

### 1.1 Create directory structure

```
contracts/paylink/
  paylink_email/
    Nargo.toml
    src/
      main.nr
```

### 1.2 Nargo.toml

```toml
[package]
name = "paylink_email"
type = "contract"
authors = ["porco"]
compiler_version = ">=0.25.0"

[dependencies]
aztec = { git = "...", tag = "v4.0.0-devnet.2-patch.1", directory = "noir-projects/aztec-nr/aztec" }
poseidon = { tag = "v0.1.1", git = "https://github.com/noir-lang/poseidon" }
token = { path = "../../wonderland_token" }
email_registry = { path = "../../email_registry" }
jwt = { path = "../../libs/jwt" }
paylink_note = { path = "../../libs/paylink_note" }
token_bridge_interface = { path = "../../libs/token_bridge_interface" }
schnorr = { tag = "v0.1.3", git = "https://github.com/noir-lang/schnorr" }
public_checks = { git = "...", tag = "v4.0.0-devnet.2-patch.1", directory = "noir-projects/noir-contracts/contracts/protocol/public_checks_contract" }
```

### 1.3 main.nr - Contract `PaylinkEmail`

7 methods total. All shared logic as `#[contract_library_method]`.

```noir
#[aztec]
pub contract PaylinkEmail {
    // ... imports from both send_to_email and l1_send_to_email ...
    // Storage: same as before
    //   send_to_email_note: SinglePrivateImmutable<PaylinkNote>

    // =============================================
    // DEPOSIT (constructor/initializer)
    // =============================================

    #[external("private")]
    #[initializer]
    fn deposit_l2(
        amount: u128,
        emailhash: Field,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        _initialize_note(self.storage, self.context, emailhash, sender_hash, amount, from_claimable, until_claimable, false);
        // Transfer tokens into escrow
        Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    #[external("private")]
    #[initializer]
    fn deposit_l1(
        amount: u128,
        emailhash: Field,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {
        // sender_hash is explicit (hash of L1 address), no token transfer (bridge handles it)
        _initialize_note(self.storage, self.context, emailhash, sender_hash, amount, from_claimable, until_claimable, true);
    }

    // =============================================
    // CLAIM
    // =============================================

    #[external("private")]
    fn claim_l2(jwt: JWTInput, token: AztecAddress, email_registry_address: AztecAddress) {
        let sender = self.msg_sender();
        let (amount_val, claims) = _verify_and_get_claim(self.context, self.storage, jwt, sender);
        // Transfer tokens to claimer
        Token::at(token).transfer_private_to_private(self.address, sender, amount_val, 0).call(self.context);
        // Enqueue email registry check
        EmailRegistry::at(email_registry_address)
            .assert_is_aud_and_jwk_id_allowed(claims.jwk_id, claims.aud_hash)
            .enqueue_incognito(self.context);
    }

    #[external("private")]
    fn claim_l1(
        jwt: JWTInput,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        token_bridge_address: AztecAddress,
        l1_chain_id: Field,
        l1_recipient: EthAddress,
        portal: EthAddress,
    ) {
        let sender = self.msg_sender();
        let (amount_val, claims) = _verify_and_get_claim(self.context, self.storage, jwt, sender);
        // Enqueue email registry check
        EmailRegistry::at(email_registry_address)
            .assert_is_aud_and_jwk_id_allowed(claims.jwk_id, claims.aud_hash)
            .enqueue_incognito(self.context);
        // Exit to L1 via bridge
        TokenBridge::at(token_bridge_address)
            .exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0)
            .call(self.context);
    }

    // =============================================
    // REFUND
    // =============================================

    #[external("private")]
    fn refund_l2(token: AztecAddress) {
        let sender = self.msg_sender();
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();
        // Uses paylink_note lib helper (checks sender_hash, time window)
        execute_refund_deposit(sender, self.address, storage_slot, token, self.context);
    }

    #[external("private")]
    fn refund_l1(
        token: AztecAddress,
        token_bridge_address: AztecAddress,
        l1_chain_id: Field,
        l1_recipient: EthAddress,
        portal: EthAddress,
    ) {
        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());
        let (amount_val, _, until_claimable_val) = unpack_data(note.data);
        let l1_recip_hash = Poseidon2::hash([l1_recipient.to_field()], 1);
        assert(l1_recip_hash == note.sender_hash, "not the correct l1 recipient");
        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
        TokenBridge::at(token_bridge_address)
            .exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0)
            .call(self.context);
    }

    // =============================================
    // AUTHWIT (for L1 bridge burn authorization)
    // =============================================

    #[external("private")]
    #[noinitcheck]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        // Same as l1_send_to_email's current implementation
        let actions = AccountActions::init(self.context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    // =============================================
    // SHARED HELPERS
    // =============================================

    #[contract_library_method]
    fn _initialize_note(
        storage, context, emailhash, sender_hash, amount, from_claimable, until_claimable, is_l1: bool,
    ) {
        let data = pack_data(amount, from_claimable, until_claimable);
        let note = PaylinkNote { hash: emailhash, sender_hash, data };
        let delivery = if is_l1 { MessageDelivery.ONCHAIN_CONSTRAINED } else { MessageDelivery.OFFCHAIN };
        storage.send_to_email_note.initialize(note).deliver(delivery);
    }

    #[contract_library_method]
    fn _verify_and_get_claim(context, storage, jwt, sender) -> (u128, JwtClaims) {
        let claims = verify_jwt(jwt, sender);
        let note = _get_note(context, storage.send_to_email_note.get_storage_slot());
        let (amount_val, from_claimable_val, _) = unpack_data(note.data);
        privately_check_timestamp(Comparator.GTE, from_claimable_val, context);
        assert(note.hash == claims.pre_email_hash, "Incorrect Email to Claim Payment");
        (amount_val, claims)
    }

    #[contract_library_method]
    fn is_valid_impl(context, outer_hash) -> bool {
        // Same schnorr verification as l1_send_to_email
    }
}
```

**Notes:**
- `refund_l2` reuses `execute_refund_deposit` from `paylink_note` lib (already handles sender_hash check for L2 via Poseidon2(msg_sender))
- `refund_l1` does its own sender_hash check against `Poseidon2(l1_recipient)` (same as current l1_send_to_email)
- Grace period refund methods (`refund_grace_period_l1`, `refund_grace_period_l2`) are deferred to **phase 2**.
- The `email_registry_address` param in `deposit_l1`/`deposit_l2` is currently unused in the constructor body but is part of the initHash (affects contract address). We keep it to maintain address compatibility.
- **Claim path is independent of deposit path.** Once a paylink contract is deployed (via either `deposit_l1` or `deposit_l2`), any of its non-initializer methods can be called. So a paylink funded via L1 bridge can be claimed via `claim_l2` (tokens stay on L2) or `claim_l1` (exit back to L1), and vice versa. The `initHash` only determines the contract address — it doesn't restrict which claim method can be used.

---

## Phase 2: Bridge Interface Library

### 2.1 Create `contracts/libs/paylink_email_interface/`

```
contracts/libs/paylink_email_interface/
  Nargo.toml    (name = "paylink_email_interface", type = "contract")
  src/main.nr   (stub contract with deposit_l1 signature only)
```

**main.nr:**
```noir
#[aztec]
pub contract PaylinkEmail {
    #[external("private")]
    #[initializer]
    fn deposit_l1(
        amount: u128,
        emailhash: Field,
        token: AztecAddress,
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
        sender_hash: Field,
    ) {}
}
```

The bridge only needs `deposit_l1` to call on the paylink contract.

### 2.2 Update Token Bridge

**File:** `contracts/token_bridge/Nargo.toml`
- Add: `paylink_email_interface = { path = "../libs/paylink_email_interface" }`
- Keep: `l1_send_to_email_interface` (old code, reference)

**File:** `contracts/token_bridge/src/main.nr`
- Add import: `use paylink_email_interface::PaylinkEmail;`
- Update `claim_private_email`:

```noir
// Before:
self.call(L1SendToEmail::at(recipient).constructor(amount, commitment, token, registry_address, from_claimable, until_claimable, sender_hash));

// After:
self.call(PaylinkEmail::at(recipient).deposit_l1(amount, commitment, token, registry_address, from_claimable, until_claimable, sender_hash));
```

**Important:** The bridge method `claim_private_email` keeps the same name and signature.
Only the internal call target changes.

---

## Phase 3: TS Service Layer

### 3.1 Contract Service Updates

**File:** `src/services/contractService/constants.ts`

```diff
  export const DEFAULT_CONTRACTS = {
    ...
    sendToEmail: "sendToEmail",
+   paylinkEmail: "paylinkEmail",
    l1SendToEmail: "l1SendToEmail",    // keep as reference
    ...
  }

  export const DEFAULT_CONTRACTS_NAME = [
    ...
    DEFAULT_CONTRACTS.sendToEmail,
+   DEFAULT_CONTRACTS.paylinkEmail,
    DEFAULT_CONTRACTS.l1SendToEmail,   // keep as reference
    ...
  ]
```

### 3.2 PaylinkProcessorFactory

**File:** `src/services/paylink/PaylinkProcessorFactory.ts`

Add `paylinkEmail` case mapping to `EmailPaylinkProcessor`:

```diff
  case DEFAULT_CONTRACTS.sendToEmail:
    processor = new EmailPaylinkProcessor()
    break
+ case DEFAULT_CONTRACTS.paylinkEmail:
+   processor = new EmailPaylinkProcessor()
+   break
```

### 3.3 EmailPaylinkProcessor

**File:** `src/services/paylink/processors/EmailPaylinkProcessor.ts`

No changes needed to `computeCommitmentHash` or `prepareClaimInputs` - they're the same.

Update `getConstructorArgs` to support both deposit_l2 and deposit_l1 arg shapes:

```typescript
// Existing - for deposit_l2 (no sender_hash)
getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
  return [args.amount, args.hash, args.token, args.registry_address, args.from_claimable, args.until_claimable]
}

// New - for deposit_l1 (includes sender_hash)
getL1ConstructorArgs(args: PaylinkConstructorArgs & { sender_hash: FieldLike }): unknown[] {
  return [args.amount, args.hash, args.token, args.registry_address, args.from_claimable, args.until_claimable, args.sender_hash]
}
```

### 3.4 PaylinkService - Add L1 bridge support

**File:** `src/services/PaylinkService.ts`

Add optional `bridgeParams` to `claimPaylink()`:

```typescript
public async claimPaylink(
  paylinkType: ContractName,
  claimParams: PaylinkParams,
  proof: ClaimInput,
  tokenAddress: AztecAddress,
  bridgeParams?: L1BridgeParams,  // NEW optional param
): Promise<...> {
  const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(
    paylinkType, claimParams.secret, claimParams.initHash,
    claimParams.ciphertext, new TxHash(Fr.fromString(claimParams.txHash)),
  )

  await this.tokenService.fetchTokenInformation(tokenAddress.toString())
  const preparedProof = await this.prepareClaimInputs(paylinkType, proof)
  const service = this.getClaimService(paylinkType)
  const options = this.wallet.getDefaultSendOptions(this.sender.getAddress())

  // Pass bridgeParams through to claim service
  const result = await service.claimPayment(
    contractInstance, tokenAddress, preparedProof, this.sender, options, bridgeParams,
  )

  this.escrowAddress = service.contractAddress
  return result
}
```

### 3.5 PayToEmailService - Add L1 bridge support

**File:** `src/services/PayToEmailService.ts`

Add optional `bridgeParams` to `claimPayment()`:

```typescript
public async claimPayment(
  contractInstance: ContractBase,
  tokenAddress: AztecAddress,
  proof: EncodedJwtInput,
  recipient: Account,
  options?: MethodOptions,
  bridgeParams?: L1BridgeParams,  // NEW optional param
): Promise<PayToEmailClaimTransactionResult> {
  const initFn = async () => {
    let interaction
    if (bridgeParams) {
      // L1 path: claim_l1 with bridge params
      interaction = contractInstance.methods.claim_l1!(
        proof, tokenAddress, this.emailRegistryAddress,
        bridgeParams.tokenBridgeAddress,
        new Fr(bridgeParams.l1ChainId),
        bridgeParams.l1Recipient,
        bridgeParams.portal,
      )
    } else {
      // L2 path: claim_l2
      interaction = contractInstance.methods.claim_l2!(
        proof, tokenAddress, this.emailRegistryAddress,
      )
    }
    return { interaction }
  }
  // ... rest unchanged
}
```

### 3.6 PaylinkService - Add createL1PaylinkContract

Add method for creating L1 paylinks directly (not just via bridge relayer). Testing deferred to phase 2.

```typescript
public async createL1PaylinkContract(
  paylinkType: ContractName,
  tokenAddress: AztecAddress,
  amount: bigint,
  hash: FieldLike,
  senderHash: FieldLike,
  registryAddress: AztecAddress,
  fromClaimable: bigint,
  untilClaimable: bigint,
): Promise<{ secret: Fr; initHash: Fr; contractAddress: AztecAddress }> {
  const artifact = await this.contractService.getArtifactForContract(paylinkType)
  const processor = PaylinkProcessorFactory.create(paylinkType)
  const constructorArgs = processor.getL1ConstructorArgs({
    amount, hash, token: tokenAddress,
    registry_address: registryAddress,
    from_claimable: fromClaimable,
    until_claimable: untilClaimable,
    sender_hash: senderHash,
  })
  // Compute initHash from deposit_l1 selector + args
  const initHash = computeInitializationHash(artifact, "deposit_l1", constructorArgs)
  const secret = Fr.random()
  const contractAddress = await this.registerPaylinkContract(secret, initHash, artifact)
  return { secret, initHash, contractAddress }
}
```

### 3.7 Export L1BridgeParams from PaylinkService (or a shared types file)

Move `L1BridgeParams` interface from `L1PaylinkService.ts` to a shared location:

```typescript
// In PaylinkService.ts or a new types file:
export interface L1BridgeParams {
  tokenBridgeAddress: AztecAddress
  l1ChainId: bigint
  l1Recipient: EthAddress
  portal: EthAddress
}
```

### 3.8 Update artifact exports

**File:** `src/artifacts/index.ts`

After compiling PaylinkEmail, codegen will produce `PaylinkEmail.ts`.
Add export:

```diff
+ export { PaylinkEmailContract } from "./PaylinkEmail.js"
```

---

## Phase 4: L2Claimer (Bridge Relayer)

### 4.1 L2Claimer.ts

**File:** `packages/backend/bridge-relayer/src/L2Claimer.ts`

The bridge's `claim_private_email` method signature is UNCHANGED.
The bridge internally calls `PaylinkEmail.deposit_l1` instead of `L1SendToEmail.constructor`.

So L2Claimer.ts changes are minimal:
- The paylink contract it registers must use the `paylinkEmail` artifact instead of `l1SendToEmail`
- Constructor args order is the same (amount, commitment, token, registry, from, until, sender_hash)
- Method call to `bridge.methods.claim_private_email(...)` stays the same

```diff
// When registering paylink contract before claim:
- const artifact = await contractService.getArtifactForContract("l1SendToEmail")
+ const artifact = await contractService.getArtifactForContract("paylinkEmail")
```

### 4.2 BridgeService.ts

Minimal changes - update contract name references from `l1SendToEmail` to `paylinkEmail`.

### 4.3 Bridge relayer HTTP routes (app.ts)

Update `paylinkType` parameter handling:
```diff
- paylinkType: "l1SendToEmail"
+ paylinkType: "paylinkEmail"
```

---

## Phase 5: Build & Compile

### 5.1 Build script

No changes needed - `build_contracts.sh` already finds all `Nargo.toml` files under `contracts/`.
The `paylink/paylink_email/Nargo.toml` will be discovered automatically.

### 5.2 Compile order

```bash
# 1. Compile the new contract
pnpm build-contracts -c paylink_email

# 2. Recompile the token bridge (depends on new interface)
pnpm build-contracts -c token_bridge

# 3. Generate TS artifacts
pnpm codegen -c paylink_email
pnpm codegen -c token_bridge
```

### 5.3 Verify TS build

```bash
cd packages/aztec-contracts && pnpm build
```

---

## Phase 6: Tests

### 6.1 Shared test harness

**New file:** `test/paylink/helpers/emailPaylinkHarness.ts`

Extract from both existing test files:
- Contract deployment (token, email registry, sponsored FPC)
- Account creation (sender, receiver with separate PXEs)
- JWT mocking setup (mock JWKS, nonce computation)
- Token minting helper
- Paylink creation helper (commitment hash computation)

### 6.2 L2 test file

**File:** `test/paylink/e2eEmailPayService.test.ts` (update existing)

- Use `paylinkEmail` contract name instead of `sendToEmail`
- Call `deposit_l2` instead of `constructor`
- Call `claim_l2` instead of `claim`
- Call `refund_l2` instead of `refund_deposit`
- Use shared harness for setup

### 6.3 L1 bridge test file

**File:** `test/bridge/e2eBridgeTwoUsers.test.ts` (update existing)

- Use `paylinkEmail` artifact instead of `l1SendToEmail`
- Call `claim_l1` instead of `claim`
- Bridge method (`claim_private_email`) stays the same
- Use shared harness for email registry setup

---

## Summary of new files

| File | Type | Purpose |
|------|------|---------|
| `contracts/paylink/paylink_email/Nargo.toml` | New | Package config |
| `contracts/paylink/paylink_email/src/main.nr` | New | Unified PaylinkEmail contract |
| `contracts/libs/paylink_email_interface/Nargo.toml` | New | Interface package config |
| `contracts/libs/paylink_email_interface/src/main.nr` | New | Stub for bridge to call deposit_l1 |
| `test/paylink/helpers/emailPaylinkHarness.ts` | New | Shared test setup |

## Summary of modified files

| File | Change |
|------|--------|
| `contracts/token_bridge/Nargo.toml` | Add paylink_email_interface dep |
| `contracts/token_bridge/src/main.nr` | Import PaylinkEmail, update claim_private_email call |
| `src/services/contractService/constants.ts` | Add paylinkEmail to DEFAULT_CONTRACTS |
| `src/services/paylink/PaylinkProcessorFactory.ts` | Add paylinkEmail case |
| `src/services/paylink/processors/EmailPaylinkProcessor.ts` | Add getL1ConstructorArgs |
| `src/services/PaylinkService.ts` | Add optional bridgeParams to claimPaylink |
| `src/services/PayToEmailService.ts` | Add optional bridgeParams to claimPayment, use claim_l1/claim_l2 |
| `src/artifacts/index.ts` | Export PaylinkEmailContract |
| `packages/backend/bridge-relayer/src/L2Claimer.ts` | Use paylinkEmail artifact |
| `packages/backend/bridge-relayer/src/BridgeService.ts` | Update contract name refs |
| `test/paylink/e2eEmailPayService.test.ts` | Use PaylinkEmail, deposit_l2/claim_l2 |
| `test/bridge/e2eBridgeTwoUsers.test.ts` | Use PaylinkEmail artifact |

## Files kept as reference (NOT deleted)

- `contracts/send_to_email/` - original L2 contract
- `contracts/l1_send_to_email/` - original L1 contract
- `contracts/libs/l1_send_to_email_interface/` - original bridge interface
- `src/services/L1PaylinkService.ts`
- `src/services/L1PayToEmailService.ts`
- `src/services/L1TwitterZKTLSService.ts`

---

## Resolved questions

1. **Grace period refund for L1:** Deferred to phase 2. Phase 1 has 6 methods: `deposit_l2`, `deposit_l1`, `claim_l2`, `claim_l1`, `refund_l2`, `refund_l1` + `verify_private_authwit`.

2. **PaylinkService.createL1PaylinkContract:** Add the method to PaylinkService so users can create L1 paylinks directly (not just via relayer). Testing deferred to phase 2.

3. **Contract class ID:** Ignored for now — not checked in localhost dev environment.

4. **initHash compatibility:** Non-issue. `deposit_l1` and `deposit_l2` produce different initHash → different contract addresses. But once deployed, ALL non-initializer methods are available regardless of which deposit method was used. So a paylink funded via `deposit_l1` can be claimed via `claim_l2` (L2 transfer) or `claim_l1` (L1 exit), and vice versa. The claim path is independent of the deposit path.
