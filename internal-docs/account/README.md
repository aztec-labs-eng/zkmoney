---
title: Obsidion Account
---

# Obsidion Account

The authoritative internal reference for the Obsidion account — what it is, and how it works **both
as a smart contract and as a wallet** (the secret-key model behind it).

> **Naming.** The code says **Obsidion**; the product ships as **zk.money**. They are the same thing
> — this doc uses "Obsidion" because that's what the source uses.

**Audience:** internal engineers who already know Aztec basics (PXE, private execution, notes,
nullifiers, master keys). For protocol background see the [Aztec docs](https://docs.aztec.network/)
and the [accounts page](https://docs.aztec.network/developers/docs/foundational-topics/accounts).

This doc is the unified, current source of truth. It links out to two focused deep-dives rather than
repeating them:

- [`l1-settled-depth.md`](./l1-settled-depth.md) — why the backup passkey add counts an Ethereum
  block **one block behind the tip** as settled and **re-reads the sweep** after the re-root, with
  the reorg data behind the numbers.
- [`secret-key.md`](./secret-key.md) — how the MSK is **derived from the passkey's WebAuthn PRF**
  (dual-salt, route-bound slot, cross-device determinism, supported providers). Authoritative for
  the detailed secret-key model; the [MSK section](#the-secret-key-msk) below is its summary.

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
- [Security model](#security-model)
- [The "alpha" account](#the-alpha-account)
- [Future directions](#future-directions)
- [References](#references)

---

## Overview

An Obsidion account is an **Aztec account contract** (`ObsidionAccountAlpha`) plus the **wallet key
material** that controls it. Two distinct keys do two different jobs, and the account address
commits to both:

| Key                            | What it is                              | What it does                                                                                                                                                            | Where it lives                                                                                                                  |
| ------------------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Master Secret Key (MSK)**    | A single Aztec `Fr` scalar              | Root of all Aztec keys (PXE derives them from the account secret key hashed from it); their public keys are half of the address preimage; decrypts/nullifies your notes | Derived from the passkey PRF; cached in the browser's `localStorage` and proved before use ([`secret-key.md`](./secret-key.md)) |
| **Signing keys (passkey set)** | One to eight WebAuthn P-256 credentials | Any member authorizes transactions (signs each tx); the set's hash is committed into the address as the instance's `immutables_hash`                                    | The user's passkey provider (iCloud Keychain, Google Password Manager, 1Password) or a security key                             |

The split matters: **a passkey signs transactions, the MSK _is_ your private state.** Because the
passkey set is part of the address, the set is fixed for the account's whole life and there is no
way to change it: a different set is a different address, and so a different account. Every member
is a full signer. **The credentials are the account.** Losing every member means the account is
unreachable; the MSK alone cannot spend, run a payload, or enrol anything. Losing the MSK is equally
fatal — it is the root from which all viewing/nullifying keys derive, and the address needs it too.

The contract checks that the signing key is a member of the set committed into its own address,
verifies that key's P-256 signature **inline** (no external module call), keeps no signing-key
state, and exposes a small set of entrypoints for normal transactions and intent authorization
(authwit).

---

## The account at a glance

`ObsidionAccountAlpha`
([`packages/contracts/contracts/alpha/alpha_account/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/main.nr))
is a standard Aztec account contract: every transaction enters through an **entrypoint** that
validates a signature over the call payload, then dispatches the requested calls.

On the SDK side, `ObsidionAccount`
([`packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts`](../../packages/sdk/src/obsidion/alpha/account/ObsidionAccount.ts))
implements Aztec's `Account` interface. It builds a `TxExecutionRequest` and picks the entrypoint by
whether the tx carries intents (see [Entrypoints](#entrypoints)). This is the same
account-abstraction shape Aztec's built-in accounts use — Obsidion's contribution is the inline
WebAuthn verification against a committed passkey set and the batched-authwit model, not a new
transaction-submission mechanism.

```
tx → entrypoint(app_payload, fee_method)
       ├── validate: load passkey witness, read own instance, assert
       │             compute_passkey_set_immutables_hash(witness set) == instance.immutables_hash,
       │             assert passkey_set_contains(witness set, compute_passkey_hash(witness key)),
       │             verify P-256 sig
       └── execute_calls: spend the tx nonce, pay fee, (optionally) store intent hashes, run the calls
```

`execute_calls` pushes `poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER)` on every
entrypoint (`push_tx_nonce_nullifier`, `lib/src/utils.nr`). That nullifier is the replay guard: a
signed app payload resubmitted in a new request (new salt, same signature) emits it again and is
rejected, so a payload executes at most once.

---

## Key and address derivation

The address is a function of **two** inputs: the MSK and the passkey set. The MSK is hashed under
`ACCOUNT_SECRET_KEY_LABEL` into the **account secret key** (`secretKey: Fr`, the key PXE holds), and
Aztec's `deriveKeys` produces the master key material and the v5 `PublicKeys` record from it. That
record has **six** entries — `npkMHash`, `ivpkM`, `ovpkMHash`, `tpkMHash`, `mspkMHash`, and
`fbpkMHash`. Each passkey's 64-byte `x‖y` key is folded into a single field, its **passkey hash**;
the hashes fill `MAX_ACCOUNT_PASSKEYS = 8` **slots** in ascending order, zero-padded; and the hash
of the slots, the **set commitment**, becomes the instance's `immutables_hash`:

```
MSK (Fr)
  └── accountSecretKey = sha256ToField(MSK ‖ utf8(ACCOUNT_SECRET_KEY_LABEL))
        └── deriveKeys(accountSecretKey)
              ├── nsk_m   (nullifier secret)        → npk_m
              ├── ivsk_m  (incoming viewing secret) → ivpk_m
              ├── ovsk_m  (outgoing viewing secret) → ovpk_m
              └── tsk_m   (tagging secret)          → tpk_m

v5 PublicKeys = { npkMHash, ivpkM, ovpkMHash, tpkMHash, mspkMHash, fbpkMHash }

passkey set (1 to 8 P-256 keys, x‖y, 64 bytes each)
  ├── compute_passkey_hash(x, y) per key           → passkey hashes
  ├── sort ascending, pad with zero to 8           → slots
  └── compute_passkey_set_immutables_hash(slots)   → immutables_hash

instance = getContractInstanceFromInstantiationParams(artifact, {
    salt: Fr(1), publicKeys, immutablesHash })

  salted_initialization_hash = poseidon2(DOM_SEP__SALTED_INITIALIZATION_HASH,
                                         [salt = 1, initialization_hash = 0, deployer = 0, immutables_hash])
  partial_address            = poseidon2(DOM_SEP__PARTIAL_ADDRESS, [contract_class_id, salted_initialization_hash])
  address                    = computeAddress(publicKeys, partial_address)

CompleteAddress = fromSecretKeyAndInstance(accountSecretKey, instance)
```

- `DEFAULT_ACCOUNT_SALT = Fr(1)` and the instance construction live in
  [`ObsidionAccountContractManager.getContractInstance`](../../packages/sdk/src/obsidion/alpha/account/ObsidionAccountContractManager.ts).
  `initialization_hash` and `deployer` are zero: the contract has no initializer and is never
  publicly deployed ([below](#a-private-contract-deployment-and-registration)).
- The account secret key is derived in
  [`deriveAccountSecretKey`](../../packages/sdk/src/obsidion/alpha/account/accountSecretKey.ts); the
  label lives in `@obsidion/core/constants`.
- The MSK is **derived from the creating passkey's WebAuthn PRF output** under a fixed salt — not a
  random scalar. Full mechanism (dual-salt, route-bound slot, determinism) in
  [`secret-key.md`](./secret-key.md).
- `ObsidionWallet.deriveAccountAddress(masterSecretKey, passkeys)` is the pure, side-effect-free
  form of the derivation the web sign-in uses to check a candidate MSK against an anchor before
  committing it; `passkeys` are the set's `x‖y` keys in any order.

Because the address is a pure function of the MSK and the passkey set (plus the fixed salt and the
class id), the **same inputs always reproduce the same account**. The wallet creates one-member
sets, so one credential yields both the PRF output (→ the MSK) and the whole set. Admitting a member
into a set, and recovering a set with more than one member on a fresh browser, are not covered here.

The label's suffix counts rotations of this derivation, not releases: a release that keeps the key
keeps the label. The Aztec v5 generation gave PXE the MSK itself as the account secret, and its
frozen-portal refund proofs were verified without zero knowledge with `nsk_m` as a private input;
every migrating user publishes them in L1 calldata, so the v5 `nsk_m` is treated as public. Deriving
the v6 account secret under a fresh label makes every key PXE derives (`nsk_m`, `ivsk_m`, `ovsk_m`,
`tsk_m`) unlinkable to the v5 set. The MSK itself stays private (`nsk_m` is a one-way derivation of
it), and the L1 identity (bootstrap, stealth and self-SIPA keys) is derived from the MSK directly
and does not depend on the label. A different label silently derives a different account for the
same passkey.

### The set commitment (the `immutables_hash` preimage)

This is the value another implementation (e.g. oxide's refund circuits) must reproduce to rebuild an
Obsidion address from a passkey set. The recipe and both separators are oxide's
(`oxide_lib::account_address` in Noir; `@oxide/oxide-lib-tee` and
`@oxide/oxide-lib/account_address.js` in TypeScript). The TypeScript side calls oxide's functions
through [`alphaPasskeySet.ts`](../../packages/sdk/src/obsidion/alpha/account/alphaPasskeySet.ts),
which also sorts a set into its slots and refuses an empty, oversized or duplicated one. The Noir
side is the wallet's own copy in
[`lib/src/keys.nr`](../../packages/contracts/contracts/alpha/lib/src/keys.nr)
(`compute_passkey_hash`, `compute_passkey_set_immutables_hash`, `passkey_set_contains`): oxide ships
no production account contract, and a path dependency on `oxide_lib` would tie the account's class
id, and so every address, to every oxide pin. The copy is pinned to oxide by the separators and the
vectors below: `keys.nr`'s tests recompute the separators and pin the vectors (`aztec-nargo test` in
the lib crate; no CI job runs them), the SDK's `alphaPasskeySet.test.ts` checks the same vectors
against `@oxide/oxide-lib-tee` in CI, and the sandbox suites (`alphaPasskeySet.sandbox.test.ts`)
prove the contract accepts what the TypeScript side derives. The wallet team owns the copy. It
retires when oxide publishes the derivation as a versioned Noir library the account crate can depend
on without that coupling; no oxide issue tracks such a library yet.

```
input        each key: x‖y — the uncompressed P-256 point without the 0x04 prefix: x (32 bytes) then
             y (32 bytes), each coordinate big-endian
limbs        x_hi = x[0..16]   x_lo = x[16..32]   y_hi = y[0..16]   y_lo = y[16..32]
             (each 16-byte half read as a big-endian integer into one field)
separators   DOM_SEP__PASSKEY_IMMUTABLES     = sha256_to_field("ALPHA_KEY")
                                             = 0xd8495d95c87d89027e5766fbedd796b4e6da2d3a6f13b99b55bc182177530c
             DOM_SEP__PASSKEY_SET_IMMUTABLES = sha256_to_field("ALPHA_KEYS")
                                             = 0x2b4d0c08148783033eb8ecf21f84cd7a0855df337cae09709fb65b46efdbdf
passkey hash H(pk) = poseidon2_hash_with_separator([x_hi, x_lo, y_hi, y_lo], DOM_SEP__PASSKEY_IMMUTABLES)
                   = poseidon2([DOM_SEP__PASSKEY_IMMUTABLES, x_hi, x_lo, y_hi, y_lo])
slots        the passkey hashes in ascending order as field integers, then zeros up to 8
hash         immutables_hash = poseidon2_hash_with_separator(slots, DOM_SEP__PASSKEY_SET_IMMUTABLES)
                             = poseidon2([DOM_SEP__PASSKEY_SET_IMMUTABLES, s0, …, s7])
```

`poseidon2_hash_with_separator` prepends the separator as the first field, so each hash is a plain
Poseidon2 over the BN254 scalar field: five inputs per key, nine for the set. The slots are
canonical — the same keys in any input order fill the same slots — and a zero slot admits no key.
Test vectors, pinned on both sides (`keys.nr`'s tests, `alphaPasskeySet.test.ts` in the SDK):

```
key 1: x[i] = i + 1, y[i] = 0xff - i    H(pk) = 0x1fe0fbf8537e7fe1fc8c28921a3b5c8c75452fa4550a27d1234ecd835e492e0f
key 2: x[i] = 0xff - i, y[i] = i + 1    H(pk) = 0x0d10652febab90ae0b2cafef1709a23bf1e729fb6b6c31f1e4885bd8c39972a8
{key 1}         immutables_hash = 0x2b26bbaa93a12de1cf583828e2668c7f889da325cf98385e66390859a1c14d6b
{key 1, key 2}  immutables_hash = 0x081fab49249ef1fd613dd6f790faf2e2e3b4b75387fec57b24b0ca47514582e4   (key 2 fills slot 0)
```

Every v6 account address derives this way. The separately pinned v5 source bundle keeps its own
account format.

### What each derived key can do

| Key      | Role                   | Compromise impact              |
| -------- | ---------------------- | ------------------------------ |
| `ivsk_m` | Decrypt incoming notes | Read all private state         |
| `nsk_m`  | Compute nullifiers     | Spend / nullify notes          |
| `ovsk_m` | Tag outgoing notes     | Reveals what you sent (low)    |
| `tsk_m`  | Tagging                | Negligible in current protocol |

A signing key alone cannot construct proofs; `nsk` is the real lock on funds.

---

## The secret key (MSK)

> **Authoritative deep-dive: [`secret-key.md`](./secret-key.md).** The MSK is **derived from the
> passkey's WebAuthn PRF output**, not `Fr.random()`. This section covers only **where the MSK lives
> at rest**; the derivation, the dual-salt / route-bound slot, the supported-provider matrix, and
> cross-device determinism are all in [`secret-key.md`](./secret-key.md).

The MSK is the root credential — derived from the passkey PRF (above link), then held at rest as
described below. How it is held is one of the most security-sensitive parts of the account model.

### Source of truth: the passkey PRF

The MSK is **regenerated from the account passkey's WebAuthn PRF output** at sign-in in a fresh
browser. Cross-device reach comes from the **synced passkey** — the same credential re-derives the
same MSK — **not** from syncing the raw secret. See [`secret-key.md`](./secret-key.md) for the
derivation, the route-bound slot, supported providers, and cross-device determinism.

The same passkey is read over one of two routes, and for some providers the two routes return
different PRF values. A laptop **creation** binds through the phone (a `cross-platform`
authenticator over QR) or a security key, to slot `first`, or — where the browser's claims put it on
a measured row ([laptop creation](./secret-key.md#laptop-creation)) — through the laptop's own
password manager, to slot `second`; a phone browser uses its own passkey and binds to `second`. An
iPad, in desktop or mobile mode, and an iPhone asking for the desktop site are phones: their Mac
user agent with touch points is read as iOS, so they take the iPhone's rules and never a laptop's
row. At **sign-in** the screen names the account first — a remembered account's row (this rollup's
records, then those this browser kept for earlier rollups, read as hints only) or a typed tag pins
the prompt to that account's passkey — and "Show passkeys" lets the browser's own prompt offer
whatever holds one: this computer's synced copy, a phone over QR, or a security key. Every read
evaluates both slots, derives one address per candidate with the passkey's settled public key, and
commits only a candidate an anchor names — this browser's own record, the L1 Registry entry
registration wrote, or account-service's claim ledger — so a laptop's own copy is safe to read
there, and to create from only on a row measured to read right. See
[the web policy](./secret-key.md#slot-selection-fail-closed-and-persistence).

### At rest: the browser cache

The derived MSK is cached in the clear in the wallet origin's `localStorage`, beside the session
pointers, so a refresh, a later tab, or a pasted payment link does not cost a passkey ceremony (on a
laptop a re-derivation is a Touch ID prompt where this computer holds a working copy, otherwise a QR
scan or a security key). Before the cache is used, `WebAlphaAuthService` proves it against the
stored account: the key, with the record's passkey public key, must re-derive the account's address
and match the credential record, or the cache is removed and the service stays locked. Logout
removes it. There is no encryption and no biometric gate — an accepted risk, owner decision
2026-09-04. The detail is in
[`secret-key.md` › Where the MSK lives at rest](./secret-key.md#where-the-msk-lives-at-rest).

---

## The signing key (passkey)

The signing key is a **WebAuthn P-256 (ES256) credential** — a passkey. It authorizes transactions,
and its public key is one of the two inputs to the account address.

Passkeys are created and asserted through `navigator.credentials` by the wrapper in
[`@obsidion/passkey-web`](../../packages/passkey-web/src/ceremony/passkeyCeremony.ts):

- **RP ID** `"auth.zk.money"` in production (reached from the wallet origin via related origins),
  `"localhost"` in dev and e2e. `residentKey: "required"`, `userVerification: "required"` (PRF keys
  on user verification). The attachment asked for depends on the device: a laptop asks for
  `cross-platform`, a phone (an iPad included) asks for nothing
  ([`secret-key.md`](./secret-key.md#slot-selection-fail-closed-and-persistence)).
- `pubKeyCredParams` lists **ES256 (`-7`, P-256) only** — the contract's verifier is
  `ecdsa_secp256r1` (see below), and offering a second algorithm would let an authenticator mint a
  credential the wallet must then refuse, stranding it on the authenticator.
- The MSK is **not** embedded in the passkey's `user.id`. The user handle (`passkey-web`
  `userHandle.ts`) is the account name the passkey was created under, a `0x00` separator, then a
  22-byte tail: the format version `0x01`, a context byte (the creating page's device class and OS
  family with the route it asked for: a phone's own passkey, or local, QR or security key on a
  laptop), the OS major, minor and patch from Client Hints (`0xFF` each when unknown), a chip byte
  (arm, x86 or unknown) and 16 random bytes; the name has at most 41 UTF-8 bytes. Every tail field
  is a claim about the page that made the request and the route it asked for, never about the
  authenticator that answered: the handle is built before the prompt opens, so it cannot say which
  provider or device took the passkey, and on a QR or security-key request another device makes the
  passkey, so the version and chip are written unknown. It goes wherever the credential goes, the
  provider's sync and a security key included, and comes back to the page on a
  discoverable-credential assertion (an allow-list assertion may omit it); no zk.money server
  receives the raw bytes. An assertion on a wiped browser hands the tag back, and a sign-in trusts
  that name only where it hashes to the claim or reservation it found. Older shapes carry no
  provenance: the name plus 16 random bytes (the web since 2026-09-27) still decodes to its name; 32
  random bytes (the iOS app, and the web before that date) decode to no usable name, and since
  recognition is by shape alone such a handle can, about once in a hundred million, read as a
  provenance, which is why every reader treats provenance as a claim. The handle cannot change after
  creation: `renamePasskey` changes only the label a picker shows, through
  `signalCurrentUserDetails` where the browser supports it. The MSK is managed entirely separately.
- The P-256 public key (64 bytes, `x || y`) is read at creation from the browser's `getPublicKey()`
  SPKI accessor, falling back to the attestation object's CBOR where the browser lacks it. In a
  fresh browser that holds no record, it is **recovered from the assertions**: ECDSA recovery yields
  two candidates per signature, so an L1 account that installed the key settles it after one
  assertion, and otherwise a second assertion over another random challenge picks the one candidate
  both share ([`pubkeyRecovery.ts`](../../packages/passkey-web/src/ceremony/pubkeyRecovery.ts)).

### Sign-in settles the key first

Because the address depends on the passkey set, a sign-in in a fresh browser settles the set
**before** it resolves the MSK. The set comes from the first source that has it: this browser's
stored record for the credential (its `passkeySet`), the keys the by-tag sign-in reads off the L1
OxideAccount, the key registration installed on the L1 OxideAccount a PRF-slot candidate predicts
(taken only when exactly one of the signature's two candidates is among those accounts' installed
keys, read within five seconds), or the second-assertion recovery above. The installed key only
picks between the two candidates the signature already produced; the anchors still decide the
account.

The by-tag read lists every key installed on the account, up to eight, with how its metadata names a
credential: the sign-up passkey's raw credential id, or oxide's prefixed layout
(`0x01 ‖ keccak256(tag ‖ id)`) whose payload is a backup passkey's envelope followed by its raw
credential id. The prompt is held to the ids the listed keys name — a sign-up key's raw id, a backup
key's appended id — so a passkey the browser cannot list still answers; the credential that answers
is matched by raw id first, then by hash, and a sign-in pinned to a tag commits only the account
that tag names. On its own browser a record whose set strictly contains the listed keys wins;
otherwise the listed keys are the set. A record the listed keys strictly contain is stale (a backup
added on another browser): it still picks the key, by its own set and address, the entry derives
under the listed keys, and the record is rewritten to them; a stale record its own set no longer
reproduces shows the stored-address card.

How the answering key yields the MSK depends on its kind. The **sign-up passkey** derives it from
its PRF, two slot candidates as above. A **backup passkey** opens the envelope its metadata carries
with its PRF ([`secret-key.md` › Backup passkey envelope](./secret-key.md#backup-passkey-envelope));
an envelope that does not open is refused ("This passkey can't open the wallet on this device. Use
another one.") and the browser keeps nothing. Either way the wallet derives one address per
candidate with `deriveAccountAddress` bound to the settled set, probes the anchors, resolves the
identity on L1, and adopts exactly one candidate (`settleRecovery` and `enterWithPasskey` in
[`oxideOnboarding.ts`](../../packages/wallet-features/src/flows/onboarding/oxideOnboarding.ts);
`adoptAccountPasskey`, `beginRecovery` and `settle` in
[`WebAlphaAuthService.ts`](../../packages/web-wallet/src/platform/auth/WebAlphaAuthService.ts); the
selection in
[`selectRecoveredMsk.ts`](../../packages/front-core/src/core/services/selectRecoveredMsk.ts)). The
record then says which key opened the session (`isMskRoot`, `backup`, `passkeySet`), and the
session's signer is built from it, so a browser holding a sign-up and a backup record for one
account signs with the key it entered with. Settings › Passkeys lists the account's keys as L1 holds
them. Nothing on L2 is probed: the account is private and keeps no key state, so there is nothing to
ask it.

**Accepted linkability.** The two PRF-slot siblings of one credential are two accounts with
different MSKs but the same committed passkey set, so they share a partial address (the class id,
salt and `immutables_hash` are identical; only the MSK-derived public keys differ). Anyone holding
both complete addresses can tell they share a credential. Only one sibling is ever used.

The SDK turns a passkey assertion into an Aztec `AuthWitness` via `WebAuthnAlphaAuthProvider`
([`packages/sdk/src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.ts`](../../packages/sdk/src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.ts)),
which lays out the witness exactly as the contract expects:

```
witness[0..31]    pub_key_x        (32 bytes)
witness[32..63]   pub_key_y        (32 bytes)
witness[64..127]  signature        (64 bytes, r||s)
witness[128..164] authenticator_data (37 bytes)
witness[165]      client_data_json_len
witness[166..484] client_data_json (≤ 319 bytes)
witness[485..492] passkey_set      (8 slots, the account's committed set)
```

Total capacity `MAX_WITNESS_LEN = 500`
([`packages/sdk/src/utils/constants.ts:32`](../../packages/sdk/src/utils/constants.ts),
[`authwit.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/authwit.nr)).

### Test mode

The web wallet's browser tests run the production P-256 path against Chromium's virtual
authenticators. The e2e build (`VITE_E2E_VIRTUAL_AUTHENTICATORS`) admits the virtual authenticator's
fixed provider id and drops the laptop hint; nothing else sets it, and a mainnet build refuses it
(`useAuthenticator.ts`). A separate test contract, `obsidionAccountAlphaTest`
([`alpha_account_test/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account_test/src/main.nr)),
accepts ECDSA K256 for SDK tests that have no authenticator at all. The production
`ObsidionAccountAlpha` only accepts P-256 WebAuthn — it does **not** accept K256.

---

## The account contract

`ObsidionAccountAlpha` verifies signatures **inline** (no external authenticator module) and keeps
**one** private map (`main.nr:35-38`):

```noir
struct Storage<Context> {
    intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
}
```

- `intents_hashes` — stores authorized intent hashes for the batched authwit model (see
  [Authwit](#authwit-the-batched-meta-hash-model)).

There is no signing-key storage. The keys an account accepts are fixed by its address: every
validating entrypoint runs `validate` (`main.nr:115-141`), which loads the WebAuthn witness, reads
its own contract instance through the constrained `get_contract_instance(this_address)` oracle (the
instance must hash to `this_address`, so the fields cannot be forged), asserts

```noir
compute_passkey_set_immutables_hash(witness.passkey_set) == instance.immutables_hash
passkey_set_contains(witness.passkey_set, compute_passkey_hash(witness.pub_key_x, witness.pub_key_y))
```

and only then verifies the signature. A witness carrying another set, or a key outside the set,
fails before the signature is looked at. The read is an instance read, not a note read: it emits no
read request and no nullifier, and there is no private key state that could be stale.

The challenge is the authwit outer hash: the signature payload bound to the account address, chain
id and rollup version by `compute_authwit_message_hash`, the same wrap every upstream Aztec account
applies. The alpha lib's `compute_signed_message_hash`
([`lib/src/utils.nr`](../../packages/contracts/contracts/alpha/lib/src/utils.nr)) feeds it the three
binding fields from the private context, so a witness made for another account, chain or version
fails the signature check. Signature verification is a standard WebAuthn P-256 check
([`webauthn.nr`](../../packages/contracts/contracts/alpha/alpha_account/src/webauthn.nr)):
base64url-encode the challenge and assert it appears in `clientDataJSON`, SHA-256 the client data,
concatenate with `authenticatorData`, SHA-256 again, then `std::ecdsa_secp256r1::verify_signature`
against the witness pubkey.

---

## Contract variants

There are **three** account contracts under
[`packages/contracts/contracts/alpha/`](../../packages/contracts/contracts/alpha/). Only the first
is ever registered/proven for real users; the other two exist to make testing and gas estimation
work.

| Contract                                                    | Signature check                                                                           | Purpose                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alpha_account` (`ObsidionAccountAlpha`)                    | Inline P-256 WebAuthn (`verify_webauthn_p256`) with a member of the committed passkey set | **Production.** What real accounts run and what real proving uses.                                                                                                                                                                                                                                                                                       |
| `alpha_account_test` (`ObsidionAccountAlphaTest`)           | Inline **ECDSA K256** with a member of the committed passkey set                          | **Automated testing**. Selected when the composition root passes `isTestAccount` to the front-core providers, so flows run without biometric/passkey prompts. The K256 keys form the set by the same `compute_passkey_hash` and `compute_passkey_set_immutables_hash`; same `intents_hashes` storage and entrypoints; only the signature scheme differs. |
| `alpha_account_simulated` (`ObsidionAccountAlphaSimulated`) | **None** (stub)                                                                           | **Kernelless gas estimation** during simulation. Never proven or registered as a real account.                                                                                                                                                                                                                                                           |

### The simulated stub (`alpha_account_simulated`)

This stub exists to make on-device gas estimation **fast**. Simulating against the real contract
would still execute the expensive P-256 account-validation circuit during simulation just to find
out how much gas a transaction will cost. The stub strips those so the kernelless simulation stays
cheap.

**How it's wired** (all in the SDK `ObsidionWallet`):

1. `ObsidionWallet.sendTx` runs a **kernelless pre-simulation** before proving.
2. `simulateTxAtAnchor` splits the payload; the entrypoint leg goes to `simulateViaStubEntrypoint`,
   which builds a txRequest with the no-op `StubAlphaAuthProvider` (returns a zeroed
   `MAX_WITNESS_LEN` witness — `StubAlphaAuthProvider.ts`) and calls `pxe.simulateTx` with a
   `SimulationOverrides` that re-points the account's `currentContractClassId` to the stub's class
   (`buildAccountOverrides`).
3. Because contract overrides are supplied, PXE applies its default **`skipKernels: true`** — the
   simulation skips kernel proving entirely (no signature work). The stub artifact is loaded once
   via `getSimulatedAlphaAccountArtifact()` (`packages/contracts/src/services/utils.ts`);
   `alpha_account` and `alpha_account_test` share the same simulated stub.
4. The result drives two things in `sendTx`: **exact gas limits** (`getGasLimits(simResult)`,
   replacing an over-allocating fallback) and **authwit capture** (offchain
   `CallAuthorizationRequest` effects emitted during simulation are re-injected for proving).

**Gas-parity requirement.** The stub strips signature _verification_, but it aims to emit the **same
gas-bearing private side effects** as production — nullifiers, note hashes, encrypted-log messages,
read requests, and public-call counts — so the estimate matches. The stub's storage layout matches
production (the single `intents_hashes` map, so slots agree), and its source documents what is kept
and dropped per entrypoint: `validate` is dropped everywhere (the instance read, the commitment
check and the signature circuit emit nothing), the `intents_hashes` write in `execute_calls` and
`authorize_intents` is kept, and so is the tx-nonce nullifier
([`alpha_account_simulated/src/main.nr`](../../packages/contracts/contracts/alpha/alpha_account_simulated/src/main.nr)).
If the side effects drift, the simulated `gasUsed` under-counts what proving actually consumes and
the real (proven) tx fails with _"The gas used exceeds the gas limits."_

> **Known caveat:** the stub's `verify_private_authwit` deliberately **drops** the production
> storage read (`intents_hashes.at(...).get_note()`) — it surfaced a _"Failed to get a note"_ error
> during simulation — so simulation under-estimates by exactly one read request per
> `verify_private_authwit` call. It's tolerated as long as proving still fits; if a prove ever fails
> on this, a dummy read request gets added back.

**Real proving is unaffected.** The override applies only to the simulation call; `sendTx`'s actual
proof is generated against the production `ObsidionAccountAlpha` class with real witnesses. In the
browser this all runs in-page: the pre-simulation executes against the browser PXE, then proving
runs against production. There is no wallet-specific simulated-stub code; the shared SDK path is
used as-is.

---

## Entrypoints

The contract has four external functions:

| Function                 | Purpose                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `entrypoint`             | Normal tx — validates the passkey signature with a member of the committed set, then executes the app payload |
| `entrypoint_with_intent` | Normal tx that also authorizes intents (batched authwit)                                                      |
| `verify_private_authwit` | `#[view]`; authorizes an intent by note membership (see [Authwit](#authwit-the-batched-meta-hash-model))      |
| `authorize_intents`      | Authorizes an intent batch without executing app calls — the account call a sponsoring FPC dispatches         |

`entrypoint`, `entrypoint_with_intent` and `authorize_intents` all validate the same way: load the
witness, check its set against the instance's `immutables_hash` and its key against the set, verify
the P-256 signature (`validate`, `main.nr:115-141`). There is no first-transaction variant — the
account's first transaction is an ordinary one. A sponsoring FPC can whitelist `authorize_intents`;
because it has no app payload, a caller cannot make the sponsor pay for arbitrary app calls.

---

## A private contract: deployment and registration

The Obsidion account is a **private contract — it is never publicly deployed and has no
initializer.** This is a privacy and cost decision, not an oversight.

When an account is created, the SDK does **not** broadcast a deployment transaction. Instead:

1. The contract **instance** is derived deterministically from the artifact, the fixed salt
   (`Fr(1)`), the MSK-derived public keys and the passkey set's commitment
   (`ObsidionAccountContractManager.getContractInstance`), with `initialization_hash = 0` and
   `deployer = 0`.
2. The account is **registered locally in the PXE** — `createObsidionAccount` builds the account
   with `register: true` ([`ObsidionWallet.ts`](../../packages/sdk/src/obsidion/ObsidionWallet.ts)),
   and `ObsidionAccount.register` calls `ContractService.registerUserAccount` →
   `pxe.registerContract` / `pxe.registerAccount`.
3. That is all. The account transacts from its first transaction on: `validate` reads the instance
   the PXE registered and checks the witness set and key against its `immutables_hash`. No setup
   transaction, no initialization nullifier, no on-chain record of the account's existence until it
   transacts.

The upshot: the contract **class** does not need to be permanently registered on-chain, and the
**instance** does not need to be permanently deployed on-chain. (This is an Aztec protocol
capability the design leans on — stated here as intent, not as something proven by a single line of
code.) The benefits:

- **More privacy-preserving** — there is no public deployment record tying an address to the
  Obsidion account class at onboarding time.
- **Cheaper onboarding** — no upfront public-deployment cost and no setup transaction; the account
  "exists" as soon as it's registered in the PXE, and pays only when it first transacts.

A restore from a stored `CompleteAddress` re-derives the address from the MSK and the passkey set
and refuses a stored address the derivation does not reproduce
(`ObsidionAccountContractManager.createFromCompleteAddress`): such an account is not one this wallet
can run.

---

## Fee payment (FPC)

Aztec transactions need a fee payer. The account integrates fee payment directly:

- The two **app-submission** entrypoints (`entrypoint`, `entrypoint_with_intent`) take a
  `fee_method` arg and call `set_as_fee_payer` via `execute_calls` (`main.nr:81-102`;
  [`lib/src/utils.nr`](../../packages/contracts/contracts/alpha/lib/src/utils.nr)).
- `authorize_intents` takes no fee arguments and executes no app payload. A sponsoring FPC pays for
  and dispatches it as a whitelisted call in the sponsored batch.
- `verify_private_authwit` is a view and takes no fee arg.

---

## Authwit: the batched meta-hash model

This is the most distinctive part of the Obsidion account. A single transaction often needs to
authorize **several** inner calls (e.g. a token `transfer` that the recipient contract pulls). The
naïve approach signs one authwit per call — meaning **several passkey prompts per tx**. Obsidion
batches them into **one signature**.

### How it works

1. Each intent produces an intent hash (`requestHash`). Up to `INTENT_HASHES_LEN = 4` are packed
   into an `intent_hashes[4]` array.
2. The entrypoint computes a single **combined payload hash** over the app payload and the intent
   hashes:

   ```
   combined_hash = poseidon2_hash_with_separator(
       [app_payload_hash, ...intent_hashes], DOM_SEP__SIGNATURE_PAYLOAD)
   ```

   (`ObsidionAccountEntrypoint.createTxExecutionRequest`;
   [`lib/src/utils.nr`](../../packages/contracts/contracts/alpha/lib/src/utils.nr),
   `compute_combined_payloads_and_intents_hash`.)

3. The passkey **signs that one combined hash**, wrapped as the authwit outer hash over the account
   address, chain id and rollup version — one prompt, regardless of how many intents the tx carries.
   The combined hash is the inner hash; `validate` does the wrap.
4. `entrypoint_with_intent` stores **a single `BoolNote`** keyed by the batch hash
   `compute_intents_hash(intent_hashes)` — one note for the whole 4-slot batch, **not** one note per
   intent (`execute_calls`, `main.nr:93-99`; `compute_intents_hash`, `lib/src/utils.nr`).

The sponsored intents-only path binds the same four intent hashes without an app payload:

```
intents_only_hash = poseidon2_hash_with_separator(
    intent_hashes, DOM_SEP__SIGNATURE_PAYLOAD)
```

`authorize_intents` (`main.nr:169-179`) validates the signature over that hash, wrapped the same way
(`computeIntentsOnlyAuthWitHash` on the SDK side), and writes the same batch note, executing no
calls. The four-element input is length-domain-separated from the five-element combined
`[app_payload_hash, ...intent_hashes]` form (`compute_intents_only_signature_hash`,
`lib/src/utils.nr`).

A signature over intents need not be spent in the transaction that carries it. The backup add's pay
signs its own burn and the move's first three sends together, and signs each further four the same
way, at the same step, so the move asks for nothing later
([Backup passkeys](./secret-key.md#backup-passkeys)). Each later batch passes the same intent list
as its capsule (`preauthorizedBatch` in the SDK's `claimSponsor.ts`). While no transaction has
written that list's note it also carries the stored signature and the `authorize_intents` call that
writes it; after that the note authorizes it with no signature. The token's authwit nullifier spends
each intent once, so a signed list authorizes only those exact sends.

### Why per-intent witnesses are empty

Because the single combined-payload signature already binds the intent hashes, the **per-intent
`AuthWitness` carries no signature bytes**. `ObsidionAccount.createAuthWit` returns a witness of
`MAX_WITNESS_LEN × Fr.ZERO` for a `CallIntent`/`IntentInnerHash`, and **throws** on a raw hash —
passing a raw hash almost always means the caller expected a real signature, so failing loudly is
safer than silently returning zeros.

`verify_private_authwit` then authorizes an intent purely by **note membership**: it asserts the
requested inner hash is among the capsule's intent hashes, recomputes the same batch hash, and
checks that the batch `BoolNote` exists — with **no per-call signature re-verification**
(`main.nr:156-162`; `compute_intents_hash_from_inner_hash`, `lib/src/utils.nr`). That's the gate
optimization: the expensive P-256 verify happens once (the combined-payload sign), not once per
inner call.

The intent hashes reach the contract through a `Capsule` at `CAPSULE_SLOT = 1234`; the entrypoint
displaces any stale capsule at that slot so PXE's first-match-wins lookup can't return outdated
hashes (`withEntrypointIntentCapsule`, `ObsidionAccountEntrypoint.ts`;
`compute_intents_hash_from_inner_hash`, `lib/src/utils.nr`).

### Required invariant

> Intent authorization is by membership in `storage.intents_hashes` only — per-intent witness bytes
> are **not** read. Any callee that consumes the alpha account's intent authorization **must** go
> through `assert_inner_hash_valid_authwit` (in aztec-nr) so the protocol's replay-protection
> nullifier `poseidon2(account_address, inner_hash)` is emitted on the consumer side. Skipping that
> path would make `storage.intents_hashes` reusable across transactions — a behavior-breaking change
> versus this witness-less authwit design.

This invariant is documented in the contract source above `verify_private_authwit`
(`main.nr:138-155`); preserve it if you touch this path.

---

## Security model

Three facts shape the security model:

1. **The signing keys are part of the address.** An account accepts a set of up to eight passkeys,
   fixed at creation, and nothing can add, replace or disable one — a different set is a different
   address, so dropping a member means a new address and moving the funds. Every member is a full
   signer: it spends, authorizes intents and authorizes a frozen-portal refund alike. Which
   credentials may join a set, and when, is not decided here. There is no key state to read, so
   there is no stale-read attack on it and no nullifier query that could leak when it changed:
   `validate` compares the witness's set against the instance's `immutables_hash`, a constrained
   read of the account's own instance, and checks the signing key is a member.
2. **`nsk` locks private state; the passkey locks spending.** An attacker with only the signing key
   cannot construct proofs; with `ivsk` they can read state but cannot spend; with the whole MSK
   they read everything but cannot run an app payload, spend account-held notes, or authorize an
   intent without the passkey. On suspected compromise of the MSK the remedy is **full account
   migration**: privacy is gone for good, and there is no partial revocation to perform.
3. **The credentials are the account.** Losing every member of the set — an unsynced credential, a
   lost security key — means no spend access and no recovery path: the MSK cannot enrol a
   replacement, and a new passkey is a new account. Losing one member of a larger set keeps spending
   open through the others, on any device: the sign-up passkey derives the MSK from its PRF, and a
   backup passkey opens the envelope that holds it. A synced passkey or a security key that is still
   available keeps working. The MSK, cached and proved on each device, is what makes everyday use
   ceremony-free; the credentials are what make the account reachable at all.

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

---

## Future directions

> Most of this section is **forward-looking**. The exception is **PRF-derived MSK**, which ships
> (see [`secret-key.md`](./secret-key.md)) — summarized here only as the foundation the rest builds
> on.

### Cross-device MSK sync via passkey PRF — SHIPPED (see [`secret-key.md`](./secret-key.md))

Deriving the MSK from the passkey's WebAuthn PRF (instead of syncing a raw secret) is
**implemented**. It uses dual salts, binds a slot by the route the browser reports, fails closed on
unmeasured providers, and verifies a recovered MSK against an anchor before storing it. See
[`secret-key.md`](./secret-key.md) for the full mechanism, supported providers, and cross-device
limits, including the Apple `CredRandom` macOS-Tahoe regression window, QR-to-phone recovery, and
providers with missing or unreliable PRF.

With the MSK derived from the creating credential, the secret key and that passkey are a
**tightly-coupled pair**: holding the credential gives you both the PRF output (→ the MSK) and the
ability to sign. A backup passkey in the set gets in a second way: its PRF opens an envelope that
holds the MSK, sealed on chain beside its key, so losing the creating credential loses nothing while
a backup stands, and losing every member loses the account. That is why the account commits its
passkey set into the address and keeps no key state — there is no scenario in which the same
identity keeps its MSK but swaps its set.

**UX is _not_ a blocker.** A naïve PRF design would force a passkey ceremony at every page load just
to obtain the MSK. This is avoidable, and is what ships: the derived MSK is cached in the browser
and proved against the stored account before use, so everyday access needs no ceremony, and the
passkey/PRF ceremony is reserved for a fresh browser — where a laptop user picks the device, this
computer's own copy included.

### Multiple signing keys per account

An account commits to a set of up to eight passkeys, and any member signs. The set needs no key
state on the account: it is part of the address preimage, fixed at creation, so adding or dropping a
member is a new address and a fund move. The set is the keys installed on the account's L1
OxideAccount: the sign-up passkey, whose metadata is its raw credential id, and each backup passkey,
whose metadata carries its envelope — the MSK sealed under that passkey's PRF — behind oxide's
prefix. A backup passkey opens the wallet on any device by decrypting its envelope, where the
sign-up passkey derives the MSK from its PRF; both derive the same address. A fresh browser learns
the set from the by-tag read ([Sign-in settles the key first](#sign-in-settles-the-key-first)), and
Settings › Passkeys lists it. The wallet creates one-member sets. Which credentials may join a set,
and when, is not covered here.

#### The previous account

Adding a backup passkey moves the wallet and its balance to the two-key account. Before it moves the
balance it cancels the open payment links the one-key account made, one sponsored refund and one
passkey prompt each, so their funds move with the balance; a link its recipient claimed, before the
add listed the links or since, is skipped once an L1 checkpoint holds the claim, since a reorg can
reopen it. The add waits instead on a link still being created, one in a retired deployment's token,
and one whose cancel window closes before its expiry: the entry asks the user to cancel that link in
Activity while a cancel can still land, then waits for its expiry. The one-key account it leaves can
still be paid from outside the app: through a deposit address shared before, or by a private
transfer to its raw address. A refund of a paylink it made, or a move chunk a reorg undid, lands
there too. A Savings move can't start while an add has yet to switch, like a new paylink: its funds
land for the account that started it, and nothing claims them for the one-key account. Every device
signed in to the two-key account derives that account from the MSK and the sign-up passkey and
registers it
([`previousAccountWatcher.ts`](../../packages/wallet-features/src/flows/backupPasskey/previousAccountWatcher.ts)).
Each session finds it as it opens (`previousAccountFind`), a local lookup that waits on no scan, and
saves it, so Activity and the bell leave out the moves from it before the account's own scan files
them. Funds waiting there stay off Home and out of the bell: the wallet claims and reads them only
when the user asks, through "Check for old funds" on the rotation's entry in Settings → Account
history
([`AccountHistorySheet`](../../packages/web-wallet/src/ui/backupPasskey/AccountHistorySheet/AccountHistorySheet.tsx)).
The sheet offers that check only once this device's add no longer moves the balance, since until
then the check would list the balance the add is moving as found: it says the backup passkey is
still being set up, or that its setup can't be read while the device's add records don't read. An
add parked with a damaged record never moves on, so it leaves the balance to the check and its move.
Another device signed in to the account has no record of the add and offers the check throughout.
That check runs its claims pass, which alone sweeps and claims what lands at its deposit addresses,
then reads its Main balance and its Savings shares, since a payment to an old Savings deposit
address lands as shares there. Once a session, a scan of the same addresses that claims and
publishes nothing (`previousAccountHistory`) records the deposits the account was paid, and saves
those already claimed on any device as claimed, so a device signed in after the rotation lists that
history; a deposit still on its way there stays out of Activity until a check claims it, unless its
sweep is stuck, so its row still offers the sweep or the recovery, and no deposit to the old account
rings the bell. When it finds funds, "Move funds" sends them to the session's account, Main's token
first, one sponsored transfer at a time under each token's portal cap, after the L1 user record
confirms that account. Each transfer is saved before it leaves, so a reload waits for it by its hash
and never sends it twice. Only the sign-up passkey signs for the one-key account, so a session
opened with a backup passkey sees what was found without the action. It can't claim either: when its
check leaves a deposit unclaimed, the sheet says funds may be waiting and asks for the sign-up
passkey. A second history scan files the account's own transfers into Activity every five minutes
(`previousAccountScan`), so a private transfer to it shows with its sender but rings no bell, and a
device signed in after the rotation gets the history from before it, its paylinks included. The
moves between the two accounts show nowhere: they only shift the wallet's own funds.

#### The off-chain signature check

Before the wallet funds a backup passkey rotation it checks the signed user operation with the rule
the L1 account applies: the key index word, then WebAuthn verification with user verification
required over the user-operation hash. No oxide package exports that check, so the sdk carries a
copy of `OxideAccount._rawSignatureValidation` (`verifyWebAuthnUserOpSignature` in
`packages/sdk/src/services/passkeyRotation.ts`). This is a recorded exception to the no-copy rule:
the sdk's sandbox suite runs one set of signature vectors through the deployed account's
`validateUserOp` and through the copy and fails when their verdicts differ; the backup passkey
settings work (ZKM-1556) owns it; it goes when oxide exports a verifier and the pin moves
([ZKM-1576](https://linear.app/aztec-labs/issue/ZKM-1576)).

### Credential loss

The credentials are the account. There is no on-chain enrolment or recovery path a master key alone
can drive: losing every member of the set — an unsynced credential with no synced copy, a lost
security key — means the account is unreachable, while a synced passkey or a security key that is
still available keeps working, and so does any other member of the set, on any device: the sign-up
passkey derives the MSK and a backup passkey opens its envelope. See
[`secret-key.md` › Open risks and caveats](./secret-key.md#open-risks-and-caveats).

---

## References

- Aztec docs: <https://docs.aztec.network/> · accounts:
  <https://docs.aztec.network/developers/docs/foundational-topics/accounts>
- Aztec source: <https://github.com/AztecProtocol/aztec-packages>
- Sibling deep-dive: [`secret-key.md`](./secret-key.md)
- PRF research: [`prf-compat`](https://github.com/obsidionlabs/prf-compat) (esp.
  `docs/prf-cross-device-divergence.md`)
- Contract: [`packages/contracts/contracts/alpha/`](../../packages/contracts/contracts/alpha/)
- SDK: [`packages/sdk/src/obsidion/alpha/`](../../packages/sdk/src/obsidion/alpha/)
