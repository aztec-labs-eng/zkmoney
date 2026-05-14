# TEE attestation — operator runbook

The bridge depends on a TEE (Trusted Execution Environment) signer for note
attestation (L2) and exit finalization (L1). Without a registered TEE, the
oxide `AssertedTokenContract` silently drops every claim/transfer note during
PXE discovery, and `TEEPortal.withdraw` reverts with `UnregisteredTEE`. See
[oxide-integration.md](../../oxide-integration.md) for the protocol design.

This document covers signer onboarding, key rotation, the four DA-capsule tags
the bridge publishes, and the difference between sandbox and testnet
attestation paths.

## 1. Signer onboarding

The signer holds two keypairs:

| Key | Curve | Used for |
|---|---|---|
| Grumpkin scalar | BN254 / Grumpkin | Schnorr-signing each note's siloed hash (`validate_signature` on L2) |
| secp256k1 scalar | secp256k1 | ECDSA signing the L1 final digest (`TEEPortal.withdraw`'s `_teeSignature`) |

### Production / testnet (`TEE_BACKEND=local`)

The relayer's `LocalTEESignerClient.fromEnv` reads these env vars at boot:

- `TEE_GRUMPKIN_SK` — 32-byte hex Grumpkin scalar
- `TEE_SECP_SK` — 32-byte hex secp256k1 scalar

Generate them once (deterministic openssl) and feed via the same secret
injection path as `RELAYER_PRIVATE_KEY`. There's no on-disk persistence —
restart re-loads from env.

After the keys are loaded and the L2 bridge is deployed, run the relayer's
`registerTeeSigner` choreography from [packages/backend/bridge-relayer/src/tee/registerTeeSigner.ts](../../packages/backend/bridge-relayer/src/tee/registerTeeSigner.ts):

1. `NitroValidator.decodeAttestationTbs(fixture.attestationCose)` → splits the
   COSE_Sign1 document into `(tbs, signature)`.
2. `portal.setApprovedTeePcr0(hashPcr0(pcr0), true)` — allowlists the
   fixture's PCR0 (owner-only).
3. `portal.registerTee(tbs, sig, pubKeyX, pubKeyY, ethAddress, x25519PubKey)` —
   permissionless; validates attestation, emits `TEEAdded`, enqueues an
   L1→L2 `register_signer` message.
4. Wait for the L1→L2 message to be consumable (poll via
   `isL1ToL2MessageReady`).
5. `bridge.consume_signer_registration(eth, pubKeyX, pubKeyY, leafIndex)` from
   the relayer L2 account — flips `approved_signers[poseidon2(x, y)] = true`
   at storage slot 4.

The setup-local script ([packages/backend/bridge-relayer/scripts/setup-local.ts](../../packages/backend/bridge-relayer/scripts/setup-local.ts))
runs this end-to-end against `aztec start --local-network`.

### Sandbox / tests (`LocalTEESignerClient.ephemeral`)

Fresh in-memory keys per process. Re-registration is automatic on every
boot. Use only for sandbox / vitest.

## 2. Key rotation

There is **no `removeTee` function in the vendored `TEEPortal`** — once a
key is approved on L2 via `consume_signer_registration`, it stays approved
forever. Phase 5+ may add a revocation path; until then:

- Rolling forward: generate fresh `(TEE_GRUMPKIN_SK, TEE_SECP_SK)`, run
  `registerTeeSigner` against the new keys. The old key remains approved but
  unused; new claim/transfer/withdraw operations attest with the new keys.
- A *compromised* key cannot be revoked at the protocol level. Treat the
  attesting signer as a hard-security boundary; consider the deploy frozen
  and migrate to a fresh portal.

## 3. DA capsule tags

Every signed L2 operation publishes four capsules attached to `publish_da()`,
keyed by the constants in [vendor/oxide/yarn-project/oxide-client/src/capsules.ts](../../vendor/oxide/yarn-project/oxide-client/src/capsules.ts):

| Tag (sha256ToField) | Payload | What the L2 validator checks |
|---|---|---|
| `oxideTeeNotesCapsuleKey` | `Tuple<Fr, MAX_EFFECTS=10>` of siloed note hashes the TEE attested | `validate_siloed_note_hash_in_tee_notes` — siloed hash appears exactly once in the attested list |
| `oxideTeeRequiredNullifiersCapsuleKey` | `Tuple<Fr, MAX_EFFECTS=10>` of nullifiers the TEE required | `validate_required_nullifiers` — each non-zero nullifier appears exactly once in tx |
| `oxideTeeMetadataCapsuleKey` | `(pubKeyX, pubKeyY, anchorBlockHash)` | `validate_signer_registration` (pubkey approved on L2) + `validate_anchor_block_hash_in_the_past` |
| `oxideTeeExitMessageHashesCapsuleKey` | `Tuple<Fr, MAX_EXITS=1>` of exit message hashes | `validate_exit_message_hashes_in_l2_to_l1_msgs` — each exit appears as a real L2→L1 message |

Per-note signature capsules use a separate per-note slot: `poseidon2([NOTE_SIGNATURE_CAPSULE_SLOT, note.randomness])`. Withdrawal-signature
capsules use `poseidon2([WITHDRAWAL_SIGNATURE_CAPSULE_SLOT, withdrawContentHash])`. Both carry a `GrumpkinPoseidonSignature` as `(sLo, sHi, eLo, eHi)`.

## 4. Sandbox vs testnet attestation

| | Sandbox | Testnet/Prod |
|---|---|---|
| Cert manager | `TestCertManager` seeded with a generated test root | Real `CertManager` (audited; vendored from `nitro-validator`) |
| Validator | Real `NitroValidator` (no mock) | Real `NitroValidator` |
| PCR0 | Stable dev constant (`sha384("oxide-test-pcr0")`) | Real AWS Nitro PCR0 from a measured enclave |
| Signer | `LocalTEESignerClient.ephemeral` (in-process) | `LocalTEESignerClient.fromEnv` (env-supplied keys) or `RemoteTEESignerClient` (HTTP enclave — stub today, follow-up) |
| Attestation fixture | Generated by `generateTestAttestation` from `@oxide/tee-attestation/fixtures/` | Produced by a real Nitro enclave; pinned to its in-image PCR0 |

The choice of attestation path is enforced by which deploy variant runs:
`deployBridgeContractsWithRealNitro` deploys `TestCertManager` for both
sandbox and testnet, just with a different fixture lifetime. Production
swap requires deploying the real `CertManager` instead — that lands when
the production AWS Nitro path is wired.

## 5. Incident response

If `signTokenOperation` rejects start appearing in relayer logs:

- Confirm `TEE_GRUMPKIN_SK` / `TEE_SECP_SK` haven't drifted across replicas.
  All relayer instances must use the same keys (same `approved_signers`
  entry).
- Confirm the L2 bridge's `approved_signers[poseidon2(x, y)]` still reads
  `true` for the active signer (via `node.getPublicStorageAt`).
- Confirm the attestation `pcr0` is still in the portal's allowlist
  (`portal.read.$approvedPcr0(hashPcr0(pcr0))`).
- For sandbox flakiness: ensure `aztec start --local-network` is on a fresh
  state (stale L1→L2 messages from prior runs can confuse the
  membership-witness lookup).
