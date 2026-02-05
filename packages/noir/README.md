## `packages/noir` (illustrative / reference only)

This folder shows an **L1 Ethereum** version of Obsidion’s “pay to email” idea where:

- The **L1 contract** escrows ERC20 tokens.
- The claimer presents a **Noir proof** that they control the email account tied to the escrow.
- The contract verifies the proof and releases funds to the claimer’s chosen recipient address.

This is intentionally **not wired into build tooling**. It’s meant as a reference for:

- what should be **public inputs** vs **private witness** in the circuit
- what checks must be done **in Solidity** around the generated verifier

### Files

- **Circuit**: `circuits/pay_to_email_claim.nr`
- **Solidity (escrow)**: `contracts/PayToEmailEscrowL1.sol`
- **Solidity (policy/allowlists)**: `contracts/EmailRegistryL1.sol`

### Intended L1 design

#### Deposit

The depositor escrows tokens against:

- **`escrowId`**: identifier for the escrow (could be a hash of metadata, or a nonce)
- **`emailHash`**: hash of the recipient’s email (note: for production, prefer a salted commitment)
- **claim window**: `fromClaimable` and `untilClaimable`

The contract stores the escrow and `transferFrom()`s the ERC20 into escrow.

#### Claim (with Noir proof)

The claimer submits:

- a Noir **`proof`**
- the circuit’s **public inputs** (`publicInputs`)
- the intended **`recipient`** address (checked against public inputs)

The circuit proves (privately) that:

- the JWT is valid (signature + payload checks)
- the JWT’s email matches the witness email bytes

And exposes (publicly) values that the contract enforces:

- the claim is for a particular **`escrowId`**
- the claim corresponds to the escrow’s **`emailHash`**
- the payout destination is a particular **`recipient`**
- issuer policy inputs (**`jwkId`**, **`audHash`**) are consistent with the verified JWT
- a **`nullifier`** is derived deterministically to prevent replay

#### Solidity checks

The contract performs:

- **escrow state checks**: exists, not claimed
- **timing checks**: `block.timestamp` in claim window
- **binding checks**: `publicInputs[0..2]` match `(escrowId, emailHash, recipient)`
- **issuer allowlist checks**: `EmailRegistryL1.isAudAndJwkIdAllowed(jwkId, audHash)`
- **replay protection**: `nullifier` unused
- **proof verification**: `verifier.verifyProof(proof, publicInputs)`
- **effects + transfer**: mark claimed + mark nullifier used + ERC20 transfer

### Public inputs layout (must match circuit + verifier)

`circuits/pay_to_email_claim.nr` uses this ordering:

0. `escrow_id`
1. `email_hash`
2. `recipient_addr` (uint160 packed into a Field / uint256)
3. `jwk_id`
4. `aud_hash`
5. `nullifier`

`contracts/PayToEmailEscrowL1.sol` assumes the same ordering in `claim()`.

