---
title: Registration by deposit
description: Name registration gated by a minimum deposit, fee sent to the FPC funding pool
status: Draft
---

# Registration by deposit

Name registration is the first SIPA intent; the generic primitive it rides on is specified in
[sipa-intents.md](./sipa-intents.md). The SIPA's `intentHash` commits to the registration record and
the owner's consent, its executor is `RegistrationSIPA`, its intent data is `registrationData`, and
its fee is the Routing fee. The user obtains a domain-owner NameClaim at signup from a server that
rate limits and blocks reserved names. When the SIPA is swept, `RegistrationSIPA` enforces the
minimum, deploys the owner's 4337 account, consumes the claim, and writes the registry entry; the
base then routes the fee to the FPC pool and bridges the rest. The claim lands on-chain in the
`NameClaimed` event, so sponsored fee payment and witness recovery work as today. The X OAuth gate
and Pimlico are removed.

## Registration price

**Decision, signed off by Joe Andrews on 2026-10-08:** a custom tag costs 5.00 DAI more than an earned (free) tag, and every tag pays the same 0.50 DAI network fee. The standard signed fee becomes 5.50 DAI, the standard minimum 3.90 DAI, and the ask (the deposit that the wallet asks for) 10 DAI. Every registration then leaves the same 4.40 DAI opening balance, and the deposit screen shows "Tag price 5.00" as mockup frame 8 does. Tags already priced at 4.90 keep their fee and their deposit address, and their minimum falls so that 10 DAI registers them. [ULT-1397](https://linear.app/aztec-labs/issue/ULT-1397) implements this section.

No contract changes. `RegistrationController._checkPayment` accepts any signed fee at or above the sweep fee and any signed minimum (oxide pin `37b9dac`: `RegistrationController.sol:236-253`). The new schedule is account-service configuration, the wallet's ask constant, and one rule in the terms store. The deployed staging controller stays. The only oxide edit is one deploy input for the prod controller, which has not been deployed yet (see the fallback section below).

### Schedule

Amounts are DAI. The chain accepts a deposit of at least `fee + max(min, cut + 1 wei)` (`packages/core/src/constants/registration.ts:41-44`). The portal cut is 0.10 on dev, staging and prod, and a USDC or USDT deposit can lose up to 1% when it is swapped to DAI (oxide pin `37b9dac`: `deployments/*.json`, `ThreePoolLib.sol:26`).

| Registration | Signed fee | Signed min | Ask | Floor | Ask after a 1% swap loss | Opening balance at the ask |
| --- | --- | --- | --- | --- | --- | --- |
| Standard (custom tag) | 5.50, was 4.90 | 3.90, was 9.50 | 10, was 15 | 9.40 | 9.90 | 4.40 |
| Earned tag (unchanged) | 0.50 | 4.40 | 5 | 4.90 | 4.95 | 4.40 |
| Golden ticket (unchanged) | 0.50 | 0 | none; the link pays the burn ([golden-ticket.md §3](../paylink/golden-ticket.md)) | — | — | — |
| Standard grant signed before the change | 4.90 | 3.90, was 9.50 | 10 | 8.80 | 9.90 | 5.00 |
| No signed terms (on-chain fallback) | 5.00 staging, 5.50 prod | 9.50 | the floor | 14.50 staging, 15.00 prod | — | — |

The wallet shows the fee less the 0.50 sweep fee as "Tag price", and the sweep fee plus the portal cut as "Network funding" (`packages/web-wallet/src/features/onboarding/steps/DepositTermsRows.tsx:88-106`). A new standard registration shows 5.00 and 0.60. Mockup frame 8 shows a 0.50 network fee because it leaves out the 0.10 portal cut; ULT-1415 owns that copy.

The standard minimum is 3.90 so that the floor sits 0.60 below the ask, the same raw margin that the 15 DAI ask had over its 14.40 floor. The earned tag keeps its 0.10 margin. The minimum only decides which deposits the chain accepts; a deposit of the ask still leaves 4.40. `registrationAskDrift.test.ts` fails if oxide raises the cut or the slippage bound past the margin.

### Why the fee is 5.50 and not 4.90

At fee 5.50, the 5.00 that a custom tag costs is exactly the difference between the paid ask and the earned ask. Both paths leave 4.40, and the wallet's existing split shows the mockup's tag price. At fee 4.90, the wallet shows "Tag price 4.40", and the other 0.60 of the 5.00 difference goes to the user's opening balance (5.00 paid, 4.40 earned). The wallet can show 5.00 at fee 4.90 only by reporting a split that the chain does not make. "Every tag pays 0.5 DAI" is true at either fee.

The issue expected 5.50 to move every registration deposit address. It does not. The address commits to the fee in the name's signed terms (`packages/front-core/src/oxide/oxideRegistration.ts:603`), and the server keeps a grant's amounts from its first issuance (`packages/backend/account-service/src/stores/PgNamePolicyStore.ts:306-311`). Only names priced after the change get 5.50, and no user has seen an address for those names yet. The real cost is one oxide deploy input (see the fallback section below).

### Grants already signed at 9.50 / 4.90: lower the minimum, keep the fee

When the server signs a live standard grant again, it lowers the minimum to the current standard minimum of 3.90. A 4.90 grant then has a floor of 8.80, below a 10 DAI deposit by more than the 0.60 swap margin. The fee and the nonce do not change. The store already lowers the minimum of earned grants (`PgNamePolicyStore.ts:134-139,436`), and ULT-1397 adds the same step for standard grants. The minimum travels in the proofs, outside the address commitment, so the address does not move. The rule only lowers the minimum, so every deposit that cleared 14.40 still clears. A stuck deposit between 8.80 and 14.40 can register after the next signature.

- Rejected: change the fee to 5.50 on old grants. The address moves, and a wallet that resumes the old address waits indefinitely on "The quote no longer matches the address" (`oxideRegistration.ts:1009-1015`). A deposit already at that address stays there until its owner recovers it.
- Rejected: keep old grants as they are. The wallet asks those users for 14.40 instead of 10 and logs a configuration error (`packages/web-wallet/src/features/onboarding/registrationAsk.ts:194-200`).

A resumed registration asks the server to sign again (`oxideRegistration.ts:1007-1009`), so a grant reaches the new minimum when its holder next opens the wallet. A grant that the server never signs again keeps 9.50 and asks for 14.40. A deposit of that amount still registers.

### The on-chain fallback minimum may stay above the ask

A client can leave the signed terms out of a registration and pay the controller's immutable schedule (`registration-terms-and-admission.md` §1). The fallback is therefore the price of skipping the server's terms. Its floor can stay above the 10 DAI ask, because a higher floor only makes the skip worse for the user. The 9.50 minimum stays. Its fee must be at least the standard signed fee. Otherwise a client that omits the terms pays a smaller fee.

| Tier | Fallback today | Action |
| --- | --- | --- |
| Staging | 9.50 min, 5.00 fee, deployed (Sepolia `0xa9c54903709f32f10c1c869b0562171e04348a43`, read 2026-10-08) | Accept. A custom client saves 0.50 of test funds by omitting the terms, and must deposit 14.50 to do it. |
| Prod | No controller is deployed on the vendor pin or on oxide `main`. The deploy inputs are 9.50 min and 5.00 fee (`deployments/prod.json:52-53`). | Change `registrationFee` to 5.50 in oxide before the prod controller deploys. ULT-1397 opens the oxide PR. |

For a claim without terms, the wallet quotes the fallback floor, which is correct. It also logs a configuration error that names the wrong fix (`registrationAsk.ts:194-200`).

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
4. When funds land, a relayer verifies the deposit on-chain and calls the generic `sweep`:
   `RegistrationSIPA` deploys the account, enforces the floor, consumes the claim, and writes the
   registry entry, and the base routes the fee to the beneficiary and bridges the rest.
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
- **Drawn names.** A wallet with no passkey yet asks the claim server for a random name. The server
  mints a grant for it, and the sign that follows is priced free of the tag fee outside the cap on
  earned names; only a grant the server drew creates that price. An unspent draw expires and frees.

## Specification

The key words MUST, SHOULD, and MAY follow RFC 2119. The SIPA primitive, its `sweep`, the single
broadcast, and the intent-agnostic relayer are the generic intent machinery of
[sipa-intents.md](./sipa-intents.md); this spec covers only the registration intent that rides on it.
The registration-specific change surface is the `RegistrationSIPA` executor, the registry's
`register`, one permissionless router, a ClaimFPC config roll, and one claim server.
`OxideAccountFactory`, the EntryPoint, the enclave, and the ClaimFPC circuit are untouched; what the
new intent implementations mean for the pool, the portals, and the broadcaster class id is covered in
sipa-intents.md.

### RegistrationSIPA, the intent

Registration is the first intent on the generic SIPA of [sipa-intents.md](./sipa-intents.md). The
SIPA commits to a single `intentHash`, and the implementation address is the intent type, here
`RegistrationSIPA`. The `intentHash` commitment, the `sweep(token, relayer, subsidyManager, intentData,
proofs)` ABI, the commit-reveal, and the implementation allowlist all live in that spec and are not
restated here. Registration supplies two things to that machinery: its `intentData` and its `proofs`.

`registrationData` is the `intentData`: the **full** record the registry will write, plus the
fee-beneficiary choice and the deposit's L2 recipient. Its exact encoding (the `RegistrationRecord`,
which also carries `recipientCommitment`) is defined in sipa-intents.md. It carries the routing keys
(the account public key, `l2Address`, `resolver`) so the name resolves for inbound payments the moment
it is registered, with no follow-up L1 writes, and the exact `fee` and the allowlisted `beneficiary`
the client was quoted. Because the whole record is committed in the `intentHash`, any variant is a different SIPA
address the payer never funded.

The `proofs` are `(consentSig, domainAuth, feeWaiver)`. `consentSig` is an ECDSA signature by the
owner's bootstrap key over `keccak256(registrationData, chainId, registryAddress)`: it binds every
routing field, the beneficiary choice, the chain, and this registry, so it cannot be replayed across
registries or chains and a relayer can substitute neither the routing keys nor the beneficiary.
`domainAuth` is the NameClaim and `feeWaiver` is the optional free-name waiver (empty if none). Both
stay out of the `intentHash` on purpose: they carry nonces and deadlines and may be re-issued, and a
re-issue must not change the deposit address.

`RegistrationSIPA._execute` verifies these proofs, the fee token, and the floor, writes the registry
record, deploys the 4337 account, and returns the `Routing` the base settles: `REGISTRATION_FEE` to
the beneficiary, the remainder to the owner. It moves no tokens itself; the fee transfer and the
bridge are the base's, per sipa-intents.md. There is no plain-versus-registration overload and no
three-argument sweep to guard: every SIPA sweeps through the one `sweep`, and a deposit that carries
no registration is simply a different intent (`DepositSIPA`).

### Registry

New deployment. `FEE_TOKEN`, `REGISTRATION_MIN`, and `REGISTRATION_FEE` are constants; the beneficiary
allowlist is operator-curated (see Fee beneficiary). `FEE_TOKEN` MUST be the funder's input token, DAI
on mainnet, since `FPCFunderDAI` only ever consumes DAI; a fee in any other token would sit in the
funder forever. So registration deposits are DAI-only on mainnet (the `token == FEE_TOKEN` check
rejects the USDC/USDT the pool would otherwise swap for a plain deposit). `register` runs inside
`RegistrationSIPA._execute`, moves no tokens, and returns the `Routing` the base settles. It MUST:

1. Authenticate the caller as the blessed `RegistrationSIPA` implementation (sipa-intents.md's
   allowlist gates this; the base has already checked `registrationData` against the `intentHash`).
2. Revert unless `token == FEE_TOKEN`, so a deposit in another portaled token cannot buy a
   registration.
3. Verify `consentSig` over `keccak256(registrationData, chainId, registryAddress)` recovers to a key
   whose `predictAccountAddress` equals `owner`.
4. Revert unless `domainAuth`'s `nameHash` equals `registrationData`'s, so a claim for one name
   cannot register another.
5. Revert if the balance is below `REGISTRATION_MIN + REGISTRATION_FEE + minBridge`, so the fee never
   consumes what the base must bridge.
6. Revert unless `registrationData`'s `fee` equals the schedule's (or the signed terms') fee and its
   `beneficiary` is allowlisted. The SIPA pays exactly the committed `fee` to the committed
   `beneficiary` (the base moves it; `register` only checks, so a swapped controller cannot re-price).
7. Revert if `nameHash` already exists here.
8. Consume `domainAuth` as today's `_consumeDomainAuth`: deadline, nonce burn, domain-owner
   signature, and the `NameClaimed` event carrying it, on-chain forever.
9. Write the full record (owner, the account public key, `l2Address`, `resolver`, `rollupVersion`)
   keyed by `nameHash` from the signed `registrationData`, so the name resolves immediately.
10. Deploy the owner's 4337 account through the factory if it has no code yet, so it is live for its
    XMTP binding and later account ops, and return the `Routing` (fee to the beneficiary, remainder to
    the owner) for the base to move.

A free registration carries an operator-signed fee waiver over `(nameHash, owner)`, a separate
signature from `domainAuth`, since a flag cannot ride the NameClaim (that struct is verified in
ClaimFPC's circuit). When the waiver is present and valid, `register` drops `REGISTRATION_FEE` from
the floor and returns a `Routing` with no fee; the floor and bridge still apply, so the user deposits
their own minimum and lands funded, just fee-free. Waiver issuance is server policy.

Renames use the same paid path.

### Router

A permissionless helper for self-custody deposits: it pulls the tokens, deploys the `RegistrationSIPA`
clone through the registry, and sweeps in one transaction with the caller as relayer. It holds no
authority; the registry re-verifies everything. EIP-7702 batching can replace it.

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

Nothing about the relayer is registration-specific: registration rides the single broadcast and the
intent-agnostic relayer of [sipa-intents.md](./sipa-intents.md). The relayer sweeps a published SIPA
by passing the opaque intent payload (here `registrationData` plus the `(consentSig, domainAuth,
feeWaiver)` proofs) to the generic `sweep`; it never decodes the intent. A relayer MUST verify the
deposit on-chain before submitting, so a junk broadcast costs one RPC read, and SHOULD simulate the
sweep. Every invalid-claim variant reverts in `register`: a forged or expired claim, a mismatched
name, a burned nonce, a wrong fee token. The broadcast is discovery only and the registry is the sole
authority, so a bad broadcast can never register anything, only waste a relayer's RPC. The relayer
SHOULD submit through private order flow. `sweep` stays permissionless, so anyone can serve it.

### Fee beneficiary

The registry holds an operator-curated allowlist of beneficiaries, the FPC funders that swap to Fee
Juice and bridge to L2. Each registration commits one by address, which is part of
`registrationData`, so it is committed via the `intentHash`: the client
picks the beneficiary and a relayer cannot swap it. `register` reverts on an address that is not
allowlisted and names it as the `Routing` fee recipient; the base moves the fee straight to the
selected funder, fee to funder to L2.

There is no per-day rate. It was the one redundant part: the funder already meters
its own conversion to Fee Juice (`MIN_FUNDABLE_BALANCE` plus a permissionless bounty), so throttling
the token transfer in front of it bought nothing. The allowlist and the per-registration selection
stay: the operator adds a beneficiary with `addBeneficiary(funder)` (`onlyDomainOwner`, add-only so a
committed id is never bricked), and on an FPC roll the new funder is added and new registrations select
it, no registry redeploy. Every listed beneficiary is a real funder, so a mis-selection funds the
wrong FPC at worst, never an arbitrary address.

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

- Plain deposits become the deposit intent (`DepositSIPA`), behavior-identical to today's plain
  forward and proven so by the equivalence gate in [sipa-intents.md](./sipa-intents.md). There is no
  plain-versus-registration overload: every SIPA sweeps through the one `sweep` and the intent type is
  the implementation.
- The `NameClaimed` event keeps its format, so witness recovery is untouched.
- The release deploys a new registry, which starts empty. Everyone registers on it through the deposit
  flow; existing zk.money users get their names free through the campaign waiver, and their names are
  held for them by the claim server's reservation during the cutover rather than an on-chain check.
