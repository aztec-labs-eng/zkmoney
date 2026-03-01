# Obsidion Portal Design Doc

Last updated: 2026-02-26

> **Scope**: L1/L2 contract suite providing _enrollment-gated token custody_ using stealth-address
> deposits, storage-proof-based L2 claims, and assertion-gated withdrawals over Aztec’s cross-chain
> messaging layer.

---

## 1. Problem statement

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

## 3. Architecture overview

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
> stored in the bridge’s `Config` and must match the factory’s `FEE_BPS`.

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

Handles claim (storage proof) and exit (L2→L1 message). Does **not** verify assertions — that’s the
L1 portal’s job.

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

---

## 10. L2: `ObsidionToken.nr`

Custom token required for: (1) caller-provided note randomness (receipt precomputation), (2)
receipt/sender-change event emission alongside note creation. Follows standard `Token` structure
(UintNote, BalanceSet, authwit) with public-side operations removed.

### Transfer with receipt (`transfer_private_to_private`)

Sender-side preparation (app layer):

1. Generate `noteRandomness`, precompute `noteHashInner` using UintNote hash
2. Build + sign 139-byte receipt payload
   (`"OBSIDION_RECEIPT_V2" || noteHashInner || amount || senderTpkMHash || senderKeyHash || l1BlockNumber`)
3. Build + sign 138-byte sender-change payload (if change > 0)
4. Pack into 15-field merged capsule keyed by `noteRandomness`

Contract:

```
fn transfer_private_to_private(
    from: AztecAddress, to: AztecAddress, amount: u128,
    note_randomness: Field, _nonce: Field,
) {
    // 1. Decrease sender balance (change note uses shared randomness)
    // 2. Create recipient note with caller-provided randomness
    // 3. Load merged capsule (15 fields)
    // 4. Emit ReceiptEvent encrypted to recipient
    // 5. Emit SenderChangeEvent encrypted to sender
    // 6. Cleanup capsule
}
```

### Event structs

**ReceiptEvent** (9 fields → recipient): `noteHashInner`, `amount`, `senderTpkMHash`,
`l1BlockNumber`, crypto blob (5 fields: P256 pubkey 64B + sig 64B + v 1B packed at 31 bytes/field).

**SenderChangeEvent** (10 fields → sender): `recipientNoteHashInner`, `transferAmount`,
`noteRandomness`, `senderTpkMHash`, `l1BlockNumber`, crypto blob (5 fields).

Zero-change transfers: sender crypto fields are all zeros (sentinel); client filters these.

### Merged capsule layout (15 fields)

```
[0]     note_hash_inner              shared
[1]     amount                       shared
[2]     note_randomness              SenderChange only
[3]     sender_tpk_m_hash            shared
[4]     l1_block_number              shared
[5-9]   receipt crypto blob          Receipt only
[10-14] sender crypto blob           SenderChange only
```

### Shared randomness

Same `noteRandomness` for recipient note and change note. Collision-safe because `owner` differs
(`from != to` asserted). Privacy trade-off: recipient could brute-force sender’s `inputTotal`
(acceptable).

### Gate count

+10,949 gates (+15.0%) vs standard token transfer; +1.8% end-to-end.

---

## 11. User flows (summary)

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
note + emits encrypted `ReceiptEvent` to recipient + `SenderChangeEvent` to sender → recipient
verifies ECDSA sig, checks sender enrollment on L1 → credits note as authoritative.

### Migration

Admin snapshots `enrolledRoot` → deploys `MigrationBridge` → user proves Merkle membership + P-256
assertion → tokens minted on new rollup.

---

## 12. Security properties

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

## 13. Transfer detection and validation

### Recipient validation

1. **Discover** note + `ReceiptEvent` via PXE tag-based sync
2. **Pair** receipt to note via shared `noteHashInner`
3. **Verify** ECDSA P-256 sig over canonical 139-byte payload
4. **Check** `senderKeyHash` consistency (recompute from pubkey)
5. **Check** `receipt.amount === note.amount`
6. **Verify** sender enrollment: derive `userId`, call `isEnrolledUser()` on L1
7. If revoked, check point-in-time validity via `enrolledAt`/`expiresAt` timestamps vs receipt’s
   `l1_block_number`
8. **Annotate** as authoritative (`provenanceType = "receipt"`)

### Sender change validation

1. **Discover** `SenderChangeEvent`, filter zero-crypto sentinels
2. **Verify** ECDSA sig over 138-byte sender-change payload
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

---

## 14. Balance recovery after device loss

### What’s lost vs. recoverable

| Asset                          | Recoverable?                               |
| ------------------------------ | ------------------------------------------ |
| Master secret key / Aztec keys | Yes (seed phrase backup or apple Keychain) |
| P-256 device key               | **No** (hardware-bound)                    |
| L2 notes + encrypted events    | Yes (PXE re-sync with recovered `ivsk`)    |
| Local Ledger DB                | Yes (must rebuild from chain data)         |

### Recovery procedure (no migration)

1. **Restore** master secret key → derive all Aztec keys (same `tpk_m_hash`)
2. **Enroll new device**: admin enrolls new `userId` (same `tpkMHash`, new P-256 key). Old
   enrollment doesn’t technically need revocation, but the user may want to revoke e.g. in the event
   the device was stolen.
3. **PXE re-sync** from genesis with recovered keys
4. **Rehydrate received transfers**: verify receipt sigs (use sender’s pubkey from events), check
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

## 15. Dependencies

### Existing Aztec infrastructure

`IInbox.sendL2Message()`, `IOutbox.consume()`, `IRegistry`, `Hash.sha256ToField()`, `FrontierLib`,
`context.consume_l1_to_l2_message()`, `context.message_portal()`, OpenZeppelin `P256.sol`, Ethereum
MPT verification library.

### New components to build

`AttestedPortal.sol`, `StealthSweepFactory.sol`, `SweepExecutor`, `L1StateRootOracle.sol`,
`AttestedBridge.nr`, `TrustedRootRegistry.nr`, `MigrationBridge.nr`, content hash library, assertion
payload builders (L1+L2+TS), `aztec-nr` fork (explicit note randomness), stealth address derivation
library (TS).
