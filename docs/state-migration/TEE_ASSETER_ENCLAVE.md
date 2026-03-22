# Nitro Enclave Training Wheel

Per-transaction assertion chaining with public nullifier enforcement for Aztec bridge
safety.

## 1. Problem

Aztec's ZK circuits may contain soundness bugs during alpha. A bug could let a user
fabricate a validity proof for an invalid state transition — inflating balances,
creating value from nothing, or double-spending notes. The L1 bridge pools all
depositor funds; a single exploit drains everyone.

## 2. Core design

Every note carries a signed assertion from a Nitro Enclave attesting it was created
by a value-conserving transaction. Assertions chain: each references the assertions
on consumed inputs, and every chain anchors to a public L1 deposit.

The enclave is stateless. It cross-references a supermajority of N independent
Ethereum or Aztec nodes to obtain trusted data — no single node is trusted. Users
carry their latest assertion for each note and provide a viewing key so the enclave
can verify state against the node. Each enclave signature is a transitive guarantee
— it attests that the entire lineage back to the original L1 deposit was valid at
the time of signing.

Double-spend prevention across multiple enclaves uses a deterministic nullifier —
`hash(viewing_key, checkpoint)` — included in the signed assertion. A public
function on Aztec L2, executed by the sequencer committee that must agree with the
AVM proof, enforces nullifier uniqueness by storing the nullifier.

## 3. Assertions

### 3.1 Root assertions (deposits)

Every chain starts with an L1 deposit. The user requests a root assertion from any
enclave. The enclave checks the deposit event exists on L1 with the claimed amount
and that the note commitment matches: `C = vG + rH`. It signs a root assertion
referencing the deposit tx hash. This anchor is not subject to soundness bugs — L1
deposit events are public and verifiable.

### 3.2 Transfer assertions

When a user transacts, the enclave produces a transfer assertion for each output
note, attesting that inputs were valid assertions and outputs conserve value. Each
references its parent assertions. Crucially, the enclave's signature is a
transitive guarantee: it verified the full chain at signing time, so the recipient
only needs to hold the latest assertion. A note that has changed hands 50 times
carries one assertion, not 50.

### 3.3 Contents

| Field                   | Description                                  |
| ----------------------- | -------------------------------------------- |
| type                    | Root or transfer                             |
| note_commitment         | Pedersen commitment C(v, r)                  |
| amount                  | Plaintext value                              |
| JOE TO UPDATE           |                                              |
| parent_assertion_hashes | Input note assertion hashes (empty for root) |
| deposit_tx_hash         | L1 deposit hash (root only)                  |
| checkpoint              | Checkpoint number                            |
| checkpoint_nullifier    | hash(viewing_key, checkpoint)                |
| enclave_signature       | secp256k1 signature                          |

### 3.4 Passing assertions between users

When Alice sends to Bob, the enclave signs assertions for all outputs. Alice passes
Bob's assertion alongside the encrypted note payload. This is all Bob needs — the
assertion itself is proof that the enclave verified the complete lineage. Bob does
not need any parent assertions.

## 4. Per-transaction flow

The user connects to any attested enclave over TLS and submits: viewing key, the
assertion for each input note, and the new transaction (input openings, output
commitments/openings).

The enclave:

1. **Checks state.** Uses the master key against L1/L2 data to confirm input notes
   exist and are unspent.
2. **Verifies note assertions.** Checks TEE signature on each input assertion. One
   signature check per input — the signature already guarantees the full lineage
   was valid when it was signed. Note if the TEE did not sign, it will need to
   check L1 for a list of valid signers.
3. **Checks value conservation.** Sum of inputs = sum of outputs.
4. **Derives nullifier.** `hash(viewing_key, checkpoint_N)`.
5. **Checks checkpoint.** Confirms the current checkpoint from its L1 data matches
   the checkpoint that will be used for mining. This is also verified by a public
   function detailed in 5.2. The assertion only checks that this user (via the
   nullifier) has not asserted from any enclave in this checkpoint.
   1. The public function re-computes the message as `hash(nullifier, checkpoint, assertion)` and
      uses this as the message the enclave signed.
6. **Signs.** Produces transfer assertions for each output, bound to the current
   checkpoint and including the nullifier.

The user submits the transaction to the sequencer with the signed assertions
attached. The nullifier assertion is passed in as input data for the public
function, and the note assertions are encrypted and delivered using constrained
delivery.

## 5. Public nullifier enforcement

### 5.1 The problem

Anyone can run an attested enclave. A user could submit the same state to two
enclaves at the same checkpoint — both would sign, since each is stateless.

### 5.2 Solution

The sequencer committee enforces one assertion per user per checkpoint via public
execution on L2 — outside the ZK circuits, immune to soundness bugs.

When a transaction arrives with an assertion, the sequencer:

1. **ecrecover** the signer from the assertion signature.
2. **Check** the signer is in the registered enclave key set.
3. **Check** the assertion's checkpoint matches the current mining checkpoint.
4. **Check** the checkpoint nullifier hasn't been used.
5. **Record** the nullifier.

The nullifier is deterministic: same viewing key + same checkpoint = same
nullifier, regardless of which enclave signed it. Two enclaves produce the same
nullifier for the same user.

Note this can be bypassed in an escape hatch at a cost of 332M AZTEC Tokens. If we
want to further mitigate this, the portal could either disable the escape hatch or
enforce a higher bond for enclave operators.

## 6. Enclave properties

- **Stateless.** No persistent user data, assertions, or nullifier sets. Each
  request is self-contained.
- **Untrusted nodes + cross-referencing.** The enclave queries N independent
  Ethereum or Aztec nodes and requires a supermajority to agree. No minority of
  nodes can feed it false data. See section 7.
- **Open participation.** The binary is open-source with reproducible builds
  producing a deterministic PCR0. Anyone can boot an enclave, produce a Nitro
  attestation, and register their signing key on the L2 registry. No privileged
  operator.

## 7. Node verification

The enclave relies on L1 data for every check — deposit existence, note commitment
inclusion, nullifier absence. If the node feeding this data is dishonest, the
entire system breaks.

### 7.1 Multi-node cross-referencing

The enclave queries N independent Ethereum nodes for every piece of L1 data it
needs. It requires a supermajority (at least M of N, where M ≥ ⅔N + 1) to agree on
each response. If the threshold is met, the enclave accepts the majority-agreed
data. If not, the enclave rejects the request and refuses to sign.

This applies to every L1 query: deposit event lookups, note commitment inclusion
checks, nullifier status, and checkpoint/block data.

### 7.2 Node selection

The N nodes should be operated by independent infrastructure providers to minimise
correlated failure or collusion — e.g., a mix of self-hosted nodes, Infura,
Alchemy, QuickNode, and others. The node endpoints and the threshold M are
configured in the enclave binary and included in the attested PCR0, so users can
verify exactly which providers and what threshold the enclave uses.

### 7.3 Trust assumption

The enclave trusts that at least M of N node operators are honest. An attacker
must compromise M independent providers simultaneously to feed the enclave false
data. A dishonest minority (up to N - M nodes) can be offline or return wrong data
without affecting safety — the supermajority still agrees on the correct response.
Liveness degrades only if more than N - M nodes fail simultaneously.

## 8. Enclave communication

### 8.1 Encryption to the enclave

The user must send their viewing key directly to the enclave without exposing it
to the operator. At boot, the enclave generates an x25519 encryption keypair in
memory — the private key never leaves the enclave. The public key is embedded in
the Nitro attestation document, bound to the PCR0 of the binary.

The per-request flow:

1. User fetches the enclave's attestation document.
2. User verifies the AWS certificate chain back to the Nitro Attestation PKI root.
3. User checks the PCR0 in the attestation matches the expected hash from the
   reproducible build.
4. User encrypts their request (viewing key, input assertions, transaction data)
   to the enclave's x25519 public key.
5. The encrypted blob is sent to the operator's proxy over HTTPS.
6. The proxy forwards it over vsock to the enclave. The proxy sees only ciphertext.
7. The enclave decrypts, processes, signs assertions, and returns them.

The operator is a dumb pipe. It never sees the viewing key, amounts, or assertion
detail — only opaque ciphertext in and signed assertions out.

### 8.2 Attestation verification by the user

The attestation document is a COSE-signed CBOR structure. The user verifies:

- **Certificate chain.** The document's signature chains to AWS's Nitro Attestation
  root CA. This proves it came from a genuine Nitro Enclave.
- **PCR0.** The enclave image hash matches the expected value from the open-source
  reproducible build. This proves the enclave is running the correct code.
- **User data.** The encryption public key and signing public key are in the
  attested user data field. This proves these keys were generated inside the
  correct code.

If any check fails, the user does not encrypt to that enclave. The attestation
verification happens client-side — the wallet can perform it automatically before
every request.

## 9. On-chain key registration

### 9.1 The problem

The sequencer committee verifies enclave signatures via ecrecover in public
execution. It checks the recovered key against a registry of valid enclave keys.
How does a key get into that registry? The registration must prove the key came
from a genuine enclave running the correct binary — on-chain.

### 9.2 Attestation verification on L1

The Nitro attestation document contains a certificate chain signed with ECDSA over
P-384 (secp384r1), rooted in AWS's Nitro Attestation PKI root CA. Verifying this
on L1 requires:

1. **Root CA public key.** AWS's Nitro Attestation root CA public key is hardcoded
   in the registry contract (updatable via governance if AWS rotates it).
2. **Certificate chain verification.** The contract verifies the ECDSA P-384
   signatures up the chain. If the L1/L2 has a P-384 precompile or the chain can
   be verified in a Noir circuit, this is straightforward. Otherwise, the P-384
   verification can be implemented in Solidity at higher gas cost.
3. **PCR0 check.** The contract extracts the PCR0 from the attestation document and
   checks it matches the blessed enclave image hash stored in the contract
   (updatable via governance for binary upgrades).
4. **Key extraction.** The contract extracts the signing public key from the
   attestation's user data field.
5. **Registration.** The key is added to the valid enclave key set.

### 9.3 Practical approaches

- **Noir proof of attestation.** Wrap the full attestation verification — CBOR
  parsing, certificate chain, PCR0 check — in a Noir circuit. The operator submits
  a single proof to the registry contract. The contract verifies one SNARK and
  registers the key. Most gas-efficient, requires a dedicated Noir circuit.
- **Direct on-chain verification.** Parse and verify the attestation document in
  Solidity. More gas-intensive but avoids the Noir circuit dependency. Feasible if
  P-384 verification is available as a precompile.
- **Optimistic registration with challenge.** The operator submits the attestation
  and key. A challenge window (e.g., 24 hours) allows anyone to submit a fraud
  proof showing the attestation is invalid. If unchallenged, the key is accepted.
  Cheapest on-chain cost but introduces a registration delay.

Registration is a one-time event per enclave boot. The gas cost is amortised over
the enclave's lifetime.

## 10. Withdrawal

No special handling. Every note has already been validated through its assertion
chain. At withdrawal time, the enclave signs the L2 → L1 withdrawal message
directly (user address, amount, destination). The full assertion detail — amounts,
blinding factors, parent chains — stays off-chain between the user and the
enclave.

The L1 bridge checks:

1. Aztec's validity proof passes.
2. The enclave's signature over the withdrawal message verifies via ecrecover
   against a registered enclave key.
3. The withdrawal parameters in the signed message match the transaction.

## 11. Privacy

- **Per request:** the user provides their master secret key. The enclave uses this
  to scan L1 for the user's complete note set — every note they have ever
  received, every nullifier they have spent, their full balance, and the timing of
  all their transactions. The enclave has full visibility into the requesting
  user's financial history for the duration of the request.
- **After the request:** the enclave wipes working memory. It does not persist the
  viewing key or any derived data. However, the viewing key was exposed to the
  enclave's execution environment for the duration of the request.
- **What the enclave does not see:** other users' transactions, notes, or viewing
  keys. Each request is isolated to a single user. The enclave cannot build a
  cross-user transaction graph. It sees one user's full history per request, not
  the system's full history.
- **Compromise impact:** if the enclave is compromised during a request, the
  attacker obtains the user's viewing key. This gives them permanent read access to
  that user's full transaction history — past and future — until the user rotates
  their key. This is a significant exposure. It does not give spending authority
  (the spending key is separate) and does not expose other users.
- **Public nullifier:** `hash(viewing_key, checkpoint)` is opaque. Observers see
  that someone transacted at a checkpoint, not who. However, if a user's viewing
  key is later compromised, past nullifiers can be linked to that user.

## 12. Threat model

- **Catches:** value inflation (conservation check fails), phantom notes (no
  assertion chain to a real deposit), double spends (nullifier uniqueness), chain
  forking (viewing key state check against L1).
- **Does not catch:** bugs in the enclave binary itself (mitigated by small
  auditable codebase + attested PCR0), AWS compromise (independent failure mode),
  sequencer committee collusion on nullifier checks (publicly observable).
- **Trust statement:** stealing funds requires a soundness bug in Aztec's circuits
  AND one of: AWS attestation compromise, enclave logic bug, or sequencer
  collusion on public checks. Independent failure modes across different systems.
  Privacy compromise of a single user requires only a TEE side-channel attack or
  AWS compromise during that user's request.

## 13. Removing the training wheels

1. Governance disables the assertion check on the L1 bridge.
2. The public function enforcing assertion nullifier checkpoints is disabled.
3. Users stop requesting assertions.

No migration. No state to unwind. One flag flip.

## 14. Open questions

- **Viewing key exposure.** The viewing key gives the enclave full read access to
  the user's history. This is the most significant privacy cost in the design.
  Whether a more limited key (e.g., a tagging key that identifies notes without
  revealing amounts) combined with selective note openings could achieve the same
  verification with less exposure is a critical open question.
- **Checkpoint cadence.** Determines max transaction rate per user. Must balance UX
  against nullifier set churn.
- **Fees.** Conservation becomes: inputs = outputs + fee.
- **Multi-asset.** Conservation must be per asset type.
- How is state migrated between rollups.
