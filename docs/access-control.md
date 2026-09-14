---
title: Access Control
---

# Access control

## User

### L1 deposit

Stealth k1 key:

- trust: used to compute the shared secret to hide the L2 recipient and the recovery key
- verification: stealth-address-like scheme
- derivation: deterministically from the MSK

Recovery k1 key:

- trust: used to recover the money in the SIPA if unswept; unlinkable to the user
- verification: signature
- derivation: stealth key plus shared secret

### Registration

Same as L1 deposit, plus:

Bootstrap k1 key:

- trust: approves metadata writes and installs a passkey in the L1 account contract
- verification: signature over metadata changes and UserOp
- derivation: deterministically from the MSK

Domain owner key:

- trust: approves taking a domain name, receiving FPC sponsorship, and signing registration terms
- verification: checked by the name registry, FPC, and registration controller
- derivation: operator-owned EOA

### Token operations (L2)

Deposit claiming, transfers, and withdrawals.

Account spend keys:

- trust: owns the tokens
- verification: account contract WebAuthn
- derivation: passkeys

NHK:

- trust: hides the nullifiers
- verification: account contract commits to it; kernels and enclave check it
- derivation: deterministically from the MSK

### Account contract setup (L2)

The address commits to the MSK-derived public keys only; no passkey is part of it. The first
transaction initializes the account through `entrypoint_setup*`, which takes the passkey public key
as an argument, enables it, and verifies that transaction's WebAuthn signature against it. Sponsored
onboarding runs the same setup through the ClaimFPC with no calls attached.

Passkey R1 key:

- trust: authorizes every account transaction, including enabling further keys; keys are
  append-only, none can be disabled; nothing binds the key to the address or the MSK, so the setup
  transaction alone decides which key the account accepts
- verification: `enabled_keys` note in the account contract; setup enables the key from its own
  arguments, later transactions look the witness pubkey up in the map before the WebAuthn signature
  is verified
- derivation: passkey; the same key is installed on the L1 OxideAccount at registration

### Transaction cancel (L2)

Master keys ovsk_m and tsk_m:

- trust: burn the nonce of an in-flight cancellable transaction; cannot spend
- verification: the account recomputes its address from the presented secrets
- derivation: deterministically from the MSK

### Swap-on-withdraw

Recovery address of SwapEscrow:

- trust: allows getting the funds back while they aren't swapped
- verification: signature approving the recovery
- derivation: from a public withdrawal nonce and the MSK

### Frozen refunds (L1, during migration)

Master fallback key (fbsk_m):

- trust: replaces the account contract in frozen flows for authorization
- verification: committed in the account contract; signature validated in the circuit
- derivation: from the MSK

NHK: same as L2 operations.

### Metadata updates (L1, during migration)

OxideAccount R1 keys:

- trust: updates metadata in the AccountMetadataRegistry and full access to the OxideAccount
- verification: OxideAccount WebAuthn verification
- derivation: passkeys

### Paylinks (L2)

- secrets are derived deterministically from msk, (day, n)
- fallback keys also derived deterministically from msk (known only to creator), links contain the
  hash of the fallback key for address derivation.

### Paylink refunds (L1, during migration)

- same as above
- creators can only claim as they only have knowledge of the fallback secret key, so only they can
  migrate

## Operator

### NameRegistry updates

NameRegistry owner:

- trust: defines the canonical logic for resolution, registrations, and user metadata, and the
  domainOwner key that approves taking names
- verification: onlyOwner
- derivation: EOA

### SIPA resolutions

Resolver stealth k1 key:

- trust: user privacy for deposits
- verification: ZK proof
- derivation: from randomness

Resolver operator EOA:

- trust: can set the ResolverOperator entry, including the stealth k1 key
- verification: msg.sender
- derivation: from randomness

Resolver L2 broadcast account:

- trust: no trust; best-effort attempt to broadcast resolutions
- verification: no verification
- derivation: from randomness

### Portal setup

Portal owner:

- trust: configures the portal (PCR0, pool, L2 token, ...) and renounces
- verification: onlyOwner
- derivation: from randomness

### Pool setup

Pool owner:

- trust: configures the pool (portal, token, ...) and renounces
- verification: onlyOwner
- derivation: from randomness

### SubsidyManager management

Owner key:

- trust: sets subsidies for relayers and controls funds of the subsidy manager
- verification: onlyOwner
- derivation: from randomness

### OIDC key registry maintenance

Operator:

- trust: writes the issuer JWKS and the aud allowlist
- verification: msg.sender == operator
- derivation: from randomness

Guardian:

- trust: rotates the operator, invalidates an issuer's keys, and pauses claims;
- verification: msg.sender == guardian
- derivation: from randomness

### SIPAFactory blessing

SIPAFactory owner:

- trust: blesses SIPA implementations that get subsidized and that the RegistrationController
  accepts; can't unbless
- verification: onlyOwner
- derivation: from randomness
