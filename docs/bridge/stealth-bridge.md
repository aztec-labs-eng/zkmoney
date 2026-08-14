---
title: Stealth Bridge Spec
---
# Stealth Bridge Spec

> **RETIRED (2026-07-03).** This document describes the decommissioned
> CREATE2 stealth / ens-gateway architecture. The packages it covers are
> deleted from this branch. The pre-deletion record and commits containing the
> removed code are listed in Sources. The deployed legacy
> instances keep serving legacy-branch builds (owner scope). Kept for
> historical reference only.

Target spec for the L1↔L2 stealth deposit / withdrawal stack: the L1 stealth
contract trio (`ObsidionStealthResolver`, `StealthDepositFactory`,
`StealthDeposit`), the ENS-resolution path inside `ens-gateway`, and the
deposit + withdrawal flows inside `bridge-relayer`.

This document is a maintenance reference. It describes the implementation,
identifies differences from the target design, and lists the invariants that
maintenance changes must preserve.

Out of scope: L2↔L2 transfer flows, the L2-only gateway endpoints
(`resolveL2`, `lookupTag`, `resolveOwner`, `depositAddress`,
`depositStatus`, `attestKey`), and the removed `EnrollmentPortal` contract.

The gateway's tag system is **partially** in scope: the
`(taggingPublicKey, l2Address, rollupId)` triple is the record that
every CCIP-Read resolution reads from, and the `l2Address` it returns
is hashed into the on-chain `stealthTag` — so the binding itself, and
the mutations that can change which `l2Address` a future resolution
returns (`registerTag`, `updateTag`, `registerL2Address`), are in
scope. UI-facing tag features that don't affect what the resolver
returns are out of scope.

`ObsidionTokenPortal`'s stealth-relevant interface is covered in §2.4;
its registry-mismatch auto-pause and `adminOverride` governance logic
is summarised at the level needed for operators here and specified in
full by a separate L1 portal spec. The L2 `ObsidionTokenBridge` Noir
contract is covered in §2.5 for the L1↔L2
boundary (`claim_private`, `exit_to_l1_private`, and the matching
content/recipient/tag hashes); admin and view paths are in-scope only
insofar as they affect those flows.

---

## 1. System Overview

The system gives an Aztec user a static ENS name (e.g. `alice.zk.obsidion.eth`)
that resolves to a **fresh, unlinkable L1 address every query**. ERC20 sent
to that address becomes private balance on Aztec L2.

Components:

```
        ┌──────────────────────┐         ┌─────────────────────────┐
        │  L1 Stealth Contracts │  L1↔L2 │  L2 ObsidionTokenBridge │
        │  ─ Resolver           │ <────▶ │  (Noir)                 │
        │  ─ DepositFactory     │ inbox/ │  ─ claim_private        │
        │  ─ StealthDeposit     │ outbox │  ─ exit_to_l1_private   │
        │  (+ TokenPortal)      │         │  + ObsidionToken        │
        └──────────┬────────────┘         └─────────────────────────┘
                   │ on-chain
   CCIP-Read       │             sweep + claim / withdraw
┌──────────────────┴──┐         ┌────────────────┐
│   ENS Gateway        │───────▶│ Bridge Relayer │
│  (Express + Postgres)│  HTTP  │ (Express + PG) │
└──────────────────────┘        └────────────────┘
   trust: liveness + privacy        trust: liveness only
```

| Component | Trusted for | Not trusted for |
| --- | --- | --- |
| L1 contracts | Custody, math correctness | n/a |
| L2 bridge | Math correctness (stealth-tag verification, message consumption / emission), one-time `set_token` config | n/a — no funds reside on the bridge itself |
| ENS gateway | Liveness (responses), nonce uniqueness, privacy of recipient L2 address | Custody — cannot steal funds |
| Bridge relayer | Liveness (executes sweeps/claims/withdrawals), L1 fee payment | Custody — anyone with the params can complete the flow |

The deposit flow has three on-chain hashes that **must agree byte-for-byte**
across L1, gateway and L2:

- `recipientHash` (or `stealthRecipientHash`) — identifies the recipient
  inside the L1→L2 message, computed identically on L1 portal, gateway, and
  L2 Noir.
- `stealthTag` — replaces the raw L2 address inside `recipientHash`,
  computed identically on gateway and L2 Noir.
- `contentHash` — the L1→L2 message body, computed identically on L1 portal
  and L2 Noir.

If any one diverges, the L2 claim silently fails to verify. See §6.

---

## 2. L1 Contracts

### 2.1 ObsidionStealthResolver

ENSIP-10 wildcard resolver with EIP-3668 CCIP-Read. Holds no funds. Per
deployment it is bound to a single off-chain gateway and a single signer.

#### State

```
address admin              // owner of the contract
address signer             // ECDSA address whose key signs gateway responses
string[] gatewayURLs       // CCIP-Read URL templates with {sender}/{data}
uint256 maxResponseAge     // declared in storage; not currently enforced (see §9)
```

#### Behaviour

`resolve(bytes name, bytes data)` always reverts with EIP-3668
`OffchainLookup`:

```
revert OffchainLookup(
    address(this),       // sender
    gatewayURLs,         // urls
    abi.encode(name,data),// callData
    this.resolveWithProof.selector,
    abi.encode(name,data) // extraData (= callData)
);
```

Any ENS-aware client (viem, ethers, MetaMask) catches the revert, queries
the gateway, and calls `resolveWithProof(response, extraData)`.

`resolveWithProof(bytes response, bytes extraData)`:

1. Decode `response` as `(address depositAddress, uint64 expires, bytes sig)`.
2. Reject if `block.timestamp > expires`.
3. Recompute the message digest:
   ```
   messageHash = keccak256(abi.encodePacked(
       address(this), extraData, depositAddress, expires
   ))
   ```
4. Apply EIP-191 personal-sign prefix (`"\x19Ethereum Signed Message:\n32"`)
   and `ECDSA.recover` against `sig`. Reject if recovered != `signer`.
5. Return `abi.encode(depositAddress)` to the ENS client via
   the `addr(bytes32)` resolution path.

#### Admin functions

| Function | Effect |
| --- | --- |
| `setSigner(address)` | Rotate the gateway-signer key. Old responses signed by the previous key become invalid when this transaction is included. |
| `setGatewayURLs(string[])` | Move clients to a new gateway. Must contain at least one URL. |
| `setMaxResponseAge(uint256)` | Stored but **not consulted** by `resolveWithProof`; expiry is enforced via the per-response `expires` timestamp written by the gateway, not via `maxResponseAge`. See §9. |
| `transferAdmin(address)` | Change the admin address. |

#### Key invariants

- `signer != address(0)` and `gatewayURLs.length > 0` enforced in constructor
  and in setters.
- Admin can rotate the signer at any time. There is no timelock; treat the
  admin key as production-critical.

### 2.2 StealthDepositFactory

Permissionless CREATE2 factory. Holds no state and no funds.

#### Address derivation

```
salt          = keccak256(abi.encodePacked(recipientHash, refundAddress, token))
initCode      = StealthDeposit.creationCode
                ++ abi.encode(recipientHash, refundAddress, token, portal)
initCodeHash  = keccak256(initCode)
depositAddr   = address(uint160(uint256(keccak256(
                  abi.encodePacked(0xff, factory, salt, initCodeHash)
                ))))
```

The same derivation is implemented:

- On-chain in `computeAddress(...)` and `computeSalt(...)`.
- Off-chain in `computeSalt` and `computeDepositAddress`, used by both the gateway and relayer.
- The on-chain bytecode is loaded by the gateway at startup via
  `loadStealthDepositBytecode()` from the Forge artifact. **If the
  Solidity source changes, the bytecode hash changes, every previously
  computed deposit address becomes stale, and any in-flight pending records
  point at addresses that can never be deployed.**

#### `deploy(...)` semantics

```solidity
addr = address(new StealthDeposit{salt: salt}(
    recipientHash, refundAddress, token, portal
));
emit StealthDepositDeployed(addr, recipientHash, refundAddress, token, portal);
```

Side-effects happen entirely in the `StealthDeposit` constructor (see §2.3).
`deploy()` reverts if the contract is already deployed at `addr` — that
revert is the trigger for the relayer's "already deployed" recovery path
(§5.1.2).

### 2.3 StealthDeposit

The constructor performs the contract's one successful operation.

```solidity
constructor(bytes32 _recipientHash, address _refundAddress, address _token, address _portal) {
    refundAddress = _refundAddress;
    IERC20 token = IERC20(_token);
    uint256 balance = token.balanceOf(address(this));
    if (balance > 0) {
        token.forceApprove(_portal, balance);
        IObsidionTokenPortal(_portal).depositToAztec(_recipientHash, balance);
    }
}
```

In a single transaction:

1. The contract is deployed via CREATE2 at the address computed in §2.2.
2. The constructor reads its own ERC20 balance — these are tokens the user
   transferred to the (then bytecode-less) address before deployment.
3. It approves the portal for that exact balance.
4. It calls `portal.depositToAztec(recipientHash, balance)`. The portal
   pulls the tokens, computes `contentHash` (§6) and emits an L1→L2
   message via the inbox.

After the constructor, the contract has zero ERC20 balance and the only
state retained is `refundAddress`.

#### Recovery

Two functions, both gated on `msg.sender == refundAddress`:

| Function | Purpose |
| --- | --- |
| `recover(address token, uint256 amount)` | Pull arbitrary ERC20 (e.g. wrong token sent to the address) to `refundAddress`. |
| `recoverETH()` | Pull any ETH that ended up at the contract (e.g. via `selfdestruct` or coinbase forcing). |

There is no recovery for the **intended** token after the constructor
ran — by then it is already in the portal and en route to L2. If the
matching L2 claim is never included, recovery is at the portal/L2 layer, not
here.

#### refundAddress invariant

`refundAddress` is **not** a contract-owned recovery wallet. It is a
deterministic per-deposit address derived from the user's
`refundBasePrivateKey` (see §3.3). Only the user can sign for it. This
keeps the protocol non-custodial: the relayer or operator cannot take funds
from a deposit that cannot complete.

### 2.4 ObsidionTokenPortal (stealth-relevant interface)

The portal is the L1 endpoint for both bridge directions. The stealth
deposit flow specifically depends on three properties of this portal that
a standard Aztec `TokenPortal` does not provide:

1. `depositToAztec` accepts a `bytes32 recipientHash` (a hash) instead of
   an `AztecAddress` (a recipient). This allows the implementation to include the stealth
   tag into the L1→L2 message.
2. `CONSTANT_SECRET_HASH` is hard-coded — the secret part of Aztec's
   L1→L2 message scheme is unused. Security comes from `contentHash` +
   L2-bridge-as-sole-consumer, not from secrecy. This is required because
   the stealth flow has no party able to learn a per-deposit secret
   between sender and recipient.
3. The portal is registry-aware — it auto-pauses if the registry's
   canonical rollup ever diverges from the cached one. Both
   `depositToAztec` and `withdraw` short-circuit when paused. Operators
   need to know this can block the stealth flow even when nothing else
   has changed. Full pause/governance semantics are in the separate L1
   portal spec.

#### `depositToAztec(bytes32 recipientHash, uint256 amount)`

Called by the `StealthDeposit` constructor (§2.3). Steps:

1. Revert if `!initialized`.
2. `_autoPauseIfRegistryMismatch()` — if the registry's canonical rollup
   no longer matches the cached one and `adminOverride == false`, set
   `paused = true`, emit `Paused`, and **return early with `(0, 0)`**
   (does *not* revert — the pause state write must persist).
   - For the stealth flow this means a `StealthDeposit` whose constructor encounters a pause during
     deployment. The deployment succeeds, the
     constructor's `forceApprove` succeeds, the `depositToAztec` call
     returns `(0,0)` instead of bridging, and the user's tokens stay
     pulled into the portal-allowance state but **never reach the inbox**.
     The deposit cannot complete automatically. Recovery requires the refund-address path
     (§2.3) and direct portal interaction by an operator.
3. Compute `contentHash = sha256ToField(selector("claim(bytes32,uint256)")
   || recipientHash || amount)` — 68-byte preimage.
4. `underlying.safeTransferFrom(msg.sender, address(this), amount)` —
   pull tokens from the deploying `StealthDeposit`.
5. `inbox.sendL2Message(L2Actor(l2Bridge, rollupVersion), contentHash,
   CONSTANT_SECRET_HASH)`.
6. Emit `DepositToAztec(recipientHash, amount, key, index)`.

The relayer (`SweepManager.submitSweep`) parses the `DepositToAztec`
event from the deploy receipt to extract `(amount, messageLeafIndex,
messageKey)` — these are the inputs the L2 claim needs (§4.3.3).

#### `withdraw(address recipient, uint256 amount, bool withCaller, uint256 checkpointNumber, uint256 leafIndex, bytes32[] path)`

Called by `L1Withdrawer.withdrawFunds` (§5.2). Steps:

1. Revert if `!initialized`.
2. `_autoPauseIfRegistryMismatch()` — same early-return behaviour as
   deposit. A pause therefore blocks both legs.
3. Build the L2→L1 message:
   ```
   sender    = L2Actor(l2Bridge, rollupVersion)
   recipient = L1Actor(address(this), block.chainid)
   content   = sha256ToField(
       "withdraw(address,uint256,address)" selector
       || recipient || amount
       || (withCaller ? msg.sender : address(0))
   )
   ```
4. `outbox.consume(message, checkpointNumber, leafIndex, path)` — verifies
   the merkle proof and marks the message as consumed. Reverts if the
   proof is bad or the message was already consumed (the relayer
   pre-checks this and runs the already-consumed recovery path —
   `AlreadyConsumedError` — to avoid surfacing as `failed`; §5.2).
5. `underlying.safeTransfer(recipient, amount)`.
6. Emit `WithdrawFromAztec(recipient, amount)`.

The relayer always passes `withCaller = false` so the withdrawal is
permissionless on L1 (any address can submit the proof; there is no L1
caller binding). This matters because the relayer is *not* the L1
recipient.

#### `CONSTANT_SECRET_HASH`

```
CONSTANT_SECRET_HASH = poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH)
                     = 0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250
```

Publicly known. The portal hard-codes it and exposes it as a constant.
The L2 claim path uses the matching preimage `Fr.ZERO`. Any maintainer
work that "fixes" this by introducing a real per-deposit secret is a
breaking protocol change and must be coordinated across L1 portal,
relayer, and L2 bridge.

#### Pause behaviour summary (operator-relevant)

| State | Deposits | Withdrawals | How to leave it |
| --- | --- | --- | --- |
| `paused = false`, `adminOverride = false` | Allowed | Allowed | (default) |
| `paused = true` (auto, on registry mismatch) | Blocked (early-return) | Blocked (early-return) | Admin: `unpause()` (sticks with old rollup, sets `adminOverride`) **or** `unpauseAndConfigureNewRollupAddresses(newL2Bridge)` (accepts new rollup, clears override). |
| `adminOverride = true` | Allowed against the *old* cached rollup | Allowed against the *old* cached rollup | Admin: `unpauseAndConfigureNewRollupAddresses(...)`. Permissionless `pause()` is blocked while override is active. |

For the stealth flow, a paused portal **returns from `depositToAztec`
without processing the deposit or reporting an error**. The relayer will not
receive a `DepositToAztec` event, the parser will fail, and the sweep
job will mark `failed`. Reconcile and retry won't help until the portal
is unpaused. Watch the `Paused` event on this portal in monitoring.

### 2.5 ObsidionTokenBridge (L2 Noir)

The L2 counterpart of the portal. Designated by the portal as the only
authorised consumer of L1→L2 messages, and the sole emitter of L2→L1
messages destined for the portal. Two L1↔L2 entry points: `claim_private`
(L1→L2) and `exit_to_l1_private` (L2→L1).

#### Storage

```
config: PublicImmutable<Config>      // { admin, portal, l1_chain_id }
token:  PublicImmutable<AztecAddress> // set once via set_token
```

`Config` is set in the constructor and is immutable thereafter. `token`
is initialized post-deploy via `set_token` (admin-only, one-time) — this
break in the constructor is required because the token contract must be
deployed with the bridge as its minter, creating a circular dependency.

`l1_chain_id` is stored in `Config`; **it must equal the portal's
`block.chainid`** at deployment time. If they diverge, every claim's
recomputed `recipient_hash` will mismatch the L1 portal's and consumption
silently fails.

#### `claim_private(recipient, amount, shared_secret, stealth_tag, nonce, message_leaf_index)`

Called by the relayer (`L2Claimer.claimPrivate`) once the L1→L2 message
is consumable. Steps:

1. `expected_tag = compute_stealth_tag(shared_secret, recipient)`
2. `assert(expected_tag == stealth_tag, "invalid stealth proof")`. Whoever calls `claim_private` must already know
   `(shared_secret, stealth_tag, recipient)` such that the derivation
   reproduces. The relayer receives these from the gateway; the user can
   independently re-derive them from their spending key + the deposit's
   ephemeral public key.
3. `recipient_hash = compute_stealth_recipient_hash(config.portal,
   expected_tag, nonce, config.l1_chain_id)` — recomputes exactly what
   the gateway and L1 portal each computed. Any discrepancy in the
   inputs breaks the next step.
4. `content_hash = get_claim_content_hash(recipient_hash, amount)`.
5. `context.consume_l1_to_l2_message(content_hash, CONSTANT_SECRET,
   config.portal, message_leaf_index)` — Aztec protocol verifies the
   message exists in the inbox at the given leaf index, that the sender
   is `config.portal`, and nullifies it. `CONSTANT_SECRET = 0`.
6. `ObsidionToken.mint_to_private(recipient, amount)` — mints to the
   recipient's private balance.

The function is `#[external("private")]` and **permissionless**: anyone
holding the four stealth params can submit it. This is what allows the
relayer to claim on behalf of the user — and what allows the user to
self-claim if the relayer is down.

##### Security argument (L2 side)

- The stealth-tag check binds the claim to a specific recipient. A
  caller who substitutes a different `recipient` produces a different
  `expected_tag`, fails step 2.
- The recipient hash + content hash binding then propagates through to
  message consumption. If anything in the chain is wrong (wrong portal,
  wrong chain id, wrong nonce, wrong stealth tag, wrong amount), the
  Aztec protocol rejects the message in step 5.
- Replay is prevented by the protocol's nullifier on the L1→L2 message.
  The relayer's `MessageAlreadyNullifiedError` recovery (§4.3.4) is the
  expected behaviour when a duplicate claim races.

#### `exit_to_l1_private(l1_recipient, amount, authwit_nonce)`

Called by the user from their wallet to start an L2→L1 withdrawal.
Steps:

1. `content = get_withdraw_content_hash(l1_recipient, amount)` —
   100-byte preimage:
   ```
   selector("withdraw(address,uint256,address)")[4]
   || l1_recipient[32, right-aligned 20 bytes]
   || amount[32]
   || caller_on_l1[32 = all zeros]
   ```
2. `context.message_portal(config.portal, content)` — emits an L2→L1
   message addressed to `config.portal`. `caller_on_l1 = 0x0` makes the
   eventual L1 finalisation **permissionless**: anyone (the relayer,
   the user, a third party) can call `portal.withdraw(... withCaller =
   false ...)` once the block is proven.
3. `ObsidionToken.burn_private(msg_sender(), amount, authwit_nonce)` —
   burns the corresponding private notes. The `authwit_nonce` is the
   user's authorisation witness for the burn (Aztec authwit pattern).

The L1 finalisation is described in §5.2. The relayer's `L1Withdrawer`
hard-codes `withCaller = false`, matching the `caller_on_l1 = 0x0`
committed here. Changing one without the other produces a
content-hash mismatch on L1 and prevents consumption of the withdrawal
in the outbox.

#### Cross-chain hashes (where computed)

Every layout in §6 is implemented in this contract too. The functions are:

| Hash | Function |
| --- | --- |
| `recipient_hash` (stealth) | `compute_stealth_recipient_hash` |
| `stealth_tag` | `compute_stealth_tag` |
| `content_hash` (claim) | `get_claim_content_hash` |
| `content_hash` (withdraw) | `get_withdraw_content_hash` |
| `DOMAIN_MAGIC` | global |

This is one of the four implementations the maintenance rule in §6.5
applies to.

#### Admin, view, and test functions

- `set_token(new_token)` — admin-only, one-time. Required after
  deploying token with bridge-as-minter. The bridge is unusable until
  this is called.
- `get_config`, `get_token`, `get_portal`, `get_admin` — view helpers.
- `drip_to_private(amount)` — sandbox/local-testing only. Mints to the
  caller's private balance with no L1 message at all. **Must be
  removed or feature-gated before mainnet** — currently it is
  unconditionally compiled in. (Open gap, §9.)

#### Trust assumptions specific to L2 bridge

- The bridge contract address is committed inside the L1 portal's
  storage (`l2Bridge`). A redeployed bridge is *not* automatically
  trusted by the portal; `unpauseAndConfigureNewRollupAddresses(newL2Bridge)`
  is the supported re-binding path.
- `admin` (set in constructor) can call `set_token` exactly once. Past
  that it has no privileged powers — there is no upgrade path, no
  pause, no withdraw-without-claim.
- The token contract is trusted in the sense that
  `mint_to_private(recipient, amount)` is the side-effect of a
  successful claim. A buggy token contract breaks the bridge; this
  spec assumes `ObsidionToken` is correctly deployed with the bridge
  as its minter.

---

## 3. ENS Gateway — Resolution Path

The gateway is a CCIP-Read server and also manages **L2 tags**
(human-readable usernames on Aztec). The tag system is in scope where it
determines what the CCIP-Read resolver returns, specifically the
`(taggingPublicKey, l2Address, rollupId)` binding. UI-only tag endpoints (`lookupTag`, `resolveL2`,
`resolveOwner`, `depositAddress`, `depositStatus`, `attestKey`) are
out of scope.

**Why the tag system is on the resolution path.** Stealth resolution
starts with one store lookup: `userStore.resolveTag(username,
rollupId)` — that returns the L2 address along with the stealth
public-key bundle. The L2 address is then hashed into `stealthTag`
(§3.3) and included on-chain inside `recipientHash`. A different
`l2Address` produces a different `stealthTag`, a different
`recipientHash`, and a different CREATE2 deposit address. So the
identity of the L2 address at query time is part of the stealth-address
derivation. Every mutation that can change it has correctness
implications for in-flight deposits (§3.9).

### 3.1 Components

| Component | Role |
| --- | --- |
| `registerTag` route | Creates the user record that makes resolution possible. |
| `resolve` route | EIP-3668 gateway handler (`GET /:sender/:data`). |
| `StealthAddressService` | Per-query stealth-address generation. |
| `SigningService` | ECDSA-signs the gateway response for `resolveWithProof`. |
| `SweepPoller` | Background workers that detect funded addresses and dispatch sweeps. |
| `IUserStore` (Postgres impl) | Persists the per-user keys used by resolution. |
| `IStealthAddressStore` (Postgres impl) | Tracks every generated address through its lifecycle. |

### 3.2 Registration

Registration creates the `(taggingPublicKey, tag, l2Address, rollupId)`
binding plus the stealth-key bundle. The tagging key is the durable
account identity. Tags can be renamed and L2 addresses can be rebound to it,
but the tagging key is the identifier the gateway uses for every
record. Registration creates the following data required by the stealth flow:

- `(tag, rollupId) → l2Address` — what the resolver looks up.
- `(tag, rollupId) → spendingPublicKey` — used in ECDH for the per-deposit
  shared secret.
- `(tag, rollupId) → viewingKeyNodeXpriv` — used to derive deterministic
  ephemeral keys per nonce.
- `(tag, rollupId) → refundBasePublicKey` — used to derive per-deposit
  refund addresses.

`POST /register-tag` — auth scheme:

1. **Required for every account**: Schnorr signature over
   `(tag, l2Address, taggingPublicKey)` using the user's tagging key. The
   tagging key (`tpk_m`) is the durable account identity; tags and
   L2 addresses are derived/scoped to it.
2. **Required if the account has been App Attest-attested**: an App Attest
   assertion over the same message. Bypassed in `IS_TEST_MODE`.
3. **Required to enable stealth resolution**: a secp256k1 signature over
   `keccak256("OBSIDION_REGISTER:" || tag || spendingPublicKey ||
   l2Address || viewingKeyNodeXpriv || refundBasePublicKey)`,
   recoverable to `spendingPublicKey`. Implemented by
   `computeRegistrationMessageHash` and `verifyRegistrationSignature`.
   Bypassed in `IS_TEST_MODE`.

If all three pass, the gateway persists, against the tagging key:

| Field | Source | Sensitivity |
| --- | --- | --- |
| `tag` | client | public |
| `l2Address` | client | semi-public — known to gateway, leaks privacy if gateway is compromised |
| `taggingPublicKey` | client | public |
| `spendingPublicKey` | client (compressed secp256k1, validated as a curve point) | public |
| `viewingKeyNodeXpriv` | client (BIP-32 xpriv, validated as deserializable) | **sensitive** — see §7 |
| `refundBasePublicKey` | client (compressed secp256k1) | public |

> **Note on `viewingKeyNodeXpriv`**: this is a hardened BIP-32 child node
> (`m/5564'/0'`), not the user's master viewing key. It can derive
> ephemeral deposit keys but cannot derive the spending key, the master
> viewing key, or the refund private keys. A gateway compromise leaks
> deposit linkability for the affected users; it does not allow theft.

#### Field shapes (per `IUserStore.TagResolution`)

```
{
  l2Address:           hex-string (Aztec address)
  rollupId:            string
  taggingPublicKey:    hex-string
  spendingPublicKey?:  hex-string  // 0x02/0x03 + 32 bytes
  viewingKeyNodeXpriv?:string      // base58 xpriv
  refundBasePublicKey?:hex-string  // 0x02/0x03 + 32 bytes
}
```

Stealth fields are **optional** in the schema today, gated on
"client provided stealth keys?" — accounts without them resolve via the
L2-tag path only and return 404 from CCIP-Read. Target spec: keep the
optionality (one device may opt out of L1 deposits) but never write a
partial set (all four of `spendingPublicKey`, `viewingKeyNodeXpriv`,
`refundBasePublicKey`, `stealthSignature` are required as a group).

### 3.3 Cryptographic Derivation

The off-chain stealth helpers implement these derivations. The user-side
derivations run on the wallet at registration; the gateway-side derivations run per resolution.

#### User-side (one-time, at registration)

```
spendingPrivateKey       = sha256("OBSIDION_STEALTH_SPENDING:" || aztecSecret) mod n
viewingPrivateKey        = sha256("OBSIDION_STEALTH_VIEWING:"  || aztecSecret) mod n
refundBasePrivateKey     = sha256("OBSIDION_STEALTH_REFUND_BASE:" || aztecSecret) mod n

spendingPublicKey        = spendingPrivateKey      * G   (compressed)
viewingPublicKey         = viewingPrivateKey       * G   (compressed)
refundBasePublicKey      = refundBasePrivateKey    * G   (compressed)

viewingKeyNode  = HDKey.fromMasterSeed(viewingPrivateKeyBytes).derive("m/5564'/0'")
viewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey
```

Where `n` is the secp256k1 curve order. `5564'` matches EIP-5564.

The wallet sends `(spendingPublicKey, viewingKeyNodeXpriv, refundBasePublicKey)`
to the gateway. The wallet keeps every private key.

#### Gateway-side (per resolution)

For each query, the gateway derives a fresh ephemeral key and a fresh
refund address.

**Ephemeral key** — deterministic BIP-32 child of the viewing key node:

```
coinType        = (0x80000000 | chainId) >>> 0          // ENSIP-11
coinTypePart1   = (coinType >>> 16) & 0xFFFF
coinTypePart2   =  coinType         & 0xFFFF

parentNonce     = nonce >> 28                           // upper bits
childNonce      = nonce & 0x0FFFFFFF                    // lower 28 bits

ephemeralPrivateKey = viewingKeyNode.derive(
    "m/{coinTypePart1}'/{coinTypePart2}'/0'/{parentNonce}'/{childNonce}'"
).privateKey
```

The 28-bit split keeps every index inside BIP-32's 31-bit hardened range,
and gives a budget of `2^56` deposits per user.

**Refund address** — scalar indexing on the refund base public key:

```
index           = nonce + 2                             // skip 0 (identity) and 1 (base)
refundPoint     = refundBasePublicKey * index
refundAddress   = keccak256(refundPoint_uncompressed[1:])[12:]
```

> Note: an earlier design derived refund addresses as BIP-32 children of the
> viewing key node with purpose `1'`. Current code is instead scalar-indexed
> against a separate base key, so the gateway only ever holds the *public* base
> key and cannot derive refund private keys. The matching private key is
> `refundBasePrivateKey * (nonce + 2) mod n`, computed only by the wallet.

**Shared secret + tag**:

```
sharedSecret    = ECDH(ephemeralPrivateKey, spendingPublicKey).x
stealthTag      = sha256ToField(reduce(sharedSecret, Fr.MODULUS) || l2Address)
                                       // 32-byte || 32-byte preimage
```

**Stealth recipient hash** — the on-chain identifier carried inside the
L1→L2 message:

```
recipientHash = sha256ToField(
    DOMAIN_MAGIC[16]   ||   // "OBSIDION_BRIDGE\0"
    chainId[8]         ||   // big-endian uint64
    portal[20]         ||
    stealthTag[32]     ||
    nonce[8]               // big-endian uint64
)                          // 84-byte preimage
```

`sha256ToField` here means SHA-256 truncated by zeroing the leading byte to
keep the result inside the BN254 scalar field (matches Noir's
`to_be_bytes`/`Field` semantics on L2).

### 3.4 The CCIP-Read Handler

The `GET /:sender/:data` handler:

1. Hex-decode `data` and ABI-decode it as `(bytes name, bytes data)` — this
   is the resolver's `extraData`, replayed.
2. Strip the DNS-encoded labels in `name` with `extractUsername` to get the leftmost label.
3. `userStore.resolveTag(username, rollupId)`. 404 if there is no record
   *or* the record has no stealth keys.
4. `stealthService.generate(...)` — see §3.5.
5. Compute `expires` as the L1 tip block timestamp + `responseTtl`. Using
   the L1 tip avoids local-devnet wall-clock drift breaking expiry checks
   in `resolveWithProof`.
6. `signingService.sign(callData, depositAddress, expires)` — see §3.6.
7. Reply `{ data: abi.encode(address, uint64, bytes) }`.

### 3.5 StealthAddressService.generate

`StealthAddressService.generate`:

1. `nonce = store.nextNonce(username)` — atomic-and-persisted
   counter per user. Postgres-backed; nonce uniqueness is the gateway's
   primary anti-replay invariant.
2. Deserialize `viewingKeyNode` from the stored xpriv.
3. Run the cryptographic derivation in §3.3.
4. Compute the CREATE2 salt and address using the same formula as the
   on-chain factory.
5. Persist a `StealthAddressRecord` (status `pending`) — see §3.7.
6. Return `(depositAddress, salt, recipientHash, ephemeralPublicKey,
   sharedSecret, stealthTag, nonce)` to the route handler.

The route handler only uses `depositAddress`. The rest are stored for the
sweep flow. There is a `TODO` in the service noting that the return type
should be narrowed once that's clear.

### 3.6 SigningService

`SigningService.sign`:

```
messageHash  = keccak256(abi.encodePacked(
    resolverAddress, extraData, depositAddress, expires
))
signature    = personalSign(messageHash)   // EIP-191 prefix
```

The message layout is **identical** to what `resolveWithProof` recomputes;
any drift here is a silent verification failure. The signer's address must
equal the `signer` field on the on-chain resolver.

### 3.7 IStealthAddressStore

Per-record state machine:

```
pending  ──(funded, dispatched to relayer)──▶  sweeping
sweeping ──(relayer reports done)─────────▶   swept       (terminal)
sweeping ──(retry budget exhausted)───────▶   failed      (terminal)
sweeping ──(reset by reconcile loop)──────▶   pending     (looped, retries++)
```

Stored fields (`StealthAddressRecord`):

```
depositAddress, salt, recipientHash, refundAddress,
ephemeralPublicKey, sharedSecret, stealthTag, nonce,
recipient (l2 address), username, status,
createdAt, statusUpdatedAt, sweepJobId, retries,
fundingTxHash, fundingFromAddress, fundingAmount
```

`fundingTxHash`/`fundingFromAddress`/`fundingAmount` are captured by
`SweepPoller.captureFundingDetails` *before* the sweep transaction. Once the
constructor sweeps the balance, the funds are no longer at the address and the sender cannot
be recovered from a state read.

### 3.8 SweepPoller

`SweepPoller` uses two interleaved loops, both guarded by an in-process
`isRunning`/`isReconciling` mutex.

#### `tick()` — funding detection

Every `sweepPollInterval` ms:

1. `getPendingAddresses()`.
2. For each: `erc20.balanceOf(depositAddress)`.
3. If `balance > 0`:
   a. Best-effort scan recent `Transfer` logs for the funding tx and
      persist `fundingTxHash`/`fundingFromAddress`/`fundingAmount`.
      Idempotent — first writer wins.
   b. `triggerSweep(record)` → `POST {relayerUrl}/sweep` with the full
      sweep parameter set.
   c. On success: status → `sweeping`, `sweepJobId` recorded.
      On HTTP failure: status → `pending` (retry next tick).

The funding-log scan checks earlier blocks in 10-block chunks (Alchemy free-tier
bound) up to 15 chunks ≈ 30 minutes on Sepolia. It is best-effort;
failure logs but does not block the sweep.

#### `tickReconcile()` — recovery after a relayer restart

The relayer's job queue is in memory. A relayer restart loses every in-flight
`jobId`. Without this loop, deposit records would remain in `sweeping` and
never complete.

For each record in `sweeping`:

1. If no `sweepJobId`, skip. `tick()` will retry the sweep.
2. `GET {relayerUrl}/sweep/{sweepJobId}`:
   - `404` → relayer forgot the job. Mark `lost`.
   - `200 done` → sweep succeeded. Promote local status to `swept`.
     **This branch must write the successful state**: without it the `sweeping → swept`
     transition is never written and the stale-timer below incorrectly
     resets a successfully completed deposit. This previously caused a production defect; see the
     comment in `SweepPoller.tickReconcile`.
   - `200 failed` → reset for retry immediately, dispatch a new sweep.
   - `200 pending|running` → leave alone, ignore stale timer.
   - `5xx`/network error → continue to the stale-time check.
3. Stale-timer: if `lost` or
   `Date.now() - statusUpdatedAt > sweepStaleAfterMs`, call
   `store.resetForRetry(depositAddress)`:
   - `retried` → reset `sweepJobId`, status → `pending`, retries++,
     and **immediately re-dispatch** (do not wait for the next `tick()`,
     because by now the funds may already have been swept on-chain and
     `tick()`'s balance check would not trigger again).
   - `exhausted` → terminal `failed`.

The relayer's `BridgeService.processDeposit` detects the "already
deployed" case during re-dispatch and recovers the original
`DepositToAztec` event from logs (§5.1.2), so a re-dispatched sweep on a
deposit that *did* complete on-chain still gets a working L2 claim.

### 3.9 Tag and L2-Address Mutations

The `(tag, rollupId) → l2Address` binding is **read at every CCIP-Read
query** and embedded in `stealthTag` for that resolution. Two
mutations on `IUserStore` can change it:

#### `updateTag(oldTag, newTag, taggingPublicKey)`

Renames the tag. Implemented as: retire `oldTag` with a `successor`
pointer to `newTag`; create `newTag` against the same
`taggingPublicKey`; carry the `l2Address` and stealth-key bundle
across.

Effect on stealth resolution:

- New ENS queries for the new name produce identical CREATE2
  deposit addresses to what the old name would have produced (same
  L2 address → same stealthTag → same recipientHash for the same
  nonce).
- New queries for the **old** name return 404 — the stealth path
  doesn't honour the successor pointer (it short-circuits on the
  raw tag → resolution tuple in `resolveTag`).
- Existing pending stealth records keep working unchanged. The
  `username` field on the record is now stale but isn't used by the
  sweep/claim math.

#### `registerL2Address(taggingPublicKey, newL2Address, rollupId)`

Rebinds the L2 address for a given (tagging key, rollup) pair. This
is the mutation with the subtle semantics for in-flight deposits.

**For new resolutions:** every CCIP-Read query after the rebind
hashes `newL2Address` into `stealthTag`. The deposit address it
returns is brand new; deposits to it claim to the new L2 address.

**For pending stealth records created before the rebind:** these
records have `recipient = oldL2Address` and a `stealthTag` /
`recipientHash` already committed to that address. They are immutable
from the gateway's perspective:

- The CREATE2 deposit address is bound to the old `recipientHash`.
- If the depositor has already funded that address, the relayer's
  sweep will succeed and the L1→L2 message will be emitted with the
  old `recipientHash`.
- The L2 claim binds `recipient = oldL2Address`. The L2 bridge's
  `compute_stealth_tag(sharedSecret, recipient)` only matches when
  `recipient = oldL2Address`. Tokens mint to the **old** L2 address.

This is the only correct on-chain outcome — an attacker (or even the
user) cannot redirect a deposit whose `stealthTag` is already bound
on-chain. Recovery is always available to the user via the wallet's
recovery flow: the wallet retains the keys needed to access the old
L2 address, and a recovery flow is part of the design (no permanent
loss-of-funds risk). What changes is that the user is responsible for
moving funds through that recovery path rather than receiving them at
the new L2 address automatically.

**Operational requirements** (target spec):

- Before allowing `registerL2Address`, the wallet should drain or
  warn about any pending stealth records the gateway is tracking for
  the user. Today there is no such guard on either the wallet or
  gateway side.
- The wallet must show a "deposit at old L2 address" notification
  and a recovery action for any pending record that resolves after
  the rebind, so the user knows where to look.
- The gateway's per-user record list determines which deposits are pending.
  Expose this list so the wallet's pre-rebind
  check is reliable.

#### Unsupported resolver behavior

The resolver is intentionally minimal:

- Successor pointers from `updateTag` (queries for the retired tag
  return 404, not a redirect to the new tag).
- Per-rollup overrides beyond what `resolveTag(tag, rollupId)`
  returns directly.
- "Active" vs "retired" status — a non-existent or retired tag is
  indistinguishable to the CCIP-Read client.

These limits are intentional because the EIP-3668 response does not encode the additional state.
The wallet has the required context to handle name changes.

---

## 4. Bridge Relayer — Deposit Flow (L1→L2)

The relayer is invoked by the gateway over HTTP, runs a bounded-concurrency
job queue, and persists every job to Postgres so it can resume after a
restart.

### 4.1 HTTP API

| Endpoint | Purpose |
| --- | --- |
| `POST /sweep` | Enqueue a deposit job, returns `jobId` immediately (202-style). |
| `GET /sweep/:jobId` | Poll status. Returns 404 if the relayer has no record (used by gateway reconcile). |
| `POST /withdraw` | Enqueue a withdrawal job. Idempotent on `l2TxHash` (§5). |
| `GET /withdraw/:jobId` | Poll status. |
| `GET /health` | Liveness. |

The Zod-validated `POST /sweep` body:

```
{
  depositAddress: 0x…,
  salt:           0x…,
  recipientHash:  0x…,
  refundAddress:  0x…,
  recipient:      "0x… (Aztec)",
  ephemeralPubKey:0x…,
  stealthTag:     0x…,
  sharedSecret:   0x…,
  nonce:          "decimal string"
}
```

(`depositAddress` and `ephemeralPubKey` are forwarded for logging/telemetry
but not used by the sweep logic itself; the salt + recipientHash + token +
portal are sufficient to deploy.)

### 4.2 Job model

The job queue uses this state:

```
status: "pending" | "running" | "done" | "failed"
phase:  "sweeping" | "claiming" | "mining"   (subdivides "running")
```

- One queue per job type (`sweepQueue`, `withdrawQueue`), separate
  concurrency budgets.
- `enqueue(id, fn)` adds the id to the pending list and runs `fn` once a
  worker slot frees. Concurrency is capped by `concurrency` from
  `createRelayerBackend`.
- Status writes go through `IRelayerStore` *before* the in-memory mutation
  so a crash between the two doesn't lose the transition. All terminal
  transitions persist `result` or `error`.

`recoverIncompleteJobs` runs at startup: every job with status
`pending`/`running` is restored (running → pending, then re-enqueued
with the same worker function). The job record already exists in Postgres,
so we only repopulate the in-memory map.

### 4.3 Sweep worker (`createSweepWorker` → `BridgeService.processDeposit`)

Two sequential phases. The relayer holds the L1 fee budget; the user pays
nothing on L1.

#### 4.3.1 Phase `sweeping` — L1 deploy + portal deposit

`SweepManager.submitSweep(salt, recipientHash, refundAddress)`:

1. `factory.deploy(salt, recipientHash, refundAddress, token, portal)`,
   wrapped in `withTimeout(WRITE_CONTRACT_TIMEOUT_MS=60s)` and a separate
   `WAIT_FOR_RECEIPT_TIMEOUT_MS=5min` wait. Either timeout produces a
   normal job failure instead of leaving the worker incomplete.
2. Parse the `DepositToAztec` event from the receipt's logs to extract
   `(amount, messageLeafIndex, messageKey)`.
3. Return `{ depositAddress, amount, recipientHash, messageLeafIndex,
   messageKey, txHash }`.

#### 4.3.2 Already-deployed recovery

`factory.deploy` reverts if there's already bytecode at `depositAddress`.
This happens whenever the relayer crashed *between* the L1 sweep and
recording the result. `BridgeService.processDeposit` catches the revert
and:

1. Computes the deterministic `depositAddress` from inputs.
2. `sweepManager.isAlreadyDeployed(depositAddress)`. If false, the revert
   is a real failure — re-throw.
3. Otherwise call `sweepManager.findHistoricalDepositEvent(recipientHash)`,
   which scans `DepositToAztec` logs back to
   `latest - logScanLookbackBlocks` in `logScanChunkBlocks`-sized chunks,
   filtered on the indexed `recipientHash` topic.
4. Return the historical sweep result so the L2 claim can still proceed.

The lookback bound (default 100k blocks ≈ 2 weeks on Sepolia) is the worst
case the relayer is willing to scan. Past that, the deposit is
not recoverable automatically and requires an operator.

#### 4.3.3 Phase `claiming` — L2 claim

`L2Claimer.claimPrivate(claimParams, feePaymentMethod)`:

1. **Recompute the L1→L2 message hash** (see §6 for the cross-chain
   invariant):
   ```
   contentHash = computeClaimContentHash(recipientHash, amount)
   message     = L1ToL2Message(
       L1Actor(portal, l1ChainId),
       L2Actor(l2BridgeAddress, rollupVersion),
       Fr(contentHash),
       Fr(CONSTANT_SECRET_HASH),
       Fr(messageLeafIndex)
   )
   messageHash = message.hash()
   ```
2. `waitForMessageConsumable(messageHash)`:
   - Sandbox: send 2 empty L2 txs per loop iteration to advance epochs,
     poll `isL1ToL2MessageReady`, and stop at `timeoutSeconds`.
   - Production: poll every 10s up to `timeoutSeconds` (default 300).
3. Call `bridge.claim_private(recipient, amount, sharedSecretFr,
   stealthTagFr, nonce, messageLeafIndex)`.

   `sharedSecret` and `stealthTag` are 256-bit values that may exceed the
   BN254 modulus, so they go through `Fr.fromBufferReduce` before being
   passed to Noir.

4. **Retry policy** (per attempt timeout `PER_ATTEMPT_TIMEOUT_MS`):
   - Up to `MAX_CLAIM_ATTEMPTS` attempts.
   - Per attempt: refresh `node.getCurrentMinFees()`, apply
     `MIN_FEE_FLOOR`, multiply by `2^attempt` for both DA and L2 gas.
   - Retry only on `NullifierConflictError` (mempool collision) or
     `ClaimTimeoutError` (tx submitted but not included).
   - Any other error throws.

#### 4.3.4 Already-claimed recovery

If `claim_private` errors with the L1→L2 message already nullified, this
means a prior attempt's claim was included on L2 before the relayer recorded the result. Both chain
operations are complete. Treat this as success: `BridgeService.processDeposit` handles the error,
sets `claimAlreadyNullified = true`, and returns a `done` job with
`claimReceipt = undefined`. Re-claiming is impossible by design (Aztec
nullifiers are single-use), so the only correct behaviour is to stop.

#### 4.3.5 Phase callbacks

`createSweepWorker` accepts an `onPhase(phase, partialResult?)` callback.
It writes phase + partial result (e.g. `sweepTxHash` after L1 confirmation
but before the L2 claim) to both the in-memory job and Postgres so the
gateway and mobile UI can render phase-specific status.

### 4.4 Sweep job result

```
{
  sweepTxHash:           Hex,
  claimTxHash:           Hex | null,        // null iff claimAlreadyNullified
  claimAlreadyNullified: boolean,
  amount:                decimal-string,
  depositAddress:        Address | undefined
}
```

---

## 5. Bridge Relayer — Withdrawal Flow (L2→L1)

The withdrawal flow is symmetric to the deposit flow: the user's L2 tx
emits an L2→L1 message via the portal's bridge contract; the relayer
consumes that message on L1 and releases ERC20.

This flow does **not** use stealth addresses — the L1 recipient is
explicit. It is included here because it shares the relayer's job
infrastructure and the portal's `withdraw(...)` entry point.

### 5.1 HTTP API

`POST /withdraw` body:

```
{
  blockNumber: number,    // L2 block of the claim tx
  amount:      decimal-string,
  recipient:   0x… (L1),
  l2TxHash:    0x… (L2 claim tx that emitted the L2→L1 message)
}
```

#### Idempotency

`POST /withdraw` is idempotent on `l2TxHash`:

1. `store.findActiveWithdrawJob(l2TxHash)` — if a non-terminal job exists,
   return its id so the client polls the same job instead of spawning a
   duplicate.
2. Otherwise insert a new job. A partial unique index (Postgres migration
   002, `WHERE status IN ('pending','running')`) catches the narrow race
   where two POSTs arrive simultaneously: the loser receives `23505`
   (`PG_UNIQUE_VIOLATION`), re-reads, and returns the winner's id.

This protects against retries, startup resumption of multiple jobs, and duplicate submissions from
a second device.

### 5.2 Withdraw worker (`createWithdrawWorker` → `BridgeService.withdrawFromL1` → `L1Withdrawer.withdrawToL1`)

`L1Withdrawer.withdrawToL1`:

1. `waitForProvenBlock(blockNumber)` — wait until
   `node.getProvenBlockNumber() >= blockNumber`. Production: poll every 5s.
   Sandbox: interleave with empty-tx submissions to advance the chain.
   Tolerates up to 3 consecutive `getProvenBlockNumber` errors before
   propagating; this matters because production proven-block waits can
   span 20–40 minutes and a single transient 5xx must not abort.
2. Build an `L1TokenPortalManager` and compute the L2→L1 message leaf for
   `(amount, recipient, l2BridgeAddress, callerOnL1=address(0))`.
   `address(0)` makes the withdrawal permissionless on L1 — the relayer
   doesn't need to be the recipient.
3. `computeL2ToL1MembershipWitness(node, leaf, txHash)` — produces the
   `(epochNumber, leafIndex, siblingPath)` proof.
4. Call `withdrawFunds(amount, recipient, epoch, leafIndex, siblingPath)`:
   - Pre-check `outbox.hasMessageBeenConsumedAtEpoch(epoch, leafId)`.
   - If already consumed:
     - Best-effort scan `outbox.MessageConsumed` events back ~10k blocks
       for the prior tx hash; return it if found.
     - Else throw `AlreadyConsumedError` so the worker reports `done`
       without an `l1TxHash` (the user's funds did arrive on L1; only the
       Etherscan link is missing).
   - Else simulate, write, and `waitForTransactionReceipt` with a
     `RECEIPT_TIMEOUT_MS=180s` cap.
   - Post-check the consumed flag. If still false, throw — the tx
     "succeeded" without consuming, which is a correctness violation.

### 5.3 Withdraw job result

```
{
  recipient: Address,
  amount:    decimal-string,
  txHash?:   Hex                // absent iff already-consumed recovery hit the second branch
}
```

---

## 6. Cross-Chain Hash Invariants

Three hashes must match byte-for-byte across the L1 `ObsidionTokenPortal`, the TypeScript hash helpers
used by the gateway and relayer, and the L2 `ObsidionTokenBridge` Noir contract. If the implementations differ, the
L2 claim fails verification after funds have been deposited on L1, with no claimable counterpart
on L2.

### 6.1 `recipientHash` (stealth flavour)

Used by the gateway when computing the deposit address, by the L1 portal
when emitting the L1→L2 message, and by the L2 Noir contract when
verifying the claim.

```
recipientHash = sha256ToField(
    DOMAIN_MAGIC[16]   ||      // "OBSIDION_BRIDGE\0"
    chainId[8]         ||      // big-endian uint64
    portal[20]         ||
    stealthTag[32]     ||
    nonce[8]                   // big-endian uint64
)                               // 84 bytes
```

The L1 SDK constants define `DOMAIN_MAGIC`.

### 6.2 `stealthTag`

Computed by the gateway when generating; recomputed on L2 from the
`(sharedSecret, recipient)` pair the relayer forwards. The L2 contract verifies that
`compute_stealth_tag(sharedSecret, recipient)` equals the `stealthTag` included
in `recipientHash`. This proves that the deposit is for the declared recipient.

```
stealthTag = sha256ToField(
    reduce(sharedSecret, Fr.MODULUS)[32]  ||
    recipient[32]
)
```

### 6.3 `contentHash` (claim)

Bound on the L1 portal at `depositToAztec` time, recomputed by the relayer
when waiting for the message, and recomputed on L2 by `get_claim_content_hash` when consuming the message.

```
contentHash = sha256ToField(
    selector("claim(bytes32,uint256)")[4]  ||
    recipientHash[32]                       ||
    amount[32]
)                                            // 68 bytes
```

`selector` is `keccak256("claim(bytes32,uint256)")[0:4]`, computed at
comptime in Noir.

### 6.4 `contentHash` (withdraw)

Emitted by the L2 bridge in `exit_to_l1_private` (via
`get_withdraw_content_hash`) and reconstructed by the L1 portal in
`withdraw(...)`. The relayer does **not** recompute this hash directly —
it builds the L2→L1 message leaf via `L1TokenPortalManager.getL2ToL1MessageLeaf`,
which encapsulates this layout.

```
contentHash = sha256ToField(
    selector("withdraw(address,uint256,address)")[4]  ||
    recipient[32, right-aligned 20 bytes]              ||
    amount[32]                                          ||
    callerOnL1[32, all zeros for permissionless]
)                                                       // 100 bytes
```

For the relayer-driven flow this is always `callerOnL1 = 0x0` (relayer
calls `withdraw(... withCaller = false ...)`); the L2 contract commits
the same constant. Any future caller-bound withdrawal would have to
agree on the value across L2 emit and L1 consume — currently neither
side parameterises this.

### 6.5 Maintenance rule

If you change any of these layouts (length, ordering, domain constant, hash
function), you must change **all four implementations in the same change**:

- The Solidity portal implementation for both claim and withdraw content hashes.
- The TypeScript hash helpers used by the gateway and relayer.
- The Noir hash helpers used by the L2 bridge for claim and withdraw content hashes, the stealth tag,
  the stealth recipient hash, and `DOMAIN_MAGIC`.
- Any other Noir contract that recomputes the stealth tag / recipient
  hash for paylink-flavoured deposits

Comments in each implementation define these constants; there is no shared generated definition.
A pull request that changes only some implementations is defective.

---

## 7. Threat Model & Trust Assumptions

### 7.1 What each component can do

| Actor | Can | Cannot |
| --- | --- | --- |
| **L1 contracts** | Custody until the constructor sweep; emit deterministic L1→L2 messages. | Refund the intended token (only the refund-address path covers wrong-token-sent). |
| **Gateway** | Compute deposit addresses, link a (tag → l2Address) pair, observe every deposit's recipient and amount, refuse to serve. | Steal funds. The factory is permissionless; anyone with the parameters can deploy and sweep. |
| **Relayer** | Pay L1 gas, choose when to claim, claim with the params it received. | Steal funds. The L2 claim binds amount + recipient + stealth tag inside `contentHash`; the relayer can't redirect or re-amount. |
| **External observer** | See L1 deposits to one-time CREATE2 addresses; link multiple deposits if the gateway is leaking nonces. | Link two deposits to the same L2 recipient without breaking the gateway's data store or ECDH. |

### 7.2 Privacy boundary

The gateway sees:

- The (tag, l2Address) binding.
- Every nonce it issues for a given tag.
- Every (depositAddress, recipientHash, sharedSecret, stealthTag, l2Address)
  tuple.

A gateway compromise therefore deanonymises every past and future deposit
for users registered against it. It does **not** allow theft of L2 funds —
the spending key never leaves the wallet.

### 7.3 Liveness boundary

Both gateway and relayer are trust-for-liveness only. If both go offline:

- New deposit addresses cannot be computed because resolution fails.
- Existing pending deposits cannot be swept by the relayer.
- Anyone with the saved sweep params can call `factory.deploy(...)`
  themselves and complete the L1 leg; anyone with `(sharedSecret,
  stealthTag, nonce, messageLeafIndex)` can claim on L2.
- Withdrawals can be finalised by anyone — `withdraw(...)` is
  permissionless.

The wallet should retain enough state to self-sweep its own deposits
without the gateway. Today: `viewingKeyNode` reconstructs every ephemeral
key, which gives every nonce's `(sharedSecret, stealthTag, recipientHash,
refundAddress, depositAddress)` deterministically. The pending
self-recovery flow is `scanStealthDeposits`.

### 7.4 Trust assumptions encoded in code

- **Resolver signer key**: a single ECDSA key signs every gateway response.
  Compromise = attacker can redirect deposits to addresses they control.
  Mitigations: rotate via `setSigner`; limit exposure with the
  per-response `expires` timestamp (not via `maxResponseAge`, which is
  unenforced — see §9).
- **Resolver admin**: can rotate signer, gateway URLs, max age, and admin.
  No timelock. Treat as production-critical; consider a multisig.
- **Relayer key**: pays L1 gas. Compromise = attacker can spend the
  relayer's L1 balance via dummy sweeps (every `factory.deploy` costs
  gas). Does not give access to user funds.
- **Postgres**: gateway `IUserStore` is the only place where
  `viewingKeyNodeXpriv` is stored outside the wallet. Encrypt at rest;
  restrict RPC and snapshot access. A read-only DB compromise leaks
  past+future deposit linkability for affected users.

---

## 8. Operational Runbook

### 8.1 Deployment order

1. Deploy `ObsidionTokenPortal` (out of scope for this spec).
2. Deploy `StealthDepositFactory` (no constructor args).
3. Deploy `ObsidionStealthResolver(signer, gatewayURLs, maxResponseAge)`.
4. ENS registry: own the parent name (e.g. `zk.obsidion.eth`),
   `setResolver` to the resolver address. Wildcards under it resolve via
   ENSIP-10 — no per-user registry entries.
5. Start PostgreSQL for both gateway and relayer; run their migrations.
6. Start the relayer with `factoryAddress`, `portalAddress`, `tokenAddress`,
   `l2BridgeAddress`, `relayerPrivateKey`, RPC endpoints.
7. Start the gateway with `factoryAddress`, `portalAddress`, `tokenAddress`,
   `signerPrivateKey` (matching the resolver's `signer`),
   `resolverAddress`, `relayerUrl`, `responseTtl`,
   `sweepPollInterval`, `sweepReconcileInterval`, `sweepStaleAfterMs`.
8. Smoke test: register a tag with stealth keys, resolve it via viem
   (`getEnsAddress`), fund the returned address with the configured
   token, confirm the relayer sweeps and claims.

### 8.2 Configuration knobs

| Knob | Component | Purpose |
| --- | --- | --- |
| `sweepPollInterval` | gateway | How often `tick()` checks balances. |
| `sweepReconcileInterval` | gateway | How often `tickReconcile()` checks relayer health. |
| `sweepStaleAfterMs` | gateway | When a `sweeping` job is considered stale. |
| `responseTtl` | gateway | Lifetime of the signed CCIP-Read response. |
| `MAX_CLAIM_ATTEMPTS`, `PER_ATTEMPT_TIMEOUT_MS`, `MIN_FEE_FLOOR` | relayer | L2 claim retry policy. |
| `CLAIM_TIMEOUT_MS` | relayer | Outer timeout for the whole L2 claim phase. |
| `logScanChunkBlocks` | relayer | eth_getLogs window for historical scans (set to 1000+ on paid RPC tiers). |
| `logScanLookbackBlocks` | relayer | Cap on historical recovery scan depth. |

### 8.3 Common failure modes and responses

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Sweep job marks `failed` immediately after `factory.deploy` succeeds, no `DepositToAztec` parsed | Portal auto-paused on registry mismatch — `depositToAztec` returned `(0,0)` without emitting. | Check `paused`/`adminOverride` on the portal. Resolve via `unpause()` or `unpauseAndConfigureNewRollupAddresses(...)` per §2.4; affected `StealthDeposit` contracts may be recoverable via refund address. |
| Withdrawal does not progress to an L1 portal transaction | The portal paused itself. | Check and update the portal as described in the previous row. `withdraw` returns early without an error when paused. |
| Resolver `OffchainLookup` revert reaches client but client gets HTTP error from gateway | Gateway down, or DNS pointing at wrong gateway URL. | Check `gatewayURLs` on the resolver; check gateway health endpoint. |
| Gateway returns `404 user not found` | User registered without stealth keys (one of the four optional fields missing). | Re-register with the full stealth-key bundle. |
| Records remain `pending` | SweepPoller is not running, or the relayer URL is misconfigured. | Restart the gateway; check `relayerUrl`. |
| Records remain `sweeping` | The relayer stopped before recording job completion. | `tickReconcile` should retry after `sweepStaleAfterMs`. If retries are exhausted, the record will be marked `failed`. Investigate manually before starting another attempt. |
| `factory.deploy` reverts ("already deployed") on a new sweep attempt | A prior attempt completed the sweep on-chain. | Expected. `BridgeService.processDeposit` recovers the historical event. If recovery fails, the lookback window is too short for the deposit's age. Increase `logScanLookbackBlocks` and run it again. |
| L2 claim remains in `claiming` for longer than `CLAIM_TIMEOUT_MS` | The L1→L2 message is not yet consumable, or L2 fees are too low. | Check `node.getCurrentMinFees()` against `MIN_FEE_FLOOR`. The retry loop increases fees by `2^attempt`. Increasing `MAX_CLAIM_ATTEMPTS` requires a code change. |
| L2 claim returns `MessageAlreadyNullifiedError` | A previous run included the claim. | Treated as success automatically; job marked `done` with `claimAlreadyNullified=true`. |
| Withdrawal remains on `waitForProvenBlock` | Production proven-block waits routinely take 20–40 min. | Wait. Investigate only after `timeoutSeconds`. |
| Withdrawal returns `done` with `txHash=undefined` | `AlreadyConsumedError` recovery; a prior attempt succeeded. | Funds arrived on L1, but the Etherscan link is unavailable. Verify the recipient balance manually. |

### 8.4 Signer key rotation

1. Generate new key, derive address.
2. Pause registration (operational; no on-chain mechanism).
3. `resolver.setSigner(newAddress)` from admin.
4. Restart gateway with new `signerPrivateKey`.
5. Resume.

There is **no overlap window**: any in-flight CCIP-Read response signed by
the old key fails verification as soon as the on-chain rotation is included.
The TTL on responses bounds the user-visible failure window to
`responseTtl` seconds.

### 8.5 Bytecode rebuild rule

The gateway loads `StealthDeposit` bytecode from the Forge artifact at
startup. Any change to the `StealthDeposit` source, its dependencies, or the
solc version) changes the init-code hash, which changes every CREATE2
address. Procedure:

1. Deploy the contract change.
2. Mark every `pending` stealth record as `failed` (they point at
   addresses that cannot be deployed).
3. Restart gateway and relayer with the new artifact.

There is no current automation for step 2 — it's a manual SQL operation.
This is a known gap (§9).

---

## 9. Known differences from the target

These differences exist in the deployed implementation. The target keeps the same structure and
resolves them.

### Resolver

- **`maxResponseAge` is unused.** Stored, settable, but
  `resolveWithProof` enforces freshness via the per-response `expires`
  timestamp signed by the gateway. Either remove the storage slot and
  setter, or change verification to additionally clamp
  `expires - block.timestamp <= maxResponseAge` so on-chain governance
  has a hard upper bound regardless of what the gateway signs.
- **No event emitted on signature failure.** Diagnosis requires running the operation off-chain
  again. Consider an indexed event for failures.
- **No per-token / per-portal scoping.** Today the resolver returns a
  single deposit address; the gateway configuration determines the token. To support
  per-asset addresses or multiple portals, the response shape must
  carry the (token, portal) pair and `StealthDepositFactory.deploy`
  must accept them — already does. The protocol-level question is
  whether the wildcard resolver should branch on the inner call data's
  selector (`addr(bytes32)` vs a custom asset selector).

### L2 Bridge

- **`drip_to_private` is shipped unconditionally.** The function mints
  arbitrary amounts to any caller's private balance with no L1 message.
  Required to start the sandbox, but it is currently in the same source
  file as the production claim path with no `cfg`-style gating. Either
  feature-flag at compile time or move it to a dedicated test bridge.
- **`set_token` has no second-call lock except `PublicImmutable.initialize`'s
  single-initialization semantics.** Treat the post-deployment initialization sequence (deploy
  bridge → deploy token with bridge-as-minter → admin calls `set_token`)
  as part of the deployment runbook (§8.1). Document the failure mode:
  if `set_token` is never called, every claim reverts in `mint_to_private`
  without a clear reported error.
- **`l1_chain_id` and `portal` are immutable.** A chain rename or portal
  redeployment requires a new bridge contract. There is no migration
  path on the L2 side, only the L1 portal's
  `unpauseAndConfigureNewRollupAddresses` for the inverse direction.
- **No event on claim.** The L2 claim is observable via the token's
  `Mint` event but there is no bridge-level event capturing
  `(stealth_tag, nonce, recipient_hash)`. Hard to correlate L2 receipts
  with L1 deposits during incident analysis.

### StealthDeposit / Factory

- **`factory.computeAddress` and `factory.computeSalt` are unused in
  production.** Both gateway (`StealthAddressService`) and relayer
  (`SweepManager`) compute the CREATE2 address purely off-chain, with bytecode loaded from the
  Forge artifact at startup. The on-chain view functions are only
  exercised by the `StealthDeposit` Solidity test, the L1 bridge integration test, and the gateway
  Anvil end-to-end test. These tests
  serve as the on-chain reference that the off-chain
  prediction is asserted against. Decision required: either keep
  them as an on-chain specification and mismatch test for the
  off-chain bytecode, or remove them to shrink the factory and
  rewrite the equivalence tests around `deploy(...) → returned
  address`. Bytecode cost of keeping them is small (pure view
  functions, no storage); the value lost on removal is the cheap
  `eth_call`-based comparison against §8.5 and §9 "Bytecode coupling".
- **No allowlist of callable portals.** `StealthDeposit` accepts any
  `_portal` argument. The factory is the only deployer, so a
  griefer cannot deploy a malicious-portal version at the same address
  (the salt + initcode + factory triple pins the bytecode), but a
  misconfigured gateway could direct deposits at the wrong portal. Add
  a portal allowlist on the factory or hard-code the portal in the
  factory's `deploy` function.
- **`recover` allows any token, any amount.** This is intentional for deposits that cannot complete,
  deposits, but means a mistakenly-sent NFT or a future yield-bearing
  token rebase pre-deploy can be drained by the refund address. This
  is by design; document in user-facing copy that the deposit address
  is single-purpose for the configured ERC20.

### Gateway

- **`registerL2Address` has no in-flight-deposit guard.** A user (or
  client) can rebind the `(taggingPublicKey, rollupId) → l2Address`
  while pending stealth records are still tracked against the old L2
  address. New resolutions use the new address; pending
  resolutions claim to the old one. Not a loss-of-funds risk
  (recovery via the wallet's recovery flow is always available — the
  wallet retains the keys needed to access the old L2 address), but
  the user must open the old wallet to find those deposits and run recovery. Target: gateway exposes
  a "pending records for this tagging key" query; wallet checks
  every L2-address rebind against it; the UI prompts the user to
  process or acknowledge pending deposits before proceeding. See §3.9.
- **`updateTag` retires the old tag with no client-side redirect on
  the resolver path.** Queries for the old name 404 instead of
  resolving via the successor pointer. Intentional today (the
  resolver is intentionally minimal); the wallet handles tag
  successors. Document this in client SDKs.
- **Stealth fields are optional on the user record.** Target: enforce
  all-four-or-none at write time, not at resolve time. Today a partial
  write would let `/register-tag` succeed while `/resolve` continues returning 404.
- **`StealthAddressService.generate` returns more than the route uses.**
  `TODO` in code: narrow to `{ depositAddress }` once the test-only return data is
  reduced.
- **`SweepPoller` is single-tenant in-process.** This is safe while one gateway
  instance runs. If we run multiple, the `tick()` loops will
  double-dispatch to the relayer; the relayer's idempotency relies on
  the deposit-address state being unique per (recipientHash, refund,
  token), which holds, but the gateway-side state will race. Move the
  pending/sweeping queue out-of-process (Postgres advisory lock or
  Redis lease) before scaling out.
- **Funding-log scan capped at ~30 minutes.** A deposit funded while
  the gateway is offline for longer than that loses its
  `fundingFromAddress`. Mobile UI degrades to "from: unknown". Either
  raise the cap (paid RPC tier required) or backfill via a
  reconciliation job.

### Relayer

- **Job state is partially in-memory.** `JobQueue.jobs` and
  `JobQueue.queue` are not persisted; only the `IRelayerStore` row is.
  `recoverIncompleteJobs` rebuilds the in-memory structures correctly
  on startup, but during a run the in-memory copy can differ from
  Postgres if a write succeeds and the in-memory mutation throws (or
  vice-versa). Today the order is "store first, memory second" so
  write failures are observable, but the memory write is not in a
  transaction. Consider using one state store.
- **No relayer-side history persistence beyond active jobs.** `done`
  jobs accumulate in `IRelayerStore` indefinitely. Pruning policy not
  defined.
- **L2 claim retry budget is fixed.** `MAX_CLAIM_ATTEMPTS` does not
  scale with congestion. After exhaustion the only recovery is manual
  re-enqueue; consider an exponential back-off + dead-letter queue.

### Cross-chain hashes

- **Constants are duplicated across three languages** (Solidity, TS,
  Noir). A single canonical layout file generated at build time would
  prevent changes to only some implementations.

### Bytecode coupling

- **Re-deploying `StealthDeposit` makes every `pending` record undeployable.**
  Document an automated procedure to pause new deposits, process pending deposits, redeploy, and replay;
  add a SQL migration template for marking stale records `failed`.

---

## 10. Sequence Diagrams

### 10.1 Successful deposit sequence

```mermaid
sequenceDiagram
    autonumber
    participant W as Wallet (Alice)
    participant ENS as ENS Registry
    participant R as ObsidionStealthResolver
    participant G as ENS Gateway
    participant DB as Gateway DB
    participant Bob as Sender
    participant Tok as ERC20
    participant Rel as Bridge Relayer
    participant F as StealthDepositFactory
    participant SD as StealthDeposit (per-deposit)
    participant P as ObsidionTokenPortal
    participant L2 as L2 Bridge (Noir)

    W->>G: POST /register-tag (tag, keys, sigs)
    G->>DB: INSERT user record

    Bob->>ENS: resolver(namehash)
    ENS-->>Bob: resolver address
    Bob->>R: resolve(name, addr-call)
    R-->>Bob: revert OffchainLookup(urls, callData)
    Bob->>G: GET /:resolver/:callData
    G->>DB: nextNonce(tag), load keys
    G->>G: derive ephemeral, sharedSecret, stealthTag, recipientHash, salt, depositAddress
    G->>DB: INSERT stealth_address (status=pending)
    G-->>Bob: { depositAddress, expires, signature }
    Bob->>R: resolveWithProof(response, extraData)
    R->>R: verify signature, expiry
    R-->>Bob: depositAddress
    Bob->>Tok: transfer(depositAddress, amount)

    loop SweepPoller.tick
        G->>Tok: balanceOf(depositAddress)
    end
    G->>G: capture funding tx details
    G->>Rel: POST /sweep { params }
    Rel->>DB: INSERT job (status=pending)
    Rel-->>G: { jobId, status: pending }

    Rel->>F: deploy(salt, recipientHash, ...)
    F->>SD: new (constructor)
    SD->>Tok: forceApprove(portal, balance)
    SD->>P: depositToAztec(recipientHash, amount)
    P->>P: emit DepositToAztec
    P-->>F: ok
    F-->>Rel: tx hash
    Rel->>Rel: parse DepositToAztec → (amount, leafIndex)
    Rel->>L2: claim_private(recipient, amount, sharedSecret, stealthTag, nonce, leafIndex)
    L2->>L2: verify hashes, consume L1->L2 message, mint to recipient
    L2-->>Rel: receipt
    Rel->>DB: UPDATE job (status=done, result)
    G->>Rel: GET /sweep/:jobId  (reconcile)
    Rel-->>G: { status: done }
    G->>DB: UPDATE stealth_address (status=swept)
```

### 10.2 Successful withdrawal sequence

```mermaid
sequenceDiagram
    autonumber
    participant W as Wallet
    participant L2 as L2 Bridge (Noir)
    participant Rel as Bridge Relayer
    participant N as Aztec Node
    participant O as L1 Outbox
    participant P as ObsidionTokenPortal
    participant Tok as ERC20

    W->>L2: exit_to_l1_private(amount, recipient, ...)
    L2->>L2: burn note, emit L2->L1 message
    L2-->>W: tx receipt (l2TxHash, blockNumber)

    W->>Rel: POST /withdraw {blockNumber, amount, recipient, l2TxHash}
    Rel->>Rel: idempotency check on l2TxHash
    Rel->>Rel: enqueue withdraw job

    loop until proven
        Rel->>N: getProvenBlockNumber()
    end
    Rel->>N: computeL2ToL1MembershipWitness(leaf, l2TxHash)
    N-->>Rel: (epoch, leafIndex, siblingPath)

    Rel->>O: hasMessageBeenConsumedAtEpoch(epoch, leafId)
    alt already consumed
        Rel->>O: getLogs(MessageConsumed, epoch, messageHash)
        O-->>Rel: prior tx hash (or none)
        Rel-->>W: done (txHash optional)
    else not consumed
        Rel->>P: withdraw(recipient, amount, withCaller=false, epoch, leafIndex, path)
        P->>O: outbox.consume(message)
        P->>Tok: safeTransfer(recipient, amount)
        P->>P: emit WithdrawFromAztec
        P-->>Rel: tx hash
        Rel->>O: post-check hasMessageBeenConsumedAtEpoch
        Rel-->>W: done (txHash)
    end
```

---

## Sources

- EIP-3668 (CCIP-Read): off-chain lookup with `OffchainLookup` revert.
- ENSIP-10: wildcard resolution via `IExtendedResolver.resolve`.
- ENSIP-11: chain-id encoding inside derivation paths.
- EIP-5564: stealth address conventions (we reuse the `5564'` purpose).
- EIP-1014: CREATE2.
- EIP-191: personal-sign prefix used by `resolveWithProof`.

Commit `be8b7d0b93cba9646a5e25a6031ea93fdd964d33` contains all components described in this retired document. The implementation links below use that revision.

### zk.money L1 and L2 bridge

- [`ObsidionStealthResolver.sol`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/contracts/ObsidionStealthResolver.sol)
- [`StealthDepositFactory.sol`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/contracts/StealthDepositFactory.sol)
- [`StealthDeposit.sol`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/contracts/StealthDeposit.sol)
- [`ObsidionTokenPortal.sol`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/contracts/ObsidionTokenPortal.sol)
- [`EnrollmentPortal.sol`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/contracts/EnrollmentPortal.sol)
- [CREATE2 helpers](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/src/create2.ts)
- [Stealth derivation and recovery helpers](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/src/stealth.ts)
- [Cross-chain hash helpers](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/src/hash.ts)
- [L1 SDK constants](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/src/constants.ts)
- [`SweepManager`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/src/SweepManager.ts)
- [L2 bridge entry points](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/contracts/contracts/token_bridge/src/main.nr)
- [L2 cross-chain hash helpers](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/contracts/contracts/token_bridge/src/content_hash.nr)
- [L2 bridge configuration](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/contracts/contracts/token_bridge/src/config.nr)

### zk.money ENS gateway

- [`registerTag` route](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/routes/registerTag.ts)
- [`resolve` route](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/routes/resolve.ts)
- [`updateTag` route](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/routes/updateTag.ts)
- [`StealthAddressService`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/services/StealthAddressService.ts)
- [`SigningService`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/services/SigningService.ts)
- [`SweepPoller`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/services/SweepPoller.ts)
- [`IUserStore`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/stores/IUserStore.ts) and [`PgUserStore`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/stores/PgUserStore.ts)
- [`IStealthAddressStore`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/stores/IStealthAddressStore.ts) and [`PgStealthAddressStore`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/stores/PgStealthAddressStore.ts)
- [Registration verification helpers](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/utils/register.ts)
- [DNS name parsing](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/utils/dnsName.ts)

### zk.money bridge relayer

- [`BridgeService`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/BridgeService.ts)
- [`JobQueue`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/JobQueue.ts)
- [`L1Withdrawer`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/L1Withdrawer.ts)
- [`L2Claimer`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/L2Claimer.ts)
- [Relayer job workers](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/jobWorkers.ts)
- [Incomplete-job recovery](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/recoverIncompleteJobs.ts)
- [Relayer request schemas](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/validation/schemas.ts)
- [`IRelayerStore`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/db/IRelayerStore.ts) and [`PgRelayerStore`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/bridge-relayer/src/db/PgRelayerStore.ts)

### Tests and related documentation

- [`StealthDeposit` Solidity tests](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/test/StealthDeposit.t.sol)
- [L1 bridge integration tests](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/test/integration.test.ts)
- [ENS gateway Anvil end-to-end tests](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/test/e2e-anvil.test.ts)
- [Decommission record](./DECOMMISSIONED.md)
- [Sepolia ENS and CCIP-Read deployment notes](./ens-resolution.md)
- [TEE signer operator runbook](./tee-operations.md)
