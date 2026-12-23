---
title: Resolver shared secret
---

# Resolver shared secret

On `next`, each account gives its resolver operator one shared secret, and every salt the operator's resolver issues for that account is a hash of the shared secret. The wallet seals the shared secret to the operator's MLKEM1024-P384 key with HPKE and posts it in an L1 event, so the shared secret stays confidential while either ML-KEM-1024 or P-384 holds. No secp256k1 key takes part in deriving a salt.

The account's L1 address enters the shared secret's commitment, every salt and the HPKE context, so a shared secret serves exactly one account and one operator.

## The shared secret

```text
resolverSharedSecret = deriveScalar(msk, "oxide:resolver-shared-secret:" + operator)
```

`deriveScalar` is the one in `front-core/src/oxide/oxideAccountKeys.ts`: the keccak256 of the MSK's 0x-hex and the label, reduced modulo the BN254 field and floored to 1, as `deriveSelfSipaKey` derives the self-SIPA key. `operator` is the operator's L1 address in lowercase 0x-hex. An account that changes operator derives and seals a new shared secret.

## Commitment and salts

| Value | Definition |
| --- | --- |
| Shared secret commitment | `poseidon2([sharedSecret, account], DOM_SEP__RESOLVER_SHARED_SECRET_COMMITMENT)` |
| Salt | `poseidon2([sharedSecret, account, day, nonce], DOM_SEP__RESOLVER_SHARED_SECRET_SALT)` |

`poseidon2` is `poseidon2HashWithSeparator` in TypeScript and `poseidon2_hash_with_separator` in Noir. `account` is the account's L1 address as a field. `day` and `nonce` keep their meaning: the UTC day of the resolution, and the gateway's counter for the account on that day, below `MAX_NONCE`.

The separators are u32s, the first four bytes of the SHA-256 of their names, read big-endian. `@obsidion/core/constants` and the resolver circuit both define them, and a test pins the two copies:

| Separator | Name hashed | Value |
| --- | --- | --- |
| `DOM_SEP__RESOLVER_SHARED_SECRET_COMMITMENT` | `ZKMONEY_RESOLVER_SHARED_SECRET_COMMITMENT` | 3774772144 |
| `DOM_SEP__RESOLVER_SHARED_SECRET_SALT` | `ZKMONEY_RESOLVER_SHARED_SECRET_SALT` | 3857453136 |

The recipient commitment and the recovery commitment derive from the salt as before: `poseidon2([salt, l2Address], SECRET_HASH)` and `deriveRecoveryCommitment(salt, account)`.

## The handover

The wallet seals the shared secret with HPKE (RFC 9180) in base mode, in one shot:

- **Suite:** KEM MLKEM1024-P384 (`0x0051`), KDF HKDF-SHA384 (`0x0002`), AEAD AES-256-GCM (`0x0002`). Oxide's enclave requests use the same suite.
- **info:** the chain id (32 bytes, big-endian), the registry address (20 bytes), the account (20 bytes) and the operator (20 bytes).
- **aad:** the ASCII bytes of `zkmoney/resolver-shared-secret/v1`.
- **plaintext:** the shared secret, 32 bytes, big-endian.

The handover is 1,714 bytes:

| Bytes | Field |
| --- | --- |
| 1 | version, `0x01` for this suite and layout |
| 1,665 | the KEM's encapsulated key |
| 48 | the ciphertext of the shared secret and its tag |

The wallet seals with `@panva/hpke-noble`, which runs in every browser. The gateway opens with the runtime's native MLKEM1024-P384 through `hpke`. One module, `@obsidion/l1-contracts/resolver_shared_secret.js`, holds both sides and the derivations above, and one vector file checks them in the browser path and the native path.

## On L1

`AccountMetadataRegistry` stores hashes and emits the handover:

```solidity
struct UserRecord {
  bytes32 l2Address;
  uint256 rollupVersion;
  bytes32 sharedSecretCommitment;
  address resolverOperator;
}

struct ResolverOperator {
  bytes32 publicKeyHash;
  bytes32 l2Address;
  string url;
  address oxidePortal;
}

event ResolverSharedSecretSealed(address indexed user, address indexed resolverOperator, bytes handover);
```

- `setUserRecord(user, record, handover)` refuses a zero `sharedSecretCommitment`, which marks a missing record.
- `updateResolution(user, operator, sharedSecretCommitment, handover)` moves an account to another operator with its new shared secret.
- Both emit `ResolverSharedSecretSealed` with the handover as given when it is not empty.
- `setResolverOperator(entry, publicKey)` stores the entry as given and emits the operator's public key in `ResolverOperatorUpdated`. The entry's `publicKeyHash` is the key's SHA-256. Oxide's `TeeRegistry` keeps its enclaves' encryption keys as SHA-256 hashes too.
- `hasUserRecord` tests `sharedSecretCommitment != 0`.

The registry checks neither a handover nor a key: their readers do. Only the account and its registration controller write its record, and only the operator writes its entry. A malformed handover affects only the account that posted it. A malformed key affects every account that seals to that operator: the wallet refuses to seal to it. With no fixed lengths on L1, a new suite or layout needs no new registry, and the handover's version byte tells the layouts apart.

The wallet posts a handover with each write that creates a record or changes its `sharedSecretCommitment` or `resolverOperator`. Any other write may carry one, which re-seals the same shared secret, as a future change of the operator's key would need.

Registration posts the handover with the record. It travels in `RegistrationSIPA`'s `proofs`, not in its `intentData`, so the registration address commits to the record alone and the MSK still derives it. The account's consent covers the handover:

```text
digest = keccak256(abi.encode(recordData, keccak256(handover), chainId, registry, sipa))
```

A passkey rotation changes only the L2 address, so `AddPasskeySIPA` writes the record with an empty handover.

## The circuit

The resolver circuit takes the shared secret and the nonce as private inputs. It asserts `nonce < MAX_NONCE`, computes the shared secret commitment, the salt and the recipient commitment, and returns six public inputs:

| Index | Public input |
| --- | --- |
| 0 | recipient commitment |
| 1 | salt |
| 2 | shared secret commitment |
| 3 | account |
| 4 | the account's L2 address |
| 5 | day |

`Resolver.resolveWithProof` verifies the proof with `PinnedResolverVerifier`. It checks that the day is current, that the account owns the name, and that the shared secret commitment and the L2 address match the account's record. It then predicts the SIPA from the recipient commitment and `deriveRecoveryCommitment(salt, account)`.

## The gateway

The gateway's secret is the operator's 32-byte MLKEM1024-P384 seed, in the `circuit-key` Secrets Manager slot. It imports the seed as a non-extractable native `CryptoKey` and refuses to boot on a runtime without native MLKEM1024-P384.

For each request it:

1. Reads the name's account and the account's record.
2. Takes the account's latest `ResolverSharedSecretSealed` for this operator from its handover index, which a scheduled indexer keeps in the gateway's SQL store. When the index lacks it, the gateway reads it by its indexed topics in the blocks the index has not reached. Before the indexer's first run, the gateway refuses the request.
3. Opens the handover with its key and the `info` above.
4. Refuses the request when the opened shared secret's commitment differs from the record's.
5. Takes the next nonce, derives the salt and proves.

The gateway stores no shared secret: its key is its only secret.

An operator keeps its key while any account is sealed to it. No wallet re-seals a shared secret to a new key yet, so after a key change the gateway could not open those accounts' handovers, and their names would stop resolving.

## The wallet

- **Derives** the shared secret from the MSK for the account's operator.
- **Reads** the operator's public key from `ResolverOperatorUpdated`, and before sealing checks its length and its SHA-256 against `publicKeyHash`.
- **Seals** the shared secret at registration, when it sweeps the registration address, and when it moves the account to another operator.
- **Scans** each day's resolver window with salts from the shared secret.

Scans of deployments without a shared secret commitment keep deriving their salts by ECDH.

## Not covered here

- Moving accounts from deployments without a shared secret commitment.
- Holding the operator's key in KMS.
- Re-sealing accounts to an operator's new key, which an operator needs before it changes its key.
