---
title: Account
---

# ObsidionAccountAlpha

Non-modular account contract optimized for the upcoming Aztec alpha.

## Motivation

The current `ObsidionAccount` uses a **modular architecture** where signature verification is
performed by an external authenticator module contract (e.g., `EcdsaK256Module`, `WebauthnModule`).
This requires an extra cross-contract call per transaction, adding:

- **~107k gates** per tx (`private_kernel_inner` for the module call)
- **~2-3 seconds** of additional simulation/proving time

For the alpha launch, we want maximum performance. `ObsidionAccountAlpha` eliminates this overhead
by **inlining** signature verification directly in the account contract.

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

| Feature                | Modular Account                             | Alpha Account                                 |
| ---------------------- | ------------------------------------------- | --------------------------------------------- |
| Signature verification | External module contract                    | Inline in account                             |
| Key storage            | Module stores `EcdsaPublicKeyNote`          | Account stores `BoolNote` keyed by `key_id`   |
| Key identifier         | `(module_address, pubkey_index)`            | `poseidon2(pubkey_x_packed, pubkey_y_packed)` |
| Setup params           | `auth_module_address, pub_key_x, pub_key_y` | `pub_key_x, pub_key_y`                        |
| Recovery               | Supported (Schnorr module)                  | Master-secret-key proof (see §Recovery)       |
| Delegation             | Supported                                   | Removed                                       |
| Module management      | `enable_module`, `get_module_status`        | N/A                                           |
| Key management         | Via module's `install()`                    | `enable_key(pub_key_x, pub_key_y)`            |

## Key ID Computation

The `key_id` is computed by packing each 32-byte pubkey coordinate into two 128-bit Fields (16 bytes
each), then hashing with poseidon2:

```noir
key_id = poseidon2_hash_with_separator(
    [pack(pubkey_x[0..16]), pack(pubkey_x[16..32]),
     pack(pubkey_y[0..16]), pack(pubkey_y[16..32])],
    DOM_SEP__ALPHA_KEY_ID
)
```

This is deterministic and matches between Noir and TypeScript.

## Entrypoints

The 4 standard entrypoints are preserved with identical flow semantics. A 5th
entrypoint, `entrypoint_cancel`, is added to support the cancel-tx feature
(see [cancel-retry.md](./cancel-retry.md)):

| Entrypoint                     | Description                                              |
| ------------------------------ | -------------------------------------------------------- |
| `entrypoint`                   | Normal tx, validates signature via witness pubkey        |
| `entrypoint_with_intent`       | Normal tx with authwit (intent hash authorization)       |
| `entrypoint_setup`             | First tx: initializes account + enables key + validates  |
| `entrypoint_setup_with_intent` | First tx with authwit support                            |
| `entrypoint_cancel`            | Cancel an in-flight tx by burning its `tx_nonce` (alpha) |

Additional functions:

- `enable_key(pub_key_x, pub_key_y)` — add a new key post-initialization (self-call only)
- `recover_account(...)` — add a new key by proving master secret key knowledge (see §Recovery)
- `verify_private_authwit(inner_hash)` — authwit verification (unchanged flow)
- `get_is_account_initialized()` — utility view
- `get_key_status(key_id)` — utility view

## Cancel

`ObsidionAccountAlpha` ships a dedicated cancel entrypoint that lets a user
burn a stuck mempool tx's `tx_nonce`, racing the original on a first-to-mine
nullifier collision:

```noir
fn entrypoint_cancel(
    fee_method: u8,
    fee_call: FunctionCall,
    tx_nonce: Field,
    ovsk_m_hi: Field, ovsk_m_lo: Field,    // outgoing viewing secret key
    tsk_m_hi: Field,  tsk_m_lo: Field,     // tagging secret key
)
```

Authentication is master-key knowledge (the same canonical check
`recover_account` uses), not WebAuthn — the user can cancel from any device
that holds the master secret keys without needing the original passkey. The
body has no app payload, no Schnorr verification, and no `execute_calls`
beyond the FPC fee call, making the cancel proof strictly cheaper than
re-running the full `entrypoint`.

The collision is load-bearing: the same `tx_nonce` produces a bit-identical
`poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER)` regardless
of which entrypoint emits it, so original-vs-cancel and original-vs-speed-up
are all forced through the same first-to-mine choke point. The full
end-to-end mechanics — `cancellable=true` plumbing, persistent
`PendingTxStore`, `proveCancel`, joint-state polling, and the speed-up
status in alpha — live in [cancel-retry.md](./cancel-retry.md).

## Recovery

### Motivation

Passkeys (WebAuthn P-256 credentials) are domain-bound to the RP ID (e.g. `obsidion.xyz`). If
Obsidion's domain goes down — company shuts down, DNS expires, infrastructure failure — users lose
access to their passkey and cannot authorize transactions. Without a recovery mechanism the account
and all its assets are permanently locked.

The master secret key is already stored in iCloud Keychain (synced across Apple devices). It is the
single root from which all Aztec keys and the account address are derived. This makes it the natural
recovery credential: as long as the user retains access to their Apple account, they can recover.
Users who want extra assurance can export the master secret key as a physical backup.

### Dropped alternatives

**Schnorr recovery kit.** A dedicated Schnorr key pair stored alongside the master secret. Rejected
because it adds a second secret the user must safeguard. If you lose the master secret you cannot
decrypt private state anyway, so a separate Schnorr key buys nothing — and if you store both
together, leaking the recovery kit leaks the master secret too.

**Persistent-domain passkey (e.g. `recovery.obsidion.xyz`).** Create the passkey on a domain that
outlives the main app. Rejected because (a) it still depends on Obsidion infrastructure being
reachable to serve the `.well-known/webauthn` file for Related Origins, and (b) if the company
disappears, no domain is truly persistent.

**WebAuthn Related Origins.** Allows passkeys created on one domain to be used on another. Rejected
because the _original_ domain must serve a `.well-known/webauthn` manifest — exactly the thing
that's unavailable when the domain is down.

**PRF extension.** WebAuthn PRF could derive a stable secret from the passkey, but browser/OS
support is inconsistent and it still requires the original RP ID to be reachable for credential
assertion.

### How `recover_account` works

The recovery entrypoint proves knowledge of the master secret key without exposing the most
sensitive derived keys.

**Key derivation recap (off-circuit, TypeScript):**

```
master_secret_key
  → SHA-512 → nsk_m  (nullifier secret key)     → npk_m  = nsk_m * G
  → SHA-512 → ivsk_m (incoming viewing secret)   → ivpk_m = ivsk_m * G
  → SHA-512 → ovsk_m (outgoing viewing secret)   → ovpk_m = ovsk_m * G
  → SHA-512 → tsk_m  (tagging secret key)        → tpk_m  = tsk_m * G
```

SHA-512 is not available in Noir circuits, so the secret → public key derivation cannot happen
entirely in-circuit. Instead the entrypoint accepts a mix of secret keys and public key hints.

**Sensitivity triage:**

| Key    | Role                    | Sensitivity                                               | Passed as                |
| ------ | ----------------------- | --------------------------------------------------------- | ------------------------ |
| nsk_m  | Nullifies notes         | **High** — leaking it lets an attacker nullify your notes | Public key hint (npk_m)  |
| ivsk_m | Decrypts incoming notes | **High** — leaking it exposes all private state           | Public key hint (ivpk_m) |
| ovsk_m | Tags outgoing notes     | Low — only reveals which notes you sent                   | **Secret scalar**        |
| tsk_m  | Tagging (unused)        | Negligible — not used in current protocol                 | **Secret scalar**        |

**In-circuit verification:**

```
1. ovpk_m = fixed_base_scalar_mul(ovsk_m)     // derive public key from secret
2. tpk_m  = fixed_base_scalar_mul(tsk_m)      // derive public key from secret
3. public_keys = { npk_m (hint), ivpk_m (hint), ovpk_m (derived), tpk_m (derived) }
4. assert AztecAddress::compute(public_keys, partial_address) == self.address
5. _enable_key(new_pub_key_x, new_pub_key_y)
```

Step 4 is the crux: `AztecAddress::compute` hashes all four public keys with the partial address to
produce the account address. If any key is wrong, the address won't match. And since
`ovsk_m`/`tsk_m` can only be derived from the master secret (via SHA-512, a one-way function),
proving knowledge of them transitively proves knowledge of the master secret.

**Security properties:**

- `nsk_m` and `ivsk_m` never enter the circuit as secrets — zero leakage risk for the critical keys.
- `ovsk_m` and `tsk_m` are private inputs to the proof — they are never visible on-chain.
- No `msg_sender` check: authorization IS the key knowledge. Anyone can submit the recovery tx, but
  only someone with the master secret can produce valid inputs.
- Account must be initialized (`is_initialized.get_note()`) to prevent recovery on undeployed
  accounts.

**Noir signature:**

```noir
#[external("private")]
fn recover_account(
    ovsk_m_hi: Field, ovsk_m_lo: Field,   // outgoing viewing secret key
    tsk_m_hi: Field,  tsk_m_lo: Field,    // tagging secret key
    npk_m_x: Field,   npk_m_y: Field,     // nullifier public key (hint)
    ivpk_m_x: Field,  ivpk_m_y: Field,    // incoming viewing public key (hint)
    partial_address: Field,
    new_pub_key_x: [u8; 32],              // new passkey to enable
    new_pub_key_y: [u8; 32],
)
```

**TypeScript helper:**

```typescript
import { buildRecoverAccountCall } from "@obsidion/sdk/obsidion/alpha/account/recovery"

const call = await buildRecoverAccountCall(
  accountAddress, // the account to recover
  masterSecretKey, // Fr — the master secret
  contractInstance, // ContractInstanceWithAddress
  newPubKeyX, // Uint8Array (32 bytes)
  newPubKeyY, // Uint8Array (32 bytes)
)
```

The helper derives all keys from the master secret, computes the partial address, and returns an
encoded `FunctionCall` ready to submit.

## Gate Count: Expected Savings

The module call adds one `private_kernel_inner` (~107k gates) per transaction. By inlining, the
alpha account removes this overhead. The entrypoint function itself grows slightly (it now includes
the verification logic), but the net savings is significant:

**Current modular system (K256, from benchmark_new.txt):**

| Pattern                      | Total Gates |
| ---------------------------- | ----------- |
| entrypoint                   | 791,482     |
| entrypoint_with_intent       | 1,031,867   |
| entrypoint_setup             | 841,773     |
| entrypoint_setup_with_intent | 1,080,143   |

**Expected alpha savings per tx: ~107k gates** (one fewer `private_kernel_inner`), minus a small
increase in the entrypoint function itself (~50k for K256 verification inlined).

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
│   │   ├── ObsidionAccountEntrypoint.ts       # Alpha entrypoint (no module in ABI)
│   │   └── recovery.ts                        # Recovery helper (buildRecoverAccountCall)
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

| Contract                        | Purpose                                            |
| ------------------------------- | -------------------------------------------------- |
| `contracts/alpha_account/`      | Production contract (WebAuthn P-256)               |
| `contracts/alpha_account_test/` | Test contract (ECDSA K256, for Node.js benchmarks) |

## Migration Notes

- Old modular tests (`test/account/`, `test/recovery/`, `test/auto-shield/`) are expected to break.
  They are effectively deprecated by the alpha effort.
- Old modular class exports in `src/obsidion/index.ts` are commented out (not deleted) to allow
  rollback if needed.
- Services (`src/services/`) and non-account tests continue to import `ObsidionWallet` /
  `ObsidionWalletTest` from the same path -- no cascading changes.
