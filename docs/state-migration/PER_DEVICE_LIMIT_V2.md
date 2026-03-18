# Per-Device Registration & Withdrawal Limits — V2

Last updated: 2026-03-18

---

## Table of contents

### Part I — Design Spec

- [1. Motivation](#1-motivation)
- [2. Apple DeviceCheck primer](#2-apple-devicecheck-primer)
- [3. Apple App Attest primer](#3-apple-app-attest-primer)
- [4. Registration flow](#4-registration-flow)
- [5. L1 portal changes](#5-l1-portal-changes)
- [6. Withdrawal flow](#6-withdrawal-flow)
- [7. Phone loss and recovery](#7-phone-loss-and-recovery)
- [8. Global reset via DeviceCheck timestamp](#8-global-reset-via-devicecheck-timestamp)
- [9. What gets removed (vs attested ledger design)](#9-what-gets-removed-vs-attested-ledger-design)

### Part II — Discussion & Open Questions

- [10. Security model and tradeoffs](#10-security-model-and-tradeoffs)
- [11. Device farming attacks](#11-device-farming-attacks)
- [12. Mitigating device farming](#12-mitigating-device-farming)
- [13. Server as trust bottleneck](#13-server-as-trust-bottleneck)
- [14. `tpk_m` privacy on L1](#14-tpk_m-privacy-on-l1)
- [15. Variant B+ — Progressive slots with full privacy](#15-variant-b-progressive-slots-with-full-privacy)
- [16. Withdrawal limit exhaustion](#16-withdrawal-limit-exhaustion)
- [17. Jailbreak and DeviceCheck bypass risks](#17-jailbreak-and-devicecheck-bypass-risks)
- [18. Android](#18-android)
- [19. Contingency: App Store delisting](#19-contingency-app-store-delisting)

### Appendices

- [A. DeviceLimitPortal.sol (sketch)](#a-devicelimitportalsol-sketch)
- [B. withdrawal_circuit_v2.nr (Variant B+ Noir sketch)](#b-withdrawal_circuit_v2nr-variant-b-noir-sketch)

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

## 4. Registration flow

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
> the on-chain registration transaction directly. This avoids requiring users to connect an L1
> wallet or hold ETH for gas — which would be terrible UX for a mobile wallet. The portal's
> `register()` function is `onlyAdmin`, not permissionless.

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
8. If bit0 is already true, this device has previously registered. Reject.
9. If tpk_m is already in the server's DB (e.g., user recovered master key on a new device after the
   old one was wiped), the key is already registered on-chain. Return success without
   re-registering.
10. Server sets bit0 = true via DeviceCheck API.
11. Server submits `register(tpkmHash)` to the L1 portal directly (server is the portal admin). For
    Variant B+, this also appends the leaf to the Merkle tree.
12. Portal verifies caller is admin, stores registration.
13. Server responds to app with success.

---

## 5. L1 portal changes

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
verification needed on-chain since the caller IS the trusted admin. The user never interacts with
L1. For Variant B+, this also appends `H(tpkmHash, block.timestamp)` to the registration Merkle
tree.

See §14 for why exposing `tpkmHash` on L1 is acceptable (Variant A), and §15 for the Merkle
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
- No enrollment Merkle tree (unless privacy variant — see §14)
- No `usedNonces` for assertion replay
- No `enrolledRoot` snapshots for migration

### Deposits

Unchanged — stealth addresses, storage proofs, sweep bots, same as current design.

See [Appendix A](#a-devicelimitportalsol-sketch) for the full portal contract sketch.

---

## 6. Withdrawal flow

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

See [Appendix B](#b-withdrawal_circuit_v2nr-variant-b-noir-sketch) for the Variant B+ Noir circuit
sketch.

---

## 7. Phone loss and recovery

| Scenario                       | What happens                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phone lost, Apple ID intact    | Recover master key from iCloud Keychain → same `tpk_m` → register new device → server sees `tpk_m` already in DB → success (no new on-chain registration) |
| Phone lost, seed phrase backup | Restore master key from seed → same flow as above                                                                                                         |
| Phone lost, no backup          | Funds unrecoverable (same as any self-custodial wallet)                                                                                                   |

The new device's DeviceCheck bit0 is `false` (fresh device), so registration proceeds. The server
detects the tpk_m is already registered and returns success without re-signing.

---

## 8. Global reset via DeviceCheck timestamp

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

## 9. What gets removed (vs attested ledger design)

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

| Component                | Status                                                                    |
| ------------------------ | ------------------------------------------------------------------------- |
| Stealth address deposits | Unchanged                                                                 |
| Storage proof claims     | Unchanged                                                                 |
| Sweep bot flow           | Unchanged                                                                 |
| `ObsidionToken` contract | Simplified — standard private transfer, no capsule receipts               |
| L2→L1 exit               | Unchanged (burn + message)                                                |
| Portal withdrawal        | Simplified — ZK proof of `tpk_m` + limit check instead of P-256 assertion |
| Portal registration      | New — admin-only `tpk_m` registration                                     |
| `TokenService`           | Simplified — single balance, no provenance sync                           |

---

# Part II — Discussion & Open Questions

---

## 10. Security model and tradeoffs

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

## 11. Device farming attacks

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

## 12. Mitigating device farming

No single mitigation is sufficient. The strategy is to stack friction so that the combined cost
exceeds the potential gain.

### 12.1 Time-based rolling limits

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

### 12.2 Registration friction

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
  This is the strongest sybil-resistance signal available — passports are hard to forge and
  expensive to acquire in bulk. Already part of the Obsidion product (zkPassport features exist in
  the app).

### 12.3 Withdrawal friction

- **Timelock** — 24-48h delay on withdrawals above a threshold (e.g., instant up to $200, 24h delay
  for $200-2000). Gives time to detect anomalies.
- **Scaling fee** — small flat fee on withdrawals, increasing percentage above a threshold. Eats
  into farming ROI.

### 12.4 Detection and response

- **Server-side velocity monitoring** — flag bursts of new registrations from the same IP range,
  geographic cluster, or temporal pattern.
- **On-chain circuit breaker** — portal has an admin-triggerable pause, or automatic pause if total
  withdrawal volume exceeds X in a time window. Standard DeFi safety pattern.
- **DeviceCheck bit is permanent** — if farming is detected, the flagged devices can never
  re-register (bit0 is already true and cannot be reset).

### 12.5 Combined attacker cost model (example)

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

## 13. Server as trust bottleneck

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
- **Monitoring + alerting** — detect anomalous registration patterns (volume spikes, unusual
  timing).

---

## 14. `tpk_m` privacy on L1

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

### Two options under consideration

**Variant A** (simple mapping):

- `mapping(tpkmHash => Registration)` with rolling window + lifetime limits
- Simpler ZK circuit (no Merkle membership proof needed)
- `tpkmHash` as public input to the withdrawal proof
- Accepts cross-withdrawal linkability

**Variant B+** (progressive slots with full privacy — see §15):

- All limit enforcement in the ZK circuit, no per-user state on-chain
- Portal only stores Merkle root + spent nullifiers
- Fully unlinkable withdrawals
- Progressive time-gated slot unlocking (same anti-farming properties)

Both are viable. The choice depends on how much cross-withdrawal privacy matters vs circuit
complexity budget. See §15 for the full Variant B+ design.

---

## 15. Variant B+ — Progressive slots with full privacy

### The core idea

Instead of tracking per-user withdrawal totals on-chain (which requires exposing `tpkmHash`), move
**all limit enforcement into the ZK circuit**. The portal stores no per-user state at all — just a
Merkle root of registered users and a set of spent nullifiers.

This achieves the anti-farming properties of rolling windows (time-gated extraction) with full
privacy (unlinkable withdrawals).

### How it works

**Registration**: Portal stores an append-only Merkle tree. Each leaf is `H(tpk_m, registered_at)`.
The registration timestamp is embedded in the leaf so the circuit can verify time-based slot
unlocking without any on-chain per-user state.

**Withdrawal**: Each registered user gets `MAX_SLOTS` withdrawal slots. Each slot can be used once,
for up to `per_withdraw_limit`. Consuming a slot burns a nullifier. Slots unlock progressively based
on time since registration.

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

See [Appendix B](#b-withdrawal_circuit_v2nr-variant-b-noir-sketch) for the full Noir sketch.

**Public inputs** (visible to L1 portal):

| Input                 | Purpose                                                 |
| --------------------- | ------------------------------------------------------- |
| `registered_root`     | Merkle root of all registered users                     |
| `nullifier`           | `H(tpk_m_secret, slot_index)` — unique per (user, slot) |
| `content_hash`        | Binds proof to the specific L2→L1 exit message          |
| `amount`              | Withdrawal amount                                       |
| `current_timestamp`   | Portal verifies ≈ `block.timestamp`                     |
| `per_withdraw_limit`  | Max per withdrawal (global config on portal)            |
| `max_slots`           | Lifetime slot cap (global config on portal)             |
| `schedule_thresholds` | Elapsed-time thresholds for unlocking (global config)   |
| `schedule_slots`      | Cumulative slots unlocked per tier (global config)      |

**Private inputs** (hidden from L1):

| Input                | Purpose                                       |
| -------------------- | --------------------------------------------- |
| `tpk_m_secret`       | Proves ownership of registered key            |
| `registered_at`      | Embedded in Merkle leaf; enables time-gating  |
| `slot_index`         | Which slot (0..max_slots-1) is being consumed |
| `membership_witness` | MembershipWitness (leaf_index + sibling_path) |

**Circuit constraints:**

1. `tpk_m = derive(tpk_m_secret)` — key ownership
2. `H(tpk_m, registered_at)` is a leaf in `registered_root` — registration membership
3. `nullifier == H(tpk_m_secret, slot_index)` — deterministic, unlinkable
4. `slot_index < max_slots` — lifetime cap
5. `slot_index < max_unlocked_slots(current_timestamp - registered_at)` — time-gating
6. `amount <= per_withdraw_limit` — per-withdrawal cap

### Progressive slot unlocking schedule

The schedule is stored on the portal contract and passed as public inputs to the circuit. Updating
the schedule does not require redeploying the circuit or verifier — only the on-chain config values
change. The number of tiers (4) is fixed at compile time.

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

| Observable                 | Variant A        | Variant B+                    |
| -------------------------- | ---------------- | ----------------------------- |
| A user exists (registered) | Yes              | Yes (leaf in tree)            |
| Which user is withdrawing  | Yes (`tpkmHash`) | **No**                        |
| Link between withdrawals   | Yes (same hash)  | **No** (different nullifiers) |
| Total withdrawn per user   | Yes              | **No**                        |
| Total withdrawn globally   | Yes              | Yes                           |
| Number of withdrawals      | Yes              | Yes                           |

### Privacy properties

- Each withdrawal produces a unique nullifier: `H(tpk_m_secret, slot_index)`
- Without `tpk_m_secret`, nullifiers from the same user are **computationally unlinkable**
- A user who exits to 5 different L1 addresses produces 5 unrelated nullifiers — an observer sees 5
  independent withdrawals with no way to connect them
- The portal never learns which registered user is behind any given withdrawal

### Comparison: Variant A vs Variant B+

| Dimension             | Variant A (mapping)       | Variant B+ (progressive slots) |
| --------------------- | ------------------------- | ------------------------------ |
| Privacy               | Cross-withdrawal linkable | **Fully unlinkable**           |
| Limit model           | Rolling window (flexible) | Progressive slots (one-time)   |
| Revocation            | Flip a bool               | Hard (see below)               |
| Circuit complexity    | Simpler                   | Merkle proof + time logic      |
| Portal state          | Per-user mapping          | Just root + nullifier set      |
| Anti-farming          | Rolling window            | Progressive unlock (similar)   |
| On-chain gas (portal) | Storage reads/writes      | Nullifier write only           |

### Revocation in Variant B+

This is the main open problem. Since the portal doesn't know which user a nullifier belongs to, it
cannot selectively block a compromised key. Options:

1. **Blocklist Merkle tree**: Portal maintains a second tree of revoked `H(tpk_m)` values. Circuit
   proves non-membership in the blocklist. Adds ~20k constraints and a second Merkle proof, but
   revocation is just appending to the blocklist.

2. **Epoch-based root rotation**: On revocation, rebuild the registration tree excluding the revoked
   leaf. Circuit proves against the latest root. Expensive for large trees (O(n) rebuild), but
   clean.

3. **Accept the capped risk**: A compromised key can drain at most
   `unlocked_slots × per_slot_limit`. For a recently registered key that's only $6k. For a
   6-month-old key it's $50k. This may be acceptable given that compromise is rare and the slots cap
   the damage.

> **Recommendation**: Option 1 (blocklist tree) is likely the best balance. It adds moderate circuit
> complexity but keeps revocation cheap on-chain (just an append).

### Decision factors

| Factor                         | Favors A | Favors B+                |
| ------------------------------ | -------- | ------------------------ |
| Cross-withdrawal privacy       |          | x                        |
| Simpler portal contract        | x        |                          |
| Simpler ZK circuit             | x        |                          |
| Flexible limit model (rolling) | x        |                          |
| No per-user on-chain state     |          | x                        |
| Lower L1 gas per withdrawal    |          | x (nullifier write only) |

For either variant, 25 lifetime slots at $2k each ($50k total) is ample for most users. Power users
who need more can register additional devices (intentional multi-device) or request limit increases
through the server.

---

## 16. Withdrawal limit exhaustion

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

- Limit increases over time (accelerating limits — see §12.1). Long-term users naturally get higher
  ceilings.
- "Limit increase request" flow — user provides additional identity verification to the server,
  server increases their per-key limit on-chain. This is a centralized escape valve.
- Multiple withdrawal keys — a user could register multiple devices, each with its own limit. Their
  total withdrawal capacity is the sum. This is intentional multi-device support, not farming.

> **Key UX principle**: The wallet should make the withdrawal limit constantly visible and guide
> users away from accumulating beyond it. The limit should feel like a feature ("your funds are
> protected up to X") not a trap.

---

## 17. Jailbreak and DeviceCheck bypass risks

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

The device farming mitigations (§12) apply here too — they're defense in depth:

- Even if DeviceCheck is bypassed, phone number verification still requires unique SIMs
- Behavioral delay still requires maintaining the jailbroken state for days
- Registration deposit still costs real money per "virtual device"
- Velocity monitoring can detect patterns (many registrations from similar network fingerprints)

The key insight: **don't rely on DeviceCheck alone**. It's one layer in a stack.

---

## 18. Android

DeviceCheck is iOS-only. Google's equivalent is the
[Play Integrity API](https://developer.android.com/google/play/integrity), which provides similar
device attestation but with different trust properties and API surface.

**For v1: Android is not in scope.** The mobile app targets iOS only (iOS 15.1+). Android support
would require a parallel registration path with Play Integrity, which is a separate design effort.

Flagging this as future architectural debt — the per-device limit scheme is inherently
platform-specific and will need platform-specific implementations.

---

## 19. Contingency: App Store delisting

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

---

# Appendices

---

## A. DeviceLimitPortal.sol (sketch)

Both Variant A and Variant B+ `withdraw` functions are included for comparison. In production, only
one variant would be deployed.

```solidity
// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title DeviceLimitPortal
 * @notice L1 portal with per-device withdrawal limits instead of per-transfer assertions.
 *
 * @dev Two variants of withdraw are provided for evaluation:
 *
 *   Variant A — Simple mapping
 *     `registrations[tpkmHash]` stores limits directly.
 *     The tpk_m hash is a public input to the ZK proof, so the portal can look it up.
 *     Pro: simple. Con: tpk_m hash is visible on-chain per withdrawal → privacy leak.
 *
 *   Variant B — Merkle privacy
 *     Portal stores only a Merkle root of all registered keys.
 *     The ZK proof includes tpk_m as a private input + Merkle membership proof.
 *     Withdrawal tracking uses nullifier-based "slots" so the portal never sees the key.
 *     Pro: tpk_m never appears on-chain. Con: more complex, fixed withdrawal slot model.
 *
 *   Both variants share the same registration flow and deposit logic.
 *   The withdraw functions are named withdrawA / withdrawB so both can coexist for review.
 */
contract DeviceLimitPortal {
    using SafeERC20 for IERC20;

    // ═══════════════════════════════════════════════════════════════════
    //  Events
    // ═══════════════════════════════════════════════════════════════════

    event Registered(bytes32 indexed tpkmHash);
    event WithdrawFromAztec(address indexed recipient, uint256 amount);
    event AdminTransferred(address indexed prev, address indexed next);
    event LimitsUpdated(uint256 windowLimit, uint256 lifetimeLimit, uint64 windowDuration);

    // ═══════════════════════════════════════════════════════════════════
    //  Errors
    // ═══════════════════════════════════════════════════════════════════

    error AlreadyInitialized();
    error NotInitialized();
    error NotAdmin();
    error AlreadyRegistered();
    error NotRegistered();
    error WindowLimitExceeded();
    error LifetimeLimitExceeded();
    error InvalidZkProof();
    error NullifierAlreadyUsed();

    // ═══════════════════════════════════════════════════════════════════
    //  Types
    // ═══════════════════════════════════════════════════════════════════

    /// @notice Registration record for Variant A (simple mapping).
    struct Registration {
        uint64 registeredAt;        // 0 = not registered
        uint256 totalWithdrawn;
        uint256 windowWithdrawn;
        uint64 windowStart;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Immutables / constants
    // ═══════════════════════════════════════════════════════════════════

    /// @dev Merkle tree height for Variant B registration tree. 2^20 ≈ 1M registrations.
    uint256 public constant REG_TREE_HEIGHT = 20;

    // ═══════════════════════════════════════════════════════════════════
    //  State — shared
    // ═══════════════════════════════════════════════════════════════════

    bool public initialized;

    /// @notice Admin address — the server that registers users on-chain.
    ///         The server verifies App Attest + DeviceCheck off-chain, then calls
    ///         register() directly. Users never interact with L1.
    address public admin;

    IRegistry public registry;
    IERC20 public underlying;
    bytes32 public l2Bridge;
    IRollup public rollup;
    IOutbox public outbox;
    IInbox public inbox;
    uint256 public rollupVersion;

    /// @notice UltraHonk proof verifier contract.
    IHonkVerifier public verifier;

    // --- Variant A limits ---

    /// @notice Per-key rolling window limit (e.g. 2000e6 for 2000 USDC).
    uint256 public perKeyWindowLimit;

    /// @notice Per-key lifetime limit (e.g. 50000e6 for 50000 USDC).
    uint256 public perKeyLifetimeLimit;

    /// @notice Rolling window duration in seconds (e.g. 30 days).
    uint64 public windowDuration;

    // --- Variant B+ global config (passed as public inputs to the ZK circuit) ---

    /// @notice Max amount per withdrawal (e.g. 2000e6 for 2000 USDC).
    uint256 public perWithdrawLimit;

    /// @notice Lifetime slot cap per user (e.g. 25).
    uint64 public maxSlots;

    /// @notice Number of schedule tiers. Fixed at 4 (must match circuit's SCHEDULE_TIERS).
    uint256 public constant SCHEDULE_TIERS = 4;

    /// @notice Elapsed-time thresholds (seconds) for progressive slot unlocking.
    ///         e.g. [0, 2592000, 7776000, 15552000] = [0, 30d, 90d, 180d]
    uint64[SCHEDULE_TIERS] public scheduleThresholds;

    /// @notice Cumulative slots unlocked per tier.
    ///         e.g. [3, 6, 13, 25]
    uint64[SCHEDULE_TIERS] public scheduleSlots;

    // ═══════════════════════════════════════════════════════════════════
    //  State — Variant A (simple mapping)
    // ═══════════════════════════════════════════════════════════════════

    mapping(bytes32 tpkmHash => Registration) public registrations;

    // ═══════════════════════════════════════════════════════════════════
    //  State — Variant B (Merkle privacy)
    // ═══════════════════════════════════════════════════════════════════

    /// @notice Merkle root of all registered tpk_m hashes.
    bytes32 public registeredRoot;

    /// @notice Number of registered keys (= next leaf index).
    uint256 public registrationCount;

    /// @notice Frontier for incremental Merkle tree (one hash per level).
    bytes32[REG_TREE_HEIGHT] public frontier;

    /// @notice Nullifier set for Variant B. Each withdrawal consumes a nullifier
    ///         derived from (tpk_m, slotIndex) inside the ZK circuit.
    mapping(bytes32 nullifier => bool) public usedNullifiers;

    // ═══════════════════════════════════════════════════════════════════
    //  Modifiers
    // ═══════════════════════════════════════════════════════════════════

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Initialization
    // ═══════════════════════════════════════════════════════════════════

    function initialize(
        address _registry,
        address _underlying,
        bytes32 _l2Bridge,
        address _admin,
        address _verifier,
        // Variant A config
        uint256 _perKeyWindowLimit,
        uint256 _perKeyLifetimeLimit,
        uint64 _windowDuration,
        // Variant B+ config
        uint256 _perWithdrawLimit,
        uint64 _maxSlots,
        uint64[SCHEDULE_TIERS] calldata _scheduleThresholds,
        uint64[SCHEDULE_TIERS] calldata _scheduleSlots
    ) external {
        if (initialized) revert AlreadyInitialized();

        registry = IRegistry(_registry);
        underlying = IERC20(_underlying);
        l2Bridge = _l2Bridge;
        admin = _admin;
        verifier = IHonkVerifier(_verifier);

        // Variant A
        perKeyWindowLimit = _perKeyWindowLimit;
        perKeyLifetimeLimit = _perKeyLifetimeLimit;
        windowDuration = _windowDuration;

        // Variant B+
        perWithdrawLimit = _perWithdrawLimit;
        maxSlots = _maxSlots;
        scheduleThresholds = _scheduleThresholds;
        scheduleSlots = _scheduleSlots;

        initialized = true;

        _refreshRollupAddresses();
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Admin
    // ═══════════════════════════════════════════════════════════════════

    function transferAdmin(address _newAdmin) external onlyAdmin {
        emit AdminTransferred(admin, _newAdmin);
        admin = _newAdmin;
    }

    /// @notice Update Variant A limits.
    function setLimitsA(
        uint256 _windowLimit,
        uint256 _lifetimeLimit,
        uint64 _windowDuration
    ) external onlyAdmin {
        perKeyWindowLimit = _windowLimit;
        perKeyLifetimeLimit = _lifetimeLimit;
        windowDuration = _windowDuration;
        emit LimitsUpdated(_windowLimit, _lifetimeLimit, _windowDuration);
    }

    /// @notice Update Variant B+ schedule config.
    ///         Consider adding a timelock to prevent a compromised admin
    ///         from silently weakening limits.
    function setScheduleB(
        uint256 _perWithdrawLimit,
        uint64 _maxSlots,
        uint64[SCHEDULE_TIERS] calldata _scheduleThresholds,
        uint64[SCHEDULE_TIERS] calldata _scheduleSlots
    ) external onlyAdmin {
        perWithdrawLimit = _perWithdrawLimit;
        maxSlots = _maxSlots;
        scheduleThresholds = _scheduleThresholds;
        scheduleSlots = _scheduleSlots;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Registration (shared by both variants)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Register a user's tpk_m. Called by the server (admin) directly.
     *
     * @dev The server has already verified App Attest + DeviceCheck off-chain.
     *   The user never interacts with L1 — the server pays gas and submits
     *   the registration tx. No on-chain signature verification needed since
     *   the caller IS the trusted admin.
     *
     *   Flow:
     *   1. App sends (deviceToken, tpk_m, attestation) to server
     *   2. Server verifies App Attest chain + DeviceCheck bit0 == false
     *   3. Server sets bit0 = true via Apple API
     *   4. Server calls this function
     *
     * @param _tpkmHash  Hash of tpk_m.
     */
    function register(bytes32 _tpkmHash) external onlyAdmin {
        if (!initialized) revert NotInitialized();

        // --- Variant A: simple mapping ---
        if (registrations[_tpkmHash].registeredAt != 0) revert AlreadyRegistered();
        registrations[_tpkmHash] = Registration({
            registeredAt: uint64(block.timestamp),
            totalWithdrawn: 0,
            windowWithdrawn: 0,
            windowStart: uint64(block.timestamp)
        });

        // --- Variant B+: append to Merkle tree ---
        // Leaf = H(tpkmHash, block.timestamp) — timestamp baked in for time-gating
        _insertLeaf(keccak256(abi.encodePacked(_tpkmHash, block.timestamp)));

        emit Registered(_tpkmHash);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Deposits (vague — stealth address model, not fully crystallized)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Accept swept tokens from a stealth address after L2 claim is proven.
     *
     * @dev Stealth deposit flow (high-level):
     *   1. Sender transfers ERC-20 to a CREATE2 stealth address (deterministic, no private key)
     *   2. Recipient claims on L2 (mechanism TBD — storage proofs or L1→L2 message)
     *   3. L2 epoch is proven on L1 → sweep-authorization message enters Outbox
     *   4. Bot deploys SweepExecutor via CREATE2 which calls this function
     *
     * TODO: finalize stealth address + sweep mechanism
     */
    function depositFromSweep(
        uint256 _amount,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path
    ) external {
        if (!initialized) revert NotInitialized();

        // Consume L2→L1 sweep-authorization message
        DataStructures.L2ToL1Msg memory message = DataStructures.L2ToL1Msg({
            sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
            recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
            content: _sha256ToField(
                abi.encodeWithSignature("depositFromSweep(uint256)", _amount)
            )
        });
        outbox.consume(message, _checkpointNumber, _leafIndex, _path);

        // Pull tokens from caller (the SweepExecutor)
        underlying.safeTransferFrom(msg.sender, address(this), _amount);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Withdraw — Variant A (simple mapping, tpkmHash visible)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Withdraw tokens with per-key limits. tpkmHash is a public input.
     *
     * @dev ZK proof public inputs (Variant A):
     *   [0] tpkmHash         — binds proof to a registered key (portal looks up limits)
     *   [1] contentHash      — binds proof to this specific L2→L1 exit message
     *
     *   The circuit proves:
     *   1. I know tpkmSecret such that tpk_m = pubkey(tpkmSecret) and H(tpk_m) == tpkmHash
     */
    function withdrawA(
        address _recipient,
        uint256 _amount,
        bool _withCaller,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path,
        bytes32 _tpkmHash,
        bytes calldata _proof
    ) external {
        if (!initialized) revert NotInitialized();

        // --- 1. Check registration ---
        Registration storage reg = registrations[_tpkmHash];
        if (reg.registeredAt == 0) revert NotRegistered();

        // --- 2. Check limits ---
        _enforceWithdrawalLimits(reg, _amount);

        // --- 3. Build and consume L2→L1 message ---
        bytes32 contentHash = _sha256ToField(
            abi.encodeWithSignature(
                "withdraw(address,uint256,address)",
                _recipient,
                _amount,
                _withCaller ? msg.sender : address(0)
            )
        );

        outbox.consume(
            DataStructures.L2ToL1Msg({
                sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
                recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
                content: contentHash
            }),
            _checkpointNumber,
            _leafIndex,
            _path
        );

        // --- 4. Verify ZK proof ---
        bytes32[] memory publicInputs = new bytes32[](2);
        publicInputs[0] = _tpkmHash;
        publicInputs[1] = contentHash;

        if (!verifier.verify(_proof, publicInputs)) revert InvalidZkProof();

        // --- 5. Transfer ---
        underlying.safeTransfer(_recipient, _amount);
        emit WithdrawFromAztec(_recipient, _amount);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Withdraw — Variant B+ (Merkle privacy, tpk_m never on-chain)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Withdraw with privacy-preserving registration proof.
     *
     * @dev The portal never sees the tpk_m or its hash. All limit enforcement
     *   happens inside the ZK circuit. The portal only checks: nullifier not
     *   spent, proof valid against public inputs, Outbox message consumed.
     *
     *   Public inputs must match withdrawal_circuit_v2.nr's main() exactly.
     *   The circuit proves (user never reveals identity):
     *     1. Ownership of a tpk_m registered in the Merkle tree
     *     2. Nullifier is correctly derived from (tpk_m_secret, slotIndex)
     *     3. slotIndex < maxSlots
     *     4. slotIndex < unlocked slots based on schedule + registration time
     *     5. amount <= perWithdrawLimit
     */
    function withdrawB(
        address _recipient,
        uint256 _amount,
        bool _withCaller,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path,
        bytes32 _nullifier,
        bytes calldata _proof
    ) external {
        if (!initialized) revert NotInitialized();

        // --- 1. Check nullifier not already spent ---
        if (usedNullifiers[_nullifier]) revert NullifierAlreadyUsed();

        // --- 2. Build and consume L2→L1 message ---
        bytes32 contentHash = _sha256ToField(
            abi.encodeWithSignature(
                "withdraw(address,uint256,address)",
                _recipient,
                _amount,
                _withCaller ? msg.sender : address(0)
            )
        );

        outbox.consume(
            DataStructures.L2ToL1Msg({
                sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
                recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
                content: contentHash
            }),
            _checkpointNumber,
            _leafIndex,
            _path
        );

        // --- 3. Verify ZK proof ---
        // Public inputs match withdrawal_circuit_v2.nr main() signature.
        bytes32[] memory pi = new bytes32[](15);
        pi[0]  = registeredRoot;
        pi[1]  = _nullifier;
        pi[2]  = contentHash;
        pi[3]  = bytes32(_amount);
        pi[4]  = bytes32(uint256(block.timestamp));
        pi[5]  = bytes32(perWithdrawLimit);
        pi[6]  = bytes32(uint256(maxSlots));
        pi[7]  = bytes32(uint256(scheduleThresholds[0]));
        pi[8]  = bytes32(uint256(scheduleThresholds[1]));
        pi[9]  = bytes32(uint256(scheduleThresholds[2]));
        pi[10] = bytes32(uint256(scheduleThresholds[3]));
        pi[11] = bytes32(uint256(scheduleSlots[0]));
        pi[12] = bytes32(uint256(scheduleSlots[1]));
        pi[13] = bytes32(uint256(scheduleSlots[2]));
        pi[14] = bytes32(uint256(scheduleSlots[3]));

        if (!verifier.verify(_proof, pi)) revert InvalidZkProof();

        // --- 4. Burn nullifier + transfer ---
        usedNullifiers[_nullifier] = true;
        underlying.safeTransfer(_recipient, _amount);
        emit WithdrawFromAztec(_recipient, _amount);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Internal — limit enforcement (Variant A only)
    // ═══════════════════════════════════════════════════════════════════

    function _enforceWithdrawalLimits(Registration storage _reg, uint256 _amount) internal {
        if (_reg.totalWithdrawn + _amount > perKeyLifetimeLimit) revert LifetimeLimitExceeded();

        if (block.timestamp >= _reg.windowStart + windowDuration) {
            _reg.windowWithdrawn = 0;
            _reg.windowStart = uint64(block.timestamp);
        }

        if (_reg.windowWithdrawn + _amount > perKeyWindowLimit) revert WindowLimitExceeded();

        _reg.totalWithdrawn += _amount;
        _reg.windowWithdrawn += _amount;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Internal — Merkle tree (Variant B)
    // ═══════════════════════════════════════════════════════════════════

    /// @notice Append a leaf to the incremental Merkle tree and update registeredRoot.
    /// @dev Standard frontier-based append. O(log n) hashes per insertion.
    function _insertLeaf(bytes32 _leaf) internal {
        bytes32 current = _leaf;
        uint256 index = registrationCount;

        for (uint256 i = 0; i < REG_TREE_HEIGHT; i++) {
            if (index & 1 == 0) {
                frontier[i] = current;
                for (uint256 j = i + 1; j < REG_TREE_HEIGHT; j++) {
                    current = _hashPair(current, _zeros(j));
                }
                registeredRoot = current;
                registrationCount++;
                return;
            } else {
                current = _hashPair(frontier[i], current);
                index >>= 1;
            }
        }

        registrationCount++;
        registeredRoot = current;
    }

    function _hashPair(bytes32 _left, bytes32 _right) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(_left, _right));
    }

    function _zeros(uint256 /* _level */) internal pure returns (bytes32) {
        return bytes32(0);
        // TODO: precompute zero hashes per level
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Internal — utilities
    // ═══════════════════════════════════════════════════════════════════

    function _refreshRollupAddresses() internal {
        rollup = IRollup(address(registry.getCanonicalRollup()));
        outbox = rollup.getOutbox();
        inbox = rollup.getInbox();
        rollupVersion = rollup.getVersion();
    }

    function _sha256ToField(bytes memory _data) internal pure returns (bytes32) {
        return bytes32(bytes.concat(new bytes(1), bytes31(sha256(_data))));
    }
}

// ═══════════════════════════════════════════════════════════════════════
//  Interfaces
// ═══════════════════════════════════════════════════════════════════════

interface IHonkVerifier {
    function verify(bytes calldata _proof, bytes32[] memory _publicInputs) external view returns (bool);
}

interface IRegistry {
    function getCanonicalRollup() external view returns (address);
}

interface IRollup {
    function getInbox() external view returns (IInbox);
    function getOutbox() external view returns (IOutbox);
    function getVersion() external view returns (uint256);
}

interface IInbox {
    function sendL2Message(
        DataStructures.L2Actor memory _recipient,
        bytes32 _content,
        bytes32 _secretHash
    ) external returns (bytes32, uint256);
}

interface IOutbox {
    function consume(
        DataStructures.L2ToL1Msg memory _message,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path
    ) external;
}

library DataStructures {
    struct L2Actor {
        bytes32 actor;
        uint256 version;
    }

    struct L1Actor {
        address actor;
        uint256 chainId;
    }

    struct L2ToL1Msg {
        L2Actor sender;
        L1Actor recipient;
        bytes32 content;
    }
}
```

---

## B. withdrawal_circuit_v2.nr (Variant B+ Noir sketch)

Conceptual sketch — not production code. Demonstrates the ZK approach to enforcing per-user
withdrawal limits without revealing which user is withdrawing.

```rust
use std::hash::poseidon2;
use crate::merkle_tree::{check_membership, MembershipWitness};

// ═══════════════════════════════════════════════════════════════════════
//  Constants
// ═══════════════════════════════════════════════════════════════════════

/// Merkle tree height for the registration tree. 2^20 ≈ 1M users.
global TREE_HEIGHT: u32 = 20;

/// Number of tiers in the unlocking schedule. Fixed at compile time
/// (circuit structure must be static), but the actual threshold/slot
/// values are public inputs configurable on the portal contract.
global SCHEDULE_TIERS: u32 = 4;

// ═══════════════════════════════════════════════════════════════════════
//  Main circuit
// ═══════════════════════════════════════════════════════════════════════

fn main(
    // ── Public inputs (visible to L1 portal) ──────────────────────────
    //
    // These must match exactly what the portal passes to the verifier.
    // Order matters — the verifier checks positional public inputs.

    registered_root: pub Field,
    nullifier: pub Field,
    content_hash: pub Field,
    amount: pub Field,
    current_timestamp: pub u64,

    // Global config — stored on the portal contract, passed as public
    // inputs so the schedule can be updated without redeploying the circuit.
    per_withdraw_limit: pub Field,
    max_slots: pub u64,
    schedule_thresholds: pub [u64; SCHEDULE_TIERS],
    schedule_slots: pub [u64; SCHEDULE_TIERS],

    // ── Private inputs (hidden from L1) ───────────────────────────────

    // User's secret key behind tpk_m. In Aztec, this is the master secret
    // from which tpk_m is derived. The exact derivation depends on the
    // Aztec key tree — here we simplify to tpk_m = poseidon2(secret).
    tpk_m_secret: Field,

    // Registration timestamp (embedded in the Merkle leaf).
    registered_at: u64,

    // Slot index for this withdrawal (0..max_slots-1).
    slot_index: u64,

    // Merkle membership witness (leaf_index + sibling_path).
    membership_witness: MembershipWitness<TREE_HEIGHT>,
) {
    // ── Step 1: Derive tpk_m from secret ──────────────────────────────
    //
    // In Aztec's actual key tree:
    //   tpk_m = master_secret * G  (scalar multiplication on Grumpkin)
    //   tpk_m_hash = poseidon2(tpk_m.x, tpk_m.y)
    //
    // For this sketch, we simplify the derivation. A production circuit
    // would use the actual Aztec key derivation which involves Grumpkin
    // scalar mul and multiple poseidon2 rounds.
    let tpk_m = poseidon2::Poseidon2::hash([tpk_m_secret], 1);

    // ── Step 2: Compute Merkle leaf ───────────────────────────────────
    //
    // Leaf = H(tpk_m, registered_at)
    // The registration timestamp is baked into the leaf so the circuit
    // can verify slot time-gating without any on-chain per-user state.
    let leaf = poseidon2::Poseidon2::hash(
        [tpk_m, registered_at as Field],
        2,
    );

    // ── Step 3: Verify Merkle membership ──────────────────────────────
    //
    // Prove that `leaf` is in the tree with root == `registered_root`.
    // Uses Noir stdlib's check_membership which internally computes the
    // root from (leaf, leaf_index, sibling_path) using Poseidon2 and
    // compares against the provided root.
    assert(
        check_membership(leaf, membership_witness, registered_root),
        "Merkle membership check failed",
    );

    // ── Step 4: Compute and verify nullifier ──────────────────────────
    //
    // nullifier = H(tpk_m_secret, slot_index)
    //
    // Properties:
    //   - Unique per (user, slot): same user + same slot = same nullifier
    //   - Unlinkable: different slots produce unrelated nullifiers
    //   - Cannot be computed without tpk_m_secret
    //   - Portal checks nullifier hasn't been used → prevents slot reuse
    let computed_nullifier = poseidon2::Poseidon2::hash(
        [tpk_m_secret, slot_index as Field],
        2,
    );
    assert(computed_nullifier == nullifier, "Nullifier mismatch");

    // ── Step 5: Enforce slot bounds ───────────────────────────────────
    //
    // slot_index must be < max_slots (absolute lifetime cap).
    // max_slots is a public input from the portal's global config.
    assert(slot_index < max_slots, "Slot index exceeds max_slots");

    // ── Step 6: Enforce progressive time-gating ───────────────────────
    //
    // The number of unlocked slots depends on how long ago the user
    // registered. The schedule is passed as public inputs from the portal
    // contract, so it can be updated without redeploying the circuit.
    let elapsed = current_timestamp - registered_at;
    let max_unlocked = get_max_unlocked_slots(
        elapsed,
        schedule_thresholds,
        schedule_slots,
    );
    assert(slot_index < max_unlocked, "Slot not yet unlocked (time-gated)");

    // ── Step 7: Enforce per-withdraw amount limit ─────────────────────
    assert(
        amount as u64 <= per_withdraw_limit as u64,
        "Amount exceeds per-withdraw limit",
    );

    // ── Note on content_hash ───────────────────────────────────────────
    //
    // content_hash is a public input — the verifier contract inherently
    // checks that the proof was generated with exactly these public inputs.
    // No in-circuit assertion needed. The portal binds the proof to a
    // specific withdrawal by verifying that content_hash matches the
    // L2→L1 Outbox message it consumes in the same withdraw() call.
}

// ═══════════════════════════════════════════════════════════════════════
//  Helper: Progressive slot unlocking
// ═══════════════════════════════════════════════════════════════════════

/// Returns the number of slots unlocked based on elapsed time since registration.
///
/// The schedule is passed as public inputs (not hardcoded), so the portal
/// contract can update it without redeploying the circuit/verifier.
///
/// Example schedule (configured on portal):
///   thresholds = [0, 2592000, 7776000, 15552000]  (0, 30d, 90d, 180d)
///   slots      = [3, 6, 13, 25]
fn get_max_unlocked_slots(
    elapsed: u64,
    thresholds: [u64; SCHEDULE_TIERS],
    slots: [u64; SCHEDULE_TIERS],
) -> u64 {
    let mut result: u64 = slots[0];

    for i in 1..SCHEDULE_TIERS {
        if elapsed >= thresholds[i] {
            result = slots[i];
        }
    }

    result
}

// ═══════════════════════════════════════════════════════════════════════
//  Notes for production implementation
// ═══════════════════════════════════════════════════════════════════════
//
//  1. tpk_m derivation: The actual Aztec key tree uses Grumpkin scalar mul
//     (tpk_m = sk * G). This needs an embedded curve scalar mul gadget in
//     the circuit. Noir's stdlib has Grumpkin support via
//     `std::embedded_curve_ops`.
//
//  2. Content hash: The L2→L1 message content hash uses sha256_to_field
//     (sha256 truncated to 254 bits). Since content_hash is a public input
//     (not recomputed in-circuit), this is not a concern for this circuit.
//
//  3. Schedule updates: The portal admin can update the schedule thresholds
//     and slot counts on-chain. Consider adding a timelock to schedule
//     changes to prevent a compromised admin from silently weakening limits.
//     The number of tiers (SCHEDULE_TIERS) is fixed at compile time — adding
//     more tiers requires a new circuit. Unused tiers can be set to
//     (threshold=MAX_U64, slots=0) to effectively disable them.
//
//  4. Revocation: This circuit has NO revocation mechanism. A compromised
//     key can drain all its unlocked slots. Options:
//       a. Blocklist tree: add a second Merkle tree of revoked leaves.
//          Circuit proves non-membership. Adds ~20k constraints.
//       b. Epoch-based: portal bumps an epoch on revocation, rebuilds tree.
//          Circuit must prove against latest root. Expensive for portal.
//       c. Accept the risk: slots cap the damage. 25 slots × $2k = $50k max
//          loss per compromised key.
//
//  5. UltraHonk verification on L1: The proof is verified by a Solidity
//     verifier contract generated by `bb` (Barretenberg). The verifier is
//     specific to this circuit — changing the NUMBER of public inputs or
//     tiers requires regenerating the verifier. Changing the VALUES of
//     schedule thresholds/slots does NOT require a new verifier.
//
//  6. Proof size: UltraHonk proofs are ~2-4 KB. Verification gas cost on
//     L1 is ~250-350k gas. This is a one-time cost per withdrawal.
```
