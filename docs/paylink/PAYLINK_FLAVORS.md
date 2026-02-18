# Paylink Internals and Flavor-Specific Behavior

This document explains how paylinks work in this codebase, based on:

- Integration and e2e tests in `packages/aztec-contracts/test/payToEmail`
- The paylink service layer in `packages/aztec-contracts/src/services`
- Paylink processor architecture in `packages/aztec-contracts/src/services/paylink`

## Scope

The paylink system supports 3 commitment/verification flavors:

- `email` -> `sendToEmail` contract
- `zkp_name` -> `zkpEscrow` contract
- `twitter` -> `twitter_tls` contract

At a high level, all flavors follow the same lifecycle:

1. Compute a commitment hash from user identity data.
2. Create escrow-like contract state funded with tokens.
3. Build a sharable paylink URL that contains only a storage key + AES key.
4. Recipient opens link, decrypts payload, reconstructs contract address.
5. Recipient claims by presenting a flavor-specific proof.
6. Claim status is derived from paylink note nullification.

## Common Architecture

### 1) Commitment computation

`PaylinkService.computeCommitmentHash(type, input)` delegates to a processor:

- `EmailPaylinkProcessor`
- `NamePaylinkProcessor`
- `TwitterPaylinkProcessor`

Processor selection is handled by `PaylinkProcessorFactory`.

### 2) Contract creation

`PaylinkService.createPaylinkContract(...)`:

- Resolves contract artifact by flavor.
- Builds/registers a contract instance using a random secret.
- Creates token transfer auth witness so constructor can transfer funds.
- Executes constructor.
- Extracts private log ciphertext for later `process_message`.
- Returns `PaylinkParams`:
  - `secret`, `initHash`, `txHash`, `paylinkType`, `amount`, `ciphertext`, `appAttest`

### 3) Link generation and backend storage

`PaylinkService.generatePaymentLink(params)`:

- AES-128-CBC encrypts JSON payload (with random IV).
- Hashes encrypted blob with SHA-256 and truncates to 14 bytes (112 bits).
- Stores encrypted blob in paylink storage backend under truncated hash key.
- Returns URL:
  - `https://claim.zk.money/{encodedHash}#{encodedAesKey}`

Important detail:

- `toBase58`/`fromBase58` are currently base64url placeholders, not true base58.

### 4) Link parse and decryption

`PaylinkService.parsePaylinkUrl(url)`:

- Parses path hash + fragment key.
- Fetches encrypted payload by hash from storage backend.
- Recomputes truncated hash to detect tampering.
- Decrypts payload using AES key from URL fragment.

### 5) Claim status model (shared pattern)

A paylink is treated as claimed if its paylink note nullifier exists in nullifier tree:

1. Read constructor tx effect.
2. Take first note hash (`noteHashes[0]`) as paylink note hash.
3. Derive app nullifier key from contract secret + contract address.
4. Compute inner nullifier and silo it.
5. Query nullifier tree leaf index.

If leaf exists: claimed. If not: unclaimed.

---

## Flavor 1: `sendToEmail` (`email`)

### What is committed?

- Input: email string.
- Commitment: Poseidon2 hash of fixed-length email bytes (`EMAIL_LEN = 64`).
- Verified in tests by manual recomputation.

### Contract wiring

- Contract name: `sendToEmail`
- Constructor args include registry:
  - `[amount, hash, token, registry_address, from_claimable, until_claimable]`

### Claim proof type

- JWT-derived data (Google JWT flow in tests).
- Claim route calls `sendToEmail.claim(encodedJwt, tokenAddress, registryAddress)`.
- Wrong JWT/email should fail with email mismatch error.

### Tested behavior

From `payToEmail.test.ts`:

- Sender can create pay-to-email escrow and balance decreases by expected amount.
- Registered recipient can receive direct send.
- Wrong person claim attempt fails.
- Correct recipient claim succeeds and recipient balance increases.
- Double claim fails (note already consumed).
- Refund flow exists and is tested with timing constraints.

---

## Flavor 2: `zkpEscrow` (`zkp_name`)

### What is committed?

- Input: `{ firstName, lastName }`.
- Name is converted to MRZ-like format: `LASTNAME<<FIRSTNAME` (uppercase).
- Disclosure mask + disclosed bytes are built.
- Commitment is `getDiscloseParameterCommitment(mask, bytes)`.

### Contract wiring

- Contract name: `zkpEscrow`
- Constructor args include registry:
  - `[amount, name_hash, token, registry_address, from_claimable, until_claimable]`

### Claim proof type

- zkPassport outer circuit proof bundle.
- Service strips `committed_inputs` and sends remaining proof struct to claim.
- Claim method is `zkpEscrow.claim(formattedProof, tokenAddress)`.

### Tested behavior

From `ZKPEscrow.test.ts`:

- Name formatting and disclose mask/bytes are validated.
- Parameter commitment (name hash) is computed and used in constructor.
- Escrow creation path proves/sends constructor and captures ciphertext.
- Recipient performs `process_message` then `claim`.
- Claim success increases recipient token balance.

---

## Flavor 3: `twitter_tls` (`twitter`)

### What is committed?

- Input: Twitter/X username.
- Commitment: SHA-256 hash of quoted username string, e.g. `"niallinio"`.
- Quoted form is required to match attestation payload semantics.

### Contract wiring

- Contract name: `twitter_tls`
- Constructor args omit registry:
  - `[amount, hash, token, from_claimable, until_claimable]`

### Claim proof type

- zkTLS attestation parsed by `parseHashingData(...)`.
- Claim data includes:
  - key X/Y, message hash, signature,
  - request/allowed URL arrays,
  - data hash,
  - plain JSON response array,
  - attestation id.
- Claim method is `twitter_tls.claim(...attestationFields..., tokenAddress)`.

### Tested behavior

From `twitterZKTLS.test.ts`:

- Valid fixture attestation parses and verifies.
- Incorrect attestation fails claim simulation (`Incorrect ID to Claim Payment`).
- Correct attestation claims successfully.
- Nullifier derivation is cross-checked against claim tx nullifiers.
- Claim status flips from `false` to `true` after claim.

From `e2ePaylinkService.test.ts`:

- End-to-end for `twitter` flavor includes:
  - commitment creation,
  - paylink contract creation,
  - URL generation + parsing,
  - pre-claim status check,
  - claim execution using parsed attestation.

---

## Flavor Comparison

| Flavor     | Identity committed   | Hash/commitment primitive                | Registry needed | Claim proof             |
| ---------- | -------------------- | ---------------------------------------- | --------------- | ----------------------- |
| `email`    | Email address        | Poseidon2(email bytes)                   | Yes             | JWT-derived proof       |
| `zkp_name` | Name (`LAST<<FIRST`) | zkPassport disclose parameter commitment | Yes             | zkPassport proof bundle |
| `twitter`  | Username (`"name"`)  | SHA-256(quoted username)                 | No              | zkTLS attestation       |

## Current Implementation Gaps and Caveats

These are important for anyone extending this flow:

1. `PaylinkService.getClaimService(...)` currently routes only `twitter`.
2. `CONTRACT_CLASS_IDS` in `PaylinkService` has real class ID only for `twitter`; `email` and
   `zkp_name` are placeholder `0x0`.
3. `toBase58`/`fromBase58` are base64url placeholders.
4. `appAttest` in `PaylinkParams` is still `"TODO"`.
5. Some older tests and newer service signatures are not fully aligned (legacy param shapes remain
   in places).

## Key Files

- `packages/aztec-contracts/src/services/PaylinkService.ts`
- `packages/aztec-contracts/src/services/paylink/processors/EmailPaylinkProcessor.ts`
- `packages/aztec-contracts/src/services/paylink/processors/NamePaylinkProcessor.ts`
- `packages/aztec-contracts/src/services/paylink/processors/TwitterPaylinkProcessor.ts`
- `packages/aztec-contracts/src/services/PayToEmailService.ts`
- `packages/aztec-contracts/src/services/ZKPEscrowService.ts`
- `packages/aztec-contracts/src/services/TwitterZKTLSService.ts`
- `packages/aztec-contracts/test/payToEmail/payToEmail.test.ts`
- `packages/aztec-contracts/test/payToEmail/ZKPEscrow.test.ts`
- `packages/aztec-contracts/test/payToEmail/twitterZKTLS.test.ts`
- `packages/aztec-contracts/test/paylink/e2ePaylinkService.test.ts`
