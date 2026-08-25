---
title: Registration by deposit
description: Name registration gated by a minimum deposit, fee sent to the FPC funding pool
status: Draft
---

# Registration by deposit

A name is registered by depositing to a SIPA whose address commits to the name, its owner, and the
owner's consent signature. The user obtains a domain-owner NameClaim at signup from a server that
rate limits and blocks reserved names. When the SIPA carries a registration, its sweep enforces the
minimum, sends the fee to the FPC pool, deploys the owner's 4337 account, consumes the claim, writes
the registry entry, and bridges the rest. The claim lands on-chain in the `NameClaimed` event, so
sponsored fee payment and witness recovery work as today. The X OAuth gate and Pimlico are removed.

## Motivation

1. X sign-in does not work on mobile web. Most users are signed into X in the app, not the mobile
   browser, so the flow is heavy friction: it needs a popup and a same-origin storage relay, a
   backgrounded tab starves the cancel beacon, and it cannot deep link into the X app because the
   callback must return to our origin, which X does not support. Blocking mobile would be a mistake.
2. X handles are `[A-Za-z0-9_]` and ENS labels reject the underscore, so some handles can never
   become names without a complicated mapping.
3. Three privacy-focused reviewers said they would not sign in with X. Point 1 compounds this: on
   mobile web they must enter a password and run a flow they never otherwise do. The gate turns away
   the users the wallet is built for.
4. It removes a server and the dependency on OAuth, its rate limits, and its outages.
5. Cloudflare's campaign and the old zk.money showed that picking a name is a reason to register:
   users join a waitlist for a good name and share more.
6. Payment is a valid Sybil gate, and routed to the FPC it can lower deposit and withdraw tips.
7. It improves the launch campaign. Users register for the waitlist and get a place in line,
   gamified: first 500 names free, or a free name for old zk.money users. They still share on X.
8. Users can claim a payment link or use a basic wallet without X. Registration comes later,
   reducing friction.

## Flow

1. The frontend derives the keys, owner account, and SIPA from the master secret and the chosen
   name.
2. It requests the NameClaim and shows the deposit address with the minimum and fee.
3. It broadcasts the SIPA to relayers via `broadcast_sipa`.
4. When funds land, a relayer verifies the deposit on-chain and sweeps in one multicall: account
   deploy, floor, fee to beneficiary, claim consumption, registry write, bridge.
5. The first L2 transfer claims the deposit and subscribes against the NameClaim, as today.

## Campaign

Users create accounts during the campaign, so the passkey ceremony moves into the funnel.

- **Reserve.** A user picks a name and the claim server records the reservation, refusing the name to
  anyone else. Because `register` consumes a claim, this is enforced on-chain: an unreserved party
  cannot register the name at any price. Each claim has a deadline, and a lapsed reservation frees
  the name.
- **Instant access.** A user holding a claim activates the moment they deposit above the minimum, so
  skipping the line is pure UI. The quoted minimum covers the fee, the pool's deposit fee, and enough
  to bridge, so a too-small deposit never half-registers. An abandoned deposit is recoverable via
  `recoverERC20`.
- **Free names.** The first Y names skip the fee via an operator-signed waiver issued beside the
  claim; the user still deposits their own minimum, so they land funded with no fee paid.

## Specification

The key words MUST, SHOULD, and MAY follow RFC 2119. The change surface is one SIPA implementation,
one registry, one permissionless router, a ClaimFPC config roll, and one claim
server. The pool, the portals, `SIPAFactory`, `OxideAccountFactory`, the EntryPoint, the enclave, and
the ClaimFPC circuit are untouched.

### SIPA

`SIPA.Args` gains one field:

```
bytes32 registration  // 0 for a plain deposit; else keccak256(registrationData)
```

`registrationData` is the **full** record the registry will write, plus the fee-beneficiary choice:
`abi.encode(nameHash, owner, publicKey, l2Address, resolver, rollupVersion, beneficiaryId)`. It carries
the routing keys (`publicKey`, `l2Address`, `resolver`) so the name resolves for inbound payments the
moment it is registered, with no follow-up L1 writes, and the `beneficiaryId` the client selected from
the allowlist. `consentSig` is an ECDSA signature by the owner's bootstrap key over
`keccak256(registrationData, chainId, registryAddress)` — it binds every routing field, the beneficiary
choice, the chain, and this registry, so it cannot be replayed across registries or chains and a
relayer can substitute neither the routing keys nor the beneficiary. Because the whole record is
committed in `registration`, any variant is a different SIPA address the payer never funded.

`sweep` keeps its three arguments and gains four more:

```
sweep(token, relayer, subsidyManager, registrationData, consentSig, domainAuth, feeWaiver)
```

The relayer passes the new values from the broadcast payload. `registrationData` must hash to the
SIPA's `registration` arg. `domainAuth` is the NameClaim and `feeWaiver` is the optional free-name
waiver (empty if none) — both kept out of that hash on purpose: they carry nonces/deadlines and may be
re-issued, and a re-issue must not change the deposit address.

Any SIPA whose `registration` is 0 behaves as today. On a nonzero `registration`, the three-argument
`sweep` MUST revert — the registration overload is the only way to sweep a registration SIPA, so a
front-runner cannot mark it `swept` with a plain sweep and permanently brick the name. That overload
MUST call `RegistrationTerms.register(token, balance, registrationData, proofs)` with
`proofs = (consentSig, domainAuth, feeWaiver)`, which enforces the fee token, floor, beneficiary, and waiver
and writes the name through the registry, then move the returned `REGISTRATION_FEE` to the beneficiary and
forward the remaining balance through the pool's `relayedDeposit`, the same call a plain sweep makes.

### Registry

New deployment. The registry is payment-agnostic: the payment terms (`FEE_TOKEN`, `REGISTRATION_MIN`,
`REGISTRATION_FEE`, the beneficiary allowlist, the floor, the fee transfer, and the fee waiver) live in a
dedicated `RegistrationTerms` contract the registry blesses. Splitting them out lets the fee schedule change
by deploying a new `RegistrationTerms` and calling `setRegistrationTerms` (domain-owner gated), with no
registry redeploy and no name re-pin. `FEE_TOKEN` MUST be the funder's input token, DAI on mainnet, since
`FPCFunderDAI` only ever consumes DAI; a fee in any other token would sit in the funder forever. So
registration deposits are DAI-only on mainnet (`RegistrationTerms` rejects any `token != FEE_TOKEN`, the
USDC/USDT the pool would otherwise swap for a plain deposit).

`RegistrationTerms.register(token, balance, registrationData, proofs)` MUST:

1. Authenticate the caller as a registry-deployed registration SIPA clone (re-derive its address against
   the registry's `registrationSIPAImplementation`) and verify `registrationData` hashes to its committed
   `intentHash`, so a name is never claimed without a real funded deposit.
2. Revert unless `token == FEE_TOKEN`, so a deposit in another portaled token cannot buy a registration.
3. Consume the fee waiver if present, computing the fee: zero when waived, else `REGISTRATION_FEE`.
4. Revert if `balance` is below `REGISTRATION_MIN + fee`, so the fee never consumes what `relayedDeposit`
   must bridge.
5. Revert unless `registrationData`'s `beneficiaryId` is allowlisted, then route `REGISTRATION_FEE` to that
   beneficiary through the returned `Routing`; the SIPA base performs the transfer.
6. Call the registry's `writeRegistration`, then return the `Routing` the base applies.

`writeRegistration(registrationData, consentSig, domainAuth)` MUST:

1. Revert unless `msg.sender == RegistrationTerms`, the blessed terms address; nothing else may write a
   registration.
2. Verify `consentSig` over `keccak256(registrationData, chainId, registryAddress)` recovers to a key whose
   `predictAccountAddress` equals `owner`.
3. Revert unless `domainAuth`'s `nameHash` equals `registrationData`'s, then consume `domainAuth` as
   `_consumeDomainAuth`: deadline, nonce burn, domain-owner signature, and the `NameClaimed` event carrying
   it, on-chain forever.
4. Revert if `nameHash` already exists here.
5. Write the full record (`nameHash → { owner, publicKey, l2Address, resolver, rollupVersion }`) from the
   signed `registrationData`, so the name resolves immediately.
6. Deploy the owner's 4337 account through the factory if it has no code yet, so it is live for its XMTP
   binding and later account ops.

The registry moves no fee and checks no floor or beneficiary; those are `RegistrationTerms`'s job.

A free registration carries an operator-signed fee waiver over `(nameHash, owner)`, a separate signature from
`domainAuth`, since a flag cannot ride the NameClaim (that struct is verified in ClaimFPC's circuit). The
waiver is verified by `RegistrationTerms` against its own EIP-712 domain; the NameClaim domain stays on the
registry. When the waiver is present and valid, `RegistrationTerms` neither requires nor routes the fee; the
floor and bridge still apply, so the user deposits their own minimum and lands funded, just fee-free. Waiver
issuance is server policy.

Renames use the same paid path.

### Router

A permissionless helper for self-custody deposits: it pulls the tokens, deploys the SIPA clone, and
sweeps in one transaction with the caller as relayer. It holds no authority; the registry re-verifies
everything. EIP-7702 batching can replace it.

### Claim server

One endpoint holding the domainOwner key and the issued-claims ledger. It issues a NameClaim at
signup when the request is authenticated by the owner's bootstrap key and the name is unclaimed in
both registries and not blocked, under rate limiting. The claim is required to register and enables
sponsored fee payment; issuing it at signup means nothing waits on the server once the deposit address
is shown. Expired claims re-issue with a fresh nonce without moving anything.

### Claim validity and spam

The claim deadline is enforced by the registry at sweep. ClaimFPC ignores deadlines by design, so
witnesses survive migrations; deadline expiry only prevents registration, not subscription.

The server must implement bot protection: a captcha for drive-by bots, per-IP and per-requester rate
limits on the counter store account-service already runs, the per-device-and-name attempts budget in
the claims ledger, and short deadlines so free reservations churn instead of accumulating.

If farming starts, the name claim server can add deposit-gated issuance: the server issues the claim
only once the deposit is visible on-chain, the same read the relayer does, closing the leak with
payment.

### Relayers

The existing relayers do this. A registration SIPA is published through `broadcast_sipa` like any
self-broadcast SIPA, and the relayers watching published SIPAs sweep it, passing `registrationData`
and `domainAuth` from the payload. A relayer MUST verify the deposit on-chain before submitting, so a
junk broadcast costs one RPC read, and SHOULD simulate the sweep. Every invalid-claim variant reverts
in `register`: a forged or expired claim, a mismatched name, a burned nonce, a wrong fee token. The
broadcast is discovery only and the registry is the sole authority, so a bad broadcast can never
register anything, only waste a relayer's RPC. The relayer SHOULD submit through private order flow.
`sweep` stays permissionless, so anyone can serve it.

### Fee beneficiary

`RegistrationTerms` holds an operator-curated allowlist of beneficiaries, the FPC funders that swap to Fee
Juice and bridge to L2. Each registration selects one by `beneficiaryId`, which is part of
`registrationData`, so it is committed to the SIPA address and bound by `consentSig`: the client picks the
beneficiary and a relayer cannot swap it. `RegistrationTerms` reverts on an id that is not allowlisted, then
routes the fee to the selected funder (fee to funder to L2).

There is no per-day rate. It was the one redundant part: the funder already meters its own conversion to Fee
Juice (`MIN_FUNDABLE_BALANCE` plus a permissionless bounty), so throttling the token transfer in front of it
bought nothing. The allowlist and the per-registration selection stay: the operator adds a beneficiary with
`RegistrationTerms.addBeneficiary(funder)`, gated by the registry's domain owner (one operator across both
contracts) and add-only so a committed id is never bricked. On an FPC roll the operator adds the new funder
and new registrations select it, with no registry redeploy; on a fee-schedule change the operator can
instead deploy a fresh `RegistrationTerms` and re-point the registry. Every listed beneficiary is a real
funder, so a mis-selection funds the wrong FPC at worst, never an arbitrary address.

### ClaimFPC

The circuit is unchanged: it verifies the NameClaim once, nullified per account. The new registry
changes the claim's EIP-712 verifying contract, which is part of the FPC config. Config is set once
and immutable on a deployed instance, so re-pinning means bumping the salt to a fresh instance at a new
address, re-subscribed as on any FPC roll. That new address moves the funding beneficiary, so the roll
is coordinated with a new funder and portal. The witness reconstructs from the `NameClaimed` log plus
the master secret, so it survives rollup migrations.

### Removed

The X machinery (endpoints, sessions, App Attest gate) and Pimlico; account-service shrinks to the
claim server. The 4337 account, the EntryPoint, and a minimal operator relay remain for rare ops like
`updateUserL2Address` at a migration: bootstrap-signed, submitted and paid by the relay.

## Backwards Compatibility

- Plain deposits are unchanged; relayers gain the six-argument sweep and the three-argument path is
  untouched except that it reverts on a registration SIPA.
- The `NameClaimed` event keeps its format, so witness recovery is untouched.
- The release deploys a new registry, which starts empty. Everyone registers on it through the deposit
  flow; existing zk.money users get their names free through the campaign waiver, and their names are
  held for them by the claim server's reservation during the cutover rather than an on-chain check.
