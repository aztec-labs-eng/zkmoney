# Attested Portal and Ledger

Last updated: 2026-03-13

> **Status**: **SUPERSEDED** — The attested portal/ledger system described in this document has been
> removed. See `ATTESTED_LEDGER_REMOVAL_PLAN.md` for details. The Nitro enclave co-signing approach
> (V3) replaces it; Nitro contract integration is separate future work.

> ~~This document is the unified reference for the Obsidion Portal L1/L2 contract suite,
> the Attested Ledger (provenance system), paylink escrow provenance, and rollup migration strategy.~~
> It supersedes `DESIGN_DOCUMENT_V3.md`, `TOKEN_MIIGRATION.md`, `ATTESTED_LEDGER.md`,
> `PAYLINK_ATTESTED_LEDGER.md`, `PAYLINK_MIGRATION.md`, and all earlier design drafts
> (`LOCAL_LEDGER_V2.md`, `IMPLEMENTATION_PLAN.md`, `RECEIPT_FLOW.md`, `REORG_HANDLING.md`). All
> deviations from the v2 design are made explicit in §33.

---

## Table of contents

### Part I — Portal & Bridge Infrastructure

- [1. Portal problem statement](#1-portal-problem-statement)
- [2. Terminology](#2-terminology)
- [3. Architecture overview (L1/L2)](#3-architecture-overview-l1l2)
- [4. L1: `AttestedPortal.sol`](#4-l1-attestedportalsol)
  - [4.1 State](#41-state)
  - [4.2 Initialization](#42-initialization)
  - [4.3 Enrollment](#43-enrollment)
  - [4.4 Deposits (sweep custody)](#44-deposits-sweep-custody)
  - [4.5 Withdrawal (assertion-gated)](#45-withdrawal-assertion-gated)
  - [4.6 Admin management](#46-admin-management)
- [5. L1: `StealthSweepFactory.sol` + `SweepExecutor`](#5-l1-stealthsweepfactorysol--sweepexecutor)
- [6. L1: `L1StateRootOracle.sol`](#6-l1-l1staterootoraclesol)
- [7. L2: `AttestedBridge.nr`](#7-l2-attestedbridgenr)
- [8. L2: `TrustedRootRegistry.nr`](#8-l2-trustedrootregistrynr)
- [9. L2: `MigrationBridge.nr`](#9-l2-migrationbridgenr)
- [10. User flows (summary)](#10-user-flows-summary)
- [11. Security properties](#11-security-properties)
- [12. Transfer detection and validation](#12-transfer-detection-and-validation)
- [13. Balance recovery after device loss](#13-balance-recovery-after-device-loss)
- [14. Dependencies](#14-dependencies)
- [15. L1 verification of App Attest (enrollment + withdrawal)](#15-l1-verification-of-app-attest-enrollment--withdrawal)

### Part II — Attested Ledger

- [16. Abstract](#16-abstract)
- [17. Problem statement](#17-problem-statement)
- [18. Architecture overview (on-device)](#18-architecture-overview-on-device)
- [19. Identity model](#19-identity-model)
- [20. ObsidionToken contract](#20-obsidiontoken-contract)
- [21. L2 private transfer — end-to-end flow](#21-l2-private-transfer--end-to-end-flow)
  - [21.1 Sender-side: precompute, sign, submit](#211-sender-side-precompute-sign-submit)
  - [21.2 Contract execution](#212-contract-execution)
  - [21.3 Recipient-side: discover, verify, annotate](#213-recipient-side-discover-verify-annotate)
  - [21.4 Sequence diagram](#214-sequence-diagram)
- [22. Receipt system](#22-receipt-system)
  - [22.1 RecipientEvent struct (Noir)](#221-recipientevent-struct-noir)
  - [22.1a SenderEvent struct (Noir)](#221a-senderevent-struct-noir)
  - [22.2 Receipt payload and ECDSA P256 signing](#222-receipt-payload-and-ecdsa-p256-signing)
  - [22.3 Byte-safe field packing (31 bytes per field)](#223-byte-safe-field-packing-31-bytes-per-field)
  - [22.4 Capsule transport](#224-capsule-transport)
  - [22.5 Private event encryption and discovery](#225-private-event-encryption-and-discovery)
  - [22.6 Complete receipt anatomy](#226-complete-receipt-anatomy)
- [23. Caller-provided note randomness](#23-caller-provided-note-randomness)
- [24. AttestedLedger](#24-attestedledger)
  - [24.1 Stored types](#241-stored-types)
  - [24.2 Annotation key: `noteHashInner` (reorg-stable)](#242-annotation-key-notehashinner-reorg-stable)
  - [24.3 `markNoteAuthoritativeByReceipt` validation steps](#243-marknoteauthoritativebyreceipt-validation-steps)
  - [24.4 Deposit and change note annotation](#244-deposit-and-change-note-annotation)
  - [24.4a `markChangeNoteAuthoritativeBySenderEvent`](#244a-markchangenoteauthoritativebysenderevent)
  - [24.4b `rehydrateSenderChangeNotes`](#244b-rehydratesenderchangenotes)
  - [24.4c `auditTxConservation`](#244c-audittxconservation)
  - [24.4d L1-anchored deposit provenance](#244d-l1-anchored-deposit-provenance)
  - [24.5 Balance computation](#245-balance-computation)
  - [24.6 `syncNewNoteAnnotations` (high-water mark sync)](#246-syncnewnoteannotations-high-water-mark-sync)
  - [24.7 TokenService integration](#247-tokenservice-integration)
- [25. Reorg handling](#25-reorg-handling)
  - [25.1 PXE reorg behavior](#251-pxe-reorg-behavior)
  - [25.2 `rollbackToBlock(N)`](#252-rollbacktoblockn)
  - [25.3 Why `noteHashInner` keying is self-healing](#253-why-notehashinner-keying-is-self-healing)
  - [25.4 Consecutive reorgs](#254-consecutive-reorgs)
- [26. PxeDataSource abstraction](#26-pxedatasource-abstraction)
- [27. Benchmark results](#27-benchmark-results)
- [28. Mock status and production gaps](#28-mock-status-and-production-gaps)
- [29. Known issues and open questions](#29-known-issues-and-open-questions)
- [30. Security considerations](#30-security-considerations)

### Part III — Paylink Provenance

- [31. Paylink-specific constraints](#31-paylink-specific-constraints)
  - [31.1 Escrow-delivered logs are bearer-readable](#311-escrow-delivered-logs-are-bearer-readable)
  - [31.2 Why claimant's own signature is insufficient](#312-why-claimants-own-signature-is-insufficient)
- [32. Paylink contract structure](#32-paylink-contract-structure)
  - [32.1 Funding: `deposit()`](#321-funding-deposit)
  - [32.2 Claim/refund](#322-claimrefund)
- [33. Paylink receipt payloads](#33-paylink-receipt-payloads)
  - [33.1 Funding receipt (depositor-side)](#331-funding-receipt-depositor-side)
  - [33.2 Change receipt (depositor-side)](#332-change-receipt-depositor-side)
  - [33.3 Claim/refund receipt (`escrow_anchor_hash` + two-step verification)](#333-claimrefund-receipt-escrow_anchor_hash--two-step-verification)
- [34. Paylink event shapes](#34-paylink-event-shapes)
  - [34.1 Depositor-visible funding event](#341-depositor-visible-funding-event)
  - [34.2 Sender event (depositor change)](#342-sender-event-depositor-change)
  - [34.3 Claim/refund event (claimer-visible)](#343-claimrefund-event-claimer-visible)
- [35. Attested Ledger accounting rules (paylink flows)](#35-attested-ledger-accounting-rules-paylink-flows)
  - [35.1 `deposit()`](#351-deposit)
  - [35.2 Claim/refund (two-step verification)](#352-claimrefund-two-step-verification)
- [36. Paylink attack analysis](#36-paylink-attack-analysis)
- [37. Paylink feasibility notes](#37-paylink-feasibility-notes)

### Part IV — Migration

- [38. Migration overview](#38-migration-overview)
- [39. Migration window flow (timeline `t-1 → t4`)](#39-migration-window-flow-timeline-t-1--t4)
- [40. Finality + reorg background (why it matters)](#40-finality--reorg-background-why-it-matters)
- [41. Snapshot, freezes, and what gets honored](#41-snapshot-freezes-and-what-gets-honored)
- [42. Local accounting: spendable vs migratable balances](#42-local-accounting-spendable-vs-migratable-balances)
- [43. Assertions: "balance as-of migration snapshot `S`"](#43-assertions-balance-as-of-migration-snapshot-s)
- [44. Checkpoint numbers as snapshot representation](#44-checkpoint-numbers-as-snapshot-representation)
- [45. Design principles](#45-design-principles)
- [46. Security modes (withdraw vs migrate)](#46-security-modes-withdraw-vs-migrate)
- [47. The `migrate()` method (new rollup)](#47-the-migrate-method-new-rollup)
- [48. Portal reconfiguration and safety during rollup changes](#48-portal-reconfiguration-and-safety-during-rollup-changes)
- [49. Migration security analysis](#49-migration-security-analysis)
- [50. Why complete paylink migration is infeasible](#50-why-complete-paylink-migration-is-infeasible)
- [51. Compromise path: no-link-migration](#51-compromise-path-no-link-migration)
  - [51.1 Every paylink operation is an Attested Ledger token flow](#511-every-paylink-operation-is-an-attested-ledger-token-flow)
  - [51.2 Unclaimed detection (nullifier check at snapshot S)](#512-unclaimed-detection-nullifier-check-at-snapshot-s)
  - [51.3 Preventing unauthorized recovery](#513-preventing-unauthorized-recovery)
  - [51.4 Claimable window — safely ignored](#514-claimable-window--safely-ignored)
  - [51.5 Migratable balance formula](#515-migratable-balance-formula)
  - [51.6 Input selection policy (authoritative-only)](#516-input-selection-policy-authoritative-only)
  - [51.7 Paylinks that straddle the migration window](#517-paylinks-that-straddle-the-migration-window)
  - [51.8 Non-Obsidion client claims](#518-non-obsidion-client-claims)
- [52. UX implications](#52-ux-implications)
- [53. Migration TODOs](#53-migration-todos)
- [54. Migration open questions / FAQ](#54-migration-open-questions--faq)

### Appendices

- [A. File map](#a-file-map)
- [B. Test coverage](#b-test-coverage)
- [C. Deviations from v2 and implementation plan](#c-deviations-from-v2-and-implementation-plan)
- [D. Resolved decisions](#d-resolved-decisions)

---

# Part I — Portal & Bridge Infrastructure

> **Scope**: L1/L2 contract suite providing _enrollment-gated token custody_ using stealth-address
> deposits, storage-proof-based L2 claims, and assertion-gated withdrawals over Aztec's cross-chain
> messaging layer.

---

## 1. Portal problem statement

Standard Aztec token portals allow anyone with a valid L2→L1 message to withdraw escrowed funds.
Under an L2 soundness failure, an attacker could fabricate messages and drain the portal.

This portal adds a second verification axis: the caller must also prove control of a
**hardware-attested device key** enrolled through a one-time attestation ceremony:

```
withdraw succeeds  iff  (valid L2→L1 message ∧ valid assertion under enrolled key)
```

---

## 2. Terminology

| Term                | Definition                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Device key**      | P-256 key pair from a secure enclave (65 bytes uncompressed X9.62).                                                                                  |
| **Attestation**     | One-time certificate chain verification proving genuine secure hardware.                                                                             |
| **Assertion**       | P-256 ECDSA signature by enrolled device key over application data.                                                                                  |
| **`user_id`**       | `poseidon2Hash([tpk_m_hash, sender_key_hash])` where `sender_key_hash = poseidon2Hash(packBytesToFields(p256_pubkey_bytes))`.                        |
| **`tpk_m_hash`**    | `Poseidon2(tpk_m.toFields())` — stable Aztec identity anchor.                                                                                        |
| **Stealth address** | CREATE2 address from `(factory, salt, initCodeHash)` with no private key; only deployable code is a `SweepExecutor` that sends tokens to the portal. |
| **Storage proof**   | Ethereum MPT inclusion proof demonstrating a storage slot value at a given L1 state root.                                                            |

---

## 3. Architecture overview (L1/L2)

```mermaid
graph LR
    subgraph L1["L1 (Ethereum)"]
        Factory["StealthSweepFactory.sol<br/>getAddress(salt)<br/>sweep(salt, token)<br/>SweepExecutor (CREATE2)"]
        Portal["AttestedPortal.sol<br/>Enrollment + Token Custody<br/>depositFromSweep()<br/>withdraw()"]
        Oracle["L1StateRootOracle.sol<br/>publishRoot(blockNum, hdr)"]
        Factory -- "sweep" --> Portal
    end

    subgraph L2["L2 (Aztec)"]
        Bridge["AttestedBridge.nr<br/>claim() · exit()"]
        Registry["TrustedRootRegistry.nr<br/>L1 state roots from oracle"]
        Migration["MigrationBridge.nr<br/>enrollment-gated migration"]
    end

    Bridge -- "L2→L1 msg (exit)" --> Portal
    Bridge -- "L2→L1 msg (sweep auth)" --> Portal
    Bridge -. "storage proof" .-> Bridge
    Oracle -- "L1→L2 msg" --> Registry
    Registry --> Bridge
```

**Six components:**

1. **`AttestedPortal.sol`** (L1) — enrollment registry + assertion-gated withdrawal + sweep deposit
   acceptance
2. **`StealthSweepFactory.sol`** (L1) — deterministic stealth address derivation + claim-gated sweep
3. **`L1StateRootOracle.sol`** (L1, separate) — relays authenticated L1 state roots to L2
4. **`AttestedBridge.nr`** (L2) — storage-proof-based claim + L2→L1 sweep authorization + L2→L1 exit
5. **`TrustedRootRegistry.nr`** (L2) — stores L1 state roots for claim verification
6. **`MigrationBridge.nr`** (L2) — verifies enrollment Merkle membership against a snapshot root

Deposits use storage proofs (no L1→L2 messages). Claims emit an L2→L1 sweep-authorization message;
bots sweep stealth addresses into portal custody by consuming this message, ensuring sweeps only
occur after the claim is proven on L1.

---

## 4. L1: `AttestedPortal.sol`

### 4.1 State

```solidity
IRegistry public registry;
IERC20   public underlying;
bytes32  public l2Bridge;
IRollup  public rollup;
IOutbox  public outbox;
uint256  public rollupVersion;
address  public admin;

struct Enrollment {
    bool    active;
    uint64  enrolledAt;
    uint64  expiresAt;          // 0 = no expiry (v1)
    bytes32 p256PubkeyX;
    bytes32 p256PubkeyY;
    bytes32 tpkMHash;
}

mapping(bytes32 userIdHash => Enrollment) public enrollments;

// Incremental Merkle tree (FrontierLib, append-only)
uint256 public constant ENROLL_TREE_HEIGHT = 20; // MAY CHANGE
FrontierLib.Forest internal enrollForest;
FrontierLib.Tree   internal enrollTree;
bytes32 public enrolledRoot;
uint256 public enrollmentCount;

mapping(bytes32 nonce => bool) public usedNonces;
```

### 4.2 Initialization

```solidity
function initialize(
    address _registry, address _underlying,
    bytes32 _l2Bridge, address _admin
) external;
```

Resolves rollup/outbox from registry, initializes empty enrollment tree.

### 4.3 Enrollment

```solidity
/// Admin-only. Attestation verified offchain in v1.
/// userId is precomputed offchain (trusted admin).
function enrollUser(
    bytes32 userId, bytes32 p256PubkeyX, bytes32 p256PubkeyY,
    bytes32 tpkMHash, bytes calldata attestationData
) external onlyAdmin;

/// Revocation via active flag (tree is append-only).
function revokeUser(bytes32 userId) external onlyAdmin;

function isEnrolledUser(bytes32 userId) external view returns (bool);
```

`enrollUser` inserts `userId` into the Merkle tree and updates `enrolledRoot`. Revocation sets
`active = false` and `expiresAt = block.timestamp`. Key rotation is revoke-then-enroll (non-atomic).

> **Trust assumption**: `userId` derivation is offchain; admin could enroll a mismatched `userId`.
> Pubkey coordinates are stored to ensure assertions verify against the enrolled key.

> **Multi-device note**: As currently specified, enrollments are keyed by
> `userId = poseidon2Hash([tpkMHash, sender_key_hash])`, so the same `tpkMHash` can be enrolled
> multiple times with different device keys, producing multiple simultaneously active `userId`s. If
> we want to prevent the same account from being active across different devices at the same time in
> order to mitigate race conditions, we can add an extra uniqueness constraint such as: (a) at most
> one active enrollment layer must add an extra uniqueness constraint such as: (a) at most one
> active enrollment per `tpkMHash`, or (b) a dedicated `activeDeviceForTpkMHash` mapping / nullifier
> / versioning rule that makes new enrollment rotate or supersede the previous active device.

### 4.4 Deposits (sweep custody)

Deposits use stealth addresses — no portal interaction or L1→L2 messages:

1. Sender transfers ERC-20 to a deterministic stealth address (provably locked from arrival).
2. Recipient claims on L2 via storage proof → bridge mints, emits L2→L1 sweep-authorization message,
   and emits unencrypted `SweepRequest` log for bot discovery.
3. L2 epoch is proven on L1 → sweep-authorization message enters Outbox.
4. Bots sweep stealth addresses into portal custody, consuming the Outbox message.

```solidity
/// Accepts swept tokens after verifying a proven L2 claim exists.
/// Consumes the L2→L1 sweep-authorization message from the Outbox.
function depositFromSweep(
    uint256 amount,
    Epoch epoch, uint256 leafIndex, bytes32[] calldata path
) external;
```

Steps: consume Outbox message (proves the L2 claim was included in a proven epoch) → transfer tokens
from caller.

> **L2 reorg safety**: The Outbox message only exists after the epoch containing the claim is proven
> on L1. If the L2 reorgs (pending blocks pruned), the claim is undone, no Outbox message exists,
> and the sweep reverts — tokens remain at the stealth address for re-claim.

### 4.5 Withdrawal (assertion-gated)

Requires both a valid L2→L1 Outbox message AND a P-256 assertion.

**Assertion payload (163 bytes):**

```
"ATTESTED_PORTAL_WITHDRAW_V1" || chain_id || portal_address || recipient || amount || nonce
```

```solidity
function withdraw(
    address recipient, uint256 amount,
    Epoch epoch, uint256 leafIndex, bytes32[] calldata path,
    bytes32 userId, bytes32 p256PubkeyX, bytes32 p256PubkeyY,
    bytes32 assertionSigR, bytes32 assertionSigS,
    bytes calldata authData, bytes32 nonce
) external;
```

Steps: verify enrollment → verify pubkey matches → verify P-256 assertion
(`sha256(authData || sha256(payload))` via EIP-7212) → burn nonce → consume Outbox message →
transfer tokens.

### 4.6 Admin management

```solidity
function transferAdmin(address newAdmin) external onlyAdmin;
function updateRollup(bytes32 _l2Bridge) external onlyAdmin;
```

---

## 5. L1: `StealthSweepFactory.sol` + `SweepExecutor`

### Address derivation

```
salt = hash(recipientSecret, counter)
addr = CREATE2(factory, salt, keccak256(SWEEP_EXECUTOR_INITCODE))
```

### Factory

```solidity
contract StealthSweepFactory {
    address public immutable AZTEC_PORTAL;
    uint256 public constant FEE_BPS = 50;  // 0.5%

    function getAddress(bytes32 salt) public view returns (address);
    function sweep(
        bytes32 salt, address token,
        Epoch epoch, uint256 leafIndex, bytes32[] calldata path
    ) external;
    function currentSweepParams() external view returns (...);
}
```

Stores nothing. Deploys `SweepExecutor` via CREATE2, passing parameters (including Outbox proof
data) through transient storage (EIP-1153). The Outbox proof is forwarded to the portal's
`depositFromSweep`.

### SweepExecutor

Constructor-only contract. Sweeps tokens to portal (which consumes the L2→L1 sweep-authorization
message), pays bot fee, leaves 1-byte STOP stub.

```solidity
contract SweepExecutor {
    constructor() {
        (address token, address portal, uint256 portalAmount,
         address feeRecipient, uint256 feeAmount,
         Epoch epoch, uint256 leafIndex, bytes32[] memory path) =
            IStealthSweepFactory(msg.sender).currentSweepParams();
        if (feeAmount > 0) IERC20(token).transfer(feeRecipient, feeAmount);
        IERC20(token).approve(portal, portalAmount);
        IAttestedPortal(portal).depositFromSweep(portalAmount, epoch, leafIndex, path);
        assembly { mstore(0x00, 0x00) return(0x00, 0x01) }
    }
}
```

> **Sweep fee handling**: The 0.5% bot fee is deducted by `SweepExecutor` before portal deposit. The
> L2 `claim_private` compensates by deducting the same fee from the minted amount
> (`mint_amount = amount - amount * fee_bps / 10000`), keeping portal backing at 1:1. `fee_bps` is
> stored in the bridge's `Config` and must match the factory's `FEE_BPS`.

> **Bot workflow**: The bot monitors unencrypted `SweepRequest` logs emitted by the bridge's public
> claim phase (see §7). Each log contains `(salt, token, amount, mint_amount)`. On seeing a log, the
> bot derives the stealth address via `factory.getAddress(salt)`, computes the expected
> sweep-authorization content hash from `mint_amount`, and waits for the `RootAdded` event on the L1
> Outbox (emitted when the epoch containing the claim is proven). It then matches the content hash
> to a leaf in the epoch's message tree via `aztecNode.getL2ToL1Messages(epoch)`, constructs the
> Merkle proof using `computeL2ToL1MembershipWitness` from `@aztec/stdlib`, and calls
> `sweep(salt, token, epoch, leafIndex, path)`. Latency vs. the old permissionless design is bounded
> by epoch proof time; competitive bots will sweep in the same block as the epoch proof.

---

## 6. L1: `L1StateRootOracle.sol`

Separate contract — general-purpose utility for any L2 contract. Permissionless: anyone calls
`publishRoot()` with a raw RLP-encoded block header. Verifies `keccak256(header) == blockhash(n)`,
extracts `stateRoot` at fixed RLP offset (91 bytes), sends to L2 via Inbox.

```solidity
contract L1StateRootOracle {
    IInbox  public immutable INBOX;
    bytes32 public immutable L2_REGISTRY;
    uint256 public immutable ROLLUP_VERSION;
    uint256 private constant STATE_ROOT_OFFSET = 91;

    function publishRoot(
        uint256 blockNumber, bytes calldata header,
        bytes32 secretHashForL2MessageConsumption
    ) external;
}
```

**Constraint**: `blockhash(n)` available for last 256 blocks (~51 min).

---

## 7. L2: `AttestedBridge.nr`

Handles claim (storage proof) and exit (L2→L1 message). Does **not** verify assertions — that's the
L1 portal's job.

### Storage

```
struct Config {
    pub token: AztecAddress,
    pub portal: EthAddress,
    pub factory: EthAddress,
    pub root_registry: AztecAddress,
    pub l1_token: EthAddress,
    pub fee_bps: u64,               // Must match StealthSweepFactory.FEE_BPS (50 = 0.5%)
}
```

### Claim (`claim_private`)

1. **Private** (~2M gates): derive `salt = hash(recipient_secret, counter)` from caller-provided
   secret, verify CREATE2 ownership, prove MPT path from storage slot → contract storage trie root.
   Deduct sweep fee from proven amount. Hint data via capsules.
2. **Public** (~3.5M AVM gas): verify MPT path from contract storage root → L1 state root, check
   against `TrustedRootRegistry`, mint fee-adjusted amount, **send L2→L1 sweep-authorization message
   to the portal**, **emit unencrypted `SweepRequest` log** with stealth address metadata for bot
   discovery.

The storage proof verifies `balanceOf(stealthAddr) >= amount` (full pre-fee balance). The bridge
then computes `mint_amount = amount - (amount * fee_bps / 10000)` and mints only `mint_amount`. This
ensures `L2_supply == portal_custody` after sweep, maintaining 1:1 backing.

Nullifier: `poseidon2_hash([stealth_address])` prevents double-claim. Each stealth address is
one-time use (STOP stub after sweep), so the block number is unnecessary and would allow claiming
the same balance at multiple blocks.

### Exit (`exit_to_l1_private`)

Standard bridge pattern: burn tokens, `message_portal()` with withdraw content hash. Assertion gate
is on L1 side.

---

## 8. L2: `TrustedRootRegistry.nr`

Consumes L1→L2 messages from `L1StateRootOracle`, stores authenticated L1 state roots. Bridge reads
from this during claim.

```
fn consume_root(block_number, state_root, secret, message_leaf_index);
fn get_root(block_number) -> Field;
```

---

## 9. L2: `MigrationBridge.nr`

For migrating balances when a new rollup replaces the old one.

### Storage

```rust
struct MigrationSnapshot { checkpoint: Field, enrolled_root: Field }
```

Admin registers migration sources (one snapshot per old rollup version, immutable once set).

### Migration

**Assertion payload:**

```
"ATTESTED_PORTAL_MIGRATE_V1" || recipient || amount || source_version
```

`migrate()` verifies:

1. Recompute `user_id` from pubkey + `tpk_m_hash` (binds key to identity)
2. Merkle membership in enrollment snapshot
3. P-256 assertion
4. Nullifier `poseidon2_hash([user_id, source_rollup_version])` prevents double-migration
5. Mint tokens

> **Circuit cost**: ~500k-800k gates (SHA256 Merkle proof + P-256 verify). Consider Poseidon2-based
> enrollment tree or L1→L2 relay of assertion verification.

> **Device loss blocks direct migration**: user cannot produce assertion for snapshot-enrolled key.
> Workaround: re-enroll on old rollup → recover balance → exit to L1 → deposit on new rollup.
> Admin-mediated fallback only needed if old rollup is shut down.

See §47 for the detailed `migrate()` pseudocode including delegation/gas sponsorship.

---

## 10. User flows (summary)

### Onboarding

Device generates SEP key → requests Apple attestation → sends to admin → admin verifies offchain →
calls `enrollUser()` → Merkle root updated.

### Deposit (L1 → L2)

Sender transfers ERC-20 to stealth address → relayer publishes L1 state root to L2 → sender submits
storage proof to `claim_private()` → tokens minted on L2 + L2→L1 sweep-authorization message
emitted + unencrypted `SweepRequest` log emitted → epoch proven on L1 → message enters Outbox → bot
(monitoring `SweepRequest` logs) calls `sweep()` which consumes Outbox message and moves tokens from
stealth address to portal custody.

### Withdrawal (L2 → L1)

Device calls `exit_to_l1_private()` (burn + L2→L1 msg) → epoch proven on L1 → device signs
withdrawal assertion → calls `withdraw()` on portal (verifies enrollment + assertion + Outbox msg) →
tokens transferred.

### Transfer receipt (L2 peer-to-peer)

Sender precomputes note hash, signs receipt with SEP key, packs into capsule → contract creates
note + emits encrypted `RecipientEvent` to recipient + `SenderEvent` to sender → recipient verifies
ECDSA sig, checks sender enrollment on L1 → credits note as authoritative.

See Part II (§16–30) for full transfer detection and validation details.

### Migration

Admin snapshots `enrolledRoot` → deploys `MigrationBridge` → user proves Merkle membership + P-256
assertion → tokens minted on new rollup. See Part IV (§38–54) for full migration flow.

---

## 11. Security properties

### Withdrawal security

Under L2 soundness failure, attacker can forge L2→L1 messages but **cannot** forge P-256 assertions
from genuine SEP keys → cannot withdraw.

### Replay protection

| Vector                    | Mitigation                                     |
| ------------------------- | ---------------------------------------------- |
| Same withdrawal assertion | `usedNonces` mapping                           |
| Cross-chain               | `chain_id` + `portal_address` in payload       |
| Cross-user                | Pubkey-to-enrollment binding                   |
| Cross-operation           | Domain separator per operation type            |
| L2→L1 message             | Outbox bitmap                                  |
| Double migration          | Nullifier `poseidon2(user_id, source_version)` |

### Deposit security

CREATE2 locking (only `SweepExecutor` deployable) + storage proof soundness (MPT against trustless
state root relay).

---

## 12. Transfer detection and validation

### Recipient validation

1. **Discover** note + `RecipientEvent` via PXE tag-based sync
2. **Pair** receipt to note via shared `noteHashInner`
3. **Verify** ECDSA P-256 sig over canonical 171-byte payload (V3 format: domain separator +
   `noteHashInner` + `amount` + `escrowAnchorHash` + `senderTpkMHash` + `senderKeyHash` +
   `l1BlockNumber`)
4. **Check** `senderKeyHash` consistency (recompute from pubkey)
5. **Check** `receipt.amount === note.amount`
6. **Verify** sender enrollment: derive `userId`, call `isEnrolledUser()` on L1
7. If revoked, check point-in-time validity via `enrolledAt`/`expiresAt` timestamps vs receipt's
   `l1_block_number`
8. **Annotate** as authoritative (`provenanceType = "receipt"`)

### Sender change validation

1. **Discover** `SenderEvent`, filter zero-crypto sentinels
2. **Verify** ECDSA sig over 170-byte sender-change payload
3. **Locate** change note by `(txHash, noteRandomness)`
4. **Conservation audit**: `Σ(inputs) == transfer + change`
5. **Annotate** as `provenanceType = "change_derived"`

### Point-in-time enrollment check

When `isEnrolledUser()` returns false:

```
valid_at_signing = (receipt_block_timestamp >= enrolledAt)
                 ∧ (expiresAt == 0 || receipt_block_timestamp < expiresAt)
```

`l1_block_number` is signed in the receipt payload → tamper-proof.

See Part II §22 for full receipt system details including event structs, capsule layout, and
byte-level payload specification.

---

## 13. Balance recovery after device loss

### What's lost vs. recoverable

| Asset                          | Recoverable?                               |
| ------------------------------ | ------------------------------------------ |
| Master secret key / Aztec keys | Yes (seed phrase backup or apple Keychain) |
| P-256 device key               | **No** (hardware-bound)                    |
| L2 notes + encrypted events    | Yes (PXE re-sync with recovered `ivsk`)    |
| Attested Ledger DB             | Yes (must rebuild from chain data)         |

### Recovery procedure (no migration)

1. **Restore** master secret key → derive all Aztec keys (same `tpk_m_hash`)
2. **Enroll new device**: admin enrolls new `userId` (same `tpkMHash`, new P-256 key). Old
   enrollment doesn't technically need revocation, but the user may want to revoke e.g. in the event
   the device was stolen.
3. **PXE re-sync** from genesis with recovered keys
4. **Rehydrate received transfers**: verify receipt sigs (use sender's pubkey from events), check
   enrollment at `l1_block_number`
5. **Rehydrate change notes**: verify sender-change sigs (old pubkey in event), conservation audit
6. **Rehydrate deposits**: match L1 events to L2 notes

All funds recoverable, **including in-flight exits** (see below).

### In-flight exit recovery

If the user had an in-flight L2→L1 exit (tokens burned on L2, L2→L1 message in Outbox), the new
enrollment can complete it. The L2→L1 message content hash is
`sha256ToField(abi("withdraw(address,uint256,address)", recipient, amount, 0))` — it binds to
`(recipient, amount)`, not `userId`. After re-enrollment, the user calls `withdraw()` with their new
`userId`, produces a new assertion, and the Outbox message is consumed normally. The same applies
after key rotation (revoke + re-enroll): in-flight exits from the old enrollment are recoverable
under the new one.

### Recovery + migration

| Scenario                                 | Funds recoverable?                                  |
| ---------------------------------------- | --------------------------------------------------- |
| No migration                             | Yes                                                 |
| Migration occurred, old rollup live      | Yes (recover on old rollup → exit → deposit on new) |
| Migration occurred, old rollup shut down | **Only with admin-mediated fallback**               |
| Old rollup shut down, no admin fallback  | **Permanent loss**                                  |

Admin-mediated migration: admin verifies identity (master key ownership) + balance (reconstruct from
chain data) → mints on new rollup. Not in v1 design.

---

## 14. Dependencies

### Existing Aztec infrastructure

`IInbox.sendL2Message()`, `IOutbox.consume()`, `IRegistry`, `Hash.sha256ToField()`, `FrontierLib`,
`context.consume_l1_to_l2_message()`, `context.message_portal()`, OpenZeppelin `P256.sol`, Ethereum
MPT verification library.

### New components to build

`AttestedPortal.sol`, `StealthSweepFactory.sol`, `SweepExecutor`, `L1StateRootOracle.sol`,
`AttestedBridge.nr`, `TrustedRootRegistry.nr`, `MigrationBridge.nr`, content hash library, assertion
payload builders (L1+L2+TS), `aztec-nr` fork (explicit note randomness), stealth address derivation
library (TS).

---

## 15. L1 verification of App Attest (enrollment + withdrawal)

### Terminology (Apple App Attest)

- **Attestation**: a one-time (or rare) artifact proving a freshly generated Secure Enclave key is
  genuine and tied to our app (certificate-chain based; P-384/SHA-384 at root level, P-384/SHA-256
  at intermediate level).
- **Assertion**: a frequent per-request signature (P-256/SHA-256) under an already-attested key over
  a challenge/payload, with App Attest replay/counter properties.

### What needs to be proven on L1

1. **Apple root → intermediate cert validity (P-384/SHA-384)** Verified inside a succinct proof
   (e.g. Groth16) whose public inputs include:

   - Apple root public key (checked against an onchain constant / allowlist)
   - intermediate public key
   - commitment to the intermediate certificate "to-be-signed" bytes (so the proof is bound to the
     actual certificate contents)

2. **Intermediate cert → credential / key attestation (P-384/SHA-256)** Also verified inside a
   succinct proof (Groth16), since the intermediate key is P-384. The intermediate public key is
   used to verify the signature over the credential certificate (or equivalent attestation
   statement) that commits to:

   - the Secure Enclave P-256 public key
   - our app identifier / bundle ID (e.g. `xyz.obsidion.mobile`)
   - any required App Attest fields (challenge, AAGUID, etc., per the chosen v0 format)

3. **Per-withdraw assertion (P-256/SHA-256)** The portal verifies an App Attest assertion under the
   registered Secure Enclave public key over a canonical withdrawal payload that binds at least:
   - domain separator: chain id + portal address + token address + "WITHDRAW_V0"
   - recipient + amount
   - nonce/request id + expiry
   - Attested Ledger snapshot binding (e.g. checkpoint S / snapshot id)
   - any additional fields needed to enforce "authoritative (L1-final) Attested Ledger balance"

### Enrollment to amortize expensive attestation checks (admin-gated, v1)

To avoid verifying the Apple P-384 chain on every withdrawal, v1 performs the expensive attestation
verification only during onboarding:

- **enrollUser(attestationProof, attestationData, tpk_m, ...)** (admin/relayer):
  - verifies both P-384 signature steps via succinct proof(s) (Groth16)
  - extracts the Secure Enclave P-256 public key that is bound to our app
  - computes `user_id = poseidon2Hash([tpk_m_hash, sender_key_hash])`
  - records enrollment as:
    - a mapping `enrolled[user_id] = true`, and
    - a Merkle accumulator root `enrolledRoot` with leaf = `user_id` (for migration snapshots)

Subsequent withdrawals use assertion-only verification:

- **Withdraw(assertion, user_id, ...)**:
  - requires `enrolled[user_id] == true` (and optionally `enrolled_until` not expired)
  - verifies the App Attest assertion over the canonical withdrawal payload
  - enforces portal replay protection (nonce/request id)

Security note: registering once and asserting many times shifts the threat model to the security of
the Secure Enclave key over time (e.g. device compromise/jailbreak enabling unauthorized assertion
generation). This can be mitigated operationally via withdrawal limits, delays, **expiry/rotation**,
and revocation mechanisms.

---

# Part II — Attested Ledger

---

## 16. Abstract

The Attested Ledger is an on-device, per-token annotation layer that sits on top of the Aztec PXE's
note store. It does **not** mirror PXE state; instead, it stores Obsidion-specific provenance
decisions ("is this note authoritative?") and verifies incoming transfer receipts bearing ECDSA P256
signatures. By separating **provenance** (who authorized) from **soundness** (correct execution),
the attested ledger can reject notes that appear on-chain but lack a valid receipt from a registered
Obsidion client — providing protection against catastrophic L2 soundness bugs.

The current implementation is a **functional prototype** with mock components: the P256 signer is a
Barretenberg-backed mock (not Apple App Attest), enrollment checks are absent, L1 interactions are
stubbed, and there is no backend integration. Despite these mocks, the core data flow — from
client-side note hash precomputation through capsule transport, on-chain encrypted event emission,
recipient-side decryption, signature verification, and reorg-safe annotation — is fully implemented
and tested end-to-end against the Aztec sandbox.

---

## 17. Problem statement

### 17.1 The L2 soundness assumption

Aztec's privacy model relies on ZK proofs to guarantee value conservation: input notes are
nullified, output notes sum correctly, and no tokens are created or destroyed outside of
minting/burning. If an L2 soundness bug were discovered, an attacker could:

- **Fabricate notes** from thin air (free-mint)
- **Skip nullification** of spent notes (double-spend)
- **Inflate change notes** (retain full balance while appearing to send)

All three attacks produce structurally valid notes that the PXE happily accepts.

### 17.2 What the attested ledger provides

The attested ledger introduces a **second, orthogonal check**: every incoming transfer note must be
accompanied by a receipt — a signed attestation from a registered Obsidion client — before the
recipient's app treats it as spendable value. Without a valid receipt, the note is visible but not
authoritative.

| Guarantee                             | ZK proof | Receipt |
| ------------------------------------- | -------- | ------- |
| Value conservation (inputs = outputs) | Yes      | No      |
| Note nullification (no double-spend)  | Yes      | No      |
| WHO authorized the transfer           | No       | Yes     |
| WHAT amount they intended to send     | No       | Yes     |

The receipt and the ZK proof cover **non-overlapping** guarantees. Together they provide
defense-in-depth: an attacker must compromise **both** the ZK system and the receipt system to
produce fraudulent authoritative notes.

### 17.3 Two-balance model

From a single set of PXE notes, the attested ledger derives two balances:

- **UX spendable** (`uxSpendable`): sum of all active notes (PXE view). This is what the user "sees"
  as their balance and can spend on L2.
- **Authoritative spendable** (`authoritativeSpendable`): sum of active notes that have been
  annotated as authoritative. This is the balance eligible for withdrawal/migration.

Notes without annotations are implicitly `unknown` — they count toward `uxSpendable` but not
`authoritativeSpendable`.

---

## 18. Architecture overview (on-device)

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Recipient Device                           │
│                                                                    │
│  ┌──────────┐    ┌──────────────┐    ┌──────────────────────────┐ │
│  │   PXE    │───>│ PxeDataSource│───>│      AttestedLedger       │ │
│  │          │    │ (NoteLogSrc) │    │                          │ │
│  │ - notes  │    │ - getNotes() │    │ KV: annotations  (map)  │ │
│  │ - events │    │ - getNoteBy  │    │ KV: receipts     (map)  │ │
│  │          │    │   Hash()     │    │ KV: transactions (map)  │ │
│  │          │    │ - getReceipt │    │                          │ │
│  └──────────┘    │   Event()    │    │ - markNoteAuth*()       │ │
│                  └──────────────┘    │ - recordOutgoingTransfer │ │
│                                      │ - reconcilePending*()   │ │
│                                      │ - computeBalances()     │ │
│                                      │ - rollbackToBlock()     │ │
│                                      └──────────────────────────┘ │
│                                                                    │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │                    AztecAsyncKVStore                         │  │
│  │               (IndexedDB / LMDB backend)                    │  │
│  └──────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

Key design decisions:

- **No PXE mirroring** — PXE is the source of truth for note facts (active/nullified, amount, note
  hash, block number). The attested ledger stores only annotations and receipts.
- **Scoped stores** — KV map keys are prefixed by `(scope, token)` to support multiple
  accounts/tokens without collision.
- **Lazy annotation** — un-annotated notes are implicitly `unknown`. Annotations are created only
  when provenance is established.

---

## 19. Identity model

### 19.1 Key hashing functions

All identity-related hashes use **poseidon2** to produce field-safe output. SHA256 was abandoned
because its 256-bit output can exceed the BN254 scalar field modulus (~2^254), causing silent data
loss when stored as `Fr`.

```typescript
computeSenderKeyHash(p256PubKey: Buffer): Promise<Fr>
  = poseidon2Hash(packBytesToFields(p256PubKey))

computeTpkMHash(tpkM.x: Fr, tpkM.y: Fr): Promise<Fr>
  = poseidon2Hash([tpkM.x, tpkM.y])

computeUserId(tpkMHash: Fr, senderKeyHash: Fr): Promise<Fr>
  = poseidon2Hash([tpkMHash, senderKeyHash])
```

### 19.2 Deviation from v2 spec

The v2 document specified:

- `p256_pubkey_hash_field = sha256(p256_pubkey_bytes)` mapped to a field
- `user_id = Poseidon2Sep(p256_pubkey_hash_field, tpk_m_hash, SEP_USER_ID)` with a domain separator

The implementation uses:

- `senderKeyHash = poseidon2Hash(packBytesToFields(p256PubKey))` (poseidon2 over byte-safe packed
  fields, not sha256)
- `userId = poseidon2Hash([tpkMHash, senderKeyHash])` (no domain separator yet)

The domain separator (`SEP_USER_ID`) is deferred until the enrollment registry is implemented.

---

## 20. ObsidionToken contract

The `ObsidionToken` contract (`contracts/obsidion_token/src/main.nr`) is a custom Noir token
contract with the following structure:

- **Note type**: Standard `UintNote { value: u128 }` from aztec-nr's `uint-note` crate. No custom
  join key — the `noteHashInner` in the receipt event is the canonical binding between note and
  receipt.
- **Storage**: `private_balances: Owned<BalanceSetReceipt>`, `name`, `symbol`, `decimals`, `minter`.
- **Key function**: `transfer_private_to_private(from, to, amount, note_randomness, _nonce)` —
  performs a private transfer with caller-provided randomness, capsule-loaded receipt, and
  conditional capsule-loaded sender-change event. `note_randomness` serves as the receipt capsule
  slot key; `note_randomness + 1` is the sender-change capsule slot key.
- **Receipt emission**:
  `self.emit(recipient_event).deliver_to(to, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.
- **Sender-change emission** (conditional):
  `self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN)` — only when
  change > 0 (capsule present).
- **Inlined aztec-nr code**: `note_with_randomness.nr` and `balance_set_receipt.nr` are inlined from
  aztec-nr due to `pub(crate)` visibility restrictions on `NewNote` and `prefix_with_tag`.

The contract does **not** have public state for total supply (removed to simplify).

---

## 21. L2 private transfer — end-to-end flow

### 21.1 Sender-side: precompute, sign, submit

1. **Generate randomness**: `noteRandomness = Fr.random()`
2. **Precompute note hash**:
   `noteHashInner = computeUintNoteHashInner({ amount, owner, storageSlot, randomness })` using
   two-round poseidon2 with `GENERATOR_INDEX__NOTE_HASH`.
3. **Build and sign receipt** (signature 1): construct the canonical 171-byte receipt payload
   binding all receipt fields, `sha256(payload)`, sign with ECDSA P256.
4. **Build and sign sender-change event** (signature 2): construct the canonical 170-byte
   sender-change payload, `sha256(payload)`, sign with ECDSA P256. Callers **must** pass
   `senderNoteRandomness` to `buildTransferCapsule` for all transfers that may produce change (i.e.,
   `sendToken`, `buildBurnCapsule`, `buildPaylinkTransferCapsules`). Omitting it produces an
   all-zero sentinel SenderEvent that `syncNewNoteAnnotations` skips, leaving the change note
   unannotated.
5. **Encode merged transfer capsule**: pack all recipient + sender data into a single 16-field
   `Fr[]` via `encodeTransferCapsule`. Capsule slot key: `k = noteRandomness`. For zero-change
   transfers (full-amount send), the sender crypto fields `[11-15]` are all zeros (sentinel). For
   paylink claims, `escrowAnchorHash` (field `[2]`) is set to the deposit `noteHashInner`; for
   normal transfers it is `Fr.ZERO`.
6. **Submit transaction**: call `transfer_private_to_private(from, to, amount, noteRandomness, 0)`
   with `capsules: [transferCapsule]`.

### 21.2 Contract execution

1. Validate caller authwit and `from != to`.
2. `_decrease_private_balance_with_change_randomness(from, amount, max_notes, note_randomness)` —
   nullify sender's input notes, create change note using the **same** `note_randomness` as the
   recipient note (shared randomness — see §23.1). When change is zero, `add_with_randomness` is a
   no-op (no note created). `burn_private` also calls
   `_decrease_private_balance_with_change_randomness` (not the original
   `_decrease_private_balance`), loads a burn capsule, and emits a `SenderEvent` for the change note
   — mirroring `transfer_private_to_private`.
3. `_increase_private_balance_with_randomness(to, amount, randomness)` — create recipient note using
   caller-provided randomness via inlined `create_and_deliver_note_with_randomness`.
4. Load merged transfer capsule: `capsules::load(self.address, note_randomness)` → `[Field; 16]`.
5. Build `RecipientEvent` from fields `[0,1,2,3,4,5,6-10]`.
6. Emit: `self.emit(recipient_event).deliver_to(to, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.
7. Build `SenderEvent` from fields `[0,1,3,4,5,11-15]`.
8. Emit: `self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.
9. Cleanup: `capsules::delete(self.address, note_randomness)`.

   Both events are emitted unconditionally. For zero-change transfers, the sender crypto blob
   `[11-15]` is all zeros; `PxeDataSource.getSenderEvents()` filters these sentinel events by
   checking for an all-zero `senderPubKey`.

### 21.3 Recipient-side: discover, verify, annotate

1. **Discover note**: PXE syncs the encrypted note log, decrypts it, and adds the note to the note
   store.
2. **Discover receipt event**: PXE syncs the encrypted private event log, decrypts it, validates the
   event commitment against the nullifier tree.
3. **Decode receipt**: `decodeRecipientEventFromFields(packedEvent)` → `DecodedRecipientEvent`.
4. **Verify signature**: reconstruct the canonical payload from decoded fields, verify ECDSA P256.
5. **Verify key consistency**:
   `verifySenderKeyHashConsistency(senderPubKey, receipt.senderKeyHash)`.
6. **Store and annotate**: `upsertReceipt(receipt)` +
   `markNoteAuthoritativeByReceipt({ noteHashInner })`. The receipt is keyed by `noteHashInner`, so
   lookup is automatic.
7. **Compute balances**: `computeBalances()` now includes the note in `authoritativeSpendable`.

### 21.4 Sequence diagram

```mermaid
sequenceDiagram
  participant STS as Sender TS
  participant Contract as ObsidionToken
  participant RPXE as Recipient PXE
  participant RTS as Recipient TS
  participant LDB as AttestedLedger

  Note over STS: 1. Generate noteRandomness
  Note over STS: 2. Precompute noteHashInner (two-round poseidon2)
  Note over STS: 3. Build payload, sign ECDSA P256
  Note over STS: 4. Encode receipt into 10-field capsule

  STS->>Contract: transfer_private_to_private(from, to, amount, noteRandomness, nonce) + capsule(slot=noteRandomness)

  Note over Contract: Nullify sender notes, create change note
  Note over Contract: Create recipient note with caller-provided randomness
  Note over Contract: Load capsule by noteRandomness, build RecipientEvent
  Contract->>RPXE: emit encrypted note log (AES128 to recipient Ivpk)
  Contract->>RPXE: emit encrypted receipt event (AES128 to recipient Ivpk)

  Note over RPXE: Discover logs by tag
  Note over RPXE: Decrypt note + receipt event with ivsk
  Note over RPXE: Validate event commitment against nullifier tree

  RTS->>RPXE: getPrivateEvents(RecipientEvent selector)
  RPXE-->>RTS: DecodedRecipientEvent

  Note over RTS: decodeRecipientEventFromFields -> noteHashInner, amount, l1BlockNumber, senderPubKey, ecdsaSig

  RTS->>RTS: Verify ECDSA P256 signature over canonical payload
  RTS->>RTS: Verify senderKeyHash consistency (poseidon2)

  RTS->>LDB: upsertReceipt(receipt) [keyed by noteHashInner]
  RTS->>LDB: markNoteAuthoritativeByReceipt(noteHashInner)

  Note over LDB: Validate note exists in PXE
  Note over LDB: Look up receipt by note's noteHashInner
  Note over LDB: Check amount binding
  Note over LDB: Write annotation keyed by noteHashInner

  RTS->>LDB: computeBalances()
  LDB-->>RTS: uxSpendable, authoritativeSpendable
```

---

## 22. Receipt system

### 22.1 RecipientEvent struct (Noir)

```noir
#[event]
struct RecipientEvent {
    note_hash_inner: Field,     // [0]
    amount: Field,              // [1]
    escrow_anchor_hash: Field,  // [2]  Fr.ZERO for normal transfers; deposit noteHashInner for paylink claims
    sender_tpk_m_hash: Field,   // [3]  poseidon2(tpkM.x, tpkM.y)
    l1_block_number: Field,     // [4]  L1 block observed before signing
    crypto_a: Field,            // [5]  ┐
    crypto_b: Field,            // [6]  │ 129-byte crypto blob
    crypto_c: Field,            // [7]  │ packed at 31 bytes/field
    crypto_d: Field,            // [8]  │
    crypto_e: Field,            // [9]  ┘
}
```

`receipt_id` was removed — `noteHashInner` is the unique binding between note and receipt (see §22.6
for rationale). The capsule slot key is now `note_randomness` instead of `receipt_id`.

### 22.1a SenderEvent struct (Noir)

```noir
#[event]
struct SenderEvent {
    recipient_note_hash_inner: Field,  // [0]
    transfer_amount: Field,            // [1]  u128 cast to Field
    note_randomness: Field,            // [2]  shared with recipient note + change note
    sender_tpk_m_hash: Field,          // [3]
    l1_block_number: Field,            // [4]
    crypto_a: Field,                   // [5]  ┐
    crypto_b: Field,                   // [6]  │ 129-byte crypto blob
    crypto_c: Field,                   // [7]  │ packed at 31 bytes/field
    crypto_d: Field,                   // [8]  │
    crypto_e: Field,                   // [9]  ┘
}
```

Delivery: `self.emit(sender_event).deliver_to(from, MessageDelivery.UNCONSTRAINED_ONCHAIN)`.

**Why no `changeAmount` or `changeNoteHashInner`**: the sender cannot know the exact change amount
until simulation executes `try_sub` (note selection). Including change fields would require
post-simulation signing, which is undesirable (chicken-and-egg problem). Change notes are located
deterministically by `(txHash, noteRandomness)` from PXE note metadata. The per-tx conservation
audit (§24.4c) catches inflation that the signature cannot.

**Capsule slot key**: both events share a single merged capsule at `k = note_randomness`.

Field `[4]` is the L1 block number the sender observed right before signing the receipt. It is
included in the signed payload so tampering is detectable. The recipient uses it to verify that if
the sender was later revoked on L1, the revocation occurred after this block (TOCTOU mitigation).

Fields `[5..9]` carry the P256 public key (64 bytes) and ECDSA signature (65 bytes = r 32 + s 32 +
v 1) byte-packed across 5 `Field` elements at 31 bytes each.

### 22.2 Receipt payload and ECDSA P256 signing

The signed payload is a deterministic 171-byte buffer:

```
Offset  Length  Field
──────  ──────  ─────────────────────────
0       19      "OBSIDION_RECEIPT_V3" (ASCII domain separator)
19      32      note_hash_inner.toBuffer()
51      16      amount (u128, big-endian)
67      32      escrow_anchor_hash.toBuffer()  (Fr.ZERO for normal transfers)
99      32      sender_tpk_m_hash.toBuffer()
131     32      sender_key_hash.toBuffer()
163     8       l1_block_number (u64, big-endian)
                ─────
Total:  171 bytes
```

`escrow_anchor_hash` was added in V3 to support paylink escrow provenance: for paylink claims, this
is set to the deposit `noteHashInner` so the claimant can verify the deposit receipt. For normal P2P
transfers, it is `Fr.ZERO`. The domain separator was bumped from V2 to V3.

Sign flow: `sha256(payload)` → `ecdsa.constructSignature(hash, privateKey)` →
`EcdsaSignature { r, s, v }`.

**l1_block_number**: The sender queries the latest L1 block number right before constructing the
payload. Because it is part of the signed data, it cannot be tampered with by an attacker. The
recipient can later check the sender's enrollment status at this block on L1, preventing a revoked
sender from replaying a receipt signed after revocation.

**AssertionProvider**: The signer is abstracted behind the injectable `AssertionProvider` interface
(`sign`, `verify`, `publicKey`). `AttestedLedger` takes a provider as a constructor parameter. The
default implementation (`P256AssertionProvider`) wraps Barretenberg's `Ecdsa` class with `secp256r1`
curve. In production this will be replaced by an `AssertionProvider` backed by Apple App Attest
using a real Secure Enclave P256 key. Tests use `createMockAssertionProvider()`.

### 22.3 Byte-safe field packing (31 bytes per field)

BN254 `Fr` has a modulus of ~2^254. A 32-byte buffer can exceed this modulus, causing silent data
loss via `Fr.fromBuffer()`. The solution: pack byte arrays into 31-byte chunks (max value 2^248),
right-aligned in 32-byte buffers. This guarantees lossless round-trips for P256 keys and ECDSA
signatures.

Crypto blob layout (129 bytes → 5 fields):

```
0..63     pubkey (x, y)    64 bytes
64..95    sig.r            32 bytes
96..127   sig.s            32 bytes
128       sig.v            1 byte
```

**App Attest compatibility.** The 5-field crypto blob has a capacity of 5 × 31 = **155 bytes**. When
we migrate from mock P256 signatures to Apple App Attest assertions, the blob layout changes to:

```
0..36     authenticatorData    37 bytes  (rpIdHash 32 + flags 1 + signCounter 4)
37..68    sig.r                32 bytes  (raw P256, DER stripped)
69..100   sig.s                32 bytes
                         total 101 bytes → fits in 155 with 54 bytes headroom
```

App Attest attestation (the one-time enrollment with x5c certificate chain) is several KB and is
handled out-of-band — it is not needed per-transfer. Only the assertion (per-action proof) is
embedded in the crypto blob. The public key is stored server-side from the attestation step, so it
does not need to be sent in-band per-transfer. Since App Attest uses the same P256 curve, the
verification logic remains structurally identical — the only change is that the signed message
becomes `authenticatorData || sha256(clientData)` instead of `sha256(receiptPayload)`.

### 22.4 Capsule transport

Capsules inject unconstrained oracle data into a private function call, keyed by
`(contract_address, slot_key)`. The sender encodes the signed recipient and sender data into
`Fr[16]` via `encodeTransferCapsule()`, creates a
`new Capsule(token.address, noteRandomness, capsuleData)`, and passes it with the transaction's
`send()` options. The contract loads it with `capsules::load(self.address, note_randomness)`.

`note_randomness` is used as the capsule slot key because it is unique per transaction (randomly
generated) and known to both the sender TS code and the Noir contract at load time.

Capsule data is **unconstrained** — correctness is enforced by the app's policy: "only honor a note
as authoritative if both the note AND a matching signed receipt exist."

### 22.5 Private event encryption and discovery

The `self.emit(event).deliver_to(recipient, UNCONSTRAINED_ONCHAIN)` pipeline:

1. Serialize the `RecipientEvent` struct into 10 `Fr` fields.
2. Prepend a random `Field` (prevents event commitment preimage attacks).
3. Encode the message (prepend metadata field with type ID + event selector).
4. AES128-encrypt to recipient's incoming viewing public key (`Ivpk`) via ECDH shared secret.
5. Prepend a discovery tag derived from sender-recipient handshake.
6. Emit as `context.emit_private_log(tag, ciphertext)`.

In `UNCONSTRAINED_ONCHAIN` mode, the AES128 encryption is **not** constrained in the proving circuit
(removed via dead-code elimination), saving ~34k gates compared to `CONSTRAINED_ONCHAIN`. The event
commitment is still emitted as a nullifier for authenticity verification.

The recipient discovers the event via `pxe.getPrivateEvents(eventSelector, filter)`, which decrypts
the ciphertext with the recipient's `ivsk`, strips metadata and randomness, validates the event
commitment against the nullifier tree, and returns the raw event fields.

**Event size constraints**: `MESSAGE_PLAINTEXT_LEN` = 14 fields. After metadata (1 field) and
randomness (1 field), `MAX_EVENT_SERIALIZED_LEN` = 12 fields. Our `RecipientEvent` (10 fields) and
`SenderEvent` (10 fields) both fit within this limit. Random padding is added to produce a
fixed-length ciphertext (`MESSAGE_CIPHERTEXT_LEN`), hiding the actual event size.

### 22.6 Complete receipt anatomy

A "receipt" in this system is not a single monolithic blob. It is composed of three layers that
serve different purposes:

#### Layer 1: Signed payload (171 bytes) — the data that is signed

```
"OBSIDION_RECEIPT_V3" || note_hash_inner || amount
|| escrow_anchor_hash || sender_tpk_m_hash
|| sender_key_hash || l1_block_number
```

This is the canonical byte buffer constructed by `buildReceiptPayload()`. It is hashed with SHA-256
and then signed with ECDSA P256. The `sender_key_hash` is not transmitted in the on-chain event (it
can be recomputed from the public key by the verifier), but it is included in the signed data to
bind the key hash to the receipt.

#### Layer 2: On-chain event (10 Fields) — the data transmitted to the recipient

```
[0]   note_hash_inner      — precomputed inner note hash (primary key)
[1]   amount               — transfer amount (as Field)
[2]   escrow_anchor_hash   — Fr.ZERO for normal transfers; deposit noteHashInner for paylink claims
[3]   sender_tpk_m_hash    — poseidon2(tpkM.x, tpkM.y) of sender
[4]   l1_block_number      — L1 block at signing time (as Field)
[5]   crypto_a             ┐
[6]   crypto_b             │ 129-byte blob: pubkey_x(32) || pubkey_y(32)
[7]   crypto_c             │              || sig_r(32) || sig_s(32) || sig_v(1)
[8]   crypto_d             │ packed at 31 bytes per Field
[9]   crypto_e             ┘
```

This is the `RecipientEvent` Noir struct, serialized to 10 `Fr` fields. It carries everything the
recipient needs to verify the receipt: the transfer metadata, the sender's P256 public key, and the
ECDSA signature — all encrypted to the recipient.

#### Layer 3: Stored record (`ReceiptRecord`) — the data persisted in the attested ledger KV store

```typescript
{
  noteHashInner, amount,
  senderTpkMHash, senderKeyHash, senderPubKeyHex, ecdsaSigHex,
  l1BlockNumber, verificationStatus, verificationError?
}
```

This is decoded from the on-chain event by `decodeRecipientEventFromFields()` and enriched with
`senderKeyHash` (recomputed from the public key). Stored keyed by `noteHashInner`.

#### Why `receipt_id` was removed

The `receipt_id` field was originally a join key linking a note to its receipt event. Since the
receipt event already contains `note_hash_inner` — a cryptographically unique identifier derived
from the note preimage — the join is redundant. Removing `receipt_id` yields:

- **Simpler note type**: standard `UintNote { value: u128 }` instead of custom
  `ObsidionTransferNote { value: u128, receipt_id: Field }`
- **Smaller payload**: 171 bytes instead of 235 bytes (if receipt_id were still present)
- **Fewer fields**: 10 on-chain fields instead of 12
- **No replay guard needed**: receipts are keyed by `noteHashInner` (1:1 by construction)
- **`note_randomness` as capsule key**: replaces `receipt_id` for capsule slot addressing

#### What is NOT in the receipt

| Field                             | Why absent                                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `receipt_id`                      | Removed — `noteHashInner` is the canonical binding; see rationale above                                                    |
| `sender_key_hash`                 | Not in the event; recomputed by recipient from `senderPubKey` via `poseidon2(packBytesToFields(pubKey))`                   |
| `authData` / App Attest assertion | Mocked in current design; the mock replaces App Attest with pure ECDSA P256. Production will include real assertion data   |
| `note_randomness`                 | Part of the note preimage, not the receipt. The sender uses it to precompute `note_hash_inner` and as the capsule slot key |

---

## 23. Caller-provided note randomness

### Why it's needed

The sender must precompute `noteHashInner` **before** transaction execution to include it in the
signed receipt. Normally, aztec-nr generates random note randomness internally during
`PrivateSet::insert()`, making the hash unpredictable.

### How it works

The sender generates `noteRandomness = Fr.random()` and computes a two-round poseidon2 hash matching
the standard `UintNote`'s `#[note]` macro formula:

```
partial_commitment = poseidon2_hash_with_separator(
  [owner, storage_slot, randomness],
  GENERATOR_INDEX__NOTE_HASH
)
noteHashInner = poseidon2_hash_with_separator(
  [partial_commitment, value],
  GENERATOR_INDEX__NOTE_HASH
)
```

This two-round hash supports the partial note system in aztec-nr (the first round hashes
owner-specific fields, the second round incorporates the note value). It is implemented in
`noteHash.ts` as `computeUintNoteHashInner()`. The contract accepts the randomness as a parameter
and delegates to inlined `create_and_deliver_note_with_randomness()`, which replaces the standard
`PrivateSet::insert()` flow.

### 23.1 Shared randomness for change notes

The same `noteRandomness` is reused for **both** the recipient note and the sender's change note.
This enables the sender to precompute `changeNoteHashInner` before execution:

```typescript
changeNoteHashInner = computeUintNoteHashInner({
  amount: inputTotal - transferAmount, // expectedChange
  owner: senderAddress,
  storageSlot: PRIVATE_BALANCES_SLOT,
  randomness: noteRandomness, // shared with recipient note
})
```

The contract uses `_decrease_private_balance_with_change_randomness` (an internal function) which
passes `note_randomness` through to `add_with_randomness` for the change note. `burn_private`
continues to use the original `_decrease_private_balance` with internally-generated randomness.

**Collision safety**: although both the recipient note and the change note use the same
`randomness`, their `noteHashInner` values differ because `owner` is a distinct input to
`poseidon2_hash_with_separator` — the recipient's `owner` is `to` while the change note's `owner` is
`from`, and `from != to` is asserted.

**Privacy trade-off**: a recipient who learns the sender's address and the shared `noteRandomness`
(both obtainable from the encrypted event and block data) could brute-force the sender's
`inputTotal` by iterating candidate amounts and checking if the resulting `changeNoteHashInner`
appears in the note hash tree. This is an acceptable information leak because:

1. In most transfers the input notes are already visible to the sender and are nullified publicly.
2. The recipient already knows the transfer amount (it is in the receipt).
3. The brute-force space is bounded by practical `UintNote` values.

This trade-off was considered acceptable for the simplicity it provides: no additional ABI
parameter, no separate randomness generation, and deterministic `changeNoteHashInner` precomputation
using a single `Fr`.

**Zero-change case**: when `expectedChange === 0`, no change note is created (the contract's
`add_with_randomness` is a no-op for zero). The merged capsule's sender crypto fields `[11-15]` are
all zeros. The contract still emits a `SenderEvent` with the zero crypto blob (sentinel).
`PxeDataSource.getSenderEvents()` filters these out by checking for an all-zero `senderPubKey`, so
no annotation is written for the non-existent change note.

### Inlined aztec-nr code

Two files are inlined from aztec-nr due to `pub(crate)` visibility on `NewNote` and
`prefix_with_tag`:

- `note_with_randomness.nr` — full note creation, hash, oracle notification, encrypted log emission
- `balance_set_receipt.nr` — extends `BalanceSet` with `add_with_randomness()`

---

## 24. AttestedLedger

### 24.1 Stored types

#### `NoteAnnotation` (keyed by `noteHashInner`)

```typescript
interface NoteAnnotation {
  noteHashInner: string // primary key (reorg-stable, Fr hex)
  authoritativeStatus: AuthoritativeStatus // "unknown" | "non_authoritative" | "authoritative"
  provenanceType: ProvenanceType // "deposit" | "receipt" | "change_derived"
  decidedAtL2Block: number // L2 block number — rollback boundary
}
```

#### `ReceiptRecord` (keyed by `noteHashInner`)

```typescript
interface ReceiptRecord {
  noteHashInner: string // Fr hex — primary key, binds to a specific note
  amount: string // decimal string
  senderTpkMHash: string // Fr hex — poseidon2(tpkM.x, tpkM.y)
  senderKeyHash: string // Fr hex — poseidon2(packBytesToFields(p256PubKey))
  senderPubKeyHex: string // 64-byte P256 pubkey (x,y), hex
  ecdsaSigHex: string // 65-byte ECDSA sig (r,s,v), hex
  l1BlockNumber: string // decimal string — L1 block at signing time
  verificationStatus: VerificationStatus // "pending" | "valid" | "invalid"
  verificationError?: string
}
```

#### `DepositRecord` (keyed by `messageKey:messageLeafIndex`)

```typescript
interface DepositRecord {
  depositKey: string // composite key: "${messageKey}:${messageLeafIndex}"
  l1BlockNumber: string // decimal string — L1 block of deposit tx
  amount: string // decimal string — deposit amount
  messageKey: string // bytes32 hex — Inbox message key
  messageLeafIndex: string // decimal string — Inbox leaf index
  claimSecretHash: string // hex — secret hash for L2 message consumption
  l2ClaimTxHash?: string // hex — L2 claim tx hash (set after claiming)
  noteHashInner?: string // hex — linked note hash (set after matching)
}
```

> **Note**: Sender-side change note annotation is derived entirely from on-chain `SenderEvent`s (see
> §24.4a below).

All stored types have Zod schemas for runtime validation of values loaded from the KV store.

#### `NoteFacts` (runtime, not stored)

```typescript
interface NoteFacts {
  noteHashInner: string // NoteDao.noteHash — inner note hash (Fr hex)
  amount: bigint // decoded note value
  l2BlockNumber: number // L2 block of inclusion
  status: NoteLiveness // "active" | "nullified"
  txHash: string // NoteDao.txHash — transaction that created this note
  noteRandomness: string // NoteDao.randomness — randomness injected into note hash
  siloedNullifier: string // NoteDao.siloedNullifier — for conservation audit
}
```

### 24.2 Annotation key: `noteHashInner` (reorg-stable)

Annotations are keyed by `noteHashInner` — the inner note hash — instead of `noteIndex` (the
note-hash-tree leaf position). This is the critical design choice for reorg resilience:

| Property           | `noteIndex`                | `noteHashInner`                                    |
| ------------------ | -------------------------- | -------------------------------------------------- |
| Reorg-stable       | No — tree position changes | Yes — same preimage = same hash                    |
| Unique             | Yes (tree leaf)            | Practically yes (includes per-note random `Field`) |
| Available from PXE | `NoteDao.index`            | `NoteDao.noteHash`                                 |

`noteHashInner` is deterministic from the note preimage `(value, owner, storage_slot, randomness)`,
all of which are caller-provided. Same transaction bytes → same note → same `noteHashInner`,
regardless of which block the tx lands in.

### 24.3 `markNoteAuthoritativeByReceipt` validation steps

The full validation flow (in order):

1. **Note lookup**: find note by `noteHashInner` in PXE via `NoteLogSource`. Throw if missing.
2. **Receipt lookup**: find receipt by `note.noteHashInner` in the `receipts` map. Throw if missing.
   (Receipts are keyed by `noteHashInner`, so the binding is structural.)
3. **Already-annotated guard**: check `annotations[noteHashInner]`.
   - If annotation exists with `provenanceType === "receipt"` → **idempotent return** (post-reorg
     no-op).
   - If annotation exists with a **different** provenance → throw "already annotated".
4. **Amount binding**: `receipt.amount === note.amount`.
5. **ECDSA P256 signature verification**: reconstruct canonical payload, verify against
   `receipt.senderPubKeyHex` and `receipt.ecdsaSigHex`.
6. **senderKeyHash consistency**: verify `poseidon2Hash(packBytesToFields(pubKey))` matches
   `receipt.senderKeyHash`.
7. **Write annotation**: atomically write `NoteAnnotation` keyed by `noteHashInner` inside
   `store.transactionAsync()`.

Steps 4 (receiptId cross-validation) and 8 (replay guard) from the previous design were removed
because `receipt_id` no longer exists. Receipts are keyed by `noteHashInner`, making the binding
structural and replay impossible by construction (one `noteHashInner` can have at most one receipt).

### 24.4 Deposit and change note annotation

- **Deposits**: `markNoteAuthoritativeDeposit({ noteHashInner, depositKey? })` — marks by caller
  intent. Provenance type = `deposit`. When `depositKey` is provided, the linked `DepositRecord` is
  updated with the matched `noteHashInner` for traceability back to the L1 event. For full-reload
  recovery, see §24.4d below.

- **Change notes**: Change note annotation is derived from on-chain `SenderEvent`s. Change notes are
  created by `transfer_private_to_private`, `burn_private` (used by `exit_to_l1_private`), and
  paylink `deposit()` — any operation where the sender spends more than the transfer amount and
  receives change. See §24.4a below.

### 24.4a `markChangeNoteAuthoritativeBySenderEvent`

```typescript
async markChangeNoteAuthoritativeBySenderEvent(args: {
  decoded: DecodedSenderEvent
  meta: { txHash: string }
}): Promise<NoteFacts | undefined>
```

Verifies and annotates a sender's change note using an on-chain `SenderEvent`:

1. **Signature verification**: rebuild the 170-byte sender-change payload from decoded fields,
   `sha256(payload)`, verify ECDSA P256 with the embedded `senderPubKey`.
2. **Key consistency** (optional): if `senderKeyHash` is configured, verify
   `poseidon2(packBytesToFields(senderPubKey)) === expectedHash`.
3. **Locate change note**: find the unique active note with
   `note.txHash === meta.txHash && note.noteRandomness === decoded.noteRandomness.toString()`.
4. **Annotate**: write `NoteAnnotation` with `provenanceType = "change_derived"`.

Returns the matched note on success, `undefined` if no note found yet (pending).

### 24.4b `rehydrateSenderChangeNotes` (full-reload)

```typescript
async rehydrateSenderChangeNotes(args: {
  events: Array<{ decoded: DecodedSenderEvent; meta: { txHash: string; l2BlockNumber: number } }>
}): Promise<RehydrateResult>
```

Processes a batch of on-chain `SenderEvent`s to re-annotate change notes after a full reload (PXE +
KV wiped, re-synced from chain). For each event, calls `markChangeNoteAuthoritativeBySenderEvent`.
Returns `{ annotated, pending, failed }`.

### 24.4c `auditTxConservation` (per-tx value conservation)

```typescript
async auditTxConservation(args: {
  txHash: string
  senderEvents: Array<{ decoded: DecodedSenderEvent }>
  txNullifiers: string[]
}): Promise<void>
```

Verifies that for a given transaction: `sum(spent inputs) == sum(transfers) + sum(change notes)`.
Throws on violation. This catches "inflated change" bugs even if the sender signature is valid
(since the signature does not bind the change amount).

**Zero-change transfers**: no `SenderEvent` is emitted when change == 0. Rehydrate logic must handle
"transfer with no sender event = zero change" by verifying input nullification only.

### 24.4d L1-anchored deposit provenance

Deposit notes originate from an L1 `DepositToAztecPrivate` event on the TokenPortal contract,
followed by an L2 claim transaction that calls `claim_private` on the TokenBridge, which internally
mints a private note to the recipient.

**Stored type: `DepositRecord`** (KV-serializable, keyed by
`depositKey = ${messageKey}:${messageLeafIndex}`):

| Field              | Type   | Description                             |
| ------------------ | ------ | --------------------------------------- |
| `depositKey`       | string | Composite primary key (globally unique) |
| `l1BlockNumber`    | string | L1 block number of deposit tx           |
| `amount`           | string | Deposit amount (decimal)                |
| `messageKey`       | string | Inbox message key (bytes32 hex)         |
| `messageLeafIndex` | string | Inbox leaf index (decimal)              |
| `claimSecretHash`  | string | Secret hash for L2 message consumption  |
| `l2ClaimTxHash?`   | string | L2 claim tx hash, set after claiming    |
| `noteHashInner?`   | string | Linked note hash, set after matching    |

**Runtime type: `L1DepositEvent`** (returned from `L1DataSource.getPrivateDepositEvents`):

| Field                               | Type   | Description               |
| ----------------------------------- | ------ | ------------------------- |
| `amount`                            | bigint | Deposit amount            |
| `secretHashForL2MessageConsumption` | string | Secret hash (hex)         |
| `messageKey`                        | string | Inbox key (hex)           |
| `messageLeafIndex`                  | bigint | Inbox leaf index          |
| `l1BlockNumber`                     | bigint | L1 block number           |
| `l1TxHash`                          | string | L1 transaction hash (hex) |

**Initial flow** (client knows the full deposit lifecycle):

1. Bridge tokens on L1 → receive `(messageKey, messageLeafIndex, claimSecret, claimSecretHash)`.
2. `upsertDeposit(record)` to persist the deposit metadata.
3. Make message consumable on L2 (2 blocks of rollup progress).
4. Call `claim_private` on L2 → note minted → `linkDepositToClaimTx(key, l2ClaimTxHash)`.
5. Find the newly-minted note by amount/txHash →
   `markNoteAuthoritativeDeposit({ noteHashInner, depositKey })`.

**Full-reload recovery** (`rehydrateDepositNotes`):

When the KV store is wiped, annotations and deposit records are lost. Recovery uses a heuristic:

1. Scan L1 for `DepositToAztecPrivate` events via `L1DataSource.getPrivateDepositEvents()`.
2. Fetch all active, un-annotated L2 notes.
3. Group both sets by amount, sort chronologically (L1 by `l1BlockNumber`, L2 by `l2BlockNumber`).
4. Pair events to notes 1:1 within each amount group, earliest first.
5. For each pair: create a `DepositRecord`, annotate the note as `Deposit`.

**Limitations**: the heuristic can mismatch if multiple deposits of the same amount exist and one
failed to claim, or if notes from different provenance (e.g., a transfer for the exact same amount)
are present. In production, the Obsidion portal emits a richer `DepositToAztec` event with
`recipientHash` and a secret, enabling deterministic matching.

### 24.5 Balance computation

```typescript
async computeBalances(): Promise<BalanceResult> {
  await this.syncNewNoteAnnotations()          // sync-before-compute (see §24.6)

  const seen = new Set<string>()
  let balance = 0n
  for each note from PXE:
    if note.status !== Active → skip
    if seen.has(note.noteHashInner) → skip     // dedup
    if annotations[note.noteHashInner] is Authoritative:
      balance += note.amount
      seen.add(note.noteHashInner)
  return { balance, migratableBalance: 0n }
}
```

**`balance`**: sum of active notes that have an authoritative annotation (any provenance: deposit,
receipt, or change-derived). Un-annotated notes are **excluded** — they are not counted toward
`balance`.

**`migratableBalance`**: TBD, returns `0n`. Will be the sum of L1-proven provenance (deposits) once
L1 status checking is implemented.

Note liveness and amounts are **always read from PXE** at query time — never cached in the local
ledger.

**`noteHashInner` deduplication**: if multiple active notes share the same `noteHashInner` (which
should not happen under correct ZK execution but could occur under a soundness failure), only the
first is counted toward `balance`. This prevents a duplicated note from inflating the balance.

**Soundness bug protection**: phantom notes injected via a soundness bug are excluded from `balance`
because no valid on-chain event (RecipientEvent or SenderEvent) can be produced for them — they stay
unannotated. Similarly, foreign staged notes discovered via note tagging from another PXE stay
unannotated because `syncNewNoteAnnotations` only annotates from verified on-chain events with valid
P256 signatures.

### 24.6 `syncNewNoteAnnotations` (high-water mark sync)

Called automatically by `computeBalances()` before balance computation. Uses a `lastAnnotatedBlock`
singleton (persisted in the KV store) to track the highest L2 block for which event-based annotation
has been performed.

```typescript
async syncNewNoteAnnotations(): Promise<void> {
  if (!noteSource.getBlockNumber) return
  if (!opts.scope || !opts.token) return

  // 1. Fetch notes FIRST — this triggers PXE contract sync (syncContractNotes)
  //    which downloads the latest blocks and discovers new notes/events.
  //    getBlockNumber must be called AFTER so the block number reflects the
  //    post-sync state; otherwise notes in newly synced blocks would be missed.
  const allNotes = await fetchNotes()

  const currentBlock = await noteSource.getBlockNumber()    // post-sync block
  const lastBlock = lastAnnotatedBlock.get() ?? 0
  if (currentBlock <= lastBlock) return                     // no-op

  const fromBlock = lastBlock + 1
  const toBlock = currentBlock

  // Find unannotated notes in the new block range
  const unannotated = allNotes.filter(n =>
    n.status === Active
    && n.l2BlockNumber >= fromBlock && n.l2BlockNumber <= toBlock
    && !annotations.has(n.noteHashInner)
  )
  if (unannotated.length === 0) {
    lastAnnotatedBlock.set(currentBlock)
    return
  }

  // 2. Bulk-fetch events (2 PXE queries total, regardless of note count)
  //    PXE getPrivateEvents uses half-open intervals [fromBlock, toBlock),
  //    so we pass toBlock + 1 to include events at exactly toBlock.
  const eventToBlock = toBlock + 1
  const [recipientEvents, senderEvents] = await Promise.all([
    noteSource.getRecipientEvents({                         // single PXE query
      contractAddress: token, fromBlock,
      toBlock: eventToBlock, scopes: [scope]
    }),
    noteSource.getSenderEvents({                            // single PXE query
      contractAddress: token, fromBlock,
      toBlock: eventToBlock, scopes: [scope]
    }),
  ])

  // 3. Build noteHashInner → event Map for O(1) lookup
  const recipientEventMap = new Map<string, DecodedRecipientEvent>()
  for (const event of recipientEvents) {
    recipientEventMap.set(event.noteHashInner.toString(), event)
  }

  // 4. Match unannotated notes → verify P256 signature → annotate
  for (const note of unannotated) {
    const event = recipientEventMap.get(note.noteHashInner)
    if (event) → verify P256, upsertReceipt, markNoteAuthoritativeByRecipient
  }

  // 5. Process SenderEvents for change-derived notes
  for (const { decoded, meta } of senderEvents) {
    markChangeNoteAuthoritativeBySenderEvent({ decoded, meta })
  }

  lastAnnotatedBlock.set(currentBlock)
}
```

**Key properties**:

- **Ordering**: `fetchNotes()` must be called before `getBlockNumber()` because `fetchNotes()`
  triggers PXE sync (`syncContractNotes`), which downloads the latest blocks. Calling
  `getBlockNumber()` first would return a stale block number, causing notes/events in newly synced
  blocks to be filtered out.
- **Half-open intervals**: PXE `getPrivateEvents` uses `[fromBlock, toBlock)` (exclusive upper
  bound). Event queries pass `toBlock + 1` to include events at exactly `currentBlock`.
- **No-op when caught up**: if `currentBlock <= lastAnnotatedBlock`, returns immediately (~0ms)
- **2 PXE queries**: uses `getRecipientEvents` (plural) and `getSenderEvents` to fetch all events in
  a single block range, then matches in-memory via Map — O(1) lookups per note
- **Reorg-safe**: `rollbackToBlock(N)` resets `lastAnnotatedBlock` to `N`, so the next
  `syncNewNoteAnnotations` re-fetches events from `N+1`

### 24.7 TokenService integration

`TokenService` is the primary service interface for token operations. It delegates balance queries
to the attested ledger:

- **`getBalances()`**: calls `attestedLedger.computeBalances()`, which triggers
  `syncNewNoteAnnotations` before computing the balance. Returns `BalanceResult` with
  `authoritativeSpendable`, `uxSpendable`, and `balance` (= `authoritativeSpendable`).
- **`setAttestedLedger(ledger)`**: swaps the attested ledger instance at runtime. Used when the real
  ledger is constructed after token deployment (e.g., tests create with mock ledger for deploy/drip,
  then swap in the real ledger once contract addresses are known).
- **`buildBurnCapsule({ amount, noteRandomness })`**: builds a transfer capsule with
  `senderNoteRandomness` for `burn_private` calls (used by `TokenBridgeService.exitToL1Private`).
- **`constructBurnCallAuthwit(from, amount, caller, noteRandomness)`**: creates an authwit for a
  caller (e.g., bridge) to call `burn_private` on behalf of a user.

`TokenBridgeService.exitToL1Private()` orchestrates the full exit flow: builds burn capsule via
`TokenService.buildBurnCapsule`, creates burn authwit via `TokenService.constructBurnCallAuthwit`,
and sends `bridge.exit_to_l1_private` with both attached.

---

## 25. Reorg handling

### 25.1 PXE reorg behavior

When PXE receives a `chain-pruned` event at block `N`:

1. **Un-nullify**: notes nullified in blocks > N are moved back to active. Their `noteIndex` is
   unchanged.
2. **Delete**: active notes created in blocks > N are permanently removed. Their `noteIndex` slots
   are gone.
3. **Reset tags**: all note tagging indexes are cleared, forcing a full tag resync.

After rollback, PXE resumes syncing from block N+1 on the new chain.

### 25.2 `rollbackToBlock(N)`

```typescript
async rollbackToBlock(blockNumber: number): Promise<void> {
  // Inside transactionAsync:
  for each [key, annotation] in annotations:
    if annotation.decidedAtL2Block > blockNumber:
      delete annotations[key]

  lastAnnotatedBlock.set(blockNumber)   // reset high-water mark so sync re-fetches from N+1

  // Receipts are NOT deleted — they are signed artifacts independent of chain state.
}
```

Must be called **synchronously** with PXE's `chain-pruned` handler, before re-sync begins:

```
chain-pruned(N)
  → PXE: rollbackNotesAndNullifiers(N, lastSynced)
  → PXE: resetNoteSyncData()
  → AttestedLedger: rollbackToBlock(N)                   ← annotations above N deleted
  → PXE resumes sync from N+1
  → ... after re-sync ...
  → AttestedLedger: rehydrateSenderChangeNotes(events)   ← re-annotates from on-chain events
```

### 25.3 Why `noteHashInner` keying is self-healing

If a transaction is re-included after a reorg, the resulting note has a **new** `noteIndex`
(different tree position) but the **same** `noteHashInner` (same preimage). With `noteHashInner`
keying:

- If `rollbackToBlock` was called: the annotation was deleted, re-annotation works (replay guard is
  clear, receipt still exists).
- If `rollbackToBlock` was NOT called (e.g., hook missed): the annotation at `noteHashInner` still
  exists. The idempotent guard detects receipt provenance and returns silently. `computeBalances()`
  reads the note at its new `noteIndex`, looks up `annotations[noteHashInner]`, and finds it. Zero
  manual intervention needed.

### 25.4 Consecutive reorgs

`rollbackToBlock(N)` is monotonically correct: calling it with decreasing block numbers (e.g., 7
then 4) produces the same result as calling it once with the lowest value (4). Each call deletes
annotations with `decidedAtL2Block > N`, which is a superset of the previous call's deletions.

This works correctly for:

- Notes deleted then re-included on a new chain
- Notes un-nullified (nullification was in a reorged block)
- Annotations written during re-sync then rolled back again
- Receipts (never deleted, always available for re-annotation)

---

## 26. PxeDataSource abstraction

`PxeDataSource` (`dataSource.ts`) wraps PXE to provide both note and receipt event access:

- **`NoteLogSource` interface**: `getNotes(filter)` → `NoteFacts[]`. Queries PXE with
  `ACTIVE_OR_NULLIFIED` to detect spend state.
- **`getBlockNumber()`**: returns `pxe.getSyncedBlockHeader().getBlockNumber()` — the anchor block
  PXE has synced to. In-memory, no RPC overhead.
- **`getRecipientEvent(opts)`**: fetches encrypted receipt events via `pxe.getPrivateEvents()`,
  decodes each via `decodeRecipientEventFromFields()`, returns the single event matching the given
  `noteHashInner`, or `undefined`.
- **`getRecipientEvents(opts)`** (plural): fetches ALL `RecipientEvent`s in a block range via a
  single `pxe.getPrivateEvents()` call. Used by `syncNewNoteAnnotations` for bulk matching instead
  of per-note queries.
- **`getSenderEvents(opts)`**: fetches and decodes all `SenderEvent`s in a block range. Filters out
  sentinel (zero-change) events.
- **`FakeDataSource`**: in-memory mock for unit tests. Includes `getBlockNumber()`/
  `setBlockNumber()` and reorg simulation helpers: `reactivateNote()`, `simulateReorg(blockNumber)`.

---

## 27. Benchmark results

Gate count comparison between standard Wonderland Token and ObsidionToken using
`UNCONSTRAINED_ONCHAIN` event delivery:

```
Wonderland Token (baseline):
  Token:transfer_private_to_private    72,778 gates
  TOTAL                               603,194 gates

ObsidionToken (UNCONSTRAINED_ONCHAIN):
  ObsidionToken:transfer_private_to_private    83,727 gates
  TOTAL                                       614,143 gates

Overhead:
  Contract function: +10,949 gates (+15.0%)
  End-to-end total:  +10,949 gates (+1.8%)
```

The gate overhead covers: single merged capsule oracle load (16 fields), inlined
note-with-randomness logic (caller-provided randomness for `noteHashInner` precomputation), and
unconstrained event plaintext construction + tagging for both receipt and sender-change events.

For reference, with `CONSTRAINED_ONCHAIN` the contract function was 117,639 gates (+44,861 / +61.6%
overhead). Switching to `UNCONSTRAINED_ONCHAIN` saved ~34k gates (~76% of the overhead eliminated).

### 27.1 Balance method performance (20 notes, mixed provenance)

```
Method                                                  avg (ms)   ratio
──────────────────────────────────────────────────────────────────────────
getPrivateBalance (PXE sim)                              6.16       1.00x
computeBalances (sync no-op, all annotated)              4.13       0.67x
computeBalances (sync 5 unannotated notes)              12.80       2.08x
```

- **No-op sync** (all notes already annotated): `syncNewNoteAnnotations` returns immediately,
  `computeBalances` is faster than PXE simulation because it skips circuit execution.
- **Sync with work** (5 unannotated notes): 2 PXE event queries (RecipientEvents + SenderEvents) +
  P256 verification + annotation writes. Bottleneck is `fetchNotes()` (~3ms) and event queries, not
  annotation lookups.
- Both methods are sub-15ms, negligible for UX.

---

## 28. Mock status and production gaps

The following components are **mocked or absent** in the current implementation. Each must be
resolved before production deployment.

| Component                           | Current status                                                                                                                                                                            | Production requirement                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **AssertionProvider (P256 signer)** | Injectable `AssertionProvider` interface (`sign`, `verify`, `publicKey`). Default impl: `P256AssertionProvider` wrapping Barretenberg `Ecdsa`. Tests use `createMockAssertionProvider()`. | Apple App Attest P256 key via Secure Enclave (implements `AssertionProvider`)                  |
| **Enrollment check**                | Absent — no `isEnrolledUser()` call                                                                                                                                                       | L1 portal `isEnrolledUser(user_id)` check during receipt verification                          |
| **L1 interaction**                  | Absent — no L1 event binding                                                                                                                                                              | Deposit provenance: verify L1 transfer event via MPT proof. Withdrawal: L1 portal interaction  |
| **Backend interaction**             | Absent — no server communication                                                                                                                                                          | Receipt nullification backend, note-discovery relay server, SE key exchange                    |
| **Secure Enclave encryption**       | Absent — signatures are in plaintext in the encrypted event                                                                                                                               | Optional defense-in-depth; no longer primary mitigation (see §29.6, §30). Deferred past alpha. |
| **Migration**                       | Not implemented                                                                                                                                                                           | `migrate()` function with `user_id` binding, Merkle inclusion proof, tpk PoK                   |
| **Withdrawal lifecycle**            | Not implemented                                                                                                                                                                           | `withdraw_intent`, `withdraw_finalized` tracking in the attested ledger                        |
| **Ledger entries journal**          | Not implemented                                                                                                                                                                           | Append-only journal for recomputing balances from events                                       |
| **`userId` domain separator**       | Absent — `computeUserId` uses `poseidon2Hash([tpkMHash, keyHash])` without separator                                                                                                      | Add `SEP_USER_ID` constant for domain separation                                               |
| **Multi-device sync**               | Not considered                                                                                                                                                                            | Per-device SE keys, primary device designation, cross-device receipt sharing                   |
| **Receipt on-chain nullification**  | Not implemented                                                                                                                                                                           | `push_nullifier(poseidon2Hash([DOMAIN_SEP, noteHashInner]))` in contract                       |
| **Certificate pinning**             | Not implemented                                                                                                                                                                           | HTTPS certificate pinning to prevent self-MITM on backend calls                                |

---

## 29. Known issues and open questions

### 29.1 Canonical byte encodings

The exact byte encoding for the receipt payload (`RECEIPT_PAYLOAD_V0`) is implemented and tested,
but the encodings for deposit-claim, withdraw, and migrate assertions are not yet locked.

### 29.2 Enrollment history (TOCTOU)

Receipt verification currently has no enrollment check at all (mocked out). When implemented, it
will check `isEnrolledUser(user_id)` "now" — but the sender may have been enrolled at send time and
de-enrolled by verification time, or vice versa. A point-in-time enrollment check (against a
historical Merkle root) would require enrollment snapshots on L1.

### 29.3 Receipt discovery coordination

The current approach assumes the recipient can discover and decrypt the receipt event corresponding
to a given `noteHashInner` using `pxe.getPrivateEvents()` with a known block range. In practice, the
recipient needs to know the approximate block range to query, and the PXE's tagging system must have
completed its handshake with the sender. This works in tests (both PXEs sync the same chain) but may
need a coordination mechanism (e.g., the note-discovery relay server) in production.

### 29.4 `chain-pruned` event hook

The `rollbackToBlock` method must be called synchronously with PXE's `chain-pruned` event. The
current implementation provides the method but does **not** wire it into the PXE synchronizer's
event stream. The app layer must implement this hook.

### 29.5 Sender-side accounting audit — implemented

Before sending, the app signs a `SenderEvent` (ECDSA P256) binding
`recipientNoteHashInner + transferAmount + noteRandomness + identity fields`. The contract emits
this event encrypted to the sender. After mining, the sender (or full-reload rehydration) fetches
the event from chain, verifies the signature, and locates the change note by
`(txHash, noteRandomness)`. A per-tx conservation audit (`auditTxConservation`) verifies
`sum(spent inputs) == sum(transfers) + sum(change notes)`, catching SDK/contract bugs that inflate
change. Zero-change transfers skip the sender event entirely (no capsule, no emit).

**Custom-client defense**: a custom client without the App Attest key (or mock P256 signer in dev)
cannot forge a valid `SenderEvent`. Self-minted notes will lack provenance and remain `unknown` in
the genuine iOS client.

### 29.6 Signature and key extraction — residual risk

**Receipt + signature extraction** remains possible in practice. A user can always perform a
self-transfer, decrypt the receipt event as the recipient, and obtain the P256 signature in
cleartext. There is no realistic way to prevent this within the Aztec encrypted-event model — the
recipient _must_ be able to decrypt, and in a self-transfer the sender _is_ the recipient.

**Secret key extraction** is also difficult to fully prevent. While on iOS we can store the Aztec
private key in iCloud Keychain and avoid exposing it in our UI, a web-based client (which we may
need for paylink claim flows where the user creates an account in a browser rather than in the
mobile app) makes extraction significantly easier — browser memory is inspectable via DevTools,
extensions, or JS injection.

**Why this is acceptable**: the two threats that signature/key extraction enables have been
addressed by other means:

| Threat                                       | Status                       | Mitigation                                                                                                                                                                                            |
| -------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Threat 1: skip nullification (free-mint)** | Not a real inflation problem | Replaying the same `noteHashInner` doesn't create new value; recipient deduplicates, sender sees a stale non-nullified balance at worst.                                                              |
| **Threat 2: inflate change note**            | Mitigated                    | On-chain `SenderEvent` + per-tx conservation audit (§24.4c): verifies `sum(spent inputs) == sum(transfers) + sum(change notes)`. Custom clients cannot forge the event signature (App Attest / P256). |

Secure Enclave ECIES encryption of the receipt crypto fields (described in `SIGNATURE_SECURITY.md`)
remains a potential defense-in-depth layer but is **no longer the primary mitigation** and is not
required for alpha. On-chain receipt nullification (`push_nullifier`) is still worth implementing as
a cheap additional layer that blocks naive receipt replay independently of the client trust model.

### 29.7 Orphaned receipt garbage collection

Receipts are never deleted (they survive reorgs). If a receipt's note is permanently lost (tx never
re-included), the receipt becomes inert. No cleanup is required for correctness, but periodic GC may
be added for storage hygiene.

---

## 30. Security considerations

Covered in detail in `docs/state-migration/SIGNATURE_SECURITY.md`. Key points:

- **Provenance vs. soundness**: the receipt system proves WHO authorized the transfer, not WHETHER
  the ZK protocol executed correctly. These are orthogonal guarantees.
- **Signature/key extraction is a residual risk, not a blocking threat**: a user can extract their
  P256 signature via self-transfer, and key extraction is hard to prevent (especially in browser
  environments for paylink flows). However, the two attacks this enables are independently
  mitigated:
  - **Threat 1 (skip nullification)**: not a real inflation problem — replaying identical
    `noteHashInner` doesn't create new value.
  - **Threat 2 (inflate change note)**: mitigated by the sender-side `SenderEvent` +
    `auditTxConservation` (§24.4), which locates change notes by `(txHash, noteRandomness)` and
    verifies `sum(spentInputs) === sum(transfers) + sum(change)`.
- **Defense layers** (in order of priority):
  1. **Sender-side conservation audit** — `auditTxConservation` +
     `markChangeNoteAuthoritativeBySenderEvent`. Catches contract/SDK bugs and blocks change-note
     inflation. Implemented.
  2. **On-chain receipt nullification** — `push_nullifier(poseidon2(DOMAIN_SEP, noteHashInner))` in
     contract. Cheap (~1 nullifier), blocks naive receipt replay. Not yet implemented.
  3. **Off-chain backend nullification** — server-side `noteHashInner` tracking, independent of ZK
     trust domain. Not yet implemented.
  4. **Secure Enclave encryption** (optional) — ECIES double-encryption of crypto fields. No longer
     the primary mitigation; deferred past alpha. Does not help for paylinks or browser clients.

---

# Part III — Paylink Provenance

> **Note**: L1 paylink was removed for the initial release on alpha, but there is a chance we'll
> bring it back. `pr/alpha_account` is the branch that has the latest L1 paylink implementation of
> contract, SDK, and tests.

This part extends the Attested Ledger (Part I) to cover paylink escrow interactions. It defines how
notes produced by paylink `deposit()`, `claim()`, and `refund()` become **authoritative** — i.e.
chain-recoverable without relying on the paylink link blob or backend.

---

## 31. Paylink-specific constraints

Paylinks differ from normal peer-to-peer transfers:

- The escrow recipient at funding time is a **contract address**, not the final human recipient.
- The final recipient is unknown at funding time for "send-to-unknown" flavors (email, twitter).
- Link payloads are an off-chain dependency (backend + delivery channel); we want to avoid needing
  them for provenance recovery.

### 31.1 Escrow-delivered logs are bearer-readable

For paylinks, assume the link secret is powerful enough that **anyone who knows the link** can:

- locate the paylink instance on-chain, and
- decrypt paylink/escrow-delivered ciphertext/logs/events (directly or via `process_message`)

This implies:

- Any receipt/log delivered "to the escrow contract" should be treated as **bearer-visible**.
- Therefore, escrow-delivered receipts are **not sufficient** to decide _who_ is allowed to credit
  an incoming payout as authoritative; they can only serve as a **funding anchor** ("this paylink
  was funded by an Obsidion-enrolled depositor for amount A").

### 31.2 Why claimant's own signature is insufficient

> **Security note (2026-03-11)**: The claimer's own device signature alone is **not sufficient** to
> make a claimed note authoritative. It only proves "I received this" — it says nothing about
> whether the funding was legitimate. Under a soundness bug, an attacker could fund a paylink with
> an inflated amount and send the link to a victim; the victim's device would happily sign a receipt
> for the inflated note, crediting illicit funds as authoritative. **The claimant must also verify
> the deposit-time `RecipientEvent`** (bearer-readable via the link secret) to confirm the paylink
> was funded by an enrolled Obsidion device. See §35.2 for the resolved design.

---

## 32. Paylink contract structure

The paylink contract (`PaylinkEmail`) uses a `PaylinkNote` stored as `SinglePrivateImmutable`:

```noir
struct PaylinkNote {
    hash: Field,         // commitment (email hash, zkpassport hash, etc.)
    sender_hash: Field,  // Poseidon2(sender_address) -- for refund authorization
    data: Field,         // packed: amount (u128) | from_claimable (u64) | until_claimable (u64)
}
```

Shared logic lives in the `paylink_note` lib (used by all flavors: email, twitter, zkpassport).
`_get_note()` reads the note and pushes a nullifier to prevent replay (one claim/refund per
paylink).

### 32.1 Funding: `deposit()`

**`deposit(amount, emailhash, from_claimable, until_claimable)`** (initializer):

- `sender = msg_sender()`, `sender_hash = Poseidon2(sender)`
- packs amount + timestamps into `PaylinkNote.data`
- stores the note as `SinglePrivateImmutable` (delivered `OFFCHAIN`)
- calls `Token::transfer_private_to_private(sender, self.address, amount, 0)` to fund the escrow

**Receipt delivery problem**: a naive `transfer_private_to_private(sender, escrow, ...)` delivers
`RecipientEvent` to the escrow, not the depositor. Two workable patterns:

- **Pattern 1 (token-level extension)**: token transfer accepts an explicit `receipt_recipient`:
  - tokens go to `escrow`
  - `RecipientEvent` goes to `depositor` (and `SenderEvent` goes to `depositor` as usual)
- **Pattern 2 (paylink-level re-emit)**: paylink re-emits a copy of the receipt to depositor
  - requires the paylink to have access to the same receipt bytes the token consumed

This doc assumes **Pattern 1** (cleanest for "log-based recovery" with minimal duplication).

> **Current state**: `deposit` passes `note_randomness = 0` and uses Wonderland `Token`, not
> ObsidionToken. Switching to ObsidionToken with caller-provided randomness + capsule is a
> prerequisite for receipt/provenance support.

### 32.2 Claim/refund

**`claim(jwt: JWTInput)`**:

- `sender = msg_sender()` (claimer is the caller, not a constructor arg)
- verifies JWT, extracts `pre_email_hash`
- calls `execute_claim(sender, self.address, storage_slot, pre_email_hash, context)` which:
  - reads + nullifies the `PaylinkNote`
  - enforces claim window: `from_claimable <= now <= until_claimable`
  - asserts `note.hash == commitment_hash`
  - calls `Token::transfer_private_to_private(escrow, sender, amount, 0)`
- verifies `aud_hash` and `jwk_id` against `EmailRegistry`

**`refund_pre_claim()` / `refund_post_claim()`**:

- `sender = msg_sender()` (refunder must be the original depositor)
- calls `execute_refund(sender, self.address, storage_slot, context)` which:
  - reads + nullifies the `PaylinkNote`
  - asserts `Poseidon2(sender) == note.sender_hash` (refund authorization)
  - calls `Token::transfer_private_to_private(escrow, sender, amount, 0)`
  - returns `(from_claimable, until_claimable)`
- `refund_pre_claim` enforces `now < from_claimable` (before claim window opens)
- `refund_post_claim` enforces `now > until_claimable` (after claim window closes)

**Receipt needs**: same as prior analysis -- escrow transfers to claimer/refunder via ObsidionToken,
`RecipientEvent` delivered to the recipient (`sender` / claimer). Because escrow-delivered logs are
bearer-readable (§31.1), the claim/refund operation must produce its own receipt binding: payout
output note → paylink instance → funding anchor (§35.2).

> **Current state**: all claim/refund paths pass `note_randomness = 0` and use Wonderland `Token`.

---

## 33. Paylink receipt payloads

This section defines _what to bind_, not the final byte layout. Byte layout follows the same
discipline as Part II receipts: domain separator, fixed-width big-endian encodings, include
`l1_block_number` where enrollment checks matter.

### 33.1 Funding receipt (depositor-side)

**Purpose**: prove "an enrolled Obsidion device authorized funding this specific paylink escrow".

Bind at least:

- **paylink instance address** (AztecAddress)
- **token address** (AztecAddress)
- **amount** (u128)
- **flavor commitment hash** (Field) -- `emailhash` in the email flavor
- **escrow token note binding**: `escrow_token_note_hash_inner` (preferred) or
  `(escrow_owner, slot, randomness)`
- **l1_block_number** (u64) (optional but recommended)
- **sender identity binding**:
  - `sender_tpk_m_hash`
  - `sender_key_hash` (or allow recompute from pubkey)

### 33.2 Change receipt (depositor-side)

Reuse the existing sender-change model (§22.1a, §24.4a):

- event is encrypted to depositor
- Attested Ledger locates the depositor change note by `(txHash, noteRandomness)`
- conservation audit closes the "inflated change" hole

Key difference vs normal transfers: the "recipient note hash inner" in the sender-change payload is
the escrow's recipient note hash, not a human recipient's note hash. That's fine: it's just a stable
join key within the tx.

### 33.3 Claim/refund receipt (`escrow_anchor_hash` + two-step verification)

**Purpose**: make the claimant/refunder's incoming L2 note authoritative without relying on link
data.

Bind at least:

- **paylink instance address**
- **token address**
- **amount**
- **recipient token note binding**: `recipient_token_note_hash_inner` (preferred) or
  `(recipient, slot, randomness)`
- **claim/refund type** (domain separator is usually sufficient)
- **l1_block_number** (optional but recommended for enrollment TOCTOU)
- **deposit note hash** (required): `deposit_note_hash_inner` from the deposit-time token note
  created in the escrow. This field serves as the **funding anchor** and as a **lookup key** into
  the escrow's bearer-readable logs — the claimant uses it to find and verify the deposit
  `RecipientEvent` without ambiguity (no heuristic matching by amount/timestamp needed).
- **claim proof context hash** (optional; flavor-specific)

**Signer**: For paylinks, prefer the receipt to be signed by the **claimer/refunder's enrolled
device key**, not by the escrow. Rationale:

- escrow-delivered artifacts are bearer-readable (§31.1), so the creditability decision should be
  tied to the claimant/refunder's enrolled key (Obsidion client provenance), and
- the receipt then becomes the analogue of a transfer receipt: "an enrolled Obsidion client asserts
  that this specific payout output is creditable".

**Critical**: the claimer's device signature alone does not make the note authoritative. The
claimant must also verify the deposit-time `RecipientEvent` (see §35.2).

---

## 34. Paylink event shapes

These events use `RecipientEvent` and `SenderEvent` from Part II §22.1/§22.1a, but paylinks may need
additional structs for clarity.

### 34.1 Depositor-visible funding event

**Goal**: after a full reload, the depositor can scan their private events and recover:

- "I funded paylink P with amount A"
- the corresponding `noteRandomness` (for locating/annotating change notes)
- the signed receipt blob (for verification)

Minimum fields:

- **paylink address**
- **amount**
- **noteRandomness** (so sender-side change can be located)
- **sender identity fields** (tpk/key hash)
- **crypto blob** (pubkey + sig, same format as Part II §22.3)

### 34.2 Sender event (depositor change)

Reuse the existing `SenderEvent` flow (§22.1a, §24.4a):

- event encrypted to depositor
- locate change note by `(txHash, noteRandomness)`
- conservation audit checks that the paylink funding amount + change matches spent inputs

### 34.3 Claim/refund event (claimer-visible)

Use `RecipientEvent`-style event encrypted to the claimant/refunder, keyed by `noteHashInner`, so it
can slot into the existing `markNoteAuthoritativeByReceipt` path with minimal changes.

The key additional field vs normal transfers is `escrow_anchor_hash` (§22.1 field `[3]`), set to
`deposit_note_hash_inner`. This serves two purposes:

1. **Funding anchor**: proves the payout originates from a specific funded paylink instance, rather
   than treating "any receipt for amount X" as sufficient.
2. **Lookup key**: enables direct discovery of the deposit `RecipientEvent` in the escrow's
   bearer-readable logs during full-reload rehydration. The claimant scans the escrow's logs, finds
   the deposit `RecipientEvent` whose `noteHashInner` matches, and verifies its P256 signature
   against enrolled device keys. No ambiguous heuristic matching needed.

---

## 35. Attested Ledger accounting rules (paylink flows)

### Visual: paylink create → claim/refund flows

```mermaid
sequenceDiagram
  participant D as Depositor wallet
  participant P as PaylinkEmail escrow
  participant T as ObsidionToken
  participant ER as EmailRegistry
  participant C as Claimer
  participant LDB as AttestedLedger

  Note over D: deposit(amount, emailhash, from_claimable, until_claimable)
  D->>P: deposit(...)
  P->>P: store PaylinkNote(emailhash, sender_hash, packed_data)
  P->>T: transfer_private_to_private(D, P, amount, noteRandomness, capsule)
  T->>D: deliver SenderEvent (to depositor)
  D->>LDB: record paylink_fund + annotate change note

  Note over C: claim(jwt)
  C->>P: claim(jwt)
  P->>P: verify JWT, extract pre_email_hash
  P->>P: _get_note() + nullify, enforce claim window, assert hash match
  P->>T: transfer_private_to_private(P, C, amount, noteRandomness, capsule)
  T->>C: deliver RecipientEvent (claimer-visible)
  P->>ER: assert_aud_and_jwk_id(aud_hash, jwk_id)
  C->>LDB: verify receipt + verify funding anchor + annotate note authoritative

  Note over D: refund_post_claim() [after claim window expires]
  D->>P: refund_post_claim()
  P->>P: _get_note() + nullify, assert sender_hash match, enforce now > until_claimable
  P->>T: transfer_private_to_private(P, D, amount, noteRandomness, capsule)
  T->>D: deliver RecipientEvent (refunder-visible)
  D->>LDB: verify receipt + annotate note authoritative
```

### 35.1 `deposit()`

**What happens on-chain**:

- depositor calls `deposit(amount, emailhash, from_claimable, until_claimable)`
- `PaylinkNote { hash: emailhash, sender_hash: Poseidon2(msg_sender()), data: packed }` is stored
- depositor's tokens are transferred to escrow via `transfer_private_to_private`
- depositor spends notes, escrow receives a note, depositor may receive a change note
- depositor receives encrypted events:
  - funding receipt (paylink + amount + randomness + sig)
  - sender change event (if change > 0)

**Attested Ledger actions (depositor)**:

- **Record paylink funding outflow** as an authoritative ledger entry (the funding receipt is the
  provenance artifact).
- **Annotate depositor change note** via sender-change event + conservation audit
  (`change_derived`).

Important: the escrow's received note is not in the depositor's PXE; the depositor does not annotate
it. Instead, the depositor's authoritative balance impact is represented by:

- the fact that their authoritative notes were spent in the funding tx, and
- the authoritative change note (if any) being credited back.

### 35.2 Claim/refund (two-step verification)

**What happens on-chain**:

- **Claim**: `claim(jwt)` -- verifies JWT, enforces claim window
  (`from_claimable <= now <= until_claimable`), asserts `note.hash == pre_email_hash`, transfers
  escrow → `msg_sender()` via token, verifies `aud_hash` + `jwk_id` against EmailRegistry.
- **Refund**: `refund_pre_claim()` (before window) or `refund_post_claim()` (after window) --
  asserts `Poseidon2(msg_sender()) == note.sender_hash`, transfers escrow → `msg_sender()` via
  token.
- In both cases, `_get_note()` pushes a nullifier preventing replay.
- Recipient (`msg_sender()`) receives:
  - the token note
  - an encrypted receipt event (once ObsidionToken is used)

**Attested Ledger actions (claimer/refunder)** — two-step verification:

1. **Verify own claim receipt** (same as normal incoming transfer):

   - pair by `noteHashInner`
   - verify the claimer's P256 device signature
   - this proves "my enrolled device witnessed and authorized this claim"

2. **Verify deposit-time receipt** (paylink-specific, required):

   - extract `deposit_note_hash_inner` from the claim receipt's `escrow_anchor_hash` field
   - use it as a lookup key to find the deposit `RecipientEvent` in the escrow's bearer-readable
     logs
   - verify the deposit receipt's P256 signature against enrolled device keys
   - this proves "the paylink was funded by a legitimate enrolled Obsidion depositor"
   - **without this step, the claimant's own signature is not sufficient** — it only proves "I
     received this", not that the funding was legitimate (see §31.2)

3. **Annotate**: if both verifications pass, annotate note as authoritative
   (`provenanceType = "receipt"`)

**Full-reload rehydration**:

- claimant decrypts their own claim `RecipientEvent` → finds `deposit_note_hash_inner` via
  `escrow_anchor_hash`
- scans escrow's logs (bearer-readable, on-chain) → finds deposit `RecipientEvent` by matching
  `noteHashInner == deposit_note_hash_inner`
- re-verifies deposit receipt signature
- re-annotates note as authoritative (idempotent, keyed by `noteHashInner`)
- all data is chain-recoverable; no KV store or link blob dependency

---

## 36. Paylink attack analysis

### 36.1 Inflate paylink funding on L2

- **Attack**: attacker exploits a soundness bug to fund a paylink escrow with an inflated amount
  (without actually spending real notes), then sends the link to a victim. If the victim claims
  without verifying the deposit receipt, the victim's device would sign a receipt for the inflated
  note, crediting illicit funds as authoritative.
- **Mitigation** (two-step verification, §35.2):
  - the claimer's own device signature alone is **not sufficient** — it only proves "I received
    this", not that the funding was legitimate
  - before annotating as authoritative, the claimant **must verify the deposit-time
    `RecipientEvent`** (bearer-readable via the link secret) to confirm the funding was signed by an
    enrolled Obsidion device
  - inflated funding from a non-enrolled or compromised client won't have a valid deposit receipt,
    so the claimant's attested ledger will refuse to mark the note authoritative

### 36.2 Claim multiple times / duplicated notes under soundness failure

- **Attack**: under an L2 soundness bug, attacker causes multiple "payout" notes to appear.
- **Mitigation**:
  - Attested Ledger already dedups by `noteHashInner` for authoritative balance counting.
  - Additionally, paylink payout receipts should be keyed to the specific payout note
    (`noteHashInner`) or to a unique `(paylinkAddress, payoutNonce)`.

### 36.3 Pretend different operation type

- **Attack**: custom client labels the operation differently to trick accounting.
- **Mitigation**:
  - classification is by observed artifacts (incoming note), not client label.
  - no receipt → not authoritative.

### 36.4 Receipt replay

- **Attack**: reuse old receipts to mark unrelated value authoritative.
- **Mitigation**:
  - bind receipts to `noteHashInner` for payouts.
  - (optional but recommended) push an on-chain nullifier derived from the receipt binding key.

---

## 37. Paylink feasibility notes

### 37.1 Storage and recovery

The biggest win of the "log-based" approach is that it makes paylink provenance recoverable from the
same primitives the Attested Ledger already relies on: encrypted private events + signatures.

The biggest engineering risk is **ensuring the right party receives the right encrypted event** even
when the token recipient is a contract (funding case). Pattern 1 (token-level `receipt_recipient`)
addresses this directly.

### 37.2 App Clip constraints

Claim/refund often happens in an App Clip context. If App Clip does not run a full PXE sync, you'll
need a plan for:

- how it fetches the encrypted receipt events it needs (range queries, minimal sync, or backend
  help)
- how it persists enough state so the main app can later rehydrate authoritative annotations

### 37.3 Reorg handling

Paylink receipts follow the same policy as Part II §25:

- receipts are signed artifacts and may be kept across reorgs
- annotations are rolled back by checkpoint
- re-annotation is idempotent keyed by `noteHashInner`

### 37.4 Open question: token vs paylink responsibility

Adopt Pattern 1 (token-level `receipt_recipient`) or implement a clean Pattern 2 that does not
duplicate/fragment capsule responsibilities.

---

# Part IV — Migration

---

## 38. Migration overview

This part describes the **token migration** strategy when the Aztec rollup is redeployed (fresh
genesis, new contract instances, new addresses). The design lets users **re-establish their balance
on the new rollup directly**, without exiting to L1 first.

### 38.1 Problem statement and requirements

- **UI/UX**: migrate users' balances to a new rollup **without forcing L1 exits + re-deposit** and
  **without asking the user to perform a special migration action**. The app can prepend migration
  to the user's **first normal post-migration token transaction**.
- **Privacy**: balance accounting stays **local** on the device; migration does not require any
  third party learning balances or maintaining a balance ledger.
- **Security**: the migration should be resistant to plausible failure modes during Aztec Alpha,
  especially **soundness bugs**, by only honoring what the genuine app/device **authorizes via App
  Attest assertions under enrolled keys** over an authoritative Attested Ledger.

Migration-specific hazards:

- **Finality ambiguity**: don't migrate balances derived from history that can still be reverted.
  Migration is defined "as-of snapshot `S`" where `S` is chosen to be **L1-final**.
- **Cross-domain double spend**: prevent L1 collateral from leaving the portal based on exits that
  could later disappear due to an L2 reorg.
- **Stranded bridge messages**: portal reconfiguration can strand **unclaimed** L1→L2 deposit inbox
  messages on the old rollup if deposits continue during the window.
- **Relayer liveness is not a trust assumption**: relayers can delay. The flow must be safe under
  delay, and explicitly describe what happens to UX during delay.

### 38.2 Key properties (solution summary)

- **Privacy-preserving**: balance accounting happens **locally** on the user's device.
- **User-authorized (can be gas-sponsored)**: migration is authorized by the user's device via App
  Attest, but the private `migrate()` call can be submitted either by the user **or by a relayer**
  paying fees. The app can **prepend `migrate()` to the user's first post-migration token tx**.
- **No old state proofs**: migration does not verify note membership proofs against old rollup
  trees. Trust is placed in **App Attest** to vouch for the integrity of the device's Attested
  Ledger.
- **Stable identity across rollups**: the migration identity is derived from Aztec account keys:
  - `tpk_m`: master tagging public key (curve point)
  - `tpk_m_hash = poseidon2Hash(tpk_m.toFields())` — stable Aztec identity anchor
  - `user_id = poseidon2Hash([tpk_m_hash, sender_key_hash])` — binds App Attest device key to Aztec
    identity
  - Why `tpk_m` not Aztec address: Aztec **addresses are rollup-deployment-specific**, so an address
    on the old rollup is not the same on the new rollup. `tpk_m` is stable key material.
- **Dual-gated withdrawals (normal operation)**: L1 withdrawals require **both** a valid Aztec
  outbox message **and** an App Attest assertion (§4.5).
- **Single L1 portal**: the portal pauses during rollup address changes and resumes pointed at the
  new rollup after a short lockdown for reconfiguration.

### 38.3 Paylink migration

Paylinks have **in-flight escrow state**: tokens that left the sender's note set (via `deposit()`)
and sit inside a per-paylink escrow contract. See §50–51 for why complete paylink migration is
infeasible and the compromise path.

---

## 39. Migration window flow (timeline `t-1 → t4`)

This flow aims to avoid:

- cross-domain double spend risk (L1 release vs L2 reorg)
- stuck funds (old-outbox messages that can't be consumed after portal reconfiguration at `t4`)
- migrating non-final balances

<img width="1523" height="679" alt="Migration window timeline" src="https://github.com/user-attachments/assets/46a9511d-1914-4f1f-bc66-d797446d6169" />

### t-1) Deposit freeze (L1 + relayer policy)

Before the migration window begins, freeze deposits so we stop creating new L1→L2 inbox messages to
the old rollup:

- stop the L1 relayer (no more sweeps into the portal / no more `depositToAztec()` calls)
- pause/disable `depositToAztec()` at the L1 portal (or otherwise enforce "deposits can be delayed")
- update UI messaging: deposits may be delayed until after `t4`

During this window, users may still transfer USDC into their deposit EOAs; those funds remain on L1
and will be swept after `t4`.

### t0) UI freeze + L2 token/bridge freeze

- UI freezes token interactions
- L2 admin freezes old rollup token/bridge methods (at minimum: exit creation)

Wait a few minutes so pre-`t0` user actions are at least L2-mined (local DB consistency).

### t1) Define migration snapshot `S` and wait for proven checkpoint gating

- define snapshot `S` (checkpoint number)
- wait until `getProvenCheckpointNumber() ≥ S`

> No free lunch on "20 minutes": any wall-clock estimate is heuristic. Robust gating is the on-chain
> condition `getProvenCheckpointNumber() ≥ S` (and for exit draining, proven + L1 inclusion can
> lag).

### Drain old withdrawals (pre-`t0`)

- sweep/consume remaining pre-`t0` L2→L1 withdrawals on the L1 portal (outbox drain)

Relayer completeness matters: define "drain" as an exhaustive sweep and monitor it (don't miss
consumable messages due to downtime/RPC/indexing gaps).

### t2 → t4) New rollup deployment + portal reconfiguration + unlock

- `t2`: new rollup detected/deployed; L1 portal withdrawals paused during reconfiguration
- `t3`: deploy token + bridge contracts on the new rollup (wait for txs to be mined)
- `t4`: unpause and reconfigure the L1 portal to the new rollup (new l2Bridge + inbox/outbox)
  - unlock UI / start migration
  - only accept/use "as-of snapshot `S`" migration accounting once `getProvenCheckpointNumber() ≥ S`

Deposit note (fallback only):

- default plan avoids stranding deposits by freezing deposits at `t-1`
- if something slips through, L1-final portal deposit receipts may be used as a fallback input to
  "as-of snapshot `S`" accounting even if an old-rollup claim never completed

### Migration signing/execution during the flow

- devices can generate an App Attest **assertion object** (P-256 only at migrate time) after `S` is
  defined
- if `S` is defined as an L1-final snapshot (recommended), signing can be immediate; otherwise, wait
  until `S` is safely past finality
- users call `migrate(amount, sigs..., user_id)` on the new rollup (often bundled as a preamble to
  their first post-migration token action)

### End-to-end sequence diagram (at-a-glance)

```mermaid
sequenceDiagram
  participant U as User
  participant SE as Secure Enclave
  participant R as Relayer
  participant L2Admin as L2 admin
  participant L1Admin as L1 admin
  participant L1P as L1 portal
  participant L2Old as Old rollup
  participant L2New as New rollup

  Note over L1Admin,L2Old: t-1 Deposit freeze, avoid new L1-to-L2 messages to old rollup
  L1Admin->>R: stop deposit sweeps, stop calling depositToAztec
  L1Admin->>L1P: pause depositToAztec
  Note over L1P: Deposits may be delayed until after t4

  Note over L2Admin,L2Old: t0 UI freeze and L2 token and bridge freeze
  L2Admin->>L2Old: freeze exit_to_l1_private

  Note over L1Admin,L2Old: t1 Define migration snapshot S, wait until proven tip reaches S
  L1Admin->>L2Old: observe proven checkpoint tip
  Note over L2Old: Gate on proven checkpoint number at least S

  Note over R,L1P: Drain old withdrawals, pre-t0 exits
  R->>L1P: consume L2-to-L1 outbox messages exhaustively

  Note over L1Admin,L2New: t2 and t3 Deploy new rollup and new token bridge
  Note over L1Admin,L1P: t4 Reconfigure portal to new rollup and unlock
  L1Admin->>L1P: pause withdrawals during reconfiguration
  L1Admin->>L1P: unpauseAndConfigureNewRollupAddresses with newL2Bridge
  Note over L1P: Portal now connected to new rollup

  Note over U: User opens updated app, no Migrate button
  Note over U: User initiates first normal action after t4, transfer or deposit claim

  U->>U: app detects: not yet migrated on new rollup
  U->>U: app reads Attested Ledger balance as of snapshot S
  U->>U: build migration request with amount, snapshot S, user_id
  U->>SE: generate App Attest assertion object over migration data (P-256)
  SE-->>U: assertion object (authenticatorData + P-256 signature)

  Note over U,L2New: App bundles migrate as a preamble to the intended action
  U->>L2New: migrate with amount, assertion object, merkle proof, and tsk_m witness
  Note over L2New: Verify App Attest assertion object (P-256 only) + membership + PoK
  Note over L2New: Check migration nullifier not already emitted
  Note over L2New: Mint consolidated note to caller
  Note over L2New: Emit migration nullifier
  L2New-->>U: AztecUSDC note available on new rollup

  Note over U,L2New: User intended action proceeds normally
```

---

## 40. Finality + reorg background (why it matters)

### 40.1 Two notions of "finality"

- **L2-mined / soft finality**: included on L2 and spendable on L2; can be reverted by L2 reorgs /
  sequencer rewrites.
- **L1-final / hard finality**: effects are past the rollup's "safe to act on from L1" threshold.
  Operationally this is often approximated by the same delay that makes L2→L1 outbox messages
  consumable on L1 (order-of-magnitude heuristic: ~20 minutes).

For migration, the relevant concept is **L1-final**: re-issuing a balance on a new rollup is meant
to be "permanent" in the same way consuming an outbox message on L1 is permanent.

### 40.2 Why reorgs are problematic

#### 1) Withdrawals: why the delay exists (cross-domain safety)

Withdrawals include a delay specifically so the portal does **not** release USDC based on an exit
that can later be removed by an L2 reorg. During migration we still (a) freeze exit creation at
`t0`, and (b) drain pre-`t0` exits before repointing the portal, to avoid leaving consumable
messages behind on the old outbox.

#### 2) App Attest local accounting can diverge from canonical chain history

Devices can observe and record **L2-mined** effects before they are stable. If the local DB treats
those effects as final, an L2 reorg can create a mismatch: the device records balances that later
disappear from canonical history.

This is why migration needs an explicit, chain-referential boundary: a migration snapshot `S` that
is chosen to be **L1-final** (e.g. a checkpoint in the proven prefix). Migration is defined as
**"balance as-of `S`"** (not "latest observed balance"), so anything recorded after `S` is excluded
from migration accounting.

---

## 41. Snapshot, freezes, and what gets honored

### 41.1 Deposit freeze (`t-1`)

**What it does**

- stops creating new L1→L2 inbox messages to the **old** rollup (stop relayer sweeps, pause/disable
  `depositToAztec()`), reducing the chance that deposit messages are stranded during portal
  reconfiguration at `t4`

**What it does not do**

- does not retroactively cancel or "finalize" already-enqueued deposit messages; you still need to
  allow time for claims (or use the L1-receipt fallback)
- does not prevent users from transferring USDC around on L1 (it only stops depositing into the
  portal)

### 41.2 UI freeze (`t0`)

**What it does**

- prevents new token operations via the official app during the migration window
- provides a single, consistent UX boundary: after `t0`, the app won't create new token history
  intended to be migrated "as-of `S`"

**What it does not do**

- does not prevent users from initiating actions via custom clients (unless you assume "outside-app
  activity is ignored" as a policy)
- does not stop new L2→L1 exits from being created unless exits are frozen at the contract level

### 41.3 L2 exit freeze (contract freeze) (`t0`)

Specifically freezing **exit methods** (e.g. `exit_to_l1_private`) on the old rollup's token bridge.

**What it does**

- prevents creation of new pending L2→L1 outbox messages during the finality window before portal
  pause/reconfiguration
- avoids stuck funds if the portal later repoints: exits initiated after this point would mature
  into old-outbox messages that the portal may no longer be able to consume

**What it does not do**

- does not retroactively finalize already-initiated exits; you still need to wait for the finality
  window and drain them

### 41.4 Migration snapshot `S` (`t1`)

`t0` is when we freeze UI and exit creation. `t1` is when we define the migration snapshot `S`. They
are related, but they are not the same thing:

- `S` is a **checkpoint number** chosen to be **L1-final** (e.g. in the proven prefix).
- migration is defined as **"balance as-of `S`"**, not "latest observed balance".
- the robust gate for using "as-of `S`" accounting is the on-chain condition
  `getProvenCheckpointNumber() ≥ S`.

### 41.5 Deposits: claim timing vs L1 receipt fallback

Deposits have a two-phase lifecycle:

1. **L1 deposit receipt**: portal locks ERC20 on L1 and enqueues an L1→L2 inbox message.
2. **L2 claim**: relayer (or anyone, if permissionless) consumes the inbox message and mints the L2
   note.

Default operational goal: deposits are claimed promptly so users see their balance quickly.

Migration-window nuance: inbox messages are rollup-specific; portal reconfiguration at `t4` can
strand **unclaimed** deposit messages on the old rollup.

- default prevention is the pre-`t0` **deposit freeze** at `t-1`
- our relayer strives to drain all unclaimed deposits before `S`
- as a fallback for safety, the Attested Ledger may treat an **L1-final portal deposit receipt** as
  sufficient evidence that the user deposited to the portal, so deposits can still be included in
  "as-of snapshot `S`" accounting even if a claim did not complete before portal reconfiguration

### 41.6 Incoming transfer UX policy (matched-only visibility)

For authenticated transfer credits, the app should only display incoming funds when both artifacts
exist and match:

- incoming note exists in PXE
- matching encrypted receipt log exists and verifies (including sender App Attest assertion +
  membership)

Unmatched note/log artifacts should be treated as non-authoritative and hidden from normal user
balance/history views by default (diagnostic-only).

---

## 42. Local accounting: reuse the two-balance model

This section should not introduce a second balance vocabulary. Reuse the two-balance model from
§17.3:

- `uxSpendable`: PXE-visible active notes; appropriate for in-app L2 UX.
- `authoritativeSpendable`: active notes annotated as authoritative; this is the balance eligible
  for withdrawal and migration.

The rest of the migration/exit behavior should come from the existing finality and freeze sections
(§40-§41), not from separate terms like "l2-final-balance" and "l1-final-balance".

So the invariant here is simply:

- `exit_to_l1_private(amount)` should only be allowed if `amount` is covered by
  `authoritativeSpendable`, with any pending-exit treatment handled consistently with the exit
  freeze/drain rules elsewhere in this document.

\*- Note: exit to l1 should be allowed with uxSpendable balance? as thats what u can do if it
weren't this app attest thing.

---

## 43. Assertions: "balance as-of migration snapshot `S`"

### 43.1 Where "App Attest signs balance as-of migration snapshot" fits

During migration, App Attest should sign a snapshot:

- "I attest that the migratable balance is `amount`, **as-of migration snapshot** `S`"

Conceptually:

```
attested_message = H(domain_separator, user_id, snapshot_S, amount, ...)
```

Key properties:

- `snapshot_S` is chosen to be **L1-final** (represented by a checkpoint number in the proven
  prefix)
- the app computes `amount` using only Attested Ledger accounting finalized up to `snapshot_S`,
  excluding post-snapshot activity
- `migrate()` verifies the App Attest **assertion** over this message

### 43.2 Snapshot-bound assertions + filtering at migration time

Working assumption: the app can observe L2-mined effects and keep an Attested Ledger, but only wants
to **honor a prefix** of that DB during migration.

- pick migration snapshot checkpoint `S` treated as L1-final
- bind the assertion to `S` (don't allow "balance = X" signatures without "as-of `S`")
- at migration time compute `amount` only from locally recorded effects whose `checkpointNumber ≤ S`
- only start migration once `S` is in the proven prefix: require `getProvenCheckpointNumber() ≥ S`

---

## 44. Checkpoint numbers as snapshot representation

### 44.1 Checkpoints are the rollup's on-chain sequence index

On Aztec, "L1-final" is most usefully expressed in terms of **checkpoints** (the rollup's
monotonically increasing on-chain sequence index), not "wall-clock time" or raw "L2 block number".

- A checkpoint is the rollup's unit of progression that gets anchored and proven over time.
- The rollup exposes two tips:
  - **pending tip**: latest proposed checkpoint (can move quickly and can be rewound by L2 reorgs)
  - **proven tip**: latest proven/verified checkpoint (stable anchor; "proven prefix")
- For migration accounting we want a snapshot `S` that is in the **proven prefix**.

### 44.2 Why "migration snapshot = proven checkpoint" is the default

Safest choice: represent `S` as a checkpoint number already in the proven prefix, e.g.:

- pick `S = provenCheckpointNumber` at some observation time, or
- pick conservative `S ≤ provenCheckpointNumber`

This gives a snapshot that is unambiguous, queryable from chain, and aligned with cross-domain
safety.

### 44.3 Checkpoint number vs L2 block number

Today one checkpoint often contains one L2 block, but the protocol is designed for **multiple blocks
per checkpoint**. Prefer `S` as checkpoint number over L2 block number or wall-clock time.

### 44.4 Alpha implementation note: checkpoint resolution path

For current Alpha plumbing, a practical path is:

1. resolve effect `txHash -> txReceipt.blockNumber` via Aztec node
2. temporarily treat `checkpointNumber = blockNumber`
3. read proven checkpoint tip from L1 rollup contract (`getTips().proven` or
   `getProvenCheckpointNumber()`)
4. classify effect as L1-final when `checkpointNumber <= provenTip`

This is an implementation bridge, not the long-term model. As protocol support for multiple blocks
per checkpoint lands, clients must stop deriving checkpoint from block number and read explicit
checkpoint data.

---

## 45. Design principles

### 45.1 Local App Attest accounting

This design moves the "what is authoritative?" decision to the **user's device**, via the Attested
Ledger (Part II):

- the app maintains an Attested Ledger classifying notes as:
  - **spendable (UX)**: notes the user can spend on L2 (PXE view), and
  - **authoritative/creditable**: notes backed by verifiable provenance (deposit-claim assertions,
    verified incoming receipts from enrolled senders, etc.)
- App Attest is used in an **assertion-only** mode post-enrollment
- Any deviation between "what the chain lets you do on L2" and "what Obsidion considers
  authoritative" is intentionally excluded from migration/withdrawable balances.

### 45.2 No old state proofs

`migrate()` does **not** verify anything against old rollup state trees. Instead:

- Attested Ledger is the source of truth for "what I had on the old rollup"
- App Attest assertions + enrollment rules vouch for the provenance constraints applied by the app
- this avoids dependence on old rollup data availability and expensive on-chain proof verification

---

## 46. Security modes (withdraw vs migrate)

### 46.1 Goal (what "theft" means)

For an L1-collateralized token, the catastrophic event is **L1 collateral leaving the portal
illegitimately** (a successful L2→L1 withdrawal the L1 portal honors without legitimate
authorization).

### 46.2 L1 outflow gate

| Mode / operation                          | Requires Aztec outbox proof on L1? | Requires App Attest + Attested Ledger auth? | Notes                                                                |
| ----------------------------------------- | ---------------------------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| **Withdraw (normal)**                     | Yes                                | Yes                                         | Dual gate: attacker must defeat **Aztec + App Attest** to steal.     |
| **Withdraw (emergency / incident)**       | Yes                                | Yes                                         | Same dual gate; typically add caps/rate limits/delays operationally. |
| **Migration (`migrate()` on new rollup)** | N/A                                | Yes                                         | `migrate()` is L2-only; it re-issues L2 balance.                     |

### 46.3 "What must break to steal L1 USDC?"

| Attacker capability (alone)                             | Can steal L1 USDC? | Why                                                      |
| ------------------------------------------------------- | ------------------ | -------------------------------------------------------- |
| **Bypass App Attest** (but Aztec outbox validity holds) | No                 | Portal still requires a valid outbox withdrawal message. |
| **Break Aztec soundness** (but App Attest gate holds)   | No                 | Portal still requires App Attest authorization.          |
| **Bypass App Attest AND break Aztec**                   | Yes                | Dual gate collapses.                                     |

Migration-specific note: bypassing App Attest during migration can inflate L2 balance on the new
rollup, but is **not sufficient** to steal L1 collateral unless the attacker can also pass the
normal withdrawal gate on the new rollup.

---

## 47. The `migrate()` method (new rollup)

A new private function on the new L2 token bridge contract.

### 47.1 Allowlist root (permissioned)

The new L2 token bridge stores a permissioned allowlist root:

- `public immutable migration_user_root: Field`
- only admin can update it via `update_migration_user_root(new_root)`
- during a migration epoch, `migration_user_root` is treated as frozen as-of the chosen snapshot

### 47.2 Pseudocode

```noir
#[private]
fn migrate(
    amount: u128,
    // App Attest assertion object fields (P-256, v0):
    assertion_auth_data: [u8],
    assertion_sig: [u8],
    // Device identity key material:
    p256_pubkey: [u8],
    // Aztec identity witness:
    sender_tsk_m: Field,
    // Merkle membership proof under `migration_user_root`:
    merkle_index: Field,
    merkle_hash_path: [Field; MIGRATION_USER_TREE_DEPTH],
    // Migration identifier:
    rollup_version: Field,
) {
    // 0) Snapshot boundary is bridge state (not a caller-provided parameter).
    let snapshot_checkpoint = self.storage.snapshot_checkpoint.read();

    // 1) Derive Aztec identity public key and bind it.
    let sender_tpk_m = derive_tpk_m(sender_tsk_m);
    let tpk_m_hash = sender_tpk_m.hash();

    // 2) Compute user_id: poseidon2Hash([tpk_m_hash, sender_key_hash])
    let sender_key_hash = poseidon2_hash(pack_bytes_to_fields(p256_pubkey));
    let user_id = poseidon2_hash([tpk_m_hash, sender_key_hash]);

    // 3) Enrolled user membership under permissioned root.
    let computed_root = compute_merkle_root(user_id, merkle_index, merkle_hash_path);
    assert(computed_root == self.migration_user_root, "user not enrolled");

    // 4) Compute the ONLY allowed recipient for this identity (prevents redirect).
    let expected_recipient = expected_address(sender_tpk_m /* + constants */);

    // 4.1) Caller binding: the private call must be made *from* the expected recipient address.
    //
    // Fee sponsorship / tx relay does NOT require sharing `tsk_m` with the relayer.
    // The user's device/PXE constructs the transaction (including proofs/witnesses), and a
    // relayer can simply broadcast it and/or pay fees. `msg_sender` remains the user's address.
    assert(self.context.msg_sender() == expected_recipient, "invalid sender");

    // 5) Verify App Attest assertion object under the enrolled P-256 key.
    //
    // The assertion must bind to a canonical payload including at least:
    // - domain separator (chain_id, new L2 bridge address, rollup_version, "MIGRATE_V0")
    // - `user_id`
    // - `expected_recipient` (recipient binding)
    // - `snapshot_checkpoint` (finality binding)
    // - `amount`
    assert(
        verify_app_attest_assertion_over_payload(
            assertion_auth_data, assertion_sig, p256_pubkey,
            user_id, expected_recipient, snapshot_checkpoint, amount, rollup_version
        ),
        "invalid app attest assertion"
    );

    // 6) Emit migration nullifier (prevents replay / double-migration).
    let nullifier = Poseidon2::hash([user_id, rollup_version], 2);
    self.context.push_nullifier(nullifier);

    // 7) Re-issue consolidated note to the derived recipient.
    mint_private(expected_recipient, amount);
}
```

### 47.3 Delegation / gas sponsorship

`migrate()` can be executed either:

- **self-migrate**: the user submits the tx themselves, or
- **gas-sponsored**: a relayer submits the already-formed tx and/or pays fees on the user's behalf.

Safety argument:

- **recipient is bounded**: the circuit derives `expected_recipient` from `sender_tsk_m → tpk_m`,
  requires `msg_sender == expected_recipient`, and mints only to `expected_recipient`.
- **amount is bounded**: the App Attest assertion must bind to the canonical migration payload,
  including `amount` and `snapshot_checkpoint`, so a relayer can't choose a different amount.

Privacy note: Gas sponsorship is a **voluntary privacy trade-off**: depending on how the tx bundle
is transported, a relayer may learn the user's `expected_recipient` and the `amount`.

### 47.4 Why not verify App Attest inside `migrate()` (v0)?

In v0, `migrate()` **does** verify the App Attest assertion object (P-256) directly. It does **not**
verify the Apple P-384 chain on L2.

Instead:

- **Enrollment time (L1)** verifies both P-384 signature steps via Groth16 (see §15)
- **Migrate time (L2)** verifies:
  - the App Attest **assertion object** under the device P-256 key,
  - membership under the permissioned `migration_user_root`, and
  - proof-of-knowledge of `tsk_m`

### 47.5 Migration nullifier

```
nullifier = Poseidon2([user_id, rollup_version])
```

Because the nullifier is independent of `amount`, v0 migration is intentionally **single-shot** per
epoch: the authorized `amount` must be the full "migratable balance as-of `S`".

---

## 48. Portal reconfiguration and safety during rollup changes

### 48.1 Portal reconfiguration (single portal)

The portal is a single upgradeable portal:

0. freeze L2 exits first (avoid stuck funds): an L2 admin freezes exit creation on the old rollup
1. wait ~20 minutes (heuristic) for finality window so pending exits become L1-consumable and
   relayers drain them
2. lockdown: portal enters full pause (no deposits/withdrawals) because `l2Bridge` changes
3. reconfigure: L1 admin sets `l2Bridge` to the new rollup bridge address
4. unpause: portal resumes normal operation connected to the new rollup

Migration on L2 (`migrate()` calls) can happen before or after portal unpause; portal lockdown is
for L1 reconfiguration, not for migration itself.

### 48.2 Portal safety pattern (registry mismatch, pause, override)

The portal uses:

- **auto-pause on canonical rollup mismatch**: on each deposit/withdraw call, if cached rollup
  differs from `registry.getCanonicalRollup()`, portal writes `paused=true` and returns early
- **permissionless pause**: anyone can trigger `pause()` once mismatch exists (unless overridden)
- **two admin recovery paths**:
  - accept new rollup: `unpauseAndConfigureNewRollupAddresses(newL2Bridge)` refreshes
    rollup/inbox/outbox/version and clears override
  - veto ("stick with old"): `unpause()` resumes without refreshing cached rollup, sets override so
    registry mismatches are ignored

This makes the migration window flow explicit and supports governance-capture defense.

### 48.3 Collateral accounting

After migration, portal still holds USDC collateral and new rollup's AztecUSDC supply is minted via
`migrate()` without new deposits. This is safe because:

- old rollup is abandoned; portal points to new rollup for withdrawals
- App Attest accuracy should keep total migrated ≤ portal USDC under normal conditions

If soundness bugs caused over-migration, extra notes may exist on-chain but should be non-attested
and therefore not migratable/withdrawable under the model assumptions.

---

## 49. Migration security analysis

### 49.1 What App Attest protects against

| Threat              | Protection                                                        |
| ------------------- | ----------------------------------------------------------------- |
| Fabricated balances | Genuine app only attests to what the Attested Ledger contains     |
| Rogue clients       | Custom clients can't produce valid App Attest for Obsidion App ID |
| Double migration    | Migration nullifier prevents re-issuing the same balance twice    |

### 49.2 What App Attest does NOT protect against

- **Soundness bugs undetected by App Attest**: soundness artifacts may exist on-chain but are
  treated as non-attested by the Attested Ledger unless they correspond to an app-attested operation
- **L2 admin/role impersonation via catastrophic soundness failures**: attacker may take over admin,
  change config, or DoS migration-window actions
- **Compromised Secure Enclave**
- **Stale or corrupted Attested Ledger**

---

## 50. Why complete paylink migration is infeasible

Re-issuing live paylink escrows on a new rollup is disproportionately complex under our
soundness-bug threat model. The key blockers:

| Challenge                                  | Severity | Notes                                                                   |
| ------------------------------------------ | -------- | ----------------------------------------------------------------------- |
| **Contract addresses change**              | Blocking | Each escrow is rollup-specific; paylink URLs embed old addresses        |
| **Link URLs become stale**                 | Blocking | Re-encrypting + redistributing links is operationally infeasible        |
| **Old state is untrustable**               | Blocking | Storage proofs against a potentially unsound rollup undermines security |
| **Escrow funding (privacy vs delegation)** | Blocking | Per-sender = bad UX; delegated = privacy leak                           |
| **No centralized `migrate()` equivalent**  | Blocking | Each escrow flavor needs a migration-aware constructor; can't batch     |
| **Claim proofs may not be reproducible**   | High     | Expired JWTs, non-reproducible TLS sessions; flavor-dependent           |
| **Sender address mismatch for refunds**    | Medium   | `sender_hash = Poseidon2(sender)` uses old-rollup address               |
| **Singleton model blocked**                | Design   | Requires public master nullifying key — fundamental security constraint |

Additional factors: minter permissions for new contracts, public state migration for registries
(emails, aud_allowlist, zkPassportID mappings), and per-paylink orchestration complexity (each
paylink is a bespoke migration unit).

**Bottom line**: complete paylink migration requires trusting old rollup state, updating links that
are already distributed, re-creating flavor-specific verification setups, and orchestrating
per-paylink contract deployments. Under our threat model, this is not viable for v1.

---

## 51. Compromise path: no-link-migration

> **TL;DR**: Instead of trying to re-create live paylink escrows on the new rollup, we treat every
> paylink operation as a token flow in the Attested Ledger: `deposit()` is an outgoing transfer,
> `claim()` is an incoming transfer for the recipient, and `refund()` is an incoming transfer back
> to the sender. At migration snapshot S, the sender's app checks which of their paylinks are still
> unclaimed (paylink note not nullified by S) and includes those amounts in their migratable balance
> alongside their normal authoritative balance. No escrow contracts are re-deployed, no links are
> updated, no storage proofs are needed. Outstanding links stop working after migration — the sender
> gets their funds back and can re-send on the new rollup if they want. It's ugly (recipients lose
> their pending links), but there is **no loss of funds**, it fits cleanly into the existing
> Attested Ledger model, and it doesn't require trusting old rollup state.

The core insight: **don't migrate the escrow mechanism — migrate the token accounting.**

Paylinks are a UX layer on top of token transfers. From the Attested Ledger's perspective, a paylink
lifecycle is just a sequence of token flows:

```
deposit()  →  tokens leave sender's note set  →  "outgoing"
claim()    →  tokens enter recipient's note set →  "incoming" for recipient
refund()   →  tokens return to sender's note set → "incoming" for sender
```

At migration snapshot `S`, every paylink is in one of three states:

| State at S              | Who has the tokens? | Migration outcome                                          |
| ----------------------- | ------------------- | ---------------------------------------------------------- |
| **Claimed** (before S)  | Recipient           | Recipient migrates their balance (includes claimed tokens) |
| **Refunded** (before S) | Sender              | Sender migrates their balance (includes refunded tokens)   |
| **Unclaimed** (at S)    | Escrow contract     | Sender includes this amount in their migratable balance    |

**No funds are lost.** Unclaimed paylinks simply revert to the sender's migratable balance. The
sender can re-send via a new paylink on the new rollup if they wish.

### 51.1 Every paylink operation is an Attested Ledger token flow

New provenance entry types to make paylink accounting explicit:

| Paylink event  | Provenance entry  | Who records it | Balance effect                            |
| -------------- | ----------------- | -------------- | ----------------------------------------- |
| `deposit()`    | `paylink_fund`    | Sender         | Sender authoritative balance decreases    |
| `claim()`      | `paylink_claim`   | Recipient      | Recipient authoritative balance increases |
| `refund()`     | `paylink_refund`  | Sender         | Sender authoritative balance increases    |
| Unclaimed at S | `paylink_recover` | Sender         | Sender migratable balance includes it     |

For `paylink_claim` and `paylink_refund` to be authoritative, the recipient/refunder needs a
provenance artifact — the P256 receipt delivered via on-chain encrypted events (Part III §33–34).
The two-step verification (§35.2) ensures the claim receipt is backed by a legitimate deposit.

### 51.2 Unclaimed detection (nullifier check at snapshot S)

The sender's Attested Ledger tracks each paylink creation. To determine "unclaimed at S":

- The paylink note's nullifier is deterministic (derived from the note hash + contract secret).
- If the nullifier **does not** exist in the nullifier tree at checkpoint ≤ S, the paylink was
  neither claimed nor refunded → it's unclaimed.
- The sender includes the unclaimed amount in their authoritative migratable balance.

### 51.3 Preventing unauthorized recovery

Without verification, anyone could claim "I created that paylink" and inflate their migratable
balance. The full stack of checks before crediting an unclaimed paylink back to the sender:

1. **Mined in proven prefix**: the `deposit()` transaction must be mined at checkpoint ≤ S. The
   sender's Attested Ledger records `tx_hash` and `checkpoint_number` at creation time.
2. **Authoritative creation**: the `paylink_fund` entry must be backed by a P256 receipt generated
   at `deposit()` time (§17.1). This receipt binds
   `(amount, commitment_hash, escrow_contract_address, ...)` to an enrolled device key (§33.1). If
   the entry isn't authoritative, the unclaimed amount is not recoverable.
3. **Sender identity match**: the paylink note stores
   `sender_hash = Poseidon2([sender.to_field()])`. The sender can prove they created the paylink by
   demonstrating knowledge of the preimage (their old-rollup address). The sender's Attested Ledger
   must store the mapping between their old-rollup address and their stable identity (`tpk_m_hash`)
   to tie the paylink creation back to their enrolled `user_id`.
4. **Not nullified**: the paylink note's nullifier does NOT exist in the nullifier tree at
   checkpoint ≤ S (unclaimed check from §51.2).

Steps 1–3 are already satisfied if the sender's app followed the Attested Ledger rules at creation
time. Step 4 is the unclaimed check. No new verification mechanism is needed — it falls out of the
existing model.

### 51.4 Claimable window — safely ignored

The `from_claimable` / `until_claimable` window is a **contract-level constraint** that governs who
can call `claim()` or `refund()` on the old rollup's escrow contract. Crediting unclaimed funds back
to the sender at migration time is **not a contract interaction** — it's an Attested Ledger
accounting decision. No on-chain `refund()` call happens; the sender doesn't interact with the old
escrow contract at all. The `migrate()` call on the new rollup simply mints the total migratable
balance (which includes unclaimed paylink amounts) without knowledge of paylink claimability
windows.

Migration is an extraordinary event — the old rollup is being abandoned. The recipient's ability to
claim on the old rollup ends regardless of the window. The choice is between "sender recovers funds
and can re-send on the new rollup" or "funds are stuck in an abandoned escrow forever." Recovery is
strictly better for all parties.

### 51.5 Migratable balance formula

At migration time:

```
sender_migratable_balance =
    authoritative_final_balance_as_of_S
  + Σ(unclaimed paylink amounts as-of S)
```

### 51.6 Input selection policy (authoritative-only)

Following the existing policy in Part II §24: when funding a paylink `deposit()`, the app MUST
select inputs only from **authoritative** notes. This prevents toxic funds from flowing through the
paylink mechanism.

### 51.7 Paylinks that straddle the migration window

Paylinks have `from_claimable` and `until_claimable` timestamps.

- **Migration happens before `from_claimable`**: paylink was never claimable. Sender recovers via
  migration.
- **Migration happens during claimable window**: the UI freeze at `t0` effectively closes the
  window. Recipient can't claim via the official app after `t0`. Sender recovers via migration.
- **Migration happens after `until_claimable`**: refund was already available. If the sender didn't
  refund before S, the paylink is still "unclaimed" → sender recovers via migration.

In all cases: **unclaimed = migratable for sender.** No special handling needed per time window.

### 51.8 Non-Obsidion client claims

If a recipient claims via a custom client (not the Obsidion app), the claim is valid on L2 but the
recipient has no Attested Ledger entry. This is fine — the sender sees "claimed" and doesn't include
it in migration. The recipient's non-authoritative note is their problem (same policy as for normal
transfers from non-Obsidion senders). This leads to loss of funds for sure, but the probability of
this happening is low, so we can live with it.

---

## 52. UX implications

- **Sender**: sees unclaimed paylinks reflected in their migratable balance. After migration, they
  can re-send via new paylinks on the new rollup if desired.
- **Recipient**: outstanding paylink URLs stop working after migration. If the sender re-sends, the
  recipient gets a new link. If the paylink was for a specific person (email, name, twitter), the
  sender knows who to re-send to.
- **Communication**: the app should surface "X paylink(s) were unclaimed at migration; funds have
  been returned to your balance" in the post-migration UX.

---

## 53. Migration TODOs

### 53.1 Implementation-impacting TODOs

- Token model: no public balances
  - implemented in `packages/aztec-contracts/contracts/obsidion_token/` (private-only token, no
    public balances)
  - remaining work is to wire token bridge + app flows to this simplified token ABI
- Token Bridge model: use public immutable
  - to make it resistant against admin impersonation and config changes via soundness bugs
  - reduce timing leakage of enqueued call: currently it uses public mutable.
- Explore deterministic selection of new token bridge address
  - today lockdown + unpause(set new address) are manual steps
- Allow scheduling of token interaction during UI-frozen migration window
- Reorg handling in Attested Ledger / client watchers
  - explicit prune/rewind handling and rollback policy
  - upgrade from temporary `checkpoint == block` assumption to explicit checkpoint plumbing

### 53.2 Paylink migration known gaps

- **Nullifier check under soundness bug**: to determine "unclaimed at S," we check the nullifier
  tree. Under a soundness bug, an attacker could claim a paylink (bypassing identity verification)
  and the nullifier would appear. The sender sees "claimed" and does not include it in migratable
  balance. This is the **same "stolen claim" problem** as L1 deposits — an accepted risk in v1.

- **Concrete DB schema for paylink entries**: the `paylink_fund` / `paylink_claim` / etc. entry
  types need to be specified alongside the existing Attested Ledger schema (TBD).

- **Receipt payload format for paylinks**: the canonical bytes for the deposit receipt (§33.1) and
  claim/refund receipt (§33.3) need final byte layout definitions (domain separator, field ordering,
  encoding).

- **Paylink note nullifier derivation**: need to confirm the sender's Attested Ledger can derive the
  paylink note's nullifier from information available at `deposit()` time, without needing the
  escrow contract's internal secrets.

- **What the sender's Attested Ledger must record at `deposit()` time**:
  - `paylink_id` (unique identifier, e.g. derived from escrow contract address or tx hash)
  - `amount`
  - `escrow_contract_address`
  - `paylink_note_hash` (or enough to derive the nullifier for unclaimed detection)
  - `tx_hash` and `checkpoint_number`
  - `flavor` and recipient commitment (email hash, name hash, etc.)
  - The P256 receipt that was generated at deposit time

---

## 54. Migration open questions / FAQ

### 54.1 Identity binding (who can call `migrate()`?)

How do we verify caller of `migrate()` is the same user who held old notes?

Why this matters (attack if you don't bind):

- If App Attest verification and Aztec account control are checked independently (but not bound), an
  attacker can **mix-and-match**: provide a valid App Attest assertion under one enrolled device
  key, and provide a `tsk_m` witness for a different Aztec account.
- Binding via `user_id = poseidon2Hash([tpk_m_hash, sender_key_hash])` prevents this by forcing a
  single enrolled leaf to commit to both identities.

### 54.2 Device loss / app reinstall recovery

- iCloud backup (encrypted) vs no fallback specified
- See §13 for the full recovery procedure

### 54.3 Soundness-bug handling

- no deadline (simpler, but nullifier set grows)
- deadline (cleanup, but risks missed users)

### 54.4 How to migrate from rollup A to C?

- user comes back to our app. last time they used our app, they were on rollup A.
- then we wanna ask them to migrate to rollup C.
- we shouldn't have them to migrate to B and then C, but warp to C directly.
- in migration, we wanna avoid relying on PXE/node of rollup A, but only L1 that's shared among all
  rollups.

### 54.5 FAQ

**Q: Why not just migrate everything at the moment governance switches to a new rollup, choosing an
already-proven checkpoint?**

Because "the moment governance switches" is not a stable, objective accounting boundary:

- Users will "miss the boat" on near-snapshot activity: anything L2-mined but not in the proven
  prefix at S is excluded from "balance as-of S". Major UX/consistency problem unless explicitly
  communicated.
- Exit creation after the switch can strand withdrawals: if exits are still creatable on the old
  rollup while/after the portal is repointed, old-outbox messages become unserviceable. Freezing
  exit creation at t0 prevents this.
- Deposits can strand L1→L2 inbox messages: if deposits keep flowing into the old rollup's inbox
  near the switch, some L1→L2 messages remain unclaimed after portal repointing.

**Q: What if we just honor L2-finalized states of a certain L2-finalized block?**

If L2 "finalized" can still be reorged, you're back to the original ambiguity: you can migrate
balances that later disappear from canonical history. Different devices can disagree on what was
"finalized" if they observe at different times via different RPCs.

---

## Comparison: complete migration vs compromise path

|                                 | Complete migration                         | Compromise (no-link-migration)                      |
| ------------------------------- | ------------------------------------------ | --------------------------------------------------- |
| **Funds safety**                | No loss (if it works)                      | No loss (unclaimed → sender)                        |
| **Recipient UX**                | Existing links keep working                | Links stop working; sender re-sends                 |
| **Sender UX**                   | Transparent                                | Sees unclaimed funds returned; can re-send          |
| **Implementation complexity**   | Very high                                  | Moderate (new entry types + receipt delivery)       |
| **Soundness-bug safe?**         | No — requires old rollup state trust       | Yes — same Attested Ledger model as token migration |
| **Storage proofs needed?**      | Yes (old rollup)                           | No                                                  |
| **Link redistribution needed?** | Yes (re-encrypt, re-store, notify)         | No                                                  |
| **Works for all flavors?**      | No (expired JWTs, non-reproducible proofs) | Yes (flavor-agnostic)                               |
| **Minter permission changes?**  | Yes (per paylink contract)                 | No                                                  |

**Recommendation**: For v1, go with the **compromise path**. It's not pretty — recipients lose their
outstanding links and senders have to re-send — but it has the right properties: no loss of funds,
no old-state trust, no storage proofs, flavor-agnostic, and moderate implementation cost.

---

# Appendices

---

## A. File map

| File                                                       | Purpose                                                                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/obsidion_token/src/main.nr`                     | Contract: RecipientEvent + SenderEvent structs, transfer function, single merged capsule loading, dual event emission                                                                       |
| `contracts/obsidion_token/src/notes.nr`                    | Re-exports `UintNote` from `aztec-nr/uint-note`                                                                                                                                             |
| `contracts/obsidion_token/src/note_with_randomness.nr`     | Inlined note creation with caller-provided randomness                                                                                                                                       |
| `contracts/obsidion_token/src/balance_set_receipt.nr`      | Balance set with `add_with_randomness()`                                                                                                                                                    |
| `src/attestedLedger/types.ts`                              | `NoteAnnotation`, `ReceiptRecord`, `DepositRecord`, `L1DepositEvent`, `NoteFacts`, `BalanceResult`, `RehydrateResult`, `RehydrateDepositResult` types + Zod schemas                         |
| `src/attestedLedger/attestedLedger.ts`                     | Attested ledger: receipt storage, deposit storage, sender-change-event annotation, L1-deposit annotation + rehydration, conservation audit, `rollbackToBlock`                               |
| `src/attestedLedger/dataSource.ts`                         | `PxeDataSource` (notes + receipt events + sender-change events), `NoteLogSource` interface, `FakeDataSource`, `L1DataSource` (block number + deposit event scanning)                        |
| `src/attestedLedger/receiptCrypto.ts`                      | `AssertionProvider` interface, `P256AssertionProvider` default impl, receipt + sender-change payload construction, signing, verification, byte-safe packing, merged `encodeTransferCapsule` |
| `src/attestedLedger/noteHash.ts`                           | `computeUintNoteHashInner` for client-side precomputation (two-round Poseidon2)                                                                                                             |
| `docs/state-migration/SIGNATURE_SECURITY.md`               | Signature extraction threat analysis and SE encryption mitigation                                                                                                                           |
| `test/attestedLedger/attestedlLedgerIntegration.test.ts`   | Full E2E integration test (two-PXE sandbox, receipt + sender-change events)                                                                                                                 |
| `test/attestedLedger/depositIntegration.test.ts`           | Cross-chain deposit integration test (L1 deposit → L2 claim → annotate → rehydrate)                                                                                                         |
| `test/attestedLedger/benchmark.test.ts`                    | Gate count comparison: Wonderland vs. ObsidionToken (1 merged capsule + 2 events)                                                                                                           |
| `test/aztec/cross_chain_test_harness.ts`                   | L1/L2 bridge test harness (token portal + bridge deployment, L1 minting, message passing)                                                                                                   |
| `src/attestedLedger/tests/attestedLedger.test.ts`          | Unit tests with `FakeDataSource` (40 tests: receipt, sender-change event, rehydrate, conservation audit, reorg, syncNewNoteAnnotations, phantom note exclusion)                             |
| `src/attestedLedger/tests/paylinkProvenance.test.ts`       | Paylink provenance unit tests (15 tests: buildTransferCapsule, PaylinkClaim, PaylinkRefund, rollback)                                                                                       |
| `test/attestedLedger/exitProvenanceIntegration.test.ts`    | Exit-to-L1 provenance integration test — verifies change note annotation after `exit_to_l1_private` via TokenService + TokenBridgeService                                                   |
| `test/attestedLedger/paylinkProvenanceIntegration.test.ts` | Paylink provenance integration test — verifies sender balance reduction after deposit, claim, refund flows                                                                                  |
| `test/token/tokenBridge.test.ts`                           | TokenBridgeService exit-to-L1 integration test (partial exit, full exit, insufficient balance)                                                                                              |

---

## B. Test coverage

### B.1 Unit tests — 55 tests

#### `attestedLedger.test.ts` — 40 tests

| Category                    | Tests                                                                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Receipt core**            | Happy path (P256 sig), wrong key rejection, missing receipt, amount mismatch, senderKeyHash inconsistency, already-annotated rejection, idempotent re-annotation                   |
| **Deposit**                 | Deposit annotation by caller intent                                                                                                                                                |
| **Balances**                | Nullified notes excluded, un-annotated notes excluded from authoritative, noteHashInner dedup                                                                                      |
| **Reorg**                   | `rollbackToBlock` deletes above cutoff, re-annotation after rollback, consecutive rollbacks, un-nullified note retains annotation, self-healing by hash, receipts survive rollback |
| **SenderEvent**             | Happy path (txHash + noteRandomness match), multi-transfer same tx (correct note selected), invalid signature rejected, pending when no note, idempotent re-annotation             |
| **Rehydrate (full reload)** | Batch annotation from events, pending count when notes absent, failed count on bad sig                                                                                             |
| **Conservation audit**      | Pass when conservation holds, throw on violation, zero transfer, empty inputs, multiple change notes                                                                               |
| **syncNewNoteAnnotations**  | No-op when caught up, annotates via RecipientEvent, skips invalid sigs, annotates via SenderEvent, advances lastAnnotatedBlock when no unannotated notes                           |
| **Phantom note exclusion**  | Phantom note (no event) excluded from balance, stays excluded after multiple sync cycles                                                                                           |

#### `paylinkProvenance.test.ts` — 15 tests

| Category                 | Tests                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **buildTransferCapsule** | Builds 16-field capsule, throws without tpkMHash/senderKeyHash, all-zero sender fields when senderNoteRandomness omitted |
| **PaylinkClaim**         | Valid two-step verification, idempotent re-annotation, rejects zero/missing escrowAnchorHash, deposit mismatch, bad sigs |
| **PaylinkRefund**        | Valid refund, rejects when refunder is not original depositor                                                            |
| **Rollback**             | Paylink annotations deleted above cutoff                                                                                 |

### B.2 Integration tests (`attestedlLedgerIntegration.test.ts`) — 20 tests

| #      | Test                                                                                                                | Validates                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1      | Mint → `PxeDataSource` decodes correctly                                                                            | Note decoding from live PXE                 |
| 2      | Mint → deposit annotation → balance                                                                                 | `markNoteAuthoritativeDeposit` on real note |
| 3      | Transfer → recipient sees note with correct `noteHashInner`                                                         | Note hash precomputation round-trip         |
| 4      | Transfer → encrypted receipt event discovery + ECDSA P256 signature verification                                    | Full event pipeline                         |
| 5      | Transfer → full E2E: fetch event → store → annotate → authoritative balance                                         | Complete recipient flow                     |
| 6      | Sender → change note verified via `SenderEvent` (txHash + noteRandomness linkage)                                   | On-chain sender-event flow                  |
| 7      | Un-annotated note → excluded from balance (fresh ledger with mismatched senderKeyHash)                              | Fresh ledger behavior                       |
| 8      | Zero-change transfer: mint → full-amount send → no SenderEvent emitted                                              | Zero-change behavior                        |
| F1–F6  | SenderEvent failure cases: wrong key, senderKeyHash mismatch, already-annotated, idempotent, conservation pass/fail | SenderEvent rejection + conservation audit  |
| F7–F12 | Receipt failure cases: wrong key, tampered amount, hash mismatch, no receipt, bad noteHashInner, re-annotation      | Receipt rejection                           |

### B.2a Exit provenance integration (`exitProvenanceIntegration.test.ts`) — 2 tests

| #   | Test                                        | Validates                                                               |
| --- | ------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | Partial exit → change note as ChangeDerived | `tokenService.getBalances()` reflects reduced balance after bridge exit |
| 2   | Full exit → zero balance                    | No change note created, balance drops to zero                           |

### B.2b Paylink provenance integration (`paylinkProvenanceIntegration.test.ts`) — 6 tests

| #   | Test                                                  | Validates                                                       |
| --- | ----------------------------------------------------- | --------------------------------------------------------------- |
| 1   | Sender attested balance reduces after paylink deposit | Change note annotated via SenderEvent, balance = drip - deposit |
| 2   | Claimer receives tokens via claim                     | Paylink claim flow end-to-end                                   |
| 3   | isPaylinkClaimed returns true                         | Contract state                                                  |
| 4   | Receiver sees claimed note                            | PxeDataSource visibility                                        |
| 5   | Sender gets tokens back via refund_pre_claim          | Grace period refund                                             |
| 6   | Sender gets tokens back via refund_post_claim         | Expired window refund                                           |

### B.2c Token bridge integration (`tokenBridge.test.ts`) — 3 tests

| #   | Test                                 | Validates                                              |
| --- | ------------------------------------ | ------------------------------------------------------ |
| 1   | Partial exit reduces private balance | `TokenBridgeService.exitToL1Private` with burn capsule |
| 2   | Full exit zeroes balance             | Complete exit flow                                     |
| 3   | Exit more than available fails       | Insufficient balance rejection                         |

### B.3 Deposit integration tests (`depositIntegration.test.ts`) — 5 tests

| #   | Test                                                               | Validates                                           |
| --- | ------------------------------------------------------------------ | --------------------------------------------------- |
| 1   | L1 deposit → L2 claim private                                      | Cross-chain bridge flow via `CrossChainTestHarness` |
| 2   | `PxeDataSource` sees claimed deposit note                          | Note visibility after L2 claim                      |
| 3   | `L1DataSource.getPrivateDepositEvents` returns deposit             | L1 event scanning                                   |
| 4   | `upsertDeposit` + `markNoteAuthoritativeDeposit` with `depositKey` | Initial deposit annotation flow                     |
| 5   | `rehydrateDepositNotes` matches L1 events to un-annotated L2 notes | Full-reload recovery heuristic                      |

### B.4 Benchmark tests (`benchmark.test.ts`)

Profiles gate count for Wonderland Token vs. ObsidionToken `transfer_private_to_private`. Obsidion
case uses a single **merged** capsule (16 fields) and **two** event emissions.

---

## C. Deviations from v2 and implementation plan

| Aspect                              | v2 doc / impl plan                                  | Actual implementation                                                                        |
| ----------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Signature scheme                    | Schnorr over Grumpkin (`tsk_m`/`tpk_m`)             | ECDSA P256 (secp256r1) via injectable `AssertionProvider` interface                          |
| P256 key hash                       | `sha256(p256_pubkey_bytes)` → field                 | `poseidon2Hash(packBytesToFields(pubKey))`                                                   |
| `user_id` derivation                | `Poseidon2Sep(hash, tpkMHash, SEP_USER_ID)`         | `poseidon2Hash([tpkMHash, keyHash])` — no domain separator                                   |
| Receipt payload                     | 163 bytes (no `senderKeyHash`)                      | 171 bytes (adds `senderKeyHash` + `escrowAnchorHash`: 19+32+16+32+32+32+8)                   |
| Receipt emission                    | Raw `context.emit_private_log()`                    | Encrypted `self.emit(event).deliver_to()` via `#[event]` macro                               |
| Event delivery                      | (not specified)                                     | `UNCONSTRAINED_ONCHAIN` (saves ~34k gates vs. constrained)                                   |
| Capsule size                        | 18 fields (dummy)                                   | 16 fields (merged recipient + sender capsule)                                                |
| Note randomness                     | aztec-nr managed internally                         | Caller-provided via inlined `create_and_deliver_note_with_randomness`                        |
| aztec-nr code                       | Used upstream directly                              | Inlined `note_with_randomness.nr` + `balance_set_receipt.nr` due to `pub(crate)`             |
| Data source naming                  | `noteSource.ts`, `NoteSource`, `PxeNoteSource`      | `dataSource.ts`, `NoteLogSource`, `PxeDataSource`                                            |
| `PxeDataSource` scope               | Notes only                                          | Notes + `getRecipientEvent()` for receipt event lookup                                       |
| Annotation primary key              | `noteIndex` (bigint → string)                       | `noteHashInner` (Fr hex string, reorg-stable)                                                |
| `decidedAtL2Block`                  | Optional                                            | Required (rollback boundary)                                                                 |
| `noteIndex` in annotation           | Primary key, required                               | Removed entirely                                                                             |
| Reorg handling                      | Listed as open gap                                  | `rollbackToBlock(N)` + idempotent re-annotation guard                                        |
| Validation: `recipientUserId`       | Not specified                                       | Removed                                                                                      |
| Validation: `receiptId` cross-check | Not specified                                       | Removed — receipts are keyed by `noteHashInner`, making explicit cross-check unnecessary     |
| Validation: replay guard            | Dedupe on receipt upsert only                       | Removed — `noteHashInner` keying makes replay impossible (one receipt per note hash)         |
| `ReceiptRecord` fields              | Schnorr-oriented (`senderTpkMHex`, `schnorrSigHex`) | P256-oriented (`senderPubKeyHex`, `ecdsaSigHex`, `senderKeyHash`)                            |
| `computeBalances` lookup            | By `noteIndex`                                      | By `noteHashInner`                                                                           |
| `getAnnotation` param               | `noteIndex: bigint`                                 | `noteHashInner: string`                                                                      |
| Change note annotation              | Blind `markNoteChangeNote({ noteIndex })`           | `markChangeNoteAuthoritativeBySenderEvent` — on-chain `SenderEvent` + ECDSA verification     |
| Sender-side tracking                | Not planned                                         | On-chain `SenderEvent` + `auditTxConservation` (§24.4a–c)                                    |
| `computeBalances` dedup             | Not planned                                         | `noteHashInner` dedup via `Set<string>` for `authoritativeSpendable`                         |
| `rollbackToBlock` scope             | Annotations only                                    | Annotations only (receipts survive)                                                          |
| Change note identification          | Not planned                                         | `(txHash, noteRandomness)` matching from `SenderEvent`, with shared `noteRandomness` (§23.1) |
| Zero-change handling                | Not planned                                         | Sentinel `SenderEvent` (all-zero crypto blob) filtered by `PxeDataSource`                    |
| `NoteLogSource` interface           | `getNotes` only                                     | `getNotes` + optional `getBlockNumber`, `getRecipientEvents`, `getSenderEvents`              |
| Test count (unit)                   | 8 planned                                           | 55 implemented (40 attestedLedger + 15 paylinkProvenance)                                    |
| `noteHash.ts`                       | Not planned                                         | Implements `computeUintNoteHashInner` (two-round Poseidon2 for `UintNote`)                   |
| `SIGNATURE_SECURITY.md`             | Not planned                                         | Created (signature extraction threat model + SE mitigation)                                  |

---

## D. Resolved decisions

### D.1 Claimant must verify deposit receipt (resolved 2026-03-11)

**Problem**: The original design in §35.2 treated claim/refund "like a normal incoming transfer" —
pair by `noteHashInner`, verify claimer's own signature, done. This is insufficient because the
claimer's device signature only proves "I received this", not that the funding was legitimate. Under
a soundness bug, an attacker could create a paylink with inflated funds and the victim's wallet
would credit them as authoritative.

**Resolution**: Two-step verification (§35.2 updated):

1. Verify claimer's own claim `RecipientEvent` (device signature)
2. Verify the deposit-time `RecipientEvent` from escrow's bearer-readable logs (depositor's device
   signature)

Both must pass for the note to be marked authoritative.

### D.2 Claim receipt includes `deposit_note_hash_inner` (resolved 2026-03-11)

**Problem**: How does the claimant find the deposit `RecipientEvent` in the escrow's logs,
especially during full-reload when no local state exists?

**Resolution**: The claim receipt payload (§33.3) includes `deposit_note_hash_inner` — the
`noteHashInner` of the token note created in the escrow at deposit time. This is stored in the
`escrow_anchor_hash` field of `RecipientEvent` (§22.1 field `[3]`). It serves as both:

- a **funding anchor** binding the claim to a specific deposit
- a **lookup key** for direct discovery of the deposit `RecipientEvent` in the escrow's logs (no
  heuristic matching by amount/timestamp needed)

### D.3 Event renames (resolved 2026-03-11)

- `ReceiptEvent` → `RecipientEvent` — the old name was confusing since `SenderEvent` is also a
  receipt
- `SenderChangeEvent` → `SenderEvent` — it's always about change, so "change" is self-explanatory

Deprecated aliases are preserved for backwards compatibility in code.

### D.4 `escrow_anchor_hash` field added to RecipientEvent (resolved 2026-03-11)

New field at position `[2]` in `RecipientEvent` (10 fields total, was 9 before `escrow_anchor_hash`
was added). Generic name chosen so it can serve any escrow-like pattern beyond paylinks. `Fr.ZERO`
for normal P2P transfers. Capsule layout is 16 fields. Receipt payload is V3 (171 bytes).

### D.5 No-link-migration for paylinks (resolved 2026-02-17)

Complete paylink migration is infeasible under the soundness-bug threat model (§50). The compromise
path (§51) treats every paylink operation as an Attested Ledger token flow and credits unclaimed
amounts back to senders at migration time. No loss of funds, no old-state trust, flavor-agnostic.
