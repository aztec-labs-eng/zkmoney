# Nuke Lazy Mode: Refactor to Setup Entrypoints

**Status:** ✅ Implemented  
**Date:** January 2026 **Completed:** January 5, 2026

## Overview

This document outlines a significant architectural refactor that eliminates the "lazy mode"
validation flow and introduces a cleaner "setup entrypoint" pattern.

### Background: Why Lazy Mode Existed

Lazy mode was designed for **privacy** - to avoid publicly deploying the account contract while
keeping authenticators/keys rotatable. The challenge was:

- Key/authenticator rotation originally required **mutable public states** (SharedMutable)
- Without public deployment, we couldn't have public states/methods
- Private mutable state is prohibitively expensive
- Private immutable state cannot be changed

The "lazy" workaround:

- Keep account non-publicly-deployed as long as possible
- Use witness-based validation (pubkeys derived from witness, not storage)
- Salt = hash(authenticator_address, pubkeys), so address is tied to initial authenticator+key
- When rotation is needed, switch to non-lazy mode (requires public deployment)

**The Breakthrough**: With the "nullifiable private immutable" pattern (private notes that can be
nullified to effectively "disable" them), we discovered we can do rotation entirely in private:

- Enable/disable authenticators = create/nullify private notes
- Install/uninstall pubkeys = create/nullify private notes
- No public states/methods needed at all!

This eliminated the need for public deployment for rotation, making lazy mode unnecessary.

### Motivation for This Refactor

1. **Lazy Mode No Longer Provides Benefits**:

   - Privacy: No longer needed - rotation works without public deployment
   - Cost: Actually **more expensive** now due to `init_lazy` overhead (~10k gates per lazy tx)
   - The `assert_lazy_mode_enabled` function must prove both branches regardless of `init_lazy`
     value

2. **Complexity Reduction**: Lazy mode adds significant complexity:

   - Two validation paths (lazy vs non-lazy) with different `AccountActions` implementations
   - Salt computation from authenticator + pubkeys
   - No need to deal with salt backup
   - `lazy_mode_enabled` storage and lifecycle management
   - Special handling for pubkey index 0 (reserved for lazy)
   - Complex `switchAuthenticator` logic with salt comparison
   - Witness layout differences (class_id, pubkeys only needed for lazy)

3. **Better UX**: With setup entrypoints, the first transaction handles all initialization
   atomically, providing a cleaner user experience.

---

## High-Level Changes

### New Architecture: Setup Entrypoints

Instead of lazy/non-lazy branching, introduce:

1. **`entrypoint_setup`** - First transaction that:
   - Enables the authenticator on the account
   - Installs the initial pubkey on the authenticator module
   - Executes user's app payload
2. **`entrypoint_setup_with_intent`** - Same as above but with authwit support

3. **`entrypoint`** / **`entrypoint_with_intent`** - Normal transactions (unchanged)

The account tracks "initialization status" to:

- Prevent setup entrypoints from being called after initialization
- Prevent normal entrypoints from being called before initialization

---

## Detailed Changes

### 1. Noir Account Contract (`contracts/account/src/main.nr`)

#### Remove

```noir
// Remove these entrypoints
fn entrypoint_lazy(...)
fn entrypoint_with_intent_lazy(...)

// Remove storage
lazy_mode_enabled: SinglePrivateImmutable<BoolNote, Context>,

// Remove methods
fn disable_lazy_mode()
fn assert_lazy_mode_enabled(storage, init_lazy)

// Remove view methods
unconstrained fn get_lazy_mode_status()

// Remove structs/globals
pub struct LazyModeStatus { ... }
pub global LAZY_MODE_STATUS: LazyModeStatus = ...
```

#### Add

```noir
#[storage]
struct Storage<Context> {
    // Existing storage stays (enabled_authenticators, intents_hashes)

    // NEW: Tracks if account has been initialized via setup entrypoint
    // Once initialized, setup entrypoints cannot be called again.
    is_initialized: SinglePrivateImmutable<BoolNote, Context>,
}

/// Setup entrypoint - first transaction for new accounts.
/// Enables authenticator and installs initial pubkey BEFORE validation,
/// then runs normal validation which succeeds because the notes now exist.
/// Can only be called once.
#[external("private")]
#[nophasecheck]
fn entrypoint_setup(
    app_payload: AppPayload,
    fee_payment_method: u8,
    cancellable: bool,
    authenticator_address: AztecAddress,
    pub_key_x: [u8; 32],
    pub_key_y: [u8; 32],
) {
    debug_log("[ObsidionAccount] entrypoint_setup...");
    set_sender(self.address);

    // 1. Assert not already initialized
    assert_not_initialized(self.storage);

    // 2. Mark as initialized (creates the note)
    initialize_account(self.storage);

    // 3. Enable authenticator (creates enabled note)
    enable_authenticator_internal(self.storage, authenticator_address);

    // 4. Install pubkey on authenticator at index 0 (creates pubkey note)
    Authenticator::at(authenticator_address)
        .install(pub_key_x, pub_key_y, 0)  // index 0 for first key
        .call(self.context);

    // 5. NOW run normal validation - will pass because notes exist!
    let actions = AccountActions::init(self.context, app_payload.hash(), is_valid_impl);
    let (after_setup, _witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

    // 6. Execute calls as normal
    let hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];
    execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, false, hashes);

    debug_log("entrypoint_setup done!");
}

/// Setup entrypoint with authwit support
#[external("private")]
#[nophasecheck]
fn entrypoint_setup_with_intent(
    app_payload: AppPayload,
    fee_payment_method: u8,
    intent_hashes: [Field; INTENT_HASHES_LEN],
    cancellable: bool,
    authenticator_address: AztecAddress,
    pub_key_x: [u8; 32],
    pub_key_y: [u8; 32],
) {
    debug_log("[ObsidionAccount] entrypoint_setup_with_intent...");
    set_sender(self.address);

    // 1-4. Same setup steps as entrypoint_setup
    assert_not_initialized(self.storage);
    initialize_account(self.storage);
    enable_authenticator_internal(self.storage, authenticator_address);
    Authenticator::at(authenticator_address)
        .install(pub_key_x, pub_key_y, 0)
        .call(self.context);

    // 5. Compute outer_hash with intents (same as entrypoint_with_intent)
    let outer_hash = compute_combined_payloads_and_intents_hash(app_payload, intent_hashes);

    // 6. Normal validation
    let actions = AccountActions::init(self.context, outer_hash, is_valid_impl);
    let (after_setup, _witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

    // 7. Execute with authwit support
    execute_calls(self.storage, self.context, app_payload, cancellable, after_setup, true, intent_hashes);

    debug_log("entrypoint_setup_with_intent done!");
}

/// Standard entrypoints should verify account is initialized
#[external("private")]
#[nophasecheck]
fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
    assert_initialized(self.storage);  // NEW: Ensure setup was called
    // ... rest unchanged
}

#[contract_library_method]
fn assert_not_initialized(storage: Storage<&mut PrivateContext>) {
    // Check that is_initialized note does NOT exist
    // Option 1: Use storage.is_initialized.is_initialized() == false (unconstrained check)
    // Option 2: Use prove_contract_non_initialization from aztec-nr
}

#[contract_library_method]
fn assert_initialized(storage: Storage<&mut PrivateContext>) {
    // Verify is_initialized note exists and is true
    // Option 1: storage.is_initialized.get_note()
    // Option 2: Use prove_contract_initialization from aztec-nr
}
```

#### Initialization Status Options

**Option 1: Private State (`is_initialized` note)**

- Pros: Simple, consistent with existing patterns
- Cons: Requires note read on every tx

**Option 2: Use `prove_contract_initialization` from aztec-nr**

```noir
use dep::aztec::history::contract_inclusion::{
    ProveContractInitialization,
    ProveContractNonInitialization
};

// In entrypoint_setup:
let header = context.get_header();
header.prove_contract_non_initialization(context.this_address());

// In entrypoint:
let header = context.get_header();
header.prove_contract_initialization(context.this_address());
```

- Pros: Uses protocol-level initialization nullifier, no extra storage
- Cons: Requires understanding of contract initialization flow

**Recommendation**: Start with Option 1 for simplicity, consider Option 2 as optimization.

---

### 2. Account Actions (`contracts/account/src/account_actions.nr`)

#### Remove

```noir
// Remove entirely
pub struct AccountActionsLazy<Context> { ... }
impl AccountActionsLazy<&mut PrivateContext> { ... }
```

#### No New Additions Needed

**Key insight**: We don't need `AccountActionsSetup` or `validate_setup`. The setup entrypoint
simply does enable + install **before** calling normal validation:

```noir
// In entrypoint_setup:
fn entrypoint_setup(..., authenticator_address: AztecAddress, install_keys: ...) {
    // 1. Assert not initialized & mark initialized
    assert_not_initialized(self.storage);
    initialize_account(self.storage);

    // 2. Enable authenticator (creates the enabled note)
    enable_authenticator_internal(self.storage, authenticator_address);

    // 3. Install pubkey on authenticator (creates the pubkey note)
    Authenticator::at(authenticator_address).install(install_keys).call(self.context);

    // 4. NOW run normal validation - it will pass because notes exist!
    let actions = AccountActions::init(self.context, app_payload.hash(), is_valid_impl);
    let (after_setup, _witness) = actions._entrypoint(app_payload, fee_payment_method, cancellable);

    // 5. Execute calls as normal
    // ...
}
```

Why this works:

- `is_valid_impl()` checks `storage.enabled_authenticators.at(key).get_note()` - note now exists!
- `Authenticator.validate()` reads pubkey from storage - note now exists!
- No special "setup validation" path needed - reuse existing validation logic

---

### 3. Authenticator Modules (`contracts/authenticators/ecdsa-k256/src/main.nr`)

#### Remove

```noir
// Remove the validate_lazy function entirely
fn validate_lazy(outer_hash: Field) -> bool { ... }

// Remove index 0 reservation check in install()
assert(pubkey_index as u32 > LAZY_VALIDATION_PUBKEY_INDEX as u32, "...");
```

#### Modify

```noir
/// install() - index 0 is now a valid pubkey slot (first key uses index 0)
#[external("private")]
fn install(pub_key_x: [u8; 32], pub_key_y: [u8; 32], pubkey_index: Field) {
    // REMOVE this assertion:
    // assert(pubkey_index > LAZY_VALIDATION_PUBKEY_INDEX, "...");

    // Index 0 is now valid for the first installed key
    // Rest of function unchanged
    // ...
}

/// validate() - unchanged, reads pubkey from storage
/// This works for setup entrypoint because install() is called BEFORE validate()
#[external("private")]
fn validate(outer_hash: Field) -> bool {
    // ... unchanged - reads pubkey from storage at witness.pubkey_index
}

// NO validate_setup() needed!
// The setup entrypoint calls install() first, which creates the pubkey note.
// Then normal validate() succeeds because it can read the note from storage.
```

#### Update Utility Methods

```noir
/// get_latest_pubkey_index - now starts from 0 (not 1)
#[external("utility")]
unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
    let mut latest_pubkey_index = 0;  // Changed from 1
    for i in 0..30 {  // Changed from 1..30
        if (!self.storage.index_to_public_keys.at(i as Field).at(account).is_initialized()) {
            latest_pubkey_index = i as Field;
            break;
        }
    }
    latest_pubkey_index
}
```

---

### 4. Auth Witness Libraries

#### `contracts/libs/authwit/src/lib.nr`

```noir
// Simplified ObsidionAuthWitness - remove pubkeys and class_id
pub struct ObsidionAuthWitness {
    pub authmod_address: AztecAddress,  // [0]
    pub pubkey_index: Field,            // [1]
    // REMOVED: signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN]
    // REMOVED: class_id: ContractClassId
}

impl ObsidionAuthWitness {
    pub fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        Self {
            authmod_address: AztecAddress::from_field(witness[0]),
            pubkey_index: witness[1],
        }
    }

    // REMOVE: is_valid() method (lazy validation check)
}
```

#### `contracts/libs/ecdsa-authwit/src/lib.nr`

```noir
// Simplified - signature now starts at index 2
pub global SIGNATURE_INDEX: u32 = 2;  // Was 67
pub global SIGNATURE_LEN: u32 = 64;

pub struct EcdsaAuthWitness {
    pub authmod_address: AztecAddress,  // [0]
    pub pubkey_index: Field,            // [1]
    pub signature: [u8; SIGNATURE_LEN], // [2-65]
    // REMOVED: signing_pubkeys, class_id
}

impl EcdsaAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + SIGNATURE_INDEX] as u8;
        }

        Self {
            authmod_address: AztecAddress::from_field(witness[0]),
            pubkey_index: witness[1],
            signature,
        }
    }

    // REMOVE: is_lazy_valid() - no longer needed
    // REMOVE: to_public_key_note() - no longer needed
}
```

---

### 5. Constants (`contracts/libs/constants/src/lib.nr`)

```noir
// REMOVE - no longer needed
pub global LAZY_VALIDATION_PUBKEY_INDEX: Field = 0;
pub global SIGNING_PUBKEYS_INDEX: u32 = 1;
pub global SIGNING_PUBKEYS_LEN: u32 = 64;
pub global CLASS_ID_INDEX: u32 = 65;

// UPDATE indices for simplified witness layout
pub global AUTHMOD_ADDRESS_INDEX: u32 = 0;  // unchanged
pub global PUBKEY_INDEX_INDEX: u32 = 1;     // was 66, now 1

// KEEP
pub global MAX_WITNESS_LEN: u32 = 500;
pub global INSTALL_KEYS_LEN: u32 = 500;
pub global PUBKEY_MAX_INDEX: Field = 1000;
```

---

### 6. Parser Library (`contracts/libs/parser/src/lib.nr`)

```noir
// REMOVE or deprecate (no longer needed for address derivation)
pub fn compute_ecdsa_salt(authmod_address: AztecAddress, pubkeys: [Field; 64]) -> Field { ... }
pub fn verify_computed_address_from_witness(account: AztecAddress, salt: Field, class_id: ContractClassId) -> bool { ... }
```

---

### 7. TypeScript: `ValidationMode.ts`

```typescript
// Simplified - remove lazy mode entirely
export interface IValidationMode {
  // REMOVE: isLazy
  // REMOVE: classId
  // REMOVE: needsInitLazy
  // REMOVE: markLazyInitialized()

  readonly isSetup: boolean // true for first tx, false thereafter
  readonly pubkeyIndex: bigint // always 0 for setup, queried for normal
}

export class ValidationMode implements IValidationMode {
  private constructor(public readonly isSetup: boolean, public readonly pubkeyIndex: bigint) {}

  /**
   * Create ValidationMode for setup (first tx)
   */
  static setup(): ValidationMode {
    return new ValidationMode(true, 0n)
  }

  /**
   * Create ValidationMode for normal transactions
   */
  static normal(pubkeyIndex: bigint): ValidationMode {
    return new ValidationMode(false, pubkeyIndex)
  }
}
```

---

### 8. TypeScript: `ObsidionAuthenticatorBase.ts`

```typescript
// NEW simplified witness layout constants
export const AUTHMOD_ADDRESS_INDEX = 0
export const PUBKEY_INDEX_INDEX = 1
export const SIGNATURE_INDEX = 2  // Was 67, now 2

// Simplified - remove pubkeys and class_id from witness
protected async createAuthWitBase(): Promise<Fr[]> {
  const witness: Fr[] = new Array(SIGNATURE_INDEX).fill(Fr.ZERO)

  // [0]: authmod_address
  witness[AUTHMOD_ADDRESS_INDEX] = this.address.toField()

  // [1]: pubkey_index - for validate() to know which key to read from storage
  witness[PUBKEY_INDEX_INDEX] = this.validationMode.pubkeyIndex

  // [2+]: signature added by subclass

  return witness
}
```

**New Witness Layout**:

```
[0]: authmod_address
[1]: pubkey_index
[2-65]: signature (64 bytes for ECDSA)
[66+]: additional auth-specific data (e.g., WebAuthn authenticator_data)
```

This is much simpler than the old layout which had 64 fields for pubkeys and class_id.

---

### 9. TypeScript: Authenticator `getSalt()`

```typescript
// In EcdsaKAuthenticator, WebAuthnAuthenticator, etc.
// Salt is now a CONSTANT, not computed from authenticator + pubkeys

async getSalt(): Promise<Fr> {
  // OLD: Computed from authenticator address + pubkeys
  // const args = [this.address.toField(), ...signingPublicKey]
  // return poseidon2HashWithSeparator(args, 83657684)

  // NEW: Constant salt (all accounts use same salt)
  return new Fr(1n)  // Or some agreed-upon constant
}
```

**Important**: Since salt is now constant, address derivation becomes:

- `address = f(secretKey, salt=1, classId)`
- All accounts with same secretKey have same address regardless of authenticator

---

### 10. TypeScript: `ObsidionAccount.ts`

```typescript
// Simplified switchAuthenticator - no more salt comparison
public async switchAuthenticator(
  authenticator: ObsidionAuthenticatorInterface,
  options: SendInteractionOptions,
): Promise<TxHash | undefined> {
  // No more salt comparison - always non-lazy after first tx
  console.log("switchAuthenticator - querying chain state...")

  // Check if account is initialized
  const isInitialized = await this.getIsInitialized()

  if (!isInitialized) {
    // First tx - use setup mode
    authenticator.setValidationMode(ValidationMode.setup())
    // Note: The actual setup tx is sent via normal flow,
    // entrypoint router picks entrypoint_setup
  } else {
    // Normal tx - query pubkey index
    const authService = this.wallet.getAuthenticatorService(authenticator.getAuthType())
    const pubkeys = await authenticator.getPubkeys()
    const existingIndex = await authService.getPubkeyIndex(...)

    if (existingIndex !== undefined) {
      authenticator.setValidationMode(ValidationMode.normal(existingIndex))
    } else {
      // Need to install new pubkey first (separate tx or batched)
      const nextIndex = await authService.getLatestPubkeyIndex(...)
      authenticator.setValidationMode(ValidationMode.normal(nextIndex))
      // Execute enable + install setup
      // ...
    }
  }

  this.currentAuthenticator = authenticator
  this.entrypoint.setAuthenticator(authenticator)
  return undefined  // Setup tx handled separately
}

// REMOVE these methods
// public async getLazyModeStatus()
// public async getDisableLazyModeCall()

// ADD
public async getIsInitialized(): Promise<boolean> {
  const contract = await this.manager.getObsidionAccountContract(this.wallet)
  return await contract.methods.is_initialized().simulate({ from: this.getAddress() })
}
```

---

### 11. TypeScript: `ObsidionAccountEntrypoint.ts`

```typescript
// Update entrypoint types
type EntrypointType =
  | "entrypoint"
  | "entrypoint_setup"            // NEW
  | "entrypoint_with_intent"
  | "entrypoint_setup_with_intent" // NEW
  // REMOVE: "entrypoint_lazy", "entrypoint_with_intent_lazy"

private getEntrypointType(isEntrypointWithIntent: boolean, isSetup: boolean): EntrypointType {
  if (isSetup) {
    return isEntrypointWithIntent ? "entrypoint_setup_with_intent" : "entrypoint_setup"
  }
  return isEntrypointWithIntent ? "entrypoint_with_intent" : "entrypoint"
}

// Update createTxExecutionRequest to handle setup entrypoints
async createTxExecutionRequest(...): Promise<TxExecutionRequest> {
  const validationMode = this.authenticator.getValidationMode()
  const isSetup = validationMode.isSetup

  // REMOVE: init_lazy handling
  // ADD: setup entrypoint parameters

  let abi: FunctionAbi
  let abiArgs: any[]

  if (isSetup) {
    // Setup entrypoints need: authenticator_address, pub_key_x, pub_key_y
    const authenticatorAddress = this.authenticator.getAddress()
    const pubkeys = await this.authenticator.getPubkeys()
    const pubkeyX = Array.from(pubkeys.subarray(0, 32)).map((b) => BigInt(b))
    const pubkeyY = Array.from(pubkeys.subarray(32, 64)).map((b) => BigInt(b))

    abi = this.getSetupEntrypointAbi(entrypointType)
    abiArgs = [
      appEncodedCalls,
      feePaymentMethodOptions,
      // intent_hashes if with_intent variant
      !!cancellable,
      authenticatorAddress,
      pubkeyX,
      pubkeyY,
    ]
  } else {
    // Normal entrypoints - unchanged
    abi = this.getEntrypointAbi(entrypointType)
    abiArgs = [appEncodedCalls, feePaymentMethodOptions, !!cancellable]
  }

  // ...
}
```

---

### 12. TypeScript: `ObsidionAccountContractManager.ts`

```typescript
async getContractInstance(): Promise<ContractInstanceWithAddress> {
  if (this.instance) return this.instance

  const { publicKeys } = await deriveKeys(this.secretKey)

  this.instance = await getContractInstanceFromInstantiationParams(
    await this.getContractArtifact(),
    {
      // Salt is now CONSTANT
      salt: new Fr(1n),  // Changed from: new Fr(this.salt)
      publicKeys,
      deployer: AztecAddress.ZERO,
    },
  )
  return this.instance
}
```

---

### 13. TypeScript: `ObsidionWallet.ts`

```typescript
async createObsidionAccount(
  secretKey: Fr,
  authenticator: ObsidionAuthenticatorInterface,
  options?: CreateObsidionAccountWalletOptions,
) {
  // Salt is now constant
  const salt = new Fr(1n)  // Changed from: await authenticator.getSalt()

  const accountContractManager = await ObsidionAccountContractManager.create(
    secretKey,
    salt,  // Constant
    true,
  )

  // Set validation mode to setup (first tx)
  authenticator.setValidationMode(ValidationMode.setup())

  // ...
}
```

---

### 14. Services (`EcdsaK256AuthenticatorService.ts`)

```typescript
// Mostly unchanged, but:
// - getLatestPubkeyIndex: start from 0 (not 1)
// - getPubkeyIndex: 0 is now a valid installed index

public async getLatestPubkeyIndex(...): Promise<bigint> {
  // Contract now scans from 0, not 1
  // ...
}

public async getPubkeyIndex(...): Promise<bigint | undefined> {
  // 0 is now a valid result (not "not found")
  // Need different sentinel value or use is_initialized check
  // ...
}
```

---

## Test Plan

### Initial Test File: `test/account/account.test.ts`

```typescript
describe("Account with Setup Entrypoints", () => {
  describe("Account Creation and Setup", () => {
    it("should create account and execute setup entrypoint", async () => {
      // 1. Create authenticator and account
      const authenticator = await createAuthenticator(ecdsaK256Service)
      const secretKey = Fr.random()
      const account = await obsidionWallet.createObsidionAccount(secretKey, authenticator)

      // 2. Verify not initialized
      const isInitialized = await account.getIsInitialized()
      expect(isInitialized).toBe(false)

      // 3. First tx: deploy token (uses entrypoint_setup)
      const { contract: tokenContract } = await deployToken(
        obsidionWallet,
        account.getAddress(),
        account.getAddress(),
        BigInt(10e18),
        undefined,
        "Token", "TKN", 18n,
        { from: account.getAddress(), fee: { paymentMethod: feePaymentMethod } },
      )

      // 4. Verify initialized
      const isInitializedAfter = await account.getIsInitialized()
      expect(isInitializedAfter).toBe(true)
    })

    it("should fail if setup entrypoint called twice", async () => {
      // ... create account, do first tx ...

      // Try to force another setup tx - should fail
      // ...
    })
  })

  describe("Normal Transactions", () => {
    it("should execute normal entrypoint after setup", async () => {
      // 1. Create account, do setup tx
      // ...

      // 2. Second tx: normal transfer (uses entrypoint, not entrypoint_setup)
      const tx = await tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(...)
        .send({ from: account.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()

      expect(tx.status).toBe(TxStatus.SUCCESS)
    })

    it("should fail if normal entrypoint called before setup", async () => {
      // Create account but don't do setup tx
      const account = await obsidionWallet.createObsidionAccount(...)

      // Manually set validation mode to normal (bypassing switchAuthenticator)
      authenticator.setValidationMode(ValidationMode.normal(0n))

      // Should fail because account not initialized
      await expect(
        tokenContract.methods.transfer_private_to_private(...)
          .send({ from: account.getAddress(), ... })
          .wait()
      ).rejects.toThrow(/not initialized/)
    })
  })

  describe("Benchmark: Gate Counts", () => {
    it("should profile setup entrypoint gate count", async () => {
      // ... profile the setup entrypoint
    })

    it("should profile normal entrypoint gate count", async () => {
      // ... profile normal entrypoint for comparison
    })
  })
})
```

---

## Migration Checklist

### Phase 1: Noir Contracts

- [ ] Add `is_initialized` storage and helpers to `main.nr`
- [ ] Add `entrypoint_setup` and `entrypoint_setup_with_intent` to `main.nr`
- [ ] Modify `entrypoint` and `entrypoint_with_intent` to check initialization
- [ ] Remove lazy entrypoints (`entrypoint_lazy`, `entrypoint_with_intent_lazy`) from `main.nr`
- [ ] Remove `lazy_mode_enabled` storage and `disable_lazy_mode()`, `get_lazy_mode_status()` from
      `main.nr`
- [ ] Remove `assert_lazy_mode_enabled()` helper from `main.nr`
- [ ] Remove `AccountActionsLazy` from `account_actions.nr`
- [ ] Remove `validate_lazy` from ecdsa-k256 module
- [ ] Remove index 0 reservation check from ecdsa-k256 `install()`
- [ ] Update `get_latest_pubkey_index` to start from 0
- [ ] Update authwit libraries (remove `is_valid()`, `is_lazy_valid()` methods)
- [ ] Update/remove constants (`LAZY_VALIDATION_PUBKEY_INDEX`)
- [ ] Remove/deprecate `compute_ecdsa_salt`, `verify_computed_address_from_witness` from parser
- [ ] Compile and fix any remaining issues

### Phase 2: TypeScript

- [ ] Simplify `ValidationMode.ts` (remove lazy, add setup)
- [ ] Update `ObsidionAuthenticatorBase.ts` (remove lazy logic)
- [ ] Update all authenticator `getSalt()` to return constant
- [ ] Update `ObsidionAccount.ts` (simplify `switchAuthenticator`)
- [ ] Remove `getLazyModeStatus`, `getDisableLazyModeCall`
- [ ] Add `getIsInitialized` method
- [ ] Update `ObsidionAccountEntrypoint.ts` (new entrypoint types)
- [ ] Update `ObsidionAccountContractManager.ts` (constant salt)
- [ ] Update `ObsidionWallet.ts` (constant salt in creation)
- [ ] Update authenticator services (index 0 is valid)
- [ ] Fix TypeScript compilation errors

### Phase 3: Tests

- [ ] Create `account/account.test.ts` with basic flows
- [ ] Add gate count benchmarks
- [ ] Remove/update `lazy.test.ts` (most tests no longer applicable)
- [ ] Add failure case tests for initialization

### Phase 4: Documentation

- [ ] Update `account.md` to remove lazy mode references
- [ ] Update `private-control-plane-refactor.md` if needed
- [ ] Archive this document as completed

---

## Open Questions

1. **Salt Value**: What constant should we use? `1n`? `Fr.ZERO`? A named constant?

2. **Initialization Check Method**:

   - Option 1: Private state (`is_initialized` note)
   - Option 2: `prove_contract_initialization` from aztec-nr
   - Which is cheaper/simpler?

## Decisions Made

1. **Existing Accounts**: No migration needed - still in development, nothing deployed to prod.

2. **Witness Layout**: Simplify by removing pubkeys and class_id fields.

   - `MAX_WITNESS_LEN` stays at 500
   - New layout: `[authmod_address, pubkey_index, signature...]`
   - Remove indices 1-64 (pubkeys) and 65 (class_id)

3. **Setup Entrypoint Pubkey Source**: Pass pubkeys as entrypoint parameters.
   - Private function parameters are private (not visible in calldata)
   - No privacy concern

---

## Appendix: Files to Modify

### Noir (contracts/)

- `contracts/account/src/main.nr`
- `contracts/account/src/account_actions.nr`
- `contracts/authenticators/ecdsa-k256/src/main.nr`
- `contracts/libs/authwit/src/lib.nr`
- `contracts/libs/ecdsa-authwit/src/lib.nr`
- `contracts/libs/constants/src/lib.nr`
- `contracts/libs/parser/src/lib.nr` (optional - deprecate)

### TypeScript (src/obsidion/)

- `src/obsidion/ObsidionAccount.ts`
- `src/obsidion/ObsidionAccountEntrypoint.ts`
- `src/obsidion/ObsidionAccountContractManager.ts`
- `src/obsidion/ObsidionWallet.ts`
- `src/obsidion/authenticators/ValidationMode.ts`
- `src/obsidion/authenticators/ObsidionAuthenticatorBase.ts`
- `src/obsidion/authenticators/EcdsaKAuthenticator.ts`
- `src/obsidion/authenticators/WebAuthnAuthenticator.ts`
- `src/obsidion/authenticators/MobileWebAuthnAuthenticator.ts`
- `src/obsidion/authenticators/EcdsaRAuthenticator.ts`
- `src/obsidion/authenticators/DevAuthenticator.ts`
- `src/obsidion/authenticators/interfaces.ts`

### TypeScript (src/services/)

- `src/services/EcdsaK256AuthenticatorService.ts`
- Other authenticator services as needed

### Tests (test/)

- `test/account/account.test.ts` (NEW)
- `test/account/lazy.test.ts` (REMOVE or major updates)
- `test/account/utils.ts` (update as needed)

---

## Related Documents

- `docs/account.md` - Account abstraction documentation
- `docs/private-control-plane-refactor.md` - Previous refactor
- `docs/benchmark_new.txt` - Gate count benchmarks
