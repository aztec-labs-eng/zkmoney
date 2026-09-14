---
title: Access Control
---

# Access control

## User

### L1 Deposit

Stealth k1 key:

- trust: Used to compute the shared secret to hide the L2 recipient and the recovery key
- verification: Stealth-address-like schema
- derivation: deterministically from the MSK

Recovery k1 key:

- trust: Used to recover the money in the SIPA if unswept. Unlinkable to the user.
- verification: signature
- derivation: stealth key plus shared secret

### Registration

Same as L1 deposit plus

Bootstrap k1 key:

- trust: approves metadata write and installs a passkey in the L1 Account contract
- verification: signature over metadata changes and userop
- derivation: deterministically from the MSK

Domain owner key:

- trust: approves taking a domain name, receiving FPC sponsorship and signing registration terms.
- verification: checked by the name registry, fpc and registration controller
- derivation: Operator owned EOA

### Token operations (L2)

Deposit claiming, transfer and withdraws.

Account spend keys:

- trust: owns the tokens
- verification: account contract webauthn
- derivation: Passkeys

NHK:

- trust: hides the nullifiers
- verification: Account contract commits to it, kernels and enclave check.
- derivation: deterministically from the MSK

### Account contract setup (L2)

TODO

### Swap on withdraw

TODO

### Frozen refunds (L1, during migration)

Master fallback key (fbsk_m):

- trust: replaces the account contract in frozen flows for authorization.
- verification: Committed in the account contract, signature validated in the circuit
- derivation: from the MSK

NHK: Same as L2 operations.

### Metadata updates (L1, during migration)

OxideAccount R1 keys

- trust: updates metadata in the AccountMetadataRegistry and full access to OxideAccount
- verification: OxideAccount webauthn verification
- derivation: Passkeys

### Paylinks (L2)

TODO

### Paylink refunds (L1, during migration)

TODO

## Operator

### NameRegistry updates

NameRegistry Owner:

- trust: defines what is the canonical logic for resolution, registrations and user metadata, and
  what is the domainOwner key that approves taking names.
- verification: onlyOwner
- derivation: EOA

### SIPA Resolutions

Resolver stealth k1 key:

- trust: user privacy for deposits
- verification: zk proof
- derivation: from randomness

Resolver operator EOA:

- trust: Can set the ResolverOperator entry, including the stealth k1 key
- verification: msg.sender
- derivation: from randomness

Resolver l2 broadcast account:

- trust: No trust, best effort attempt to broadcast resolutions
- verifications: no verification
- derivation: from randomness

### Portal setup

Portal owner:

- trust: configures the portal (PCR0, pool, l2 token...) and renounces
- verification: onlyOwner
- derivation: from randomness

### Pool setup

Pool owner:

- trust: configures the pool (portal, token...) and renounces
- verification: onlyOwner
- derivation: from randomness

### SubsidyManager management

Owner key:

- trust: sets subsidies for relayers and control funds of the subsidy maanager
- verification: onlyOwner
- derivation: from randomness

### OIDC key registry maintenance

// TODO

### SIPAFactory blessing

SIPAFActory owner:

- trust: bless SIPA implementations that get subsidized and that RegistrationController accepts,
  can't unbless
- verification: onlyOwner
- derivation: from randomness
