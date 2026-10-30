---
title: Secret code account
---

# Secret code account

`ObsidionAccountSecretCode` is `ObsidionAccountAlpha` plus a second credential: a secret the user
can enroll, rotate, and remove, and can authorize a transaction with. The passkey set stays
committed into the address. The original `ObsidionAccountAlpha` contract is unchanged.

The K256 twin is `ObsidionAccountSecretCodeTest`, the same substitution
`ObsidionAccountAlphaTest` makes, so Node tests authorize without an authenticator. The
secret-code paths are the shared `alpha_lib::secret_codes` module in both classes.

## Naming

Code calls it a **secret code** (`SecretCode`, `enroll_secret_code`, `entrypoint_secret_code`).
UX copy should say **secret code**.

**Secret key** collides with three things this repo already has: the account secret key
(`deriveAccountSecretKey`), the master secret key derived from the passkey PRF
([`secret-key.md`](./secret-key.md)), and the Aztec key set. A reader who sees `secretKey` in
this codebase should not have to guess which one.

**Recovery code** overclaims. Nothing here restores a lost passkey or a lost master secret. An
enrolled code authorizes the same entrypoints a passkey does, including enrolling another code,
which is useful for recovery only as a policy the wallet chooses. The name should describe the
credential, not one way a wallet might use it.

What the user holds is a field element. A random 256-bit value reduced into the field is the
right default. A human password has to be stretched first (Argon2id, with a salt the client
keeps) and only then reduced; `secretCodeSecretFromBytes` is that reduction and domain
separation, not a password hash.

## What is stored

Enrollment stores a note under the code's id:

```
commitment = poseidon2([secret, salt], "OBSIDION_SECRET_CODE_V1")
```

The note is a `SinglePrivateMutable` owned by the account, so it lives where the passkey
material would if the alpha account stored passkeys in notes. It does not: the alpha account
commits its passkey set into `immutables_hash` and can never change it. A secret code has to be
revocable, so it is a note. The salt travels in the note, not in the witness. After enrollment
the client only needs the id and the secret; the salt comes back from the note at proof time.

Several codes enroll, each under its own id. `rotate_secret_code` replaces the note.
`remove_secret_code` replaces it with a tombstone `{ commitment: 0, salt: 0 }`. Zero is not a
commitment. Reading a code is read-and-replace, so a removed or rotated note is spent: a later
proof that still knows the old secret spends a note that is already nullified and is rejected.

Enroll, rotate, and remove are self-calls. The account reaches them only through an entrypoint,
so the credential that validated that entrypoint — a passkey, or a code that is already enrolled
— authorizes the change. The first code is enrolled by the passkey, because the address commits
to the passkey set and to nothing else.

## Authorization

The user proves they know `secret` such that `poseidon2([secret, salt])` equals the enrolled
commitment. The statement is bound to the action because it is checked against the authwit outer
hash: the payload hash (calls and tx nonce) bound to this account, this chain id, and this
rollup version. That is the same message a passkey signs.

The proof is the account's private execution. The secret arrives through the auth-witness
oracle, which the PXE resolves from the local witness store while generating the proof. It is
constrained against the note, then used once, and it is not a public input, a log, or a
nullifier preimage. Aztec private execution is already zero-knowledge to the network, so a
separate UltraHonk proof verified inside the private function would prove the same statement a
second time, inside a circuit that is itself being proven. That verifier is a large circuit, it
needs its own verification key and recursion plumbing, and it hides nothing the private function
does not already hide. It is the right tool when the statement must be checked in public, or
when a proof is produced outside the account's execution. Neither is the case here.

What the network does see is the ordinary private-tx trace: a nullifier, a note-hash update, and
the tx's include-by timestamp.

## Replay protection and expiry

Each successful authorization emits

```
nullifier = poseidon2([secret, outerHash], "OBSIDION_SECRET_CODE_USE_V1")
```

and the protocol silos it with the account address. `outerHash` already commits to the account,
the chain id, the rollup version, and the payload, so the same triple cannot authorize a
different payload, a different chain, or a second inclusion. The payload's tx nonce is inside
that hash, and the entrypoint also emits the alpha account's tx-nonce nullifier, so a rebuilt
request with the same nonce dies twice.

The commitment and the nullifier use different separators, so a published nullifier is not a
commitment and a commitment is not a nullifier. Without the secret, two nullifiers are
independent of each other and of the commitment: poseidon2 keyed by the secret is a PRF, and the
commitment's second input is the salt rather than the message. Uses of one code are not linkable
to each other or back to the enrolled note beyond the fact that the transaction came from this
account, which the transaction reveals anyway.

The witness carries an expiry. The contract sets the tx include-by timestamp to it (the minimum,
if something else set one too) and rejects a zero expiry. A proven transaction that is not
included by then is invalid. The include-by timestamp is public; that is the Aztec rule for this
field, and it does not reveal the secret. Wallets should pick an expiry the way they already
pick an include-by, not a value that is unique to this credential.

## Two factors

`entrypoint_two_factor` checks a passkey signature on the outer hash and a secret code on
`poseidon2([outerHash], "OBSIDION_SECRET_CODE_2FA_V1")`. One user action, two witness lookups.

This is not a policy the contract enforces on high-value actions. The passkey entrypoints are
still single-factor, on purpose: they are the alpha entrypoints, and a wallet that calls them
moves funds with the passkey alone. A contract-level rule of the form "above this amount, both"
would have to live in every entrypoint and would have to understand amounts. The two-factor
entrypoint is the hook a wallet uses when it wants both. It does not carry intent hashes; a
batch that needs authwits uses the single-factor with-intent entrypoints.

## Threat model

The network, a sequencer, and any server the wallet talks to never receive the secret. They see
the account address, the call selectors, the nullifiers, and the include-by timestamp.

The prover sees the secret. That is the user's device, and it is the same trust the passkey
witness already requires of the device — with one difference. A passkey signature is bound to
one challenge and is useless after it. A secret code is a bearer credential until the code is
removed or rotated. A compromised PXE, a log line, or a backup of the witness store reveals a
credential that authorizes later transactions. The SDK helper builds the witness in memory for
the proof and does not write it anywhere. Tests use `Fr.random()` or an obvious test string
passed through `secretCodeSecretFromBytes`. No real secret belongs in a test, a fixture, or a
log.

Someone who can decrypt the account's notes (the account's own keys) can read the commitment
and the salt and brute-force a low-entropy secret offline. A random field secret does not have
that problem. A human password does, which is why it has to be stretched before it becomes the
field.

The note encryption is the account's. This design does not claim the commitment stays hidden
from the holder of the account keys. It claims the secret is not needed to identify the
account, is not on chain, and is not sent to a server.

## Integrating from aztec.js 6.0.0

The deployable artifact is [`artifacts/ObsidionAccountSecretCode.json`](../../artifacts/ObsidionAccountSecretCode.json). It is the transpiled `aztec compile` output for Aztec `6.0.0` (`aztec_version` `6.0.0`, a verification key on every private function). Its class id is `0x05048fa63521a581437202c7f8e182921700950fc23fdbcac44203dfb806539c`.

It was compiled with `aztec-nargo` / Noir `1.0.0-rc.3+5a7ee9bf5ed8973076df7bb0d2b723024db09ae7` and the Aztec.nr pin in the contract's `Nargo.toml` (`aztec-labs-eng/aztec-node` tag `v6.0.0`). That is the same compiler the zkmoney CLI v0.5.0 uses for its `@aztec-labs/aztec.js` and `@aztec-labs/noir-contracts.js` `6.0.0` artifacts (`noir 1.0.0-rc.3+5a7ee9bf`). The v6 testnet node reports version `6.0.0`, rollup `679261766`, on Sepolia, with real proofs. This branch does not register the class on that rollup: the node requires an API key, so the artifact is ready to deploy and is not yet broadcast.

`loadSecretCodeAccountArtifact` turns that JSON into a `ContractArtifact`. `SecretCodeAccountContract.create(artifact, auth)` is the aztec.js `AccountContract`: no constructor, immutables hash equal to the passkey set, and `ObsidionAccountEntrypoint` plus the auth provider you pass.

There are no constructor arguments. The instance is the account salt, the public keys derived from the Aztec account secret, and the passkey set's immutables hash. The account secret is the key Aztec uses for encryption and nullifiers. It is not the secret code, and the secret code is not part of the address.

```ts
const artifact = loadSecretCodeAccountArtifact(json)
const passkey = new WebAuthnAlphaAuthProvider(pubKeyX, pubKeyY, signWebAuthn)
const deploying = await SecretCodeAccountContract.create(artifact, passkey)
const manager = await AccountManager.create(wallet, accountSecret, deploying, { salt })
```

`AccountManager.create` reads `getImmutablesHash()` when `opts.immutablesHash` is omitted.

The commitment is `poseidon2([secret, salt], sha256_to_field("OBSIDION_SECRET_CODE_V1"))`. `createSecretCode(id, secret, salt)` computes it. `salt` may be omitted and is then a random field. [`artifacts/secret-code-test-vectors.json`](../../artifacts/secret-code-test-vectors.json) publishes a sample secret (`42`), salt (`7`), the resulting commitment, and a sample outer hash (`0xabc`) with its use nullifier and second-factor message hash. An external implementation should reproduce those digests before it enrolls anything. The sample fields are public test values, not credentials.

On this network an account has no initializer. The instance becomes active when its first private transaction is included. This contract has no constructor, so nothing is enrolled at deploy. The first private transaction is a passkey-signed self-call to `enroll_secret_code(id, commitment, salt)`, routed through `entrypoint` (the passkey entrypoint, not `entrypoint_secret_code`). That call publishes the instance and writes the note.

A secret-code-only account cannot enroll at deploy. `enroll_secret_code` is a self-call, and `entrypoint_secret_code` can only validate a code that is already enrolled. There is no constructor that writes the note. The passkey set is committed into the address through `immutables_hash` and stays a valid signer; it cannot be removed. After that first enrollment, a later transaction switches `auth` to `SecretCodeAlphaAuthProvider`, which selects `entrypoint_secret_code`.

Testnet fees for that first transaction, and for later ones, are paid by the SponsoredFPC at `0x2d8fff82a3b0c15d0a89169e7d8d043e079ab94d52031f1de1e4972ebad169d3`. That is the canonical instance aztec.js derives from `SPONSORED_FPC_SALT`, the same address a local 6.0.0 sandbox deploys. Pass `new SponsoredFeePaymentMethod(thatAddress)` as the aztec.js fee payment method, and pass `feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL` (`0`) into `ObsidionAccountEntrypoint`. `EXTERNAL` leaves fee payment to the sponsored contract. The account does not set itself as the fee payer and does not need a Fee Juice balance.

The auth witness is three fields, `[id, secret, expiry]`, stored under the authwit outer hash (`computeOuterAuthWitHash` of the payload hash, this account, the L1 chain id, and the rollup version). `expiry` is a nonzero unix second and becomes the transaction's include-by timestamp. `secretCodeAuthWitness` builds that witness. Tests must use a generated field (`Fr.random()` or `testSecretCodeSecret()`), never a real secret.

Fee Juice is the account's own balance. The entrypoint's `fee_method` argument is `AccountFeePaymentMethodOptions`:

- `PREEXISTING_FEE_JUICE` (`1`) when the account already holds Fee Juice. The contract sets itself as the fee payer and ends setup.
- `FEE_JUICE_WITH_CLAIM` (`2`) when the same transaction claims bridged Fee Juice. Pass `FeeJuicePaymentMethodWithClaim` as the fee payment method. The claim runs in setup, and the Fee Juice contract ends setup.
- `EXTERNAL` (`0`) when another contract, such as a sponsored FPC, pays.

aztec.js `AccountEntrypointMetaPaymentMethod` picks the first of those when the fee payload is empty and the account is the fee payer, and the second when the fee payload contains a claim. Fund the derived address before a preexisting-balance deployment.

On a local Aztec 6.0.0 network the same flows reported these transaction fees, in Fee Juice's 18 decimals. A sponsored FPC paid them, and the node was not producing rollup proofs. Enrolling one code was `21180234230000000` (about 0.0212). Authorizing a fee-only payload with a secret code was `16786602270000000` (about 0.0168). Removing a code and rotating one were each `16265784670000000` (about 0.0163). Testnet charges at its own fee rate, so these are a sandbox ballpark.

## Tests

`alpha_lib` pins the separators and the commitment, nullifier, and second-factor vectors.
[`artifacts/secret-code-test-vectors.json`](../../artifacts/secret-code-test-vectors.json) publishes the same samples for an external TypeScript implementation.
`packages/sdk/test/obsidion/secretCode.test.ts` recomputes them in TypeScript and checks the committed artifact's class id.
`packages/sdk/test/alpha_account/secret_code_account.sandbox.test.ts` enrolls two codes,
authorizes with one, and rejects a wrong secret, a replay, an expired authorization, a witness
stored under a different message, a removed code, and a rotated-out secret. It also authorizes
once through `entrypoint_two_factor`.

TXE cannot drive these tests. Its auth-witness oracle stores a Schnorr signature for a light
account, and this account's witness is either a WebAuthn/ECDSA blob or `[id, secret, expiry]`.
The sandbox suite is the integration test, same as the alpha account's.
