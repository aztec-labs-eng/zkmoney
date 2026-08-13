---
title: TEE Attestation — Operator Runbook
---
# TEE attestation — operator runbook

> **RETIRED / STALE (2026-07-03).** This document describes the TEE operations implementation from the
> deleted `packages/backend/bridge-relayer` package. Do not use it as a current runbook. For current
> behavior and instructions, see the [vendored oxide overview](../../vendor/oxide/README.md),
> [oxide TEE-enclave docs](../../vendor/oxide/yarn-project/tee-enclave/README.md),
> [oxide fleet operations docs](../../vendor/oxide/enclave/fleet/README.md), and
> [DESIGN.md](../../DESIGN.md).
>
> **Known outdated details:** `bridge-relayer` is deleted; `TEEPortal` is now `OxidePortal`;
> `registerTee` takes six arguments, including the P-256 enclave encryption key as `(X, Y)`;
> `setApprovedTeePcr0` is now `approveTeePcr0`; `oxideTeeExitMessageHashesCapsuleKey` is now
> `oxideTeeWithdrawalMessageHashesCapsuleKey`; and the default manifest is `staging.json` / `v5`,
> not `dev.json` / `v4`. The body below was written before the retirement and is kept for historical
> reference.

The bridge depends on a TEE (Trusted Execution Environment) signer for note
attestation (L2) and exit finalization (L1). Without a registered TEE, the
oxide `AssertedTokenContract` discards every claim or transfer note without reporting an error during
PXE discovery, and `TEEPortal.withdraw` reverts with `UnregisteredTEE`.

This document covers signer onboarding, key rotation, the four DA-capsule tags
the bridge publishes, and the difference between sandbox and testnet
attestation paths.

## 1. Signer onboarding

The signer holds a single secp256k1 keypair (oxide commit `38f4ee0` dropped
Grumpkin Schnorr signing from the enclave; secp256k1 ECDSA is now used for
both L2 note attestation via `k1_verify` and L1 final-digest signing in
`TEEPortal.withdraw`):

| Key | Curve | Used for |
|---|---|---|
| secp256k1 scalar | secp256k1 | ECDSA over L2 note + L1 final digests |

The signer additionally publishes an X25519 (Curve25519) encryption pubkey in
its attestation `user_data`. That key is generated inside the enclave; the
relayer never has a copy.

### Production / testnet (`TEE_BACKEND=local`)

The relayer's `LocalTEESignerClient.fromEnv` reads one env var at boot:

- `TEE_SECP_SK` — 32-byte hex secp256k1 scalar

The relayer also emits a deprecation warning if the legacy `TEE_GRUMPKIN_SK`
env var is still set (it's a no-op since `38f4ee0`); remove it from your
`.env` / secret store on next deploy.

Generate the key once with deterministic OpenSSL and provide it through the same secret-management
mechanism as `RELAYER_PRIVATE_KEY`. The key is not stored on disk. Each restart loads it from the
environment.

### Production / testnet (`TEE_BACKEND=remote`)

For testnet against the oxide-managed enclave, set instead:

- `TEE_BACKEND=remote`

The enclave URL is no longer an env var: it is resolved at runtime from
oxide's env-registry manifest (`https://d1162cdsa8f9md.cloudfront.net/dev.json`,
pinned stream `v4`) via `OxideEnvRegistryClient`. The enclave IP changes on each Oxide deployment,
so a static URL becomes outdated. The manifest
profile defaults from `OXIDE_ENV_PROFILES` in `@obsidion/core/constants` and
can be overridden per deployment with `OXIDE_ENV_REGISTRY_URL` +
`OXIDE_VERSION` (both or neither).

Do not set `TEE_SECP_SK` alongside `remote` mode. The relayer rejects mixed
signals (the enclave provides its own identity via attestation). Setting
`TEE_GRUMPKIN_SK` only emits a deprecation warning (it's no longer a signing
key in either path).

### Registration sequence

After the keys are loaded and the L2 bridge is deployed, run `registerTeeSigner` from
[packages/backend/bridge-relayer/src/tee/registerTeeSigner.ts](../../packages/backend/bridge-relayer/src/tee/registerTeeSigner.ts):

1. `NitroValidator.decodeAttestationTbs(fixture.attestationCose)` → splits the
   COSE_Sign1 document into `(tbs, signature)`.
2. `portal.setApprovedTeePcr0(hashPcr0(pcr0), true)` — allowlists the
   fixture's PCR0 (owner-only).
3. `portal.registerTee(tbs, sig, pubKeyX, pubKeyY, x25519PubKey)` —
   permissionless; validates attestation, emits `TEEAdded`, enqueues an
   L1→L2 `register_signer` message. **5 args**: the portal derives the eth
   address on-chain from `(pubKeyX, pubKeyY)`, so callers no longer pass it.
4. Wait for the L1→L2 message to be consumable (poll via
   `isL1ToL2MessageReady`).
5. `bridge.consume_signer_registration(xHi, xLo, yHi, yLo, leafIndex)` from
   the relayer L2 account — sets `approved_signers[poseidon2(xHi, xLo, yHi,
   yLo)] = true` at storage slot 4. **5 args**: secp coords split into
   `(hi, lo)` 128-bit field halves via `splitSecpCoord` from
   `@oxide/oxide-lib/types.js`.

The setup-local script
([packages/backend/bridge-relayer/scripts/setup-local.ts](../../packages/backend/bridge-relayer/scripts/setup-local.ts))
runs this end-to-end against `aztec start --local-network`.

### Sandbox / tests (`LocalTEESignerClient.ephemeral`)

Each process uses a new in-memory key and registers it at startup.
Use only for sandbox and Vitest. `ephemeral` is synchronous now;
`LocalTeeSigner.random` no longer returns a promise.

## 2. Key rotation

There is **no `removeTee` function in the vendored `TEEPortal`** — once a
key is approved on L2 via `consume_signer_registration`, it stays approved
permanently. A revocation path may be added later; until then:

- To rotate the key, generate a new `TEE_SECP_SK` and run `registerTeeSigner`
  against the new key. The old key remains approved but unused; new
  claim/transfer/withdraw operations attest with the new key.
- A *compromised* key cannot be revoked at the protocol level. Treat the
  attesting signer as a security-critical component. Stop using the deployment and migrate to a
  new portal.

## 3. DA capsule tags

Every signed L2 operation publishes four capsules attached to `publish_da()`,
keyed by the constants in
[vendor/oxide/yarn-project/oxide-client/src/capsules.ts](../../vendor/oxide/yarn-project/oxide-client/src/capsules.ts):

| Tag (sha256ToField) | Payload | What the L2 validator checks |
|---|---|---|
| `oxideTeeNotesCapsuleKey` | `Tuple<Fr, MAX_EFFECTS=10>` of siloed note hashes the TEE attested | `validate_siloed_note_hash_in_tee_notes` — siloed hash appears exactly once in the attested list |
| `oxideTeeRequiredNullifiersCapsuleKey` | `Tuple<Fr, MAX_EFFECTS=10>` of nullifiers the TEE required | `validate_required_nullifiers` — each non-zero nullifier appears exactly once in tx |
| `oxideTeeMetadataCapsuleKey` | `(pubKeyXHi, pubKeyXLo, pubKeyYHi, pubKeyYLo, anchorBlockHash)` | `validate_signer_registration` (poseidon2-hash of the four secp halves is approved on L2) + `validate_anchor_block_hash_in_the_past`. Build with `TEEMetadata.fromPublicKey(signer.publicKey, anchorBlockHash)` from `@oxide/oxide-lib/types.js` |
| `oxideTeeExitMessageHashesCapsuleKey` | `Tuple<Fr, MAX_EXITS=1>` of exit message hashes | `validate_exit_message_hashes_in_l2_to_l1_msgs` — each exit appears as a real L2→L1 message |

Per-note signature capsules use a separate per-note slot:
`poseidon2([NOTE_SIGNATURE_CAPSULE_SLOT, note.randomness])`.
Withdrawal-signature capsules use
`poseidon2([WITHDRAWAL_SIGNATURE_CAPSULE_SLOT, withdrawContentHash])`. Both
carry a `K1NoteSignature` as `(sLo, sHi, rLo, rHi)` — the secp ECDSA's
`s` and `r` halves split into 128-bit field-bounded pairs. (Pre-`38f4ee0` this
was a `GrumpkinPoseidonSignature` shape with `(sLo, sHi, eLo, eHi)`; the `e`
challenge scalar was removed with the switch from Schnorr.)

## 4. Sandbox vs testnet attestation

| | Sandbox | Testnet/Prod |
|---|---|---|
| Cert manager | `TestCertManager` seeded with a generated test root | Real `CertManager` (audited; vendored from `nitro-validator`) |
| Validator | Real `NitroValidator` (no mock) | Real `NitroValidator` |
| PCR0 | Stable dev constant (`sha384("oxide-test-pcr0")`) | Real AWS Nitro PCR0 from a measured enclave |
| Signer | `LocalTEESignerClient.ephemeral` (in-process secp256k1) | `LocalTEESignerClient.fromEnv` (env-supplied `TEE_SECP_SK`) or `RemoteTEESignerClient.connect` (HTTP enclave at oxide-published proxy) |
| Attestation fixture | Generated by `generateTestAttestation` from `@oxide/tee-attestation/fixtures/` | Produced by a real Nitro enclave; pinned to its in-image PCR0 |

The choice of attestation path is enforced by which deploy variant runs:
`deployBridgeContractsWithRealNitro` deploys `TestCertManager` for both
sandbox and testnet with different fixture lifetimes. Production
requires deploying the real `CertManager`. That production AWS Nitro path is not implemented.

## 5. Incident response

If `signTokenOperation` rejects start appearing in relayer logs:

- Confirm that `TEE_SECP_SK` (local mode) is identical across replicas, or, in
  remote mode — that all replicas resolve the same manifest profile
  (`OXIDE_ENV_REGISTRY_URL`/`OXIDE_VERSION` overrides, else the
  `OXIDE_ENV_PROFILES` constant) and therefore the same enclave tuple. All
  relayer instances must use the same signing identity (same
  `approved_signers` entry).
- Confirm the L2 bridge's
  `approved_signers[poseidon2(xHi, xLo, yHi, yLo)]` still reads `true` for
  the active signer (via `node.getPublicStorageAt`). Use
  `fetchSignerApprovalWitness` from
  `@oxide/oxide-client/signer_approval.js` for the canonical lookup.
- Confirm the attestation `pcr0` is still in the portal's allowlist
  (`portal.read.$approvedPcr0(hashPcr0(pcr0))`).
- For intermittent sandbox failures, ensure `aztec start --local-network` uses a new
  state (stale L1→L2 messages from prior runs can confuse the
  membership-witness lookup).
