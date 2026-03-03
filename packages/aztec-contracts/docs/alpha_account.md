# ObsidionAccountAlpha

Non-modular account contract optimized for the upcoming Aztec alpha.

## Motivation

The current `ObsidionAccount` uses a **modular architecture** where signature verification is performed by an external authenticator module contract (e.g., `EcdsaK256Module`, `WebauthnModule`). This requires an extra cross-contract call per transaction, adding:

- **~107k gates** per tx (`private_kernel_inner` for the module call)
- **~2-3 seconds** of additional simulation/proving time

For the alpha launch, we want maximum performance. `ObsidionAccountAlpha` eliminates this overhead by **inlining** signature verification directly in the account contract.

## Architecture Comparison

### Current Modular System

```
entrypoint → validate() → Module::at(addr).validate(outer_hash).call()
                                ↓
                        [external contract call]
                                ↓
                        EcdsaK256Module::validate()
                                ↓
                        [private_kernel_inner ~107k gates]
```

**Storage:**
- `enabled_modules: Map<AztecAddress, SinglePrivateImmutable<ModuleNote>>`
- `is_initialized: SinglePrivateImmutable<BoolNote>`
- `intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote>>`

**Witness layout (module-based):**
```
[0]: module_address
[1]: pubkey_index
[2+]: signature + scheme-specific data
```

### Alpha System

```
entrypoint → validate_normal() → inline verify_signature()
                                    [no external call]
```

**Storage:**
- `enabled_keys: Map<Field, SinglePrivateImmutable<BoolNote>>` (key = poseidon2 hash of pubkey)
- `is_initialized: SinglePrivateImmutable<BoolNote>`
- `intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote>>`

**Witness layout (alpha):**
```
[0..31]:  pub_key_x (32 bytes)
[32..63]: pub_key_y (32 bytes)
[64+]:    signature + scheme-specific data
```

## What Changed

| Feature | Modular Account | Alpha Account |
|---|---|---|
| Signature verification | External module contract | Inline in account |
| Key storage | Module stores `EcdsaPublicKeyNote` | Account stores `BoolNote` keyed by `key_id` |
| Key identifier | `(module_address, pubkey_index)` | `poseidon2(pubkey_x_packed, pubkey_y_packed)` |
| Setup params | `auth_module_address, pub_key_x, pub_key_y` | `pub_key_x, pub_key_y` |
| Recovery | Supported | Removed |
| Delegation | Supported | Removed |
| Module management | `enable_module`, `get_module_status` | N/A |
| Key management | Via module's `install()` | `enable_key(pub_key_x, pub_key_y)` |

## Key ID Computation

The `key_id` is computed by packing each 32-byte pubkey coordinate into two 128-bit Fields (16 bytes each), then hashing with poseidon2:

```noir
key_id = poseidon2_hash_with_separator(
    [pack(pubkey_x[0..16]), pack(pubkey_x[16..32]),
     pack(pubkey_y[0..16]), pack(pubkey_y[16..32])],
    DOM_SEP__ALPHA_KEY_ID
)
```

This is deterministic and matches between Noir and TypeScript.

## Entrypoints

All 4 entrypoints are preserved with identical flow semantics:

| Entrypoint | Description |
|---|---|
| `entrypoint` | Normal tx, validates signature via witness pubkey |
| `entrypoint_with_intent` | Normal tx with authwit (intent hash authorization) |
| `entrypoint_setup` | First tx: initializes account + enables key + validates |
| `entrypoint_setup_with_intent` | First tx with authwit support |

Additional functions:
- `enable_key(pub_key_x, pub_key_y)` — add a new key post-initialization (self-call only)
- `verify_private_authwit(inner_hash)` — authwit verification (unchanged flow)
- `get_is_account_initialized()` — utility view
- `get_key_status(key_id)` — utility view

## Gate Count: Expected Savings

The module call adds one `private_kernel_inner` (~107k gates) per transaction. By inlining, the alpha account removes this overhead. The entrypoint function itself grows slightly (it now includes the verification logic), but the net savings is significant:

**Current modular system (K256, from benchmark_new.txt):**

| Pattern | Total Gates |
|---|---|
| entrypoint | 791,482 |
| entrypoint_with_intent | 1,031,867 |
| entrypoint_setup | 841,773 |
| entrypoint_setup_with_intent | 1,080,143 |

**Expected alpha savings per tx: ~107k gates** (one fewer `private_kernel_inner`), minus a small increase in the entrypoint function itself (~50k for K256 verification inlined).

**Net expected saving: ~57k gates per transaction (~7% for normal, ~5% for setup).**

> Run `PROFILE=true pnpm test test/alpha_account/alpha_account.test.ts` to collect actual numbers.

## TypeScript Integration

### Directory Structure

```
src/obsidion/
├── alpha/
│   ├── account/
│   │   ├── ObsidionAccount.ts          # Alpha account (implements Account)
│   │   ├── ObsidionAccountContractManager.ts  # Alpha contract manager
│   │   └── ObsidionAccountEntrypoint.ts       # Alpha entrypoint (no module in ABI)
│   └── auth/
│       ├── AlphaAuthProvider.ts         # Interface (extends AuthWitnessProvider)
│       ├── EcdsaK256AlphaAuthProvider.ts # K256 impl (for testing)
│       └── WebAuthnAlphaAuthProvider.ts  # WebAuthn impl (for production)
├── account/                             # Archived modular account classes
│   ├── ObsidionAccount.ts
│   ├── ObsidionAccountContractManager.ts
│   └── ObsidionAccountEntrypoint.ts
├── ObsidionWallet.ts                    # New alpha wallet
├── _ObsidionWallet.ts                   # Archived modular wallet
├── ObsidionWalletTest.ts                # Unchanged (extends ObsidionWallet)
└── index.ts                             # Re-exports alpha as default
```

### AlphaAuthProvider Interface

```typescript
interface AlphaAuthProvider extends AuthWitnessProvider {
  getPubkeys(): Promise<[Buffer, Buffer]>
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
```

No module address, no pubkey index -- the witness carries the full pubkey bytes.

## Contracts

| Contract | Purpose |
|---|---|
| `contracts/alpha_account/` | Production contract (WebAuthn P-256) |
| `contracts/alpha_account_test/` | Test contract (ECDSA K256, for Node.js benchmarks) |

## Migration Notes

- Old modular tests (`test/account/`, `test/recovery/`, `test/auto-shield/`) are expected to break. They are effectively deprecated by the alpha effort.
- Old modular class exports in `src/obsidion/index.ts` are commented out (not deleted) to allow rollback if needed.
- Services (`src/services/`) and non-account tests continue to import `ObsidionWallet` / `ObsidionWalletTest` from the same path -- no cascading changes.
