---
title: Obsidion Account
---
# Obsidion Account

The authoritative internal reference for the Obsidion account — what it is, and how it works
**both as a smart contract and as a wallet** (the secret-key model behind it).

> **Naming.** The code says **Obsidion**; the product ships as **zk.money**. They are the same
> thing — this doc uses "Obsidion" because that's what the source uses.

**Audience:** internal engineers who already know Aztec basics (PXE, private execution, notes,
nullifiers, master keys). For protocol background see the
[Aztec docs](https://docs.aztec.network/) and the
[accounts page](https://docs.aztec.network/developers/docs/foundational-topics/accounts).

This doc is the unified, current source of truth. It links out to three focused deep-dives rather
than repeating them:

- [`secret-key.md`](./secret-key.md) — how the MSK is **derived from the passkey's WebAuthn PRF**
  (dual-salt, provider/AAGUID slot pick, cross-device determinism, supported providers). Authoritative
  for the detailed secret-key model; the [MSK section](#the-secret-key-msk) below is its summary.
- [`cancel-retry.md`](./cancel-retry.md) — the full cancel / speed-up transaction lifecycle.
- [`private-state-security.md`](./private-state-security.md) — the private-state
  threat model behind the "keys are append-only, never disabled" decision.

> This file supersedes the former `alpha_account.md`, whose claims had drifted from the code
> (recovery signature, iCloud sync, PRF) — all corrected here.

---

## Table of Contents

- [Overview](#overview)
- [The account at a glance](#the-account-at-a-glance)
- [Key and address derivation](#key-and-address-derivation)
- [The secret key (MSK)](#the-secret-key-msk)
- [The signing key (passkey)](#the-signing-key-passkey)
- [The account contract](#the-account-contract)
- [Contract variants](#contract-variants)
- [Entrypoints](#entrypoints)
- [A private contract: deployment and registration](#a-private-contract-deployment-and-registration)
- [Fee payment (FPC)](#fee-payment-fpc)
- [Authwit: the batched meta-hash model](#authwit-the-batched-meta-hash-model)
- [Recovery](#recovery)
- [Cancel (and retry)](#cancel-and-retry)
- [Security model](#security-model)
- [The "alpha" account](#the-alpha-account)
- [Future directions](#future-directions)
- [References](#references)

---

## Overview

An Obsidion account is an **Aztec account contract** (`ObsidionAccountAlpha`) plus the **wallet
key material** that controls it. Two distinct keys do two different jobs:

| Key | What it is | What it does | Where it lives |
| --- | --- | --- | --- |
| **Master Secret Key (MSK)** | A single Aztec `Fr` scalar | Root of all Aztec keys; derives the account address; decrypts/nullifies your notes; authenticates recovery & cancel | Derived from the passkey PRF; cached in the iOS Keychain ([`secret-key.md`](./secret-key.md)) |
| **Signing key (passkey)** | A WebAuthn P-256 credential | Authorizes transactions (signs each tx) | Secure Enclave / platform authenticator |

The split matters: **the passkey signs transactions, the MSK *is* your identity and private
state.** Losing the passkey is recoverable (prove MSK knowledge, enroll a new passkey). Losing the
MSK is not — it is the root from which the address and all viewing/nullifying keys derive.

The contract verifies the passkey's P-256 signature **inline** (no external module call), stores
enabled signing keys as private notes, and exposes a small set of entrypoints for normal
transactions, first-tx setup, transaction authorization (authwit), recovery, and cancellation.

---

## The account at a glance

`ObsidionAccountAlpha`
([`packages/contracts/contracts/alpha/alpha_account/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/main.nr))
is a standard Aztec account contract: every transaction enters through an **entrypoint** that
validates a signature over the call payload, then dispatches the requested calls.

On the SDK side, `ObsidionAccount`
([`packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts`](../../packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts))
implements Aztec's `Account` interface. It builds a `TxExecutionRequest`, picks the right
entrypoint (setup vs normal — see [Entrypoints](#entrypoints)), and on a first transaction passes
the passkey pubkey so the account can enroll it (`ObsidionAccount.ts:98-121`). This is the same
account-abstraction shape Aztec's built-in accounts use — Obsidion's contribution is the inline
WebAuthn verification and the batched-authwit model, not a new transaction-submission mechanism.

```
tx → entrypoint(app_payload, fee_method, cancellable)
       ├── assert account initialized
       ├── validate_normal: load passkey witness, check key enabled, verify P-256 sig
       └── execute_calls: pay fee, (optionally) store intent hashes, run the calls
```

---

## Key and address derivation

Everything derives from the MSK. Given the MSK (`secretKey: Fr`), Aztec's `deriveKeys` produces the
master key material and the v5 `PublicKeys` record committed into the account address. That record
has **six** entries — `npkMHash`, `ivpkM`, `ovpkMHash`, `tpkMHash`, `mspkMHash`, and `fbpkMHash` —
and the address is a function of all six, a fixed salt, and the contract instance:

```
MSK (Fr)
  └── deriveKeys(MSK)
        ├── nsk_m   (nullifier secret)        → npk_m
        ├── ivsk_m  (incoming viewing secret) → ivpk_m
        ├── ovsk_m  (outgoing viewing secret) → ovpk_m
        └── tsk_m   (tagging secret)          → tpk_m

v5 PublicKeys = {
  npkMHash, ivpkM, ovpkMHash, tpkMHash, mspkMHash, fbpkMHash
}

CompleteAddress = fromSecretKeyAndInstance(MSK, instance)
  where instance = getContractInstanceFromInstantiationParams(
      artifact, { salt: Fr(1), publicKeys: deriveKeys(MSK).publicKeys })
```

- `DEFAULT_ACCOUNT_SALT = Fr(1)` and the derivation live in
  [`ObsidionAccountContractManager.ts:21,112-131`](../../packages/sdk/src/obsidion/alpha/account/ObsidionAccountContractManager.ts).
- The MSK is **derived from the account passkey's WebAuthn PRF output** under a fixed salt — not a
  random scalar. Full mechanism (dual-salt, provider/AAGUID slot pick, determinism) in
  [`secret-key.md`](./secret-key.md).

Because the address is a pure function of the MSK (plus the fixed salt and artifact), the **same MSK
always reproduces the same account** — which is exactly what makes the PRF-derived secret-key model's
recovery and cross-device restore work: the same passkey re-derives the same MSK (see
[`secret-key.md`](./secret-key.md)).

### What each derived key can do

| Key | Role | Compromise impact |
| --- | --- | --- |
| `ivsk_m` | Decrypt incoming notes | Read all private state |
| `nsk_m` | Compute nullifiers | Spend / nullify notes |
| `ovsk_m` | Tag outgoing notes | Reveals what you sent (low) |
| `tsk_m` | Tagging | Negligible in current protocol |

The full threat analysis (why "signing key only" can't construct proofs, why `nsk` is the real
lock on funds) is in
[`private-state-security.md`](./private-state-security.md#key-hierarchy-and-attack-surface).
Recovery and cancel exploit the fact that `ovsk_m`/`tsk_m` can only be derived from the MSK — see
[Recovery](#recovery).

---

## The secret key (MSK)

> **Authoritative deep-dive: [`secret-key.md`](./secret-key.md).** The MSK is **derived from the
> passkey's WebAuthn PRF output**, not `Fr.random()`. This section covers only **where the MSK lives
> at rest**; the derivation, the dual-salt / provider-AAGUID slot pick, the supported-provider matrix,
> and cross-device determinism are all in [`secret-key.md`](./secret-key.md).

The MSK is the root credential — derived from the passkey PRF (above link), then held at rest as
described below. How it is held is one of the most security-sensitive parts of the account model.

### Source of truth: the passkey PRF

The MSK is **regenerated from the account passkey's WebAuthn PRF output** at login / on a new device.
Cross-device reach comes from the **synced passkey** — the same credential re-derives the same MSK —
**not** from syncing the raw secret; the "flip on `kSecAttrSynchronizable` and sync the raw MSK"
alternative was considered and **not** taken. See [`secret-key.md`](./secret-key.md) for the
derivation, dual-salt slot pick, supported providers, and cross-device determinism.

### At rest: the device-local Keychain cache

The PRF-derived MSK is cached at rest in the iOS Keychain via the native `SecureKeys` JSI module
([`packages/mobile/obsidion/react-native-keys/ios/SecureKeysBridge.swift`](../../packages/mobile/obsidion/react-native-keys/ios/SecureKeysBridge.swift)),
reseeded from the PRF on recovery / a cold cache:

- Single Keychain entry — service `"obsidion.aztec"`, account `"aztec_master_secret"`
  (`SecureKeysBridge.swift:184-185`).
- Protected on real devices by **biometry or the device passcode**
  (`[.biometryAny, .or, .devicePasscode]`) and accessible only while the device is unlocked
  (`kSecAttrAccessibleWhenUnlocked`) (`SecureKeysBridge.swift:715,720`).
- **Not synced.** The Keychain query deliberately omits `kSecAttrSynchronizable`
  (`masterSecretQueryBase`, `SecureKeysBridge.swift:606-615`). The cache is device-local; cross-device
  continuity comes from re-deriving via the passkey PRF, not from syncing this entry.

> **Note.** This entry is the at-rest **cache** of the PRF-derived MSK; it is device-local — the
> `masterSecretQueryBase` query deliberately omits `kSecAttrSynchronizable`. Cross-device continuity
> comes from re-deriving the MSK via the passkey PRF, not from syncing this entry. (Earlier native
> comments and the now-deleted `alpha_account.md` described this entry as iCloud-synced — stale.)

At runtime the MSK is cached in-process for the lifetime of the process by the singleton
`MobileAlphaAuthService`
([`packages/mobile/wallet-mobile/src/platform/passkey/MobileAlphaAuthService.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/MobileAlphaAuthService.ts)),
cleared only on explicit logout — so biometric unlock is prompted once per process, not per
transaction.

---

## The signing key (passkey)

The signing key is a **WebAuthn P-256 (ES256) credential** — a passkey. It authorizes
transactions; it is *not* the MSK and is never used to derive the address.

On mobile, passkeys are created and asserted through `react-native-passkeys`
([`packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts`](../../packages/mobile/wallet-mobile/src/platform/passkey/PasskeyAPIMobile.ts)):

- **RP ID** `"auth.zk.money"`
  ([`rp.ts:5`](../../packages/mobile/wallet-mobile/src/platform/passkey/rp.ts)), **platform**
  authenticator, `residentKey: "required"`, `userVerification: "required"`.
- `pubKeyCredParams` lists ES256 (`-7`, P-256) **and an RS256 (`-257`) fallback**
  (`PasskeyAPIMobile.ts:72-75`). Note: **only P-256 verifies on-chain** — the contract's verifier
  is `ecdsa_secp256r1` (see below). RS256 is in the request for credential-creation breadth, not
  because an RS256 credential could authorize a transaction.
- The MSK is **not** embedded in the passkey's `user.id` — the user handle is random bytes; the MSK
  is managed entirely separately (`PasskeyAPIMobile.ts:44-59`).
- The P-256 public key (64 bytes, `x || y`) is extracted from the attestation object's CBOR.

The SDK turns a passkey assertion into an Aztec `AuthWitness` via `WebAuthnAlphaAuthProvider`
([`packages/sdk/src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.ts`](../../packages/sdk/src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.ts)),
which lays out the witness exactly as the contract expects:

```
witness[0..31]    pub_key_x        (32 bytes)
witness[32..63]   pub_key_y        (32 bytes)
witness[64..127]  signature        (64 bytes, r||s)
witness[128..164] authenticator_data (37 bytes)
witness[165]      client_data_json_len
witness[166..]    client_data_json (≤ 256 bytes)
```

Total capacity `MAX_WITNESS_LEN = 500`
([`packages/sdk/src/utils/constants.ts:18`](../../packages/sdk/src/utils/constants.ts),
`authwit.nr:3-23`).

### Test mode

When `IS_TEST_ACCOUNT` is set (Maestro automation, CI), the production passkey path is swapped for
ECDSA K256 signing so there are no biometric prompts:
`useAuthenticator.ts:29-31` selects `TestAlphaAuthService` → `EcdsaK256AlphaAuthProvider`, and the
test wallet targets a **separate** test contract `obsidionAccountAlphaTest`
([`alpha_account_test/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account_test/src/main.nr)).
The production `ObsidionAccountAlpha` only accepts P-256 WebAuthn — it does **not** accept K256.

---

## The account contract

`ObsidionAccountAlpha` verifies signatures **inline** (no external authenticator module) and keeps
two private maps (`main.nr:50-54`):

```noir
struct Storage<Context> {
    enabled_keys:   Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
    intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
}
```

- `enabled_keys` — keyed by a `key_id` derived from a passkey pubkey; presence of a `true`
  `BoolNote` means "this key may authorize transactions."
- `intents_hashes` — stores authorized intent hashes for the batched authwit model
  (see [Authwit](#authwit-the-batched-meta-hash-model)).

The `key_id` packs each 32-byte pubkey coordinate into two field halves and hashes them with a
domain separator ([`lib/src/keys.nr:13-23`](../../packages/contracts/contracts/alpha/lib/src/keys.nr)):

```noir
key_id = poseidon2_hash_with_separator(
    [pack(x[0..16]), pack(x[16..32]), pack(y[0..16]), pack(y[16..32])],
    DOM_SEP__ALPHA_KEY_ID,
)
```

Signature verification is a standard WebAuthn P-256 check
([`webauthn.nr:5-42`](../../packages/contracts/contracts/alpha/alpha_account/src/webauthn.nr)):
base64url-encode the challenge and assert it appears in `clientDataJSON`, SHA-256 the client data,
concatenate with `authenticatorData`, SHA-256 again, then `std::ecdsa_secp256r1::verify_signature`
against the witness pubkey.

Keys are **append-only**: there is `enable_key` (and the setup/recovery paths that call it) but no
`disable_key`. That is a deliberate decision grounded in the limits of private-state verification —
see [Security model](#security-model).

---

## Contract variants

There are **three** account contracts under
[`packages/contracts/contracts/alpha/`](../../packages/contracts/contracts/alpha/). Only the first
is ever deployed/proven for real users; the other two exist to make testing and gas estimation
work.

| Contract | Signature check | Purpose |
| --- | --- | --- |
| `alpha_account` (`ObsidionAccountAlpha`) | Inline P-256 WebAuthn (`verify_webauthn_p256`) | **Production.** What real accounts run and what real proving uses. |
| `alpha_account_test` (`ObsidionAccountAlphaTest`) | Inline **ECDSA K256** | **Automated testing** (Maestro/CI). Selected when `IS_TEST_ACCOUNT` is set, so flows run without biometric/passkey prompts. Same `enabled_keys`/`intents_hashes` storage and entrypoints; only the signature scheme differs. |
| `alpha_account_simulated` (`ObsidionAccountAlphaSimulated`) | **None** (stub) | **Kernelless gas estimation** during simulation. Never proven or deployed. |

### The simulated stub (`alpha_account_simulated`)

This stub exists to make on-device gas estimation **fast**. Simulating against the real contract
would still execute the expensive P-256 / master-key account-validation circuits during simulation
just to find out how much gas a transaction will cost. The stub strips those so the kernelless
simulation stays cheap.

**How it's wired** (all in the SDK `ObsidionWallet`, which mobile uses unchanged):

1. `ObsidionWallet.sendTx` runs a **kernelless pre-simulation** before proving
   (`ObsidionWallet.ts:921-1000`).
2. `simulateTx` (`:648`) splits the payload; the entrypoint leg goes to `simulateViaStubEntrypoint`
   (`:726`), which builds a txRequest with the no-op `StubAlphaAuthProvider` (returns a zeroed
   `MAX_WITNESS_LEN` witness — `StubAlphaAuthProvider.ts`) and calls `pxe.simulateTx` with a
   `SimulationOverrides` that re-points the account's `currentContractClassId` to the stub's class
   (`buildAccountOverrides`, `:2373`).
3. Because contract overrides are supplied, PXE applies its default **`skipKernels: true`** — the
   simulation skips kernel proving entirely (no signature work, no master-key check). The stub
   artifact is loaded once via `getSimulatedAlphaAccountArtifact()`
   (`packages/contracts/src/services/utils.ts:87`); `alpha_account` and `alpha_account_test` share
   the same simulated stub.
4. The result drives two things in `sendTx`: **exact gas limits** (`getGasLimits(simResult)`,
   replacing an over-allocating fallback) and **authwit capture** (offchain
   `CallAuthorizationRequest` effects emitted during simulation are re-injected for proving).

**Gas-parity invariant (load-bearing).** The stub strips signature/master-key *verification*, but it
aims to emit the **same gas-bearing private side effects** as production — nullifiers, note hashes,
encrypted-log messages, read requests, and public-call counts — so the estimate matches. The stub's
source documents this per entrypoint (e.g. `_enable_key`'s note write is reproduced inline even
though `validate_setup` is dropped — [`alpha_account_simulated/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account_simulated/src/main.nr)).
If the side effects drift, the simulated `gasUsed` under-counts what proving actually consumes and
the real (proven) tx fails with *"The gas used exceeds the gas limits."*

> **Known caveat:** the stub's `verify_private_authwit` deliberately **drops** the production storage
> read (`intents_hashes.at(...).get_note()`) — it surfaced a *"Failed to get a note"* error during
> mobile simulation — so simulation under-estimates by exactly one read request per
> `verify_private_authwit` call (`alpha_account_simulated/src/main.nr:270-281`). It's tolerated as
> long as proving still fits; if a prove ever fails on this, a dummy read request gets added back.

**Real proving is unaffected.** The override applies only to the simulation call;
`sendTx`'s actual proof is generated against the production `ObsidionAccountAlpha` class with real
witnesses. On mobile this all runs on-device: the pre-simulation executes against the mobile PXE,
then native JSI proving runs against production — there is no mobile-specific simulated-stub code,
the shared SDK path is used as-is.

---

## Entrypoints

| Entrypoint | Purpose |
| --- | --- |
| `entrypoint` | Normal tx — validates the passkey signature via the witness pubkey |
| `entrypoint_with_intent` | Normal tx that also authorizes intents (batched authwit) |
| `entrypoint_setup` | First tx — initializes the account, enrolls the passkey, validates |
| `entrypoint_setup_with_intent` | First tx + intents |
| `entrypoint_setup_intents_only` | Sponsored first tx — initializes the account, enrolls the passkey, and authorizes intents without executing app calls |
| `authorize_intents` | Existing account — authorizes an intent batch without executing app calls |
| `entrypoint_cancel` | Cancel an in-flight cancellable tx (master-key auth, no passkey) |

Other functions:

- `enable_key(pub_key_x, pub_key_y)` — enroll an additional passkey (self-call only; `main.nr:238-246`).
- `recover_account(...)` / `recover_account_setup(...)` — enroll a key by proving MSK knowledge
  (see [Recovery](#recovery)).
- `verify_private_authwit(inner_hash)` — `#[view]`; authorizes an intent by note membership
  (see [Authwit](#authwit-the-batched-meta-hash-model)).
- `get_key_status(key_id)` — `#[utility]` view.

The normal path validates by loading the passkey witness, checking the key is enabled, and
verifying the P-256 signature (`validate_normal`, `main.nr:201-219`). The setup path enrolls the
key from the entrypoint args first, marks the account initialized, then validates
(`validate_setup`, `main.nr:221-243`). The two intents-only paths are designed for a sponsoring
FPC's whitelisted call: their no-payload shape prevents a caller from making the sponsor pay for
arbitrary app calls.

---

## A private contract: deployment and registration

The Obsidion account is a **private contract — it is never publicly deployed.** This is a
privacy and cost decision, not an oversight.

When an account is created, the SDK does **not** broadcast a deployment transaction. Instead:

1. The contract **instance** is derived deterministically from the artifact, the fixed salt
   (`Fr(1)`), and the MSK-derived public keys
   (`ObsidionAccountContractManager.getContractInstance`, `:112-131`).
2. The account is **registered locally in the PXE** — `createObsidionAccount` calls
   `ObsidionAccountContractManager.create(..., register=true)`
   ([`ObsidionWallet.ts:442-454`](../../packages/sdk/src/obsidion/ObsidionWallet.ts)), which calls
   `ContractService.registerUserAccount` (`ObsidionAccountContractManager.ts:146-149`) →
   `pxe.registerContract` / `pxe.registerAccount`.
3. The account becomes "initialized" **lazily, on its first transaction**, via `entrypoint_setup`,
   which calls `mark_as_initialized_from_private_initializer` (`main.nr:82-97`) — emitting an
   initialization nullifier rather than a public deploy.

The upshot: the contract **class** does not need to be permanently registered on-chain, and the
**instance** does not need to be permanently deployed on-chain. (This is an Aztec protocol
capability the design leans on — stated here as intent, not as something proven by a single line of
code.) The benefits:

- **More privacy-preserving** — there is no public deployment record tying an address to the
  Obsidion account class at onboarding time.
- **Cheaper onboarding** — no upfront public-deployment cost; the account "exists" as soon as it's
  registered in the PXE, and pays only when it first transacts.

---

## Fee payment (FPC)

Aztec transactions need a fee payer. The account integrates fee payment directly:

- The four **app-submission** entrypoints (`entrypoint`, `entrypoint_with_intent`,
  `entrypoint_setup`, `entrypoint_setup_with_intent`) take a `fee_method` arg and call
  `set_as_fee_payer` via `execute_calls` (`main.nr:62,70,84,101,122-134`;
  [`lib/src/utils.nr:34-44`](../../packages/contracts/contracts/alpha/lib/src/utils.nr)).
- `entrypoint_setup_intents_only` and `authorize_intents` take no fee arguments and execute no app
  payload. A sponsoring FPC pays for and dispatches the whitelisted intents-only account call.
- `recover_account`, `recover_account_setup`, and `entrypoint_cancel` route a `fee_call` through
  `handle_recovery_fee` (`main.nr:266,285,320`; `lib/src/utils.nr:99-108`) — so recovery/cancel can
  pay via an FPC without the passkey.
- View / self-only utility methods (`verify_private_authwit`, `enable_key`, `get_key_status`) take
  no fee arg.

Fee bumping during a cancel race is covered in
[`cancel-retry.md`](./cancel-retry.md#provecancel--read-probe-prove).

---

## Authwit: the batched meta-hash model

This is the most distinctive part of the Obsidion account. A single transaction often needs to
authorize **several** inner calls (e.g. a token `transfer` that the recipient contract pulls). The
naïve approach signs one authwit per call — meaning **several passkey/Face ID prompts per tx**.
Obsidion batches them into **one signature**.

### How it works

1. Each intent produces an intent hash (`requestHash`). Up to `INTENT_HASHES_LEN = 4` are packed
   into an `intent_hashes[4]` array.
2. The entrypoint computes a single **combined payload hash** over the app payload and the intent
   hashes:

   ```
   combined_hash = poseidon2_hash_with_separator(
       [app_payload_hash, ...intent_hashes], DOM_SEP__SIGNATURE_PAYLOAD)
   ```

   (`ObsidionAccountEntrypoint.createTxExecutionRequest`, `:84-148`;
   [`lib/src/utils.nr:56-66`](../../packages/contracts/contracts/alpha/lib/src/utils.nr).)
3. The passkey **signs that one combined hash** — one prompt, regardless of how many intents the
   tx carries.
4. `entrypoint_with_intent` stores **a single `BoolNote`** keyed by the batch hash
   `compute_intents_hash(intent_hashes)` — one note for the whole 4-slot batch, **not** one note
   per intent (`main.nr:135-141`; `compute_intents_hash`, `lib/src/utils.nr:68-71`).

The sponsored intents-only path binds the same four intent hashes without an app payload:

```
intents_only_hash = poseidon2_hash_with_separator(
    intent_hashes, DOM_SEP__SIGNATURE_PAYLOAD)
```

`entrypoint_setup_intents_only` initializes the account and enrolls the signing key before writing
the batch note; `authorize_intents` validates an already-enabled key and writes the same note. Both
execute no calls. The four-element input is length-domain-separated from the five-element combined
`[app_payload_hash, ...intent_hashes]` form (`main.nr:149-167,297-307`;
`compute_intents_only_signature_hash`, `lib/src/utils.nr:68-72`).

### Why per-intent witnesses are empty

Because the single combined-payload signature already binds the intent hashes, the **per-intent
`AuthWitness` carries no signature bytes**. `ObsidionAccount.createAuthWit` returns a witness of
`MAX_WITNESS_LEN × Fr.ZERO` for a `CallIntent`/`IntentInnerHash`, and **throws** on a raw hash
(`ObsidionAccount.ts:124-160`) — passing a raw hash almost always means the caller expected a real
signature, so failing loudly is safer than silently returning zeros.

`verify_private_authwit` then authorizes an intent purely by **note membership**: it asserts the
requested inner hash is among the capsule's intent hashes, recomputes the same batch hash, and
checks that the batch `BoolNote` exists — with **no per-call signature re-verification**
(`main.nr:229-236`; `compute_intents_hash_from_inner_hash`, `lib/src/utils.nr:73-97`). That's the
gate optimization: the expensive P-256 verify happens once (the combined-payload sign), not once
per inner call.

The intent hashes reach the contract through a `Capsule` at `CAPSULE_SLOT = 1234`; the entrypoint
displaces any stale capsule at that slot so PXE's first-match-wins lookup can't return outdated
hashes (`withEntrypointIntentCapsule`, `ObsidionAccountEntrypoint.ts:269-303`;
`compute_intents_hash_from_inner_hash`, `lib/src/utils.nr:73-97`).

### The load-bearing invariant

> Intent authorization is by membership in `storage.intents_hashes` only — per-intent witness bytes
> are **not** read. Any callee that consumes the alpha account's intent authorization **must** go
> through `assert_inner_hash_valid_authwit` (in aztec-nr) so the protocol's replay-protection
> nullifier `poseidon2(account_address, inner_hash)` is emitted on the consumer side. Skipping that
> path would make `storage.intents_hashes` reusable across transactions — a behavior-breaking
> change versus this witness-less authwit design.

This invariant is documented in the contract source above `verify_private_authwit`
(`main.nr:211-228`); preserve it if you touch this path.

---

## Recovery

Passkeys are domain-bound to the RP ID (`auth.zk.money`). If that domain becomes unreachable, or the
device holding the passkey is lost, the user must be able to enroll a **new** passkey. Recovery
authenticates not with a passkey but with **knowledge of the MSK**.

### How `recover_account` works

```noir
fn recover_account(
    fee_method: u8,
    fee_call: FunctionCall,
    ovsk_m_hi: Field, ovsk_m_lo: Field,   // outgoing viewing secret key
    tsk_m_hi: Field,  tsk_m_lo: Field,    // tagging secret key
    new_pub_key_x: [u8; 32],              // new passkey to enable
    new_pub_key_y: [u8; 32],
)
```

The check (`verify_master_key_ownership`, `lib/src/utils.nr:116-148`):

1. Derive `ovpk_m` and `tpk_m` in-circuit from the provided `ovsk`/`tsk` scalars
   (`fixed_base_scalar_mul`).
2. Fetch `npk_m_hash`, `ivpk_m`, `mspk_m_hash`, `fbpk_m_hash`, and the partial address **from the PXE
   oracle** (`get_public_keys_and_partial_address`) — these are public-key hints, not secrets.
3. Assemble all six v5 `PublicKeys` entries — the four oracle values plus the in-circuit-derived
   `ovpk_m_hash` and `tpk_m_hash` — then recompute the account address with the partial address and
   assert it equals `self.address`.
4. Enroll the new passkey (`_enable_key`).

Because `ovsk`/`tsk` can only be derived from the MSK by one-way derivations (`ovsk` via
`deriveMasterOutgoingViewingSecretKey`, `tsk` via `sha512ToGrumpkinScalar`; `recovery.ts:37-40`),
reproducing the correct address proves MSK knowledge. There is **no `msg_sender` check** — authorization *is* the
key knowledge, so anyone can submit the tx but only the MSK holder can produce valid inputs. The
most sensitive secrets (`nsk`, `ivsk`) never enter the circuit.

`recover_account_setup` is the same flow for an account that was never initialized (it calls
`mark_as_initialized_from_private_initializer` first). The SDK builder is `buildRecoveryTxRequest`
([`recovery.ts:102-111`](../../packages/sdk/src/obsidion/alpha/account/recovery.ts)), which derives
`ovsk` via `deriveMasterOutgoingViewingSecretKey` and `tsk` via `sha512ToGrumpkinScalar`.

> **Correction.** The old `alpha_account.md` documented a `recover_account` that took
> `npk_m_x, npk_m_y, ivpk_m_x, ivpk_m_y, partial_address` as explicit arguments. That is **stale** —
> those values are now fetched from the PXE oracle, and the signature instead takes `fee_method` +
> `fee_call`. The old doc also listed WebAuthn PRF as a *rejected* recovery alternative; PRF now
> supplies the shipping MSK derivation (see [`secret-key.md`](./secret-key.md)).

---

## Cancel (and retry)

Aztec has no native "replace by nonce." Cancel is synthesized with a deterministic `tx_nonce`
nullifier collision: every cancellable tx pushes
`poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER)`
(`push_tx_nullifier_if_cancellable`, `lib/src/utils.nr:46-54`), so two txs sharing a `tx_nonce`
emit a **bit-identical nullifier** and only one can mine.

`entrypoint_cancel` (`main.nr:294-323`) is a purpose-built, cheap cancel: it authenticates by
**master-key knowledge** (the same `verify_master_key_ownership` recovery uses — no passkey
needed), pays the fee, and pushes the colliding nullifier. No app payload, no signature
re-verification.

> **Retry is a future TODO, not shipped.** "Retry" here is what
> [`cancel-retry.md`](./cancel-retry.md#speed-up-in-alpha) calls **Speed Up** / silent auto-retry.
> Only **Cancel** is user-facing in the app today. The SDK speed-up primitives
> (`proveSpeedUp`, `buildSpeedUpTxRequest`) are kept and test-exercised, but there is no UI — they
> are staged for a future backend-driven auto-retry feature.

The full lifecycle — `cancellable=true` plumbing, `PendingTxStore`, fee bumping, joint-state
polling, terminal states — lives in [`cancel-retry.md`](./cancel-retry.md).

---

## Security model

Two facts shape the security model:

1. **Keys are append-only.** You can `enable_key` but never disable one. This is not laziness — in
   private execution you cannot prove "this disable-nullifier does **not** exist," so a "disabled"
   key could be bypassed by an attacker with a stale PXE. Rather than ship a disable button that
   provides false assurance, the account omits it.
2. **`nsk` is the real lock.** An attacker with only the signing key cannot construct proofs; with
   `ivsk` they can read state but cannot spend; only with `nsk` (i.e. full MSK compromise) is the
   account fully lost. On suspected compromise the remedy is **full account migration**, not
   partial revocation.

The complete analysis — stale-read attacks, the nullifier-query privacy leak, the per-key
capability matrix — is in
[`private-state-security.md`](./private-state-security.md).

> `private-state-security.md` has been updated to the alpha `enabled_keys` model (a
> `BoolNote` keyed by `key_id`, `main.nr:50-54`). It also notes where the non-modular design
> *changes* the threat model — most importantly, inline verification removes the "compromised
> authenticator module" attack class that existed in the old modular design. Its core conclusions —
> no-disable, append-only keys, migrate-on-compromise — are unchanged.

---

## The "alpha" account

The contract is named `ObsidionAccountAlpha`, and the word "alpha" is meaningful: this account is
**intentionally non-modular**, and that is understood to be **temporary** (intent, not a code
guarantee).

The earlier design was **modular** — multiple installable/uninstallable singleton authenticator
module contracts, where the account dispatched signature verification to an external module. That
was dropped for the alpha rollup phase for two reasons:

1. **Fewer kernel calls / gates.** A module call adds an extra `private_kernel_inner` per
   transaction. Inlining verification removes it.
2. **Smaller soundness-attack surface.** Fewer contracts and less control-plane state means fewer
   places for soundness bugs.

The modular architecture may **return** in a later rollup phase. (Intent, per internal direction.)

> ⚠️ **Benchmarks are outdated — re-benchmarking is a TODO.** The surviving
> [`benchmark.txt`](./benchmark.txt) is a stale modular-era capture: it profiles the external
> `EcdsaK256Module` and pre-v5 kernels, so it does not represent the current inline account. Its
> figures (e.g. a module call ≈ one `private_kernel_inner` ≈ ~107k gates; ~57k net savings per tx)
> predate two changes:
>
> - **Oxide.** zk.money actions now go through Oxide, which adds ~2 more kernel calls not reflected
>   in those numbers.
> - **Aztec v5.** Per Aztec Labs (Grego), v5 collapses the kernel-inner
>   overhead to a **single** one regardless of how many kernel calls a circuit makes — which
>   substantially weakens the gate-count rationale for staying non-modular.
>
> Treat the old gate numbers as historical/indicative only until a fresh benchmark lands.

---

## Future directions

> Most of this section is **forward-looking**. The exception is **PRF-derived MSK**, which now ships
> (see [`secret-key.md`](./secret-key.md)) — summarized here only as the foundation the rest builds on.

### Cross-device MSK sync via passkey PRF — SHIPPED (see [`secret-key.md`](./secret-key.md))

Deriving the MSK from the passkey's WebAuthn PRF (instead of syncing a raw secret) is **implemented**:
dual-salt, provider/AAGUID slot pick, fail-closed on unverified providers, and verify-before-commit
recovery. The full mechanism, the supported-provider matrix, and the cross-device determinism caveats
(the Apple `CredRandom` macOS-Tahoe regression window; QR-to-phone as the robust recovery path; the
"PRF is flaky/absent on some providers" surface) all live in [`secret-key.md`](./secret-key.md). What
remains genuinely future is the *consequence* below.

### If cross-device PRF is proven: collapse to an immutable signing key (speculative)

> **Contingent and unbuilt.** This only makes sense in the *optimistic* PRF outcome below. It is a
> design sketch, not a plan.

If PRF-based MSK derivation is proven, the secret key and the signing key (passkey) become a **1:1,
tightly-coupled pair**: holding the credential gives you both the PRF output (→ the MSK) and the
ability to sign; losing it loses both. Once that's true, much of the current account's machinery
exists to solve a problem that no longer exists, and the account could be simplified substantially.

**The chain of consequences:**

1. **Signing-key rotation stops being meaningful.** The MSK is address-binding and not rotatable. If
   the secret is reproducible only from one credential, there is no scenario where you keep the same
   identity but swap the signing key — a different passkey is a different identity.
2. **`enabled_keys` loses its purpose.** A `Map` of enrollable/multiple signing keys only earns its
   place if more than one key can ever authorize the same account. Under 1:1 coupling there is
   exactly one key, forever.
3. **The signing-key state can be removed entirely.** Instead of storing the pubkey in
   `enabled_keys` (a note write at setup + a private-state read every tx), **commit the P-256 pubkey
   into the account address** and verify signatures against the committed value. Aztec's
   [initializerless / `immutables` macro](https://forum.aztec.network/t/initializerless-contracts-the-immutables-macro/8512)
   does exactly this: it folds immutable config into the address
   (`salt = poseidon2([actual_salt], serialized_immutables)`) and re-derives it at runtime via a
   capsule checked against the instance salt — no storage read. `validate_normal` would verify the
   passkey signature against that committed pubkey directly.

**Precondition — this depends on which PRF model wins:**

- **Optimistic model** (PRF byte-equal cross-device → one synced iCloud credential): the above holds
  cleanly. One credential, one committed pubkey, no key state.
- **Fallback model** (cross-device PRF stays broken → first-device-wraps + sync-encrypted-blob, with
  per-device credentials): you likely keep multiple distinct signing pubkeys per account, so
  `enabled_keys` still earns its place. Today's prf-compat evidence leans toward the fallback being
  the safe bet, so collapsing to a single immutable key is a bet on the optimistic outcome.

**Upside (beyond cheaper onboarding):**

- **Cheaper onboarding** — drops the `enabled_keys` note write *and* (with the `immutables` macro)
  the initializer transaction entirely (the forum post cites a ~110,925-gate lower-bound saving at
  initialization, against ~1,098 extra gates per benchmarked immutable access).
- **Security/privacy wins** — removing the per-tx `enabled_keys` note read eliminates the
  [nullifier-query linkability leak](./private-state-security.md#the-nullifier-query-privacy-leak)
  and the [stale-read attack surface](./private-state-security.md#the-data-integrity-problem)
  outright (no mutable key state to read stale), and removes the simulated-stub's
  [`verify_private_authwit` read-request caveat](#contract-variants).

**The load-bearing consequence — recovery changes fundamentally:**

Today, [`recover_account`](#recovery) recovers access by **enrolling a *new* signing key into
`enabled_keys`** under master-key proof, **without changing the address**. If the pubkey is
immutable and committed into the address, **that path is gone**: a new passkey ⇒ a new pubkey ⇒ a
new address ⇒ a new account. Recovery would then mean *"you still hold the credential"* (the synced
passkey / Apple account intact) rather than *"prove the MSK, enroll a new key."* Note that merely
restoring the MSK is **not** sufficient here: `validate_normal` verifies against the committed
pubkey, so without the credential's signing key you still cannot authorize a transaction — recovery
is bound to the credential, not the secret. This also reshapes the
[recovery second factor](#recovery-second-factor-todo) plan: an email/zkJWT factor could no longer
gate "add a new signing key" (there are none to add). **This is the biggest open question and the
strongest argument for not collapsing the model prematurely.**

**UX is *not* a blocker.** A naïve PRF design would force a passkey ceremony at every app boot just
to obtain the MSK — and that prompt looks identical to a signing prompt, which would confuse users.
But this is avoidable: cache the PRF-derived secret in a **Face-ID-gated, encrypted Keychain entry**
(exactly how the MSK is held today — biometric-gated, encrypted at rest), so everyday access stays a
single Face ID, and the passkey/PRF ceremony is reserved for recovery / new-device bootstrap. From
the user's point of view nothing changes versus today. (Whether that Keychain entry is iCloud-synced
or local, and whether persisting a PRF output at rest warrants any different handling than today's
MSK, are minor open details — the security posture is the same as the status quo.)

### Recovery second factor (TODO)

Today recovery requires only MSK knowledge ([Recovery](#recovery)). The plan is to add a **second
factor**, likely **email ownership proven via zkJWT** — the same primitive used for paylink (see
[`docs/paylink/`](../paylink/)). This is project direction, not yet built.

---

## References

- Aztec docs: <https://docs.aztec.network/> · accounts:
  <https://docs.aztec.network/developers/docs/foundational-topics/accounts>
- Aztec source: <https://github.com/AztecProtocol/aztec-packages>
- Sibling deep-dives: [`secret-key.md`](./secret-key.md) · [`cancel-retry.md`](./cancel-retry.md) ·
  [`private-state-security.md`](./private-state-security.md)
- PRF research: [`prf-compat`](https://github.com/obsidionlabs/prf-compat) (esp.
  `docs/prf-cross-device-divergence.md`)
- Contract: [`packages/contracts/contracts/alpha/`](../../packages/contracts/contracts/alpha/)
- SDK: [`packages/sdk/src/obsidion/alpha/`](../../packages/sdk/src/obsidion/alpha/)
