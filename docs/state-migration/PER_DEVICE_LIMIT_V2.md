# Per-Device Registration & Withdrawal Limits — V2

Last updated: 2026-03-17

> **Status**: Working draft. Evolving from V1 exploration into a more concrete spec. Part I is the
> design spec; Part II records open discussions, attack analysis, and unresolved questions.

---

## Table of contents

### Part I — Design Spec

- [1. Motivation](#1-motivation)
- [2. Apple DeviceCheck primer](#2-apple-devicecheck-primer)
- [3. Apple App Attest primer](#3-apple-app-attest-primer)
- [4. Key hierarchy](#4-key-hierarchy)
- [5. Registration flow](#5-registration-flow)
- [6. L1 portal changes](#6-l1-portal-changes)
- [7. Withdrawal flow](#7-withdrawal-flow)
- [8. Phone loss and recovery](#8-phone-loss-and-recovery)
- [9. Global reset via DeviceCheck timestamp](#9-global-reset-via-devicecheck-timestamp)
- [10. What gets removed (vs attested ledger design)](#10-what-gets-removed-vs-attested-ledger-design)

### Part II — Discussion & Open Questions

- [12. Security model and tradeoffs](#12-security-model-and-tradeoffs)
- [13. Device farming attacks](#13-device-farming-attacks)
- [14. Mitigating device farming](#14-mitigating-device-farming)
- [15. Server as trust bottleneck](#15-server-as-trust-bottleneck)
- [16. `tpk_m` privacy on L1](#16-tpk_m-privacy-on-l1)
- [17. Variant B+ — Progressive slots with full privacy (alternative)](#17-variant-b--progressive-slots-with-full-privacy-alternative)
- [18. Withdrawal limit exhaustion](#18-withdrawal-limit-exhaustion)
- [19. L2 composability loss](#19-l2-composability-loss)
- [20. Jailbreak and DeviceCheck bypass risks](#20-jailbreak-and-devicecheck-bypass-risks)
- [21. Android](#21-android)
- [22. Contingency: App Store delisting](#22-contingency-app-store-delisting)

---

# Part I — Design Spec

---

## 1. Motivation

The attested ledger design (see `ATTESTED_PORTAL_AND_LEDGER.md`) provides defense-in-depth against
L2 soundness bugs by requiring per-transfer ECDSA P256 receipts, sender-change signatures,
conservation audits, and a two-balance provenance model. This is thorough but extremely complex:

- Custom Noir contract with capsule-loaded receipts and sender events
- 171-byte signed payloads on every transfer
- On-device AttestedLedger with annotation, reconciliation, reorg rollback
- Dual-balance model
- Paylink escrow provenance layer on top

**This document explores a simpler alternative**: remove all per-transfer assertions and the entire
attested ledger provenance layer. Instead, use Apple DeviceCheck to enforce
one-registration-per-device and impose per-user withdrawal limits on the L1 portal. The tradeoff is
accepting L2 soundness risk (notes are notes — no provenance) but bounding the blast radius via
withdrawal caps.

**What we gain**: ~10x reduction in complexity. No capsule signing, no receipt system, no
conservation audits, no two-balance model. Standard token contract. Faster shipping. Fewer bugs in
our own protection layer.

**What we lose**: Defense-in-depth against L2 soundness bugs. If soundness breaks, attacker can
fabricate notes and withdraw up to the per-device limit for each registered device they control.

---

## 2. Apple DeviceCheck primer

[Apple Documentation](https://developer.apple.com/documentation/devicecheck/accessing-and-modifying-per-device-data)

DeviceCheck provides two bits of server-side state per physical device, per Apple developer team.
The app never receives a device identifier — only a temporary opaque token that Apple can resolve
internally.

### How it works

1. App calls `DCDevice.current.generateToken()` → receives an opaque, single-use, base64 token.
2. App sends token to our server.
3. Our server calls Apple's server-to-server API (authenticated via JWT signed with our Apple
   developer key):
   - **Query**: `POST https://api.devicecheck.apple.com/v1/query_two_bits`
   - **Update**: `POST https://api.devicecheck.apple.com/v1/update_two_bits`
   - Payload: `{ device_token, timestamp, transaction_id, bit0?, bit1? }`
4. Apple resolves the token to a device, returns/updates the bits.

### Key properties

| Property              | Behavior                                                                    |
| --------------------- | --------------------------------------------------------------------------- |
| Bit persistence       | Survives app uninstall, factory reset, "Erase All Content", device transfer |
| Scope                 | Per developer team — shared across ALL apps under the same team             |
| Device identification | None exposed. Token is opaque and ephemeral.                                |
| Simulator support     | No — physical devices only                                                  |
| Bits available        | Exactly 2 booleans                                                          |
| Timestamp             | Apple returns `last_update_time` with each query                            |

### Our bit allocation

| Bit  | Meaning                        |
| ---- | ------------------------------ |
| bit0 | `true` = device has registered |
| bit1 | Reserved for future use        |

---

## 3. Apple App Attest primer

App Attest (part of the DeviceCheck framework, iOS 14+) proves that a request came from a
legitimate, unmodified copy of our app running on genuine Apple hardware.

### Two-phase model

1. **Attestation** (one-time, at registration): The app generates a Secure Enclave P-256 key pair
   and requests an attestation object from Apple. This contains a certificate chain rooted at
   Apple's CA that binds the key to our app's bundle ID and the device hardware. Server verifies the
   chain.

2. **Assertion** (per-request): The attested key signs a payload. Server verifies the signature
   against the registered public key. Includes a monotonic counter for replay protection.

### What it does and does not guarantee

| Guarantee                                   | Provided?                             |
| ------------------------------------------- | ------------------------------------- |
| App binary is unmodified (our code)         | Yes                                   |
| Request comes from genuine Apple hardware   | Yes                                   |
| Device is not jailbroken                    | **No** — rootless jailbreaks can pass |
| Runtime is not hooked/swizzled              | **No**                                |
| Multiple "virtual devices" can't be spoofed | **Unclear** — active cat-and-mouse    |

We use App Attest **only at registration time** to raise the bar for device farming. It is not used
per-transfer or per-withdrawal.

---

## 4. Key hierarchy

```
Master Secret Key (stored in Apple Keychain, recoverable via iCloud/seed)
  └── Aztec key set
        ├── tpk_m (master tagging public key) ← reused as withdrawal registration key
        ├── ivsk, ovsk, tsk, ...
        └── Aztec address (derived from protocol keys including tpk_m)
```

**We reuse `tpk_m` (the master tagging public key) as the per-device registration identifier.** The
Aztec protocol does not currently use `tpk_m` for anything, so we repurpose it as the key registered
on the L1 portal for withdrawal authorization. No additional key derivation is needed.

Since `tpk_m` is a Grumpkin point (BN254-native), the ZK proof of knowledge at withdrawal time is
cheap — simple Poseidon2 hash + scalar multiplication, no expensive non-native arithmetic.

---

## 5. Registration flow

```
┌──────────┐     ┌──────────┐     ┌───────────────┐     ┌──────────┐
│  Device   │     │  Server  │     │ Apple DevChk  │     │ L1 Portal│
└────┬─────┘     └────┬─────┘     └──────┬────────┘     └────┬─────┘
     │                 │                   │                   │
     │ 1. Generate master key, derive Aztec keys (incl. tpk_m) │
     │ 2. DCDevice.generateToken()         │                   │
     │ 3. App Attest: generate SE key,     │                   │
     │    request attestation              │                   │
     │ 4. SE key signs (device_token +     │                   │
     │    tpk_m)                           │                   │
     │                 │                   │                   │
     ├─── payload + attestation + sig ────>│                   │
     │                 │                   │                   │
     │                 │ 5. Verify App Attest cert chain       │
     │                 │ 6. Verify assertion sig               │
     │                 │                   │                   │
     │                 ├── query_two_bits ─>│                   │
     │                 │<── {bit0, bit1} ──┤                   │
     │                 │                   │                   │
     │        7. Branch on bit0:           │                   │
     │           ┌─ true: REJECT (already registered)          │
     │           └─ false:                 │                   │
     │              8. Check if tpk_m already in DB            │
     │                 ├─ yes: return success (recovery case)  │
     │                 └─ no:              │                   │
     │                    9. update_two_bits(bit0=true) ──────>│
     │                    10. Server calls register(tpkmHash) ────────>│
     │                 │                   │  11. Verify caller│
     │                 │                   │      == admin     │
     │                 │                   │  12. Store reg    │
     │                 │                   │                   │
     │<── success ─────┤                   │                   │
     └─────────────────┴───────────────────┴───────────────────┘
```

> **Key design decision**: The user never interacts with L1. The server (acting as admin) submits
> the on-chain registration transaction directly. This avoids requiring users to connect an L1 wallet
> or hold ETH for gas — which would be terrible UX for a mobile wallet. The portal's `register()`
> function is `onlyAdmin`, not permissionless.

### Step details

1. Master key generated on first launch, stored in Apple Keychain (iCloud-synced or seed backup).
   Aztec keys derived deterministically, including `tpk_m` which doubles as the registration key.
2. `DCDevice.current.generateToken()` → ephemeral opaque token. Single-use.
3. App Attest attestation requested for a fresh Secure Enclave key. This proves the app is genuine
   and unmodified. The SE key is used only for this registration ceremony.
4. SE key signs `(device_token || tpk_m)` — binds the two together.
5. Server verifies the App Attest attestation certificate chain (Apple root CA → intermediate →
   credential cert → SE public key). Confirms bundle ID matches ours.
6. Server verifies the assertion signature over the payload using the attested SE key.
7. Server queries Apple DeviceCheck for bit0.
8. If bit0 is already true, this device has previously registered. Reject. (See §9 for the
   revocation/re-registration path.)
9. If tpk_m is already in the server's DB (e.g., user recovered master key on a new device
   after the old one was wiped), the key is already registered on-chain. Return success without
   re-registering.
10. Server sets bit0 = true via DeviceCheck API.
11. Server submits `register(tpkmHash)` to the L1 portal directly (server is the portal admin).
    For Variant B+, this also appends the leaf to the Merkle tree.
12. Portal verifies caller is admin, stores registration.
13. Server responds to app with success.

---

## 6. L1 portal changes

Compared to the attested portal design (`AttestedPortal.sol`), the portal is significantly simpler:

### State

```solidity
address public admin;                                 // Server/admin address (registers users, pays gas)
mapping(bytes32 tpkmHash => Registration) public registrations;

struct Registration {
    bool    active;
    uint64  registeredAt;
    uint256 totalWithdrawn;       // Lifetime cumulative (Variant A only)
    uint256 windowWithdrawn;      // Current rolling window cumulative (Variant A only)
    uint64  windowStart;          // Timestamp of current window start (Variant A only)
}

uint256 public perKeyWindowLimit;     // e.g., 2000 USDC per window
uint256 public perKeyLifetimeLimit;   // e.g., 50000 USDC lifetime
uint64  public windowDuration;        // e.g., 30 days
```

### Registration

```solidity
function register(bytes32 tpkmHash) external onlyAdmin;
```

Admin-only. The server calls this directly after verifying App Attest + DeviceCheck — no signature
verification needed on-chain since the caller IS the trusted admin. The user never interacts with L1.
For Variant B+, this also appends `H(tpkmHash, block.timestamp)` to the registration Merkle tree.

See §16 for why exposing `tpkmHash` on L1 is acceptable (Variant A), and §17 for the Merkle
alternative where `tpkmHash` never appears on-chain (Variant B+).

### Withdrawal

```solidity
function withdraw(
    address recipient, uint256 amount,
    Epoch epoch, uint256 leafIndex, bytes32[] calldata path,
    bytes calldata zkProof    // Proves knowledge of secret key behind tpk_m
) external;
```

Steps:

1. Consume L2→L1 Outbox message (same as current design)
2. Verify ZK proof of tpk_m knowledge against registered pubkey hash
3. Check `amount` against rolling window limit and lifetime limit
4. Update `totalWithdrawn`, `windowWithdrawn`, `windowStart` (reset window if expired)
5. Transfer tokens

### What's removed from the current `AttestedPortal.sol`

- No `Enrollment` struct with P-256 pubkey coordinates
- No per-withdrawal P-256 assertion verification
- No enrollment Merkle tree (unless privacy variant — see §16)
- No `usedNonces` for assertion replay
- No `enrolledRoot` snapshots for migration

### Deposits

Unchanged — stealth addresses, storage proofs, sweep bots, same as current design.

---

## 7. Withdrawal flow

```
┌──────────┐                    ┌──────────┐     ┌──────────┐
│  Device   │                    │ L2 Aztec │     │ L1 Portal│
└────┬─────┘                    └────┬─────┘     └────┬─────┘
     │                                │                │
     │ 1. exit_to_l1_private(amount)  │                │
     │ ──────────────────────────────>│                │
     │    (burn tokens + L2→L1 msg)   │                │
     │                                │                │
     │         ... epoch proven on L1 ...              │
     │                                │                │
     │ 2. Generate ZK proof:                           │
     │    "I know sk such that                         │
     │     H(pk(sk)) == registered_hash"               │
     │                                │                │
     │ 3. withdraw(recipient, amount, proof) ─────────>│
     │                                │   4. Consume   │
     │                                │      Outbox msg│
     │                                │   5. Verify ZK │
     │                                │      proof     │
     │                                │   6. Check     │
     │                                │      limits    │
     │                                │   7. Transfer  │
     └────────────────────────────────┴────────────────┘
```

**No P-256 assertion.** No App Attest involved. The ZK proof replaces the assertion — it proves
ownership of the registered tpk_m without revealing it.

> **Open question**: The ZK proof circuit needs to be specified. Since `tpk_m` is on Grumpkin
> (BN254-native), this is a simple Poseidon2 hash + scalar multiplication proof. Estimated cost:
> ~50-100k constraints.

---

## 8. Phone loss and recovery

| Scenario                       | What happens                                                                                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phone lost, Apple ID intact    | Recover master key from iCloud Keychain → same `tpk_m` → register new device → server sees `tpk_m` already in DB → success (no new on-chain registration) |
| Phone lost, seed phrase backup | Restore master key from seed → same flow as above                                                                                                                 |
| Phone lost, no backup          | Funds unrecoverable (same as any self-custodial wallet)                                                                                                           |

The new device's DeviceCheck bit0 is `false` (fresh device), so registration proceeds. The server
detects the tpk_m is already registered and returns success without re-signing.

---

## 9. Global reset via DeviceCheck timestamp

Apple's DeviceCheck query returns a `last_update_time` with each bit query. If we ever need to do a
global reset (e.g., migration to a new system, critical bug in registration logic):

1. Record a "reset epoch" timestamp on the server.
2. When processing new registrations, compare the device's `last_update_time` against the reset
   epoch.
3. If `last_update_time < reset_epoch`, treat bit0 as stale — allow re-registration regardless of
   current bit0 value.
4. Set bit0 = true again after successful re-registration.

This gives us an escape hatch without needing a new Apple developer account. The bits aren't truly
"reset" (Apple still stores them), but our server logic treats pre-reset bits as irrelevant.

---

## 10. What gets removed (vs attested ledger design)

### Removed entirely

| Component                           | Where                                                               |
| ----------------------------------- | ------------------------------------------------------------------- |
| `AttestedLedger` class              | `src/attestedLedger/`                                               |
| Receipt system (sign, verify, pack) | `src/attestedLedger/receipt/`                                       |
| `RecipientEvent` / `SenderEvent`    | Noir contract + TS codec                                            |
| Capsule-loaded receipts             | `encodeTransferCapsule`, `buildTransferCapsule`                     |
| Dual-balance model                  | `computeBalances()`                                                 |
| `PxeDataSource` provenance methods  | `markNoteAuthoritativeByReceipt`, `syncNewNoteAnnotations`          |
| Conservation audits                 | `auditTxConservation`                                               |
| Sender-change annotation            | `markChangeNoteAuthoritativeBySenderEvent`                          |
| Reorg rollback for annotations      | `rollbackToBlock`                                                   |
| Paylink provenance layer            | Part III of attested ledger doc                                     |
| Per-withdrawal P-256 assertions     | Portal + TS assertion builder                                       |
| `AssertionProvider` interface       | Replaced by ZK proof of `tpk_m` knowledge for withdrawal            |
| `BalanceSetReceipt` (custom Noir)   | Standard `BalanceSet` suffices                                      |
| `note_with_randomness.nr` inline    | Caller-provided randomness may still be useful but not for receipts |
| `MigrationBridge.nr` assertion gate | Migration redesigned (see open question below)                      |

### Kept / modified

| Component                | Status                                                                        |
| ------------------------ | ----------------------------------------------------------------------------- |
| Stealth address deposits | Unchanged                                                                     |
| Storage proof claims     | Unchanged                                                                     |
| Sweep bot flow           | Unchanged                                                                     |
| `ObsidionToken` contract | Simplified — standard private transfer, no capsule receipts                   |
| L2→L1 exit               | Unchanged (burn + message)                                                    |
| Portal withdrawal        | Simplified — ZK proof of `tpk_m` + limit check instead of P-256 assertion    |
| Portal registration      | New — server-signed `tpk_m` registration                                      |
| `TokenService`           | Simplified — single balance, no provenance sync                               |

---

# Part II — Discussion & Open Questions

---

## 12. Security model and tradeoffs

### What we're accepting

The attested ledger design said: "We don't trust L2 soundness. Every note must prove its origin."

The per-device limit design says: "We accept L2 soundness risk but cap the blast radius."

| Threat                              | Attested ledger                                | Per-device limit                                            |
| ----------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- |
| L2 soundness bug (fabricated notes) | Blocked — no receipt, no authoritative balance | **Allowed** — attacker can fabricate + withdraw up to limit |
| Damage from soundness bug           | Zero (if receipt system is correct)            | Bounded: `N_devices × per_device_limit`                     |
| Bugs in our own protection layer    | High risk (complex system)                     | **Low risk** (simple system)                                |
| Withdrawal without device           | Blocked (needs assertion)                      | Blocked (needs ZK proof of `tpk_m`)                         |

### Why this tradeoff can make sense for v1

1. The attested ledger is intricate — receipts, sender events, conservation audits, reorg handling,
   two-balance model. Each component is a surface for _our own_ bugs. A bug in the protection layer
   is arguably worse than no protection, because it creates false confidence.
2. Aztec's ZK system is heavily audited. The probability of a soundness bug is low (not zero).
3. Per-device limits bound the worst case. If limits are calibrated conservatively and the TVL is
   modest at launch, the expected loss from a soundness exploit is manageable.
4. We can always layer provenance back on later once the simpler system is battle-tested.

---

## 13. Device farming attacks

The primary attack vector under this design.

### Attack model

Attacker acquires N physical Apple devices, registers each with a unique master key, deposits tokens
to each account on L2 (or exploits L2 soundness to fabricate notes), and withdraws up to the
per-device limit from each.

### Economics

```
attacker_profit = N × per_device_limit - N × device_cost - operational_costs
```

| Per-device limit | Device cost (used iPhone) | Break-even N        | Profit at N=100 |
| ---------------- | ------------------------- | ------------------- | --------------- |
| $2,000           | $300                      | N/A (always profit) | $170,000        |
| $5,000           | $300                      | N/A                 | $470,000        |
| $10,000          | $300                      | N/A                 | $970,000        |

Even with modest limits, the ROI is attractive at scale. **Device farming must be mitigated through
additional mechanisms, not limits alone.**

### Assumptions and nuance

- Attacker needs to actually have funds to withdraw (deposit real tokens or exploit soundness)
- If no soundness bug exists, farming is pointless — attacker deposits X, withdraws X, net zero
- Farming is only profitable if combined with an L2 soundness exploit or some form of double-spend
- The real threat is: soundness bug + device farm = bounded but potentially large loss

---

## 14. Mitigating device farming

No single mitigation is sufficient. The strategy is to stack friction so that the combined cost
exceeds the potential gain.

### 14.1 Time-based rolling limits

Instead of a flat lifetime cap, use a rolling window:

```
per_window_limit  = $2,000 / 30 days
lifetime_limit    = $50,000
```

An attacker with 100 devices gets $200k/month max throughput, but must maintain all devices for
months to approach the lifetime cap. This turns a one-shot attack into an ongoing operational
burden.

**Accelerating limits** (progressive trust):

- Month 1: $500
- Month 3+: $2,000/month
- Month 6+: $5,000/month

Rewards long-term legitimate users. Forces attackers to hold devices for months before meaningful
extraction.

### 14.2 Registration friction

Stack proof-of-personhood signals that are cheap for real users, expensive at scale:

- **Phone number verification (SMS OTP)** at registration. Buying 100 SIMs costs $500-1000 and is
  operationally annoying. Number doesn't need to be stored on-chain — server-side only.
- **Behavioral delay** — require the app to be installed and "active" for N days (e.g., 7 days)
  before registration completes. Farming 100 phones for a week each is meaningfully harder than
  batch-registering in an afternoon.
- **Registration deposit** — require a small L1 deposit (e.g., 0.01 ETH) refundable after a period.
  Directly prices the attack: 100 devices × 0.01 ETH = 1 ETH upfront capital on top of hardware.
- **zkPassport** — ZK proof of passport ownership at registration. Proves the user holds a real
  government-issued passport without revealing identity details. One passport = one registration.
  This is the strongest sybil-resistance signal available — passports are hard to forge and expensive
  to acquire in bulk. Already part of the Obsidion product (zkPassport features exist in the app).

### 14.3 Withdrawal friction

- **Timelock** — 24-48h delay on withdrawals above a threshold (e.g., instant up to $200, 24h delay
  for $200-2000). Gives time to detect anomalies.
- **Scaling fee** — small flat fee on withdrawals, increasing percentage above a threshold. Eats
  into farming ROI.

### 14.4 Detection and response

- **Server-side velocity monitoring** — flag bursts of new registrations from the same IP range,
  geographic cluster, or temporal pattern.
- **On-chain circuit breaker** — portal has an admin-triggerable pause, or automatic pause if total
  withdrawal volume exceeds X in a time window. Standard DeFi safety pattern.
- **DeviceCheck bit is permanent** — if farming is detected, the flagged devices can never
  re-register (bit0 is already true and cannot be reset).

### 14.5 Combined attacker cost model (example)

With all mitigations stacked:

```
Per device:
  Phone:            $300
  SIM:              $10
  Registration deposit: 0.01 ETH (~$30)
  7-day wait:       operational cost
  First month yield: $500 (accelerating limit)

→ Attacker pays ~$340 upfront per device for $500 in the first month.
  ROI: 1.47x in month 1. Only reaches $2k/month at month 3.
  100 devices = $34,000 upfront, $50k month 1, $200k/month at month 3.
```

Whether this is acceptable depends on TVL. If the portal holds $1M, a 100-device farm costing $34k
that takes 3 months to extract $200k/month is detectable and pausable well before it drains the
portal. If the portal holds $100M, the limits need to be paired with stronger identity checks.

---

## 15. Server as trust bottleneck

The server (admin) directly calls `register()` on the portal — the user never touches L1. This is
good UX but means the server's admin key is the gatekeeper for all registrations.

### If the server admin key is compromised

An attacker with the admin key can call `register()` with arbitrary `tpkmHash` values, creating
unlimited registrations and bypassing DeviceCheck entirely. This is a **complete bypass** of
per-device limits.

Note: this is a slightly stronger trust assumption than the previous signature-based design (where
the server signed but the user submitted), because the admin key can act unilaterally on-chain.
However, the previous design had the same effective trust — if the server signed a fraudulent
registration, it would succeed regardless of who submitted it.

### Mitigations

- **Multisig admin** — portal admin is a 2-of-3 multisig. Compromising a single key is insufficient.
  This is the strongest mitigation and is standard practice for DeFi admin keys.
- **Rate limiting** — the server enforces max registrations per hour/day with hard caps and alerts.
- **On-chain registration cap** — portal enforces a max number of new registrations per time period,
  independent of server behavior. Even a compromised admin can only register N keys per window.
- **Timelock on admin actions** — portal could require a delay (e.g., 24h) between registration
  submission and activation. This creates a window to detect and respond.
- **Monitoring + alerting** — detect anomalous registration patterns (volume spikes, unusual timing).

---

## 16. `tpk_m` privacy on L1

### No L2 identity leak

`tpk_m` is part of the Aztec address derivation, but **it is not used visibly anywhere in the
protocol**. It does not appear in note commitments, encrypted logs, nullifiers, or any on-chain L2
data. Without knowing the master secret key, an observer **cannot link `tpkmHash` on L1 to any L2
address or activity**.

What they _cannot_ do:

- Link `tpkmHash` to any L2 address, transaction, or note
- Determine the user's L2 balance
- Correlate registration with any L2 activity

### Cross-withdrawal linkability (the real leak)

What an L1 observer _can_ see with `tpkmHash` in a plain mapping:

- That a hash is registered (a user exists)
- **Which withdrawals came from the same hash** — even if the user exits to multiple different L1
  addresses, the shared `tpkmHash` links them all together
- Total withdrawn amount and timing per hash

This is the meaningful privacy cost. A user who exits to 5 different L1 addresses for operational
privacy (e.g., separating funds across wallets) would have all 5 withdrawals visibly connected by
the same `tpkmHash`. Without `tpkmHash`, an observer would only see 5 independent withdrawals to 5
unrelated addresses.

**Variant B (Merkle privacy)** would fix this: each withdrawal uses a unique nullifier, unlinkable
without the private key. An observer sees N withdrawals but cannot tell if they came from 1 user or
N users.

### Decision: Variant A for v1, but Variant B+ may change the calculus

For v1, **Variant A is the baseline path**:

- Simple `mapping(tpkmHash => Registration)` with rolling window + lifetime limits
- Easy revocation (admin flips `active` flag)
- Simpler ZK circuit (no Merkle membership proof needed)
- `tpkmHash` as public input to the withdrawal proof
- Accept the cross-withdrawal linkability for now

However, **Variant B+ (§17)** proposes moving limit enforcement entirely into the ZK circuit using
progressive time-gated slots. This eliminates cross-withdrawal linkability while preserving
anti-farming properties — potentially making it viable for v1 if circuit costs are acceptable.

---

## 17. Variant B+ — Progressive slots with full privacy (alternative)

### The core idea

Instead of tracking per-user withdrawal totals on-chain (which requires exposing `tpkmHash`), move
**all limit enforcement into the ZK circuit**. The portal stores no per-user state at all — just a
Merkle root of registered users and a set of spent nullifiers.

This is a potential game-changer: it achieves the anti-farming properties of rolling windows (time-
gated extraction) with the full privacy of Variant B (unlinkable withdrawals), without the inflexible
fixed-amount-per-slot constraint.

### How it works

**Registration**: Portal stores an append-only Merkle tree. Each leaf is `H(tpk_m, registered_at)`.
The registration timestamp is embedded in the leaf so the circuit can verify time-based slot
unlocking without any on-chain per-user state.

**Withdrawal**: Each registered user gets `MAX_SLOTS` withdrawal slots. Each slot can be used once,
for up to `per_slot_limit`. Consuming a slot burns a nullifier. Slots unlock progressively based on
time since registration.

```
┌──────────┐                              ┌──────────┐
│  Device   │                              │ L1 Portal│
└────┬─────┘                              └────┬─────┘
     │                                          │
     │ 1. Generate ZK proof:                    │
     │    Private: tpk_m_secret,                │
     │            registered_at,                │
     │            slot_index,                   │
     │            merkle_path                   │
     │    Public:  registered_root,             │
     │            nullifier,                    │
     │            content_hash,                 │
     │            amount,                       │
     │            current_timestamp             │
     │                                          │
     │ 2. withdraw(recipient, amount,           │
     │            nullifier, proof) ──────────>│
     │                                          │ 3. Consume L2→L1
     │                                          │    Outbox msg
     │                                          │ 4. Check nullifier
     │                                          │    not spent
     │                                          │ 5. Verify ZK proof
     │                                          │    against root
     │                                          │ 6. Mark nullifier
     │                                          │    spent
     │                                          │ 7. Transfer tokens
     └──────────────────────────────────────────┘
```

### What the ZK circuit proves

See `withdrawal_circuit_v2.nr` for the full Noir sketch.

**Public inputs** (visible to L1 portal):

| Input               | Purpose                                                        |
| ------------------- | -------------------------------------------------------------- |
| `registered_root`   | Merkle root of all registered users                            |
| `nullifier`         | `H(tpk_m_secret, slot_index)` — unique per (user, slot)       |
| `content_hash`      | Binds proof to the specific L2→L1 exit message                 |
| `amount`            | Withdrawal amount (circuit checks ≤ `per_slot_limit`)         |
| `current_timestamp` | Portal verifies ≈ `block.timestamp`                           |
| `per_slot_limit`    | Max amount per slot (portal-defined constant)                  |

**Private inputs** (hidden from L1):

| Input                 | Purpose                                                     |
| --------------------- | ----------------------------------------------------------- |
| `tpk_m_secret`        | Proves ownership of registered key                          |
| `registered_at`       | Embedded in Merkle leaf; enables time-gating                |
| `slot_index`          | Which slot (0..MAX_SLOTS-1) is being consumed               |
| `merkle_path`         | Sibling hashes for Merkle membership proof                  |
| `merkle_path_indices` | Left/right indicators per level                             |

**Circuit constraints:**

1. `tpk_m = derive(tpk_m_secret)` — key ownership
2. `H(tpk_m, registered_at)` is a leaf in `registered_root` — registration membership
3. `nullifier == H(tpk_m_secret, slot_index)` — deterministic, unlinkable
4. `slot_index < MAX_SLOTS` — lifetime cap
5. `slot_index < max_unlocked_slots(current_timestamp - registered_at)` — time-gating
6. `amount <= per_slot_limit` — per-slot cap

### Progressive slot unlocking schedule

The schedule is hardcoded in the circuit (changing it requires a new circuit + verifier deployment):

| Time since registration | Slots unlocked | Cumulative limit (at $2k/slot) |
| ----------------------- | -------------- | ------------------------------ |
| 0 – 30 days             | 3              | $6,000                         |
| 30 – 90 days            | 6              | $12,000                        |
| 90 – 180 days           | 13             | $26,000                        |
| 180+ days               | 25             | $50,000                        |

This achieves the same anti-farming effect as rolling windows: a freshly registered device farm can
only extract $6k per device in the first month. The attacker must hold all devices for 6+ months to
reach the full $50k/device lifetime cap.

### What the portal sees vs doesn't see

| Observable                    | Variant A | Variant B+ |
| ----------------------------- | --------- | ---------- |
| A user exists (registered)    | Yes       | Yes (leaf in tree) |
| Which user is withdrawing     | Yes (`tpkmHash`) | **No** |
| Link between withdrawals      | Yes (same hash)  | **No** (different nullifiers) |
| Total withdrawn per user      | Yes       | **No** |
| Total withdrawn globally      | Yes       | Yes |
| Number of withdrawals         | Yes       | Yes |

### Privacy properties

- Each withdrawal produces a unique nullifier: `H(tpk_m_secret, slot_index)`
- Without `tpk_m_secret`, nullifiers from the same user are **computationally unlinkable**
- A user who exits to 5 different L1 addresses produces 5 unrelated nullifiers — an observer sees
  5 independent withdrawals with no way to connect them
- The portal never learns which registered user is behind any given withdrawal

### Comparison: Variant A vs Variant B+

| Dimension                | Variant A (mapping)        | Variant B+ (progressive slots) |
| ------------------------ | -------------------------- | ------------------------------ |
| Privacy                  | Cross-withdrawal linkable  | **Fully unlinkable**           |
| Limit model              | Rolling window (flexible)  | Progressive slots (one-time)   |
| Revocation               | Flip a bool                | Hard (see below)               |
| Circuit complexity        | Simpler                    | Merkle proof + time logic      |
| Portal state             | Per-user mapping           | Just root + nullifier set      |
| Anti-farming             | Rolling window             | Progressive unlock (similar)   |
| On-chain gas (portal)    | Storage reads/writes       | Nullifier write only           |

### Revocation in Variant B+

This is the main open problem. Since the portal doesn't know which user a nullifier belongs to, it
cannot selectively block a compromised key. Options:

1. **Blocklist Merkle tree**: Portal maintains a second tree of revoked `H(tpk_m)` values. Circuit
   proves non-membership in the blocklist. Adds ~20k constraints and a second Merkle proof, but
   revocation is just appending to the blocklist.

2. **Epoch-based root rotation**: On revocation, rebuild the registration tree excluding the revoked
   leaf. Circuit proves against the latest root. Expensive for large trees (O(n) rebuild), but clean.

3. **Accept the capped risk**: A compromised key can drain at most `unlocked_slots × per_slot_limit`.
   For a recently registered key that's only $6k. For a 6-month-old key it's $50k. This may be
   acceptable given that compromise is rare and the support/revocation flow (§9) adds friction.

> **Recommendation**: Option 1 (blocklist tree) is likely the best balance. It adds moderate circuit
> complexity but keeps revocation cheap on-chain (just an append).

### When to choose Variant B+ over Variant A

Variant B+ should be preferred if:

- Cross-withdrawal privacy is important to the product (users splitting exits across L1 addresses)
- The one-time slot model is acceptable for normal usage patterns
- The circuit overhead is within proving time budget (estimated: ~200-300k additional constraints
  for Merkle proof + time logic over Variant A)

The slot model is less flexible than rolling windows, but for a wallet where most users withdraw
infrequently, 25 lifetime slots at $2k each ($50k total) is ample. Power users who need more can
register additional devices (intentional multi-device) or request limit increases through the server.

---

## 18. Withdrawal limit exhaustion

### The problem

A legitimate user accumulates an L2 balance exceeding their withdrawal limit. They are stuck — they
can see and spend their tokens on L2, but they can't exit to L1 beyond the cap.

### Mitigation strategies

**Client-side guardrails:**

- When receiving a transfer, warn the user if the incoming amount would push their total L2 balance
  beyond their remaining withdrawal capacity.
- When sending to another Obsidion user, warn the sender if the recipient's known balance is
  approaching their limit. (This requires the sender to know the recipient's approximate balance,
  which may not be feasible in a privacy-preserving system.)
- Display "withdrawable balance" prominently alongside "total balance" so users always know their
  limit headroom.

**Protocol-level options:**

- Limit increases over time (accelerating limits — see §14.1). Long-term users naturally get higher
  ceilings.
- "Limit increase request" flow — user provides additional identity verification to the server,
  server increases their per-key limit on-chain. This is a centralized escape valve.
- Multiple withdrawal keys — a user could register multiple devices, each with its own limit. Their
  total withdrawal capacity is the sum. This is intentional multi-device support, not farming.

> **Key UX principle**: The wallet should make the withdrawal limit constantly visible and guide
> users away from accumulating beyond it. The limit should feel like a feature ("your funds are
> protected up to X") not a trap.

---

## 19. L2 composability loss

### The tradeoff

In the attested ledger design, any L2 contract could theoretically verify note provenance (receipts
are on-chain encrypted events). In the per-device-limit design, there is no on-chain provenance
signal — all notes are equal.

**What this means:**

- No programmatic way for L2 DeFi contracts to distinguish legitimate from fabricated notes
- If Obsidion tokens interact with other L2 protocols (DEXs, lending), those protocols cannot filter
  by provenance

**Why this is acceptable for v1:**

- There is no L2 DeFi ecosystem on Aztec yet
- Obsidion tokens are primarily used for transfers and payments, not DeFi composability
- If L2 DeFi emerges, provenance can be layered back as an optional feature

This is a conscious tradeoff: we gain simplicity now, and the door to provenance remains open for
later.

---

## 20. Jailbreak and DeviceCheck bypass risks

### The concern

App Attest checks app integrity but **does not reliably detect all jailbreaks**. Rootless jailbreaks
(e.g., Dopamine) can pass App Attest checks. A jailbroken device could potentially:

- Manipulate `DCDevice.generateToken()` to produce tokens that resolve to "different" devices
- Register multiple tpk_ms from a single physical device
- Collapse the per-device-limit model entirely

### How serious is this?

- This is an **active cat-and-mouse** between Apple and jailbreak developers
- The ad-fraud industry deals with this exact problem — device farms with spoofed identities
- Apple continuously patches bypasses, but there is always a window of vulnerability

### Mitigations

The device farming mitigations (§14) apply here too — they're defense in depth:

- Even if DeviceCheck is bypassed, phone number verification still requires unique SIMs
- Behavioral delay still requires maintaining the jailbroken state for days
- Registration deposit still costs real money per "virtual device"
- Velocity monitoring can detect patterns (many registrations from similar network fingerprints)

The key insight: **don't rely on DeviceCheck alone**. It's one layer in a stack.

---

## 21. Android

DeviceCheck is iOS-only. Google's equivalent is the
[Play Integrity API](https://developer.android.com/google/play/integrity), which provides similar
device attestation but with different trust properties and API surface.

**For v1: Android is not in scope.** The mobile app targets iOS only (iOS 15.1+). Android support
would require a parallel registration path with Play Integrity, which is a separate design effort.

Flagging this as future architectural debt — the per-device limit scheme is inherently
platform-specific and will need platform-specific implementations.

---

## 22. Contingency: App Store delisting

If Apple delists the app, the mobile client becomes unavailable. A **web-based exit UI** allows
already-registered users to withdraw their funds. No new registrations, deposits, or transfers —
exit only.

The web UI requires:

1. Master secret key input (recovery kit download or passkey via WebAuthn `user_handle` / iCloud)
2. Derive `tpk_m` from master secret
3. Generate UltraHonk withdrawal proof in-browser (bb.js WASM)
4. User connects any L1 wallet (e.g., MetaMask) to submit `withdraw()` to the portal

**No portal changes needed.** The contract doesn't know or care where the proof was generated. Same
registration, same limits, same verification. The web UI is a thin frontend that wraps proof
generation and tx submission.

Users who were not registered before delisting cannot register (DeviceCheck/App Attest unavailable)
and cannot exit. This is an inherent limitation of depending on Apple's platform for registration.
Mitigation: encourage early registration during onboarding so the on-chain record exists before any
potential delisting event.
