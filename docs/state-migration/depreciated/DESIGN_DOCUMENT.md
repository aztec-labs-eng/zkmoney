# Attested Device Portal: Design Document

Last updated: 2026-02-18

> **Scope**: L1 and L2 contract pair that provides _enrollment-gated token custody_ over Aztec’s
> cross-chain messaging layer.

---

## 1. Problem statement

Standard Aztec token portals (see `TokenPortal.sol` / `TokenBridge` in this repo) allow anyone who
can produce a valid L2-to-L1 message to withdraw escrowed funds on L1. Under a catastrophic L2
soundness failure an attacker could fabricate such messages and drain the portal.

We want a portal that adds a second independent verification axis: the caller must also prove they
control a **hardware-attested device key** that was enrolled through a one-time attestation
ceremony. This makes the portal’s security a conjunction:

```
withdraw succeeds  iff  (valid L2→L1 message ∧ valid assertion under enrolled key)
```

The same enrollment registry is mirrored to L2 so that a `migrate()` operation on a new rollup
deployment can verify membership without L1 round-trips.

---

## 2. Terminology

| Term             | Definition                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Device key**   | A P-256 key pair generated inside a secure enclave (e.g. Apple SEP). The public key is 65 bytes uncompressed X9.62 (`0x04 \|\| x32 \|\| y32`). |
| **Attestation**  | A one-time certificate chain verification proving the device key was generated in genuine secure hardware. Expensive; done once at enrollment. |
| **Assertion**    | A P-256 ECDSA signature produced by the enrolled device key over application-defined data. Cheap; done on every guarded operation.             |
| **`user_id`**    | `Poseidon2Sep(sha256_to_field(p256_pubkey_bytes), tpk_m_hash, SEP_USER_ID)` – binds the device key to Aztec identity material.                 |
| **`tpk_m`**      | Aztec master tagging public key (stable across rollup deployments).                                                                            |
| **`tpk_m_hash`** | `Poseidon2(tpk_m.toFields())` where `is_infinite == 0`.                                                                                        |
| **Enrollment**   | Recording `user_id` in the portal’s registry (mapping + Merkle accumulator).                                                                   |
| **Checkpoint**   | Aztec’s unit of L1-finality progression (analogous to an L2 block number boundary).                                                            |
| **Epoch**        | Aztec’s unit of proof aggregation on L1. L2→L1 message roots are keyed by epoch.                                                               |

---

## 3. Architecture overview

```
                          L1 (Ethereum)                                L2 (Aztec)
   ┌──────────────────────────────────────────┐      ┌──────────────────────────────────┐
   │            AttestedPortal.sol             │      │      AttestedBridge.nr           │
   │                                          │      │                                  │
   │  ┌─────────────┐  ┌──────────────────┐   │      │  ┌─────────────┐                 │
   │  │ Enrollment  │  │ Token Custody     │   │      │  │ Claim &     │                 │
   │  │ Registry    │  │ (ERC-20 escrow)   │   │      │  │ Mint logic  │                 │
   │  │             │  │                   │   │      │  │             │                 │
   │  │ enrolled[]  │  │ deposit()────────────────────────►claim()     │                 │
   │  │ enrollRoot  │  │                   │   │      │  │             │                 │
   │  │ tree state  │  │ withdraw()◄───────────────────────exit()      │                 │
   │  └─────────────┘  │ + assertion check │   │      │  │ + L2→L1 msg│                 │
   │                    └──────────────────┘   │      │  └─────────────┘                 │
   │                                          │      │                                  │
   │  ┌──────────────────────────────────┐    │      │  ┌──────────────────────────┐    │
   │  │ Aztec Inbox / Outbox             │    │      │  │ L2 context               │    │
   │  │ (standard L1↔L2 messaging)       │    │      │  │ consume_l1_to_l2_message │    │
   │  └──────────────────────────────────┘    │      │  │ message_portal           │    │
   │                                          │      │  └──────────────────────────┘    │
   └──────────────────────────────────────────┘      │                                  │
                                                     │  ┌──────────────────────────┐    │
                                                     │  │ MigrationBridge.nr       │    │
                                                     │  │                          │    │
                                                     │  │ enrolledRoot_S (snapshot) │    │
                                                     │  │ migrate() + Merkle proof │    │
                                                     │  │ + assertion verification │    │
                                                     │  └──────────────────────────┘    │
                                                     └──────────────────────────────────┘
```

The system has three logical components:

1. **`AttestedPortal.sol`** (L1) – enrollment registry + assertion-gated token custody
2. **`AttestedBridge.nr`** (L2) – standard claim/exit bridge that talks to the portal via Aztec
   messaging
3. **`MigrationBridge.nr`** (L2) – migration contract that verifies enrollment Merkle membership
   against a snapshot root

Components 2 and 3 may be separate contracts or merged depending on deployment preference; the
design treats them independently.

---

## 4. L1: `AttestedPortal.sol`

### 4.1 State

```solidity
// --- Aztec integration ---
IRegistry public registry;
IERC20   public underlying;        // Escrowed ERC-20
bytes32  public l2Bridge;          // L2 AttestedBridge address
IRollup  public rollup;
IOutbox  public outbox;
IInbox   public inbox;
uint256  public rollupVersion;

// --- Enrollment registry ---
address  public admin;             // Enrollment admin (v1: single address; upgradeable to multisig/DAO)

struct Enrollment {
    bool    active;
    uint64  enrolledAt;             // Block timestamp of enrollment
    uint64  expiresAt;              // 0 = no expiry (v1 default)
    bytes32 p256PubkeyX;            // X coordinate of enrolled P-256 key
    bytes32 p256PubkeyY;            // Y coordinate of enrolled P-256 key
    bytes32 tpkMHash;               // Poseidon2(tpk_m.toFields()); stable identity anchor across rotations
}

mapping(bytes32 userIdHash => Enrollment) public enrollments;

// Reverse index: tpk_m_hash → list of user_ids enrolled under this identity.
// Enables state reconstruction after device loss: the app queries all enrollments
// (current and historical) for a given tpk_m_hash to rebuild authoritative balance
// from L1 deposit/withdrawal events and L2 tagged logs.
mapping(bytes32 tpkMHash => bytes32[]) public enrollmentsByIdentity;

// Incremental Merkle tree for enrollment set (for L2 snapshot proofs)
// Uses FrontierLib (same structure as Inbox) for gas-efficient append-only accumulation.
uint256 public constant ENROLL_TREE_HEIGHT = 20;    // supports ~1M enrollments
uint256 public constant ENROLL_TREE_SIZE   = 1 << ENROLL_TREE_HEIGHT;
FrontierLib.Forest internal enrollForest;
FrontierLib.Tree   internal enrollTree;
bytes32 public enrolledRoot;       // Current root of enrollment Merkle tree
uint256 public enrollmentCount;    // Number of enrolled users

// --- Assertion replay protection ---
mapping(bytes32 nonce => bool) public usedNonces;
```

### 4.2 Initialization

```solidity
function initialize(
    address _registry,
    address _underlying,
    bytes32 _l2Bridge,
    address _admin
) external {
    registry = IRegistry(_registry);
    underlying = IERC20(_underlying);
    l2Bridge = _l2Bridge;
    admin = _admin;

    rollup = IRollup(address(registry.getCanonicalRollup()));
    outbox = rollup.getOutbox();
    inbox  = rollup.getInbox();
    rollupVersion = rollup.getVersion();

    enrollForest.initialize(ENROLL_TREE_HEIGHT);
    // enrolledRoot starts as the empty-tree root (all-zero leaves)
    enrolledRoot = enrollTree.root(enrollForest, ENROLL_TREE_HEIGHT, ENROLL_TREE_SIZE);
}
```

### 4.3 Enrollment interface

### `enrollUser`

Admin-gated. Verifies attestation material and records the user.

```solidity
/// @notice Enroll a new user. Admin-only in v1.
/// @param userId         Precomputed user_id (portal does NOT recompute; caller is trusted admin)
/// @param p256PubkeyX    X coordinate of the P-256 public key (32 bytes)
/// @param p256PubkeyY    Y coordinate of the P-256 public key (32 bytes)
/// @param tpkMHash       Poseidon2(tpk_m.toFields()); stable identity anchor for state reconstruction
/// @param attestationData  Opaque attestation payload (verified offchain by admin in v1;
///                         future: onchain Apple attestation verification or succinct proof)
function enrollUser(
    bytes32 userId,
    bytes32 p256PubkeyX,
    bytes32 p256PubkeyY,
    bytes32 tpkMHash,
    bytes calldata attestationData
) external onlyAdmin {
    require(!enrollments[userId].active, "already enrolled");
    require(tpkMHash != bytes32(0), "zero tpk_m_hash");

    // --- v1: attestation is verified offchain by the admin before calling this function ---
    // Future: onchain attestation verification or succinct proof checking can be added here.
    // The attestationData parameter is reserved for that purpose.

    // Record enrollment (pubkey stored for withdraw-time verification)
    enrollments[userId] = Enrollment({
        active: true,
        enrolledAt: uint64(block.timestamp),
        expiresAt: 0,  // no expiry in v1
        p256PubkeyX: p256PubkeyX,
        p256PubkeyY: p256PubkeyY,
        tpkMHash: tpkMHash
    });

    // Index by identity for state reconstruction after device loss
    enrollmentsByIdentity[tpkMHash].push(userId);

    // Insert into Merkle accumulator
    enrollTree.insertLeaf(userId);
    enrolledRoot = enrollTree.root(enrollForest, ENROLL_TREE_HEIGHT, ENROLL_TREE_SIZE);
    enrollmentCount++;

    emit UserEnrolled(userId, tpkMHash, p256PubkeyX, p256PubkeyY, enrollmentCount);
}
```

> **Note – Residual trust assumption on `userId` derivation.** Since `userId` is computed offchain
> by a trusted admin, a malicious admin could enroll a `userId` that doesn’t actually correspond to
> the provided pubkey. On-chain recomputation of `userId` from the pubkey would be ideal but
> requires a Poseidon2 implementation in Solidity (expensive/non-standard). Storing and checking the
> pubkey coordinates ensures the enrolled key is the one used for assertions, even if the `userId`
> derivation is trusted.

### `revokeUser`

```solidity
/// @notice Revoke an enrollment. Admin-only.
/// @dev Does NOT remove the leaf from the Merkle tree (append-only).
///      Revocation is enforced via the `active` flag in the mapping.
///      L2 migration snapshots taken before revocation will still include the user;
///      the migration contract must check a revocation list or use a snapshot taken after revocation.
function revokeUser(bytes32 userId) external onlyAdmin {
    require(enrollments[userId].active, "not enrolled");
    enrollments[userId].active = false;
    emit UserRevoked(userId);
}
```

> **Note – Key rotation is revoke-then-enroll.**
>
> When a user rotates their device key (e.g. new phone), the admin revokes the old `userId` and
> enrolls a new one. This is not atomic: between revoke and enroll, the user has no valid
> enrollment. The `tpkMHash` field in the enrollment struct and the `enrollmentsByIdentity` reverse
> index link old and new enrollments under the same stable identity, enabling the app to reconstruct
> authoritative state from chain history after device loss.
>
> Known tradeoffs:
>
> - In-flight L2→L1 exits (L2 tokens already burned, message in Outbox) are permanently stuck if the
>   old key is lost before completing the L1 withdrawal. Users should complete withdrawals promptly.
> - Transfer receipts issued under the old `userId` will fail the `isEnrolledUser` check after
>   revocation. Recipients who haven’t verified yet will not credit those notes. This is a TOCTOU
>   gap with no “was-enrolled-at-time-T” query in v1.
> - The local ledger can use `getEnrollmentsByIdentity(tpkMHash)` to discover all `userId`s for a
>   given identity, resolving the “which user_id is me?” problem across rotations.

### View helpers

```solidity
function isEnrolledUser(bytes32 userId) external view returns (bool) {
    Enrollment storage e = enrollments[userId];
    return e.active && (e.expiresAt == 0 || block.timestamp <= e.expiresAt);
}

function getEnrolledRoot() external view returns (bytes32) {
    return enrolledRoot;
}

function getEnrollmentCount() external view returns (uint256) {
    return enrollmentCount;
}

/// @notice Return all user_ids enrolled under a given tpk_m_hash (current and historical).
///         Used by the app to reconstruct authoritative state after device loss.
function getEnrollmentsByIdentity(bytes32 tpkMHash) external view returns (bytes32[] memory) {
    return enrollmentsByIdentity[tpkMHash];
}
```

> **REVIEW NOTE – Append-only tree + rotation = growth concern.**
>
> Every key rotation creates a new leaf (new `user_id`). The old leaf remains forever. With
> `ENROLL_TREE_HEIGHT = 20` (~1M leaves), and if the app enforces rotation every 90 days for 100K
> users, that’s ~400K leaves/year just from rotations. The tree fills in ~2.5 years. This is
> probably fine for v1 scale, but worth noting the bound. If the user base or rotation cadence
> increases, the tree height would need to increase, which means redeploying the portal or having a
> migration strategy for the enrollment tree itself.

### 4.4 Deposit interface

Deposits are **not** assertion-gated. Anyone can deposit ERC-20 tokens into the portal for an L2
recipient, matching the standard `TokenPortal` pattern. The assertion gate is applied on the
**exit** side.

### `depositToAztecPrivate`

```solidity
/// @notice Deposit tokens for private minting on L2 (recipient hidden).
function depositToAztecPrivate(
    uint256 amount,
    bytes32 secretHashForL2MessageConsumption
) external returns (bytes32, uint256) {
    DataStructures.L2Actor memory actor = DataStructures.L2Actor(l2Bridge, rollupVersion);

    bytes32 contentHash = Hash.sha256ToField(
        abi.encodeWithSignature("mint_to_private(uint256)", amount)
    );

    underlying.safeTransferFrom(msg.sender, address(this), amount);

    (bytes32 key, uint256 index) = inbox.sendL2Message(
        actor, contentHash, secretHashForL2MessageConsumption
    );

    emit DepositToAztecPrivate(amount, secretHashForL2MessageConsumption, key, index);
    return (key, index);
}
```

### 4.5 Withdrawal interface (assertion-gated)

This is the core differentiator from a standard `TokenPortal`. Withdrawal requires:

1. A valid L2→L1 message in the Outbox (standard Aztec bridge flow)
2. A valid P-256 assertion from an enrolled device key

### Assertion payload format

The assertion binds to the exact withdrawal parameters to prevent replay and cross-operation
attacks.

```
WITHDRAW_ASSERTION_PAYLOAD :=
    "ATTESTED_PORTAL_WITHDRAW_V1"           // 27 bytes, ASCII domain separator
    || be_bytes32(chain_id)                  // 32 bytes
    || be_bytes20(portal_address)            // 20 bytes
    || be_bytes20(recipient)                 // 20 bytes
    || be_bytes32(amount)                    // 32 bytes
    || be_bytes32(nonce)                     // 32 bytes, caller-chosen replay protection
                                             // Total: 163 bytes
```

The `clientDataHash` for the App Attest assertion is `SHA256(WITHDRAW_ASSERTION_PAYLOAD)`.

### `withdraw`

```solidity
/// @notice Withdraw escrowed tokens. Requires both a valid L2→L1 message AND
///         a valid P-256 assertion from an enrolled device key.
///
/// @param recipient     L1 address to receive tokens
/// @param amount        Amount to withdraw
/// @param epoch         Epoch containing the L2→L1 message
/// @param leafIndex     Leaf index in the epoch's message tree
/// @param path          Merkle sibling path for Outbox proof
/// @param userId        The enrolled user_id
/// @param p256PubkeyX   X coordinate of the P-256 public key
/// @param p256PubkeyY   Y coordinate of the P-256 public key
/// @param assertionSigR P-256 signature r component
/// @param assertionSigS P-256 signature s component
/// @param authData      Authenticator data from the assertion (37 bytes for App Attest)
/// @param nonce         Replay-protection nonce (must be unique per withdrawal)
function withdraw(
    address recipient,
    uint256 amount,
    Epoch   epoch,
    uint256 leafIndex,
    bytes32[] calldata path,
    // --- assertion parameters ---
    bytes32 userId,
    bytes32 p256PubkeyX,
    bytes32 p256PubkeyY,
    bytes32 assertionSigR,
    bytes32 assertionSigS,
    bytes   calldata authData,
    bytes32 nonce
) external {
    // ---- 1. Verify enrollment ----
    require(this.isEnrolledUser(userId), "user not enrolled");

    // ---- 1b. Verify pubkey matches enrollment ----
    require(enrollments[userId].p256PubkeyX == p256PubkeyX, "pubkey X mismatch");
    require(enrollments[userId].p256PubkeyY == p256PubkeyY, "pubkey Y mismatch");

    // ---- 2. Verify P-256 assertion (before nonce burn, so a bad sig doesn't waste the nonce) ----
    bytes memory assertionPayload = abi.encodePacked(
        "ATTESTED_PORTAL_WITHDRAW_V1",
        bytes32(block.chainid),
        bytes20(address(this)),
        bytes20(recipient),
        bytes32(amount),
        nonce
    );
    bytes32 clientDataHash = sha256(assertionPayload);

    // App Attest assertion verification:
    // The signed message is sha256(authData || clientDataHash)
    bytes32 assertionMessage = sha256(abi.encodePacked(authData, clientDataHash));

    // Verify P-256 signature using EIP-7212 precompile (via OZ P256 library)
    require(
        P256.verify(assertionMessage, assertionSigR, assertionSigS, p256PubkeyX, p256PubkeyY),
        "invalid assertion signature"
    );

    // ---- 3. Verify and burn nonce (after assertion, so failed sigs don't waste nonces) ----
    require(!usedNonces[nonce], "nonce already used");
    usedNonces[nonce] = true;

    // ---- 4. Consume L2→L1 message from Outbox (standard Aztec flow) ----
    DataStructures.L2ToL1Msg memory message = DataStructures.L2ToL1Msg({
        sender: DataStructures.L2Actor(l2Bridge, rollupVersion),
        recipient: DataStructures.L1Actor(address(this), block.chainid),
        content: Hash.sha256ToField(
            abi.encodeWithSignature(
                "withdraw(address,uint256,address)",
                recipient,
                amount,
                address(0)
            )
        )
    });
    outbox.consume(message, epoch, leafIndex, path);

    // ---- 5. Transfer tokens ----
    underlying.safeTransfer(recipient, amount);

    emit Withdrawal(userId, recipient, amount, epoch, nonce);
}
```

### 4.6 Events

```solidity
event UserEnrolled(bytes32 indexed userId, bytes32 indexed tpkMHash, bytes32 p256PubkeyX, bytes32 p256PubkeyY, uint256 enrollmentIndex);
event UserRevoked(bytes32 indexed userId);
event DepositToAztecPublic(bytes32 indexed to, uint256 amount, bytes32 secretHash, bytes32 key, uint256 index);
event DepositToAztecPrivate(uint256 amount, bytes32 secretHash, bytes32 key, uint256 index);
event Withdrawal(bytes32 indexed userId, address recipient, uint256 amount, Epoch epoch, bytes32 nonce);
```

### 4.7 Admin management

```solidity
modifier onlyAdmin() {
    require(msg.sender == admin, "not admin");
    _;
}

function transferAdmin(address newAdmin) external onlyAdmin {
    require(newAdmin != address(0), "zero address");
    admin = newAdmin;
    emit AdminTransferred(newAdmin);
}
```

> **REVIEW NOTE – Single admin is a single point of failure for all user funds.**
>
> The admin can: enroll arbitrary userIds (potentially with mismatched keys), revoke any user
> (locking their in-flight withdrawals), transfer admin to an attacker (irreversible). Since the
> admin also has implicit control over which `userId`s exist, and the portal doesn’t verify `userId`
> derivation on-chain, a compromised admin could:
>
> 1. Enroll a `userId` under their own P-256 key (with the stored pubkey matching their key)
> 2. Fabricate L2→L1 messages (if L2 is also compromised) or wait for legitimate ones
> 3. Withdraw all escrowed funds
>
> For v1 this is an acknowledged trust assumption, but the doc should be explicit: **the admin can
> steal all deposited funds**. This is true even without an L2 soundness bug. Mitigations for
> production: multisig, timelock on enrollment/revocation, or a governance contract.
>
> **REVIEW NOTE – No `transferAdmin` two-step pattern.** A typo in the `newAdmin` address
> permanently loses admin access (and with it, enrollment/revocation capability). Use OZ
> `Ownable2Step` or equivalent.

---

## 5. L2: `AttestedBridge.nr`

The L2 bridge follows the same pattern as the existing `TokenBridge` contract. It handles:

- Claiming L1 deposits (consuming L1→L2 messages, minting tokens)
- Initiating L2→L1 exits (burning tokens, sending L2→L1 messages)

The bridge itself does **not** verify assertions – that is the L1 portal’s job on withdrawal. The
bridge’s job is to faithfully relay withdraw intents as L2→L1 messages.

### 5.1 Storage

```
use aztec::state_vars::PublicImmutable;
use aztec::protocol::address::{AztecAddress, EthAddress};

struct Config {
    pub token: AztecAddress,   // L2 token contract (must grant bridge minter role)
    pub portal: EthAddress,    // L1 AttestedPortal address
}

#[storage]
struct Storage<Context> {
    config: PublicImmutable<Config, Context>,
}
```

### 5.2 Initialization

```
#[external("public")]
#[initializer]
fn constructor(token: AztecAddress, portal: EthAddress) {
    self.storage.config.initialize(Config { token, portal });
}
```

### 5.3 Claim (L1→L2 deposit consumption)

### `claim_private`

Consumes an L1→L2 message and mints tokens privately. The recipient address is not revealed in the
L1 message content (only the amount is).

```
/// Claim a private deposit from L1.
///
/// The content hash only binds `amount` (not recipient), preserving recipient privacy.
/// The secret_for_L1_to_L2_message_consumption gates who can claim.
#[external("private")]
fn claim_private(
    recipient: AztecAddress,
    amount: u128,
    secret_for_L1_to_L2_message_consumption: Field,
    message_leaf_index: Field,
) {
    let config = self.storage.config.read();

    let content_hash = get_mint_to_private_content_hash(amount);
    self.context.consume_l1_to_l2_message(
        content_hash,
        secret_for_L1_to_L2_message_consumption,
        config.portal,
        message_leaf_index,
    );

    // Mint private tokens to recipient
    self.call(Token::at(config.token).mint_to_private(recipient, amount));
}
```

### 5.4 Exit (L2→L1 withdrawal initiation)

### `exit_to_l1_private`

Same flow but burns tokens privately.

```
/// Initiate a private withdrawal to L1.
#[external("private")]
fn exit_to_l1_private(
    token: AztecAddress,
    recipient: EthAddress,
    amount: u128,
    authwit_nonce: Field,
) {
    let config = self.storage.config.read();
    assert_eq(config.token, token, "Token address mismatch");

    let content = get_withdraw_content_hash(recipient, amount, EthAddress::zero());
    self.context.message_portal(config.portal, content);

    self.call(Token::at(token).burn_private(self.msg_sender(), amount, authwit_nonce));
}
```

### 5.5 Content hash library

The bridge uses a shared content hash library identical to the existing
`token_portal_content_hash_lib`, ensuring L1 and L2 compute the same hashes. The hashes use a 4-byte
keccak256 function selector prefix for domain separation:

```
// Content hash for private mint (L1→L2 deposit claiming)
// sha256_to_field(keccak256("mint_to_private(uint256)")[0..4] || amount_32)
pub fn get_mint_to_private_content_hash(amount: u128) -> Field

// Content hash for withdrawal (L2→L1 exit)
// sha256_to_field(keccak256("withdraw(address,uint256,address)")[0..4] || recipient_32 || amount_32 || 0x00_32)
// caller_on_l1 is hardcoded to zero -- the assertion gate makes caller restriction redundant.
pub fn get_withdraw_content_hash(recipient: EthAddress, amount: u128, caller_on_l1: EthAddress) -> Field
```

---

## 6. L2: `MigrationBridge.nr` (enrollment-gated migration)

When a new Aztec rollup deployment replaces the old one, users need to migrate their balances. The
migration bridge verifies enrollment membership against a **snapshot** of the enrollment Merkle
root, taken at a specific checkpoint.

### 6.1 Storage

```
#[storage]
struct Storage<Context> {
    token: PublicImmutable<AztecAddress, Context>,

    /// Snapshot checkpoint number -- only balances finalized at or before this
    /// checkpoint are eligible for migration.
    snapshot_checkpoint: PublicImmutable<Field, Context>,

    /// Enrollment Merkle root copied from L1 portal at snapshot time.
    /// Set once by admin during migration setup.
    enrolled_root_snapshot: PublicImmutable<Field, Context>,
}
```

### 6.2 Migration flow

### Assertion payload format (migration)

```
MIGRATE_ASSERTION_PAYLOAD :=
    "ATTESTED_PORTAL_MIGRATE_V1"            // 26 bytes, ASCII domain separator
    || be_bytes32(recipient)                 // 32 bytes, derived AztecAddress on new rollup
    || be_bytes32(amount)                    // 32 bytes
    || be_bytes32(snapshot_checkpoint)       // 32 bytes
    || be_bytes32(enrolled_root_snapshot)    // 32 bytes
                                             // Total: 154 bytes
```

### `migrate`

```
/// Migrate balance from old rollup to new rollup.
///
/// The caller proves:
///   1. They are enrolled (Merkle inclusion of user_id under enrolled_root_snapshot)
///   2. They control the enrolled device key (P-256 assertion)
///   3. The migration amount is correct (application-level; tied to local ledger state)
///
/// Parameters:
///   - user_id:              the enrolled user identifier
///   - recipient:            AztecAddress on the new rollup (derived from tpk_m)
///   - amount:               the balance to migrate
///   - merkle_path:          sibling path proving user_id ∈ enrolled_root_snapshot
///   - merkle_leaf_index:    leaf position in the enrollment tree
///   - p256_pubkey_x:        X coordinate of enrolled P-256 key
///   - p256_pubkey_y:        Y coordinate of enrolled P-256 key
///   - assertion_auth_data:  37-byte authenticator data
///   - assertion_sig_r:      signature r (Field)
///   - assertion_sig_s:      signature s (Field)
#[external("private")]
fn migrate(
    user_id: Field,
    recipient: AztecAddress,
    amount: u128,
    merkle_path: [Field; ENROLL_TREE_HEIGHT],
    merkle_leaf_index: Field,
    p256_pubkey_x: Field,
    p256_pubkey_y: Field,
    assertion_auth_data: [u8; 37],
    assertion_sig_r: Field,
    assertion_sig_s: Field,
) {
    let token = self.storage.token.read();
    let snapshot_checkpoint = self.storage.snapshot_checkpoint.read();
    let enrolled_root = self.storage.enrolled_root_snapshot.read();

    // ---- 1. Verify Merkle membership ----
    // Prove user_id is a leaf in the enrollment tree under enrolled_root_snapshot
    let computed_root = compute_merkle_root(user_id, merkle_leaf_index, merkle_path);
    assert_eq(computed_root, enrolled_root, "enrollment membership proof failed");

    // ---- 2. Verify P-256 assertion ----
    // Construct the canonical assertion payload
    let assertion_payload = build_migrate_assertion_payload(
        recipient, amount, snapshot_checkpoint, enrolled_root
    );
    let client_data_hash = sha256(assertion_payload);

    // App Attest: signed message = sha256(auth_data || client_data_hash)
    let assertion_message = sha256(concat(assertion_auth_data, client_data_hash));

    // P-256 signature verification (in-circuit)
    verify_p256_signature(
        assertion_message,
        assertion_sig_r, assertion_sig_s,
        p256_pubkey_x, p256_pubkey_y,
    );

    // ---- 3. Mint migrated tokens ----
    // Nullifier to prevent double-migration (keyed on user_id + snapshot)
    let nullifier = poseidon2_hash([user_id, snapshot_checkpoint]);
    self.context.push_nullifier(nullifier);

    self.call(Token::at(token).mint_to_private(recipient, amount));
}
```

> **Circuit cost note**: P-256 signature verification in Noir is expensive (~tens of thousands of
> gates). This is acceptable for migration (infrequent, high-value operation). If circuit cost is
> prohibitive, an alternative is to submit the assertion to L1 and relay the verification result via
> an L1→L2 message, trading latency for circuit size.

> **REVIEW NOTE – Circuit cost is worse than stated: SHA256 x (tree_height + 2) + P-256 verify.**
>
> The `FrontierLib` enrollment tree uses `sha256ToField` for internal node hashing (inheriting from
> the Inbox’s tree structure). The migration circuit must:
>
> - Compute 20 SHA256 hashes for the Merkle membership proof (one per tree level)
> - Compute 2 SHA256 hashes for the assertion verification (clientDataHash + assertionMessage)
> - Perform 1 P-256 signature verification (~50-100k gates depending on implementation)
>
> SHA256 in Noir costs ~15-30k gates per invocation. 22 invocations = 330-660k gates just for
> SHA256, plus 50-100k for P-256. This is a very expensive circuit (~500k-800k gates total). For
> context, a typical private token transfer is ~30-50k gates.
>
> **The L1→L2 message relay alternative is probably mandatory, not optional.** Or: use a
> Poseidon2-based tree for enrollments instead of SHA256. The enrollment tree is independent of the
> Inbox (which must use SHA256 for L1/L2 compatibility), so there’s no technical reason it must use
> SHA256 internally. A Poseidon2-based tree would reduce the Merkle proof to ~20 Poseidon2 hashes
> (~2-3k gates each = 40-60k gates), making the circuit feasible.
>
> **REVIEW NOTE – Device loss completely blocks migration.**
>
> A user who loses their device cannot produce the P-256 assertion required by `migrate()`. Their
> balance on the old rollup is inaccessible. Their enrollment exists in the Merkle tree, but they
> can’t use it. Unlike withdrawals (where an escape hatch could be added to the L1 portal),
> migration happens on L2 where there’s no admin override mechanism.
>
> If the old rollup is shutting down and migration is the _only_ path to recover funds, device loss
> means permanent fund loss. The design needs a fallback migration path – perhaps an L1-mediated
> migration where the admin can attest to a user’s balance and mint on the new rollup via L1→L2
> message, contingent on identity verification outside the protocol.

---

## 7. User flows

### 7.1 Onboarding (enrollment)

```
┌──────────┐          ┌───────────┐          ┌────────────────────┐
│  Device   │          │  Admin /  │          │  AttestedPortal    │
│  (App)    │          │  Relayer  │          │  (L1)              │
└────┬─────┘          └─────┬─────┘          └──────────┬─────────┘
     │                      │                           │
     │  1. Generate P-256   │                           │
     │     key in Secure    │                           │
     │     Enclave          │                           │
     │                      │                           │
     │  2. Request Apple    │                           │
     │     attestation      │                           │
     │     (attestation     │                           │
     │     object returned) │                           │
     │                      │                           │
     │  3. Send pubkey +    │                           │
     │     attestation +    │                           │
     │     tpk_m to admin   │                           │
     │ ──────────────────►  │                           │
     │                      │                           │
     │                      │  4. Verify attestation    │
     │                      │     offchain (P-384       │
     │                      │     chain, app id, etc.)  │
     │                      │                           │
     │                      │  5. Compute user_id =     │
     │                      │     Poseidon2Sep(          │
     │                      │       sha256_to_field(     │
     │                      │         p256_pubkey_bytes),│
     │                      │       tpk_m_hash,         │
     │                      │       SEP_USER_ID)        │
     │                      │                           │
     │                      │  6. enrollUser(userId,    │
     │                      │     pubkeyX, pubkeyY,     │
     │                      │     attestationData)      │
     │                      │ ────────────────────────► │
     │                      │                           │
     │                      │                           │  7. Store enrollment
     │                      │                           │     + update Merkle root
     │                      │                           │
     │  8. Enrollment       │                           │
     │     confirmed        │                           │
     │ ◄──────────────────  │                           │
```

### 7.2 Deposit (L1→L2)

```
┌──────────┐          ┌────────────────────┐     ┌───────────┐     ┌────────────────┐
│  Sender   │          │  AttestedPortal    │     │  Aztec    │     │ AttestedBridge │
│  (L1 EOA) │          │  (L1)              │     │  Rollup   │     │ (L2)           │
└────┬─────┘          └──────────┬─────────┘     └─────┬─────┘     └──────┬─────────┘
     │                           │                     │                  │
     │  1. approve(portal, amt)  │                     │                  │
     │ ────────────────────────► │                     │                  │
     │                           │                     │                  │
     │  2. depositToAztecPrivate │                     │                  │
     │     (amount, secret_h)    │                     │                  │
     │ ────────────────────────► │                     │                  │
     │                           │                     │                  │
     │                           │  3. Escrow tokens   │                  │
     │                           │     + sendL2Message │                  │
     │                           │     via Inbox       │                  │
     │                           │ ──────────────────► │                  │
     │                           │                     │                  │
     │                           │    (returns hash +  │                  │
     │                           │     leaf index)     │                  │
     │                           │                     │                  │
     │                           │                     │  4. After LAG    │
     │                           │                     │     checkpoints, │
     │                           │                     │     message tree │
     │                           │                     │     root included│
     │                           │                     │     in L2 block  │
     │                           │                     │                  │
     │                           │                     │                  │
     │  5. Recipient calls       │                     │                  │
     │     claim_private(to, amt,│                     │                  │
     │     secret, leaf_index)   │                     │                  │
     │     on L2                 │                     │                  │
     │ ──────────────────────────────────────────────────────────────────►│
     │                           │                     │                  │
     │                           │                     │      6. consume  │
     │                           │                     │         L1→L2 msg│
     │                           │                     │         + nullify│
     │                           │                     │         + mint   │
```

### 7.3 Withdrawal (L2→L1, assertion-gated)

```
┌──────────┐     ┌────────────────┐     ┌───────────┐     ┌────────────────────┐
│  Device   │     │ AttestedBridge │     │  Aztec    │     │  AttestedPortal    │
│  (App)    │     │ (L2)           │     │  Rollup   │     │  (L1)              │
└────┬─────┘     └──────┬─────────┘     └─────┬─────┘     └──────────┬─────────┘
     │                  │                     │                      │
     │  1. exit_to_l1   │                     │                      │
     │     (recipient,  │                     │                      │
     │      amount)     │                     │                      │
     │ ────────────────►│                     │                      │
     │                  │                     │                      │
     │                  │  2. Burn tokens     │                      │
     │                  │     + message_portal│                      │
     │                  │     (L2→L1 msg)     │                      │
     │                  │ ──────────────────► │                      │
     │                  │                     │                      │
     │                  │                     │  3. Epoch proven     │
     │                  │                     │     on L1 -- msg     │
     │                  │                     │     root inserted    │
     │                  │                     │     into Outbox      │
     │                  │                     │ ───────────────────► │
     │                  │                     │                      │
     │  4. Construct withdrawal               │                      │
     │     assertion payload                  │                      │
     │     + sign with SEP key                │                      │
     │                                        │                      │
     │  5. withdraw(                          │                      │
     │       recipient, amount,               │                      │
     │       epoch, leafIndex, path,          │                      │
     │       userId, pubkey, sig,             │                      │
     │       authData, nonce)                 │                      │
     │ ──────────────────────────────────────────────────────────────►│
     │                                        │                      │
     │                                        │  6. Verify:          │
     │                                        │     a) isEnrolledUser│
     │                                        │     b) nonce unused  │
     │                                        │     c) P-256 sig     │
     │                                        │     d) Outbox msg    │
     │                                        │                      │
     │                                        │  7. Transfer tokens  │
     │                                        │     to recipient     │
```

### 7.4 Transfer receipt (L2, between enrolled users)

This flow does not directly involve the portal contracts, but uses the portal’s enrollment registry
for verification. It is an application-level protocol layered on top of private logs.

> **REVIEW NOTE – Receipt verification has a TOCTOU problem with revocation.**
>
> The recipient checks `isEnrolledUser(sender_user_id)` via trusted RPC at verification time. But:
>
> 1. Sender sends transfer + receipt at time T1 (sender is enrolled).
> 2. Sender’s enrollment is revoked at T2 (suspected compromise).
> 3. Recipient syncs and verifies at T3 > T2. The enrollment check fails. The recipient has a valid
>    note and a valid receipt, but the sender is no longer enrolled.
>
> In the opposite direction: if the recipient syncs at T1.5 (before revocation), they credit the
> note as authoritative. The revocation at T2 means the sender’s key was potentially compromised, so
> the receipt might have been signed by an attacker. But the recipient has already credited it.
> There is no mechanism to “un-credit” previously verified receipts when a sender is later revoked.
>
> This is inherent to any system that checks enrollment at verification time rather than at signing
> time. The original spec’s `enrolled_until` / expiry approach partially addresses this (if the
> enrollment was valid when the receipt was signed, the receipt remains valid), but the portal
> design doesn’t actually track or expose “was this enrollment active at timestamp T?” – it only
> exposes current status.
>
> **REVIEW NOTE – Receipt verification requires L1 RPC for every incoming transfer.**
>
> Under the exact threat model this system is designed for (L2 soundness bug), the recipient depends
> on a trusted L1 RPC to verify sender enrollment. If the RPC is down, compromised, or returning
> stale data, the recipient either (a) can’t verify receipts and can’t credit incoming transfers
> (funds stuck in “non-authoritative” limbo), or (b) incorrectly credits/rejects transfers based on
> wrong enrollment data. For a mobile wallet that may have intermittent connectivity, this is a
> meaningful UX concern.

```
┌──────────┐                              ┌──────────┐         ┌────────────────────┐
│  Sender   │                              │ Recipient│         │  AttestedPortal    │
│  (App)    │                              │ (App)    │         │  (L1, view only)   │
└────┬─────┘                              └────┬─────┘         └──────────┬─────────┘
     │                                         │                         │
     │  1. Sample note randomness              │                         │
     │     (CSPRNG via PXE oracle)             │                         │
     │                                         │                         │
     │  2. Precompute note_hash_inner          │                         │
     │     from note preimage + randomness     │                         │
     │                                         │                         │
     │  3. Build receipt payload:              │                         │
     │     - note_hash_inner                   │                         │
     │     - receipt_id (random)               │                         │
     │     - recipient_user_id                 │                         │
     │     - amount                            │                         │
     │     - sender_tpk_m_hash                 │                         │
     │     - sender_p256_pubkey_bytes          │                         │
     │                                         │                         │
     │  4. Sign receipt with SEP key           │                         │
     │     (assertion over canonical bytes)    │                         │
     │                                         │                         │
     │  5. Execute transfer on L2:             │                         │
     │     - create note (with explicit        │                         │
     │       randomness) for recipient         │                         │
     │     - emit encrypted private log        │                         │
     │       containing receipt payload        │                         │
     │                                         │                         │
     │  ─────── (L2 tx mined) ────────────────►│                         │
     │                                         │                         │
     │                                         │  6. Discover incoming   │
     │                                         │     note via PXE        │
     │                                         │                         │
     │                                         │  7. Sync tagged logs,   │
     │                                         │     find receipt for    │
     │                                         │     note_hash_inner     │
     │                                         │                         │
     │                                         │  8. Verify receipt:     │
     │                                         │     a) note exists with │
     │                                         │        matching hash    │
     │                                         │        and amount       │
     │                                         │     b) recompute        │
     │                                         │        sender_user_id   │
     │                                         │                         │
     │                                         │  9. isEnrolledUser(     │
     │                                         │     sender_user_id)     │
     │                                         │ ───────────────────────►│
     │                                         │                         │
     │                                         │ ◄───────── true ────────│
     │                                         │                         │
     │                                         │  10. Verify P-256 sig   │
     │                                         │      over receipt       │
     │                                         │      payload            │
     │                                         │                         │
     │                                         │  11. Credit note as     │
     │                                         │      "authoritative"    │
     │                                         │      in local ledger    │
```

### 7.5 Migration (new rollup deployment)

```
┌──────────┐     ┌─────────────┐     ┌────────────────────┐     ┌────────────────────┐
│  Admin    │     │  Old Rollup │     │  AttestedPortal    │     │ MigrationBridge    │
│           │     │             │     │  (L1)              │     │ (new L2)           │
└────┬─────┘     └──────┬──────┘     └──────────┬─────────┘     └──────────┬─────────┘
     │                  │                       │                          │
     │  1. Determine migration snapshot         │                          │
     │     checkpoint S                         │                          │
     │                  │                       │                          │
     │  2. Read enrolledRoot                    │                          │
     │     from portal at snapshot time         │                          │
     │ ─────────────────────────────────────────►                          │
     │                  │                       │                          │
     │  3. Deploy MigrationBridge on new L2     │                          │
     │     with enrolled_root_snapshot =        │                          │
     │     enrolledRoot, snapshot_checkpoint = S│                          │
     │ ──────────────────────────────────────────────────────────────────► │
     │                  │                       │                          │

┌──────────┐                                                   ┌────────────────────┐
│  Device   │                                                   │ MigrationBridge    │
│  (App)    │                                                   │ (new L2)           │
└────┬─────┘                                                   └──────────┬─────────┘
     │                                                                    │
     │  4. Compute local authoritative-final balance                      │
     │     at checkpoint ≤ S                                              │
     │                                                                    │
     │  5. Obtain Merkle proof for user_id under enrolled_root_snapshot   │
     │     (from local cache, portal events, or availability layer)       │
     │                                                                    │
     │  6. Sign migration assertion with SEP key                          │
     │                                                                    │
     │  7. migrate(user_id, recipient, amount, merkle_path,               │
     │             leaf_index, pubkey, sig, authData)                      │
     │ ──────────────────────────────────────────────────────────────────► │
     │                                                                    │
     │                                                    8. Verify:      │
     │                                                    a) Merkle proof │
     │                                                    b) P-256 sig    │
     │                                                    c) Nullifier    │
     │                                                       (no double   │
     │                                                        migration)  │
     │                                                    d) Mint tokens  │
```

---

## 8. Security properties

### 8.1 Withdrawal security (L1)

The portal’s `withdraw()` requires both:

- **L2→L1 message validity**: proven via Merkle inclusion in the Outbox (Aztec’s standard soundness
  guarantee)
- **P-256 assertion from enrolled key**: proven via EIP-7212 / OZ P256 library

Under an L2 soundness failure, an attacker can forge the L2→L1 message but **cannot** forge a P-256
assertion from a genuine Secure Enclave key. Therefore, the attacker cannot withdraw.

> **Note – Compromised device caveat.** The pubkey-binding check in `withdraw()` (§4.5) prevents
> external attackers from using arbitrary key pairs. However, a _compromised enrolled device_
> (jailbroken after enrollment) can still produce valid assertions since it holds the genuine
> enrolled key. The original spec acknowledges this and proposes rotation/expiry/revocation as
> mitigations. The portal design implements revocation but not expiry (v1 default `expiresAt = 0`).

### 8.2 Replay protection

| Attack vector                    | Mitigation                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Replay same withdrawal assertion | `nonce` is recorded in `usedNonces` mapping; each nonce is single-use                                            |
| Cross-chain replay               | `chain_id` and `portal_address` are bound into the assertion payload                                             |
| Cross-user replay                | Pubkey-to-enrollment binding (§4.1): signature is verified against stored pubkey, implicitly binding to `userId` |
| Cross-operation replay           | Domain separator tag differs per operation type (`WITHDRAW_V1` vs `MIGRATE_V1` vs `TRANSFER_RECEIPT_V1`)         |
| L2→L1 message replay             | Outbox marks consumed messages via bitmap (standard Aztec)                                                       |
| Double migration                 | Nullifier `poseidon2(user_id, snapshot_checkpoint)` prevents re-migration                                        |

### 8.3 Enrollment tree integrity

The enrollment tree is append-only (uses `FrontierLib`). Revocation is handled via the `active` flag
in the mapping, **not** by modifying the tree. This means:

- The tree root only grows monotonically (new enrollments appended)
- Revoked users still appear in the tree but fail the `isEnrolledUser()` mapping check
- For migration snapshots, the admin must ensure the snapshot is taken **after** any necessary
  revocations, and the migration contract should additionally check a revocation list or accept only
  enrollments that were active at snapshot time

> **REVIEW NOTE – Revocation does not propagate to L2 migration, and there is no designed mechanism
> to make it do so.**
>
> The migration bridge checks Merkle inclusion against `enrolled_root_snapshot` but has no way to
> check the `active` flag (that lives in the L1 mapping). The doc says “the migration contract must
> check a revocation list” but doesn’t specify:
>
> - How the revocation list gets to L2 (another L1→L2 message? A second Merkle tree of revocations?)
> - Who pays for it and when
> - What happens if a revocation occurs between snapshot creation and migration execution
>
> The simplest fix is: the migration bridge also stores a `revocation_root_snapshot` (a Merkle tree
> of revoked userIds), and the migrate function requires a non-membership proof against the
> revocation tree. But this adds another Merkle proof to an already expensive circuit.
> Alternatively, if the enrollment tree were an _indexed_ Merkle tree (not frontier), leaves could
> be marked as revoked in-place, and the snapshot root would naturally reflect revocations. This
> contradicts the v1 choice of frontier tree.
>
> As written, a revoked user (e.g., compromised device) can still migrate their full balance if the
> snapshot was taken before revocation.

### 8.4 Toxic value prevention (transfer receipts)

The transfer receipt protocol (Section 7.4) prevents “toxic value” from contaminating authoritative
balances:

- Incoming notes are only credited as authoritative if they are accompanied by a receipt signed by
  an enrolled sender
- The sender’s app must select inputs only from authoritative notes (preventing enrolled senders
  from laundering toxic funds)
- The enrollment check (`isEnrolledUser`) ensures the sender’s device key was verified through the
  attestation ceremony

---

## 9. Dependencies and integration

### 9.1 Existing Aztec infrastructure used

| Component                            | Usage                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `IInbox.sendL2Message()`             | L1→L2 message insertion (deposits)                                     |
| `IOutbox.consume()`                  | L2→L1 message consumption (withdrawals)                                |
| `IRegistry`                          | Resolving rollup, inbox, outbox addresses                              |
| `Hash.sha256ToField()`               | Content hash computation (shared L1/L2)                                |
| `MerkleLib.verifyMembership()`       | Outbox message proof verification (called by Outbox internally)        |
| `FrontierLib`                        | Enrollment Merkle tree accumulator                                     |
| `context.consume_l1_to_l2_message()` | L2 claim path                                                          |
| `context.message_portal()`           | L2 exit path                                                           |
| OpenZeppelin `P256.sol`              | P-256 signature verification on L1 (EIP-7212 precompile with fallback) |

### 9.2 New components to build

| Component                            | Layer    | Description                                                                                              |
| ------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------- |
| `AttestedPortal.sol`                 | L1       | Enrollment registry + assertion-gated custody (this doc)                                                 |
| `AttestedBridge.nr`                  | L2       | Claim/exit bridge (thin wrapper, same pattern as `TokenBridge`)                                          |
| `MigrationBridge.nr`                 | L2       | Enrollment-gated migration (new)                                                                         |
| Content hash library                 | L1+L2    | Shared content hash computation (extend existing `token_portal_content_hash_lib`)                        |
| Assertion payload builders           | L1+L2+TS | Canonical byte encoding for assertion payloads (must be identical across all three)                      |
| `aztec-nr` fork: explicit randomness | L2       | `create_note_with_randomness()` / `PrivateSet.insert_with_randomness()` to enable receipt precomputation |

---

## 10. Open design decisions

| Decision                          | Options                                                                            | Recommendation                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Enrollment tree type**          | (a) Frontier (append-only, used here), (b) Indexed Merkle tree (supports deletion) | (a) for v1 – simpler; revocation via mapping flag is sufficient                                                                                                    |
| **Migration amount verification** | (a) Trust client-reported amount, (b) Require L1 proof of balance                  | (a) for v1 – the assertion binds the amount, and double-migration is prevented by nullifier. Over-reporting gains nothing since the new rollup mints fresh tokens. |
| **Assertion auth data handling**  | (a) Pass raw 37-byte auth data, (b) Parse and validate counter/flags on-chain      | (a) for v1 – the signature binds auth data anyway; counter validation is an optimization for detecting cloned keys                                                 |
| **Admin model**                   | (a) Single EOA, (b) Multisig, (c) Timelock + multisig                              | (a) for initial deployment; upgrade to (c) before mainnet                                                                                                          |
| **Receipt transport**             | (a) Single private log, (b) Split across multiple logs                             | (a) – ~310 bytes fits in `PRIVATE_LOG_SIZE_IN_FIELDS = 18` with careful packing                                                                                    |

---

## 11. Review: consolidated criticisms and failure analysis

### 11.1 High-severity design gaps

**A. Device loss locks in-flight exits; L2 funds are recoverable.** If a user loses their device
after burning L2 tokens via `exit_to_l1`, the in-flight L1 withdrawal is permanently stuck (the old
SEP key is needed and is gone). However, funds still on L2 are recoverable: the user gets a new
enrollment under the same `tpkMHash`, and the app reconstructs authoritative state from L1
deposit/withdrawal events and L2 tagged logs via `getEnrollmentsByIdentity()`. The user can then
initiate fresh exits with the new key.

**Concrete scenario**: Alice deposits 10,000 USDC. She uses the app for months. Her phone is
stolen/destroyed. She gets a new phone but the SEP key is gone. If she had 2,000 USDC in an
in-flight exit (L2→L1 message in Outbox), that 2,000 USDC is permanently locked. The remaining 8,000
USDC still on L2 is recoverable: she enrolls a new device key under the same `tpkMHash`, the app
discovers her history via the identity index, and she can exit and withdraw normally.

**B. Admin can steal all funds.** The admin controls enrollment (and with the pubkey-binding fix,
controls which keys are enrolled). A compromised admin can enroll their own key under a new
`userId`, and with a fabricated L2→L1 message (or a legitimate one they create), withdraw all
escrowed tokens. Even without L2 compromise, the admin can simply stop enrolling users or revoke
everyone, effectively DoS-ing the portal. Timelocks, multisigs, or governance are essential for
production.

**C. Revocation creates stuck in-flight withdrawals.** A user whose enrollment is revoked between L2
exit and L1 withdrawal has burned L2 tokens that can never be redeemed on L1.

**D. Self-reported migration amounts.** The `migrate()` function trusts the client’s claimed
`amount` with no verification. A user can claim any amount. The nullifier only prevents calling
`migrate()` twice with the same `user_id + snapshot`, not claiming an inflated amount.

### 11.2 Medium-severity design concerns

**E. SHA256-based enrollment tree is expensive in L2 circuits.** The `FrontierLib` tree uses SHA256
for internal nodes. Migration requires proving Merkle membership in-circuit, costing ~330-660k gates
for SHA256 alone. A Poseidon2-based tree would reduce this by ~10x. The enrollment tree is
independent of the Inbox and has no reason to use SHA256.

**F. Revocation does not propagate to L2 migration.** The migration bridge has no mechanism to check
whether a `userId` in the enrollment tree was later revoked. A revoked user (compromised device) can
still migrate if the snapshot predates revocation.

**G. Transfer receipt verification depends on L1 RPC availability.** Every incoming transfer
requires an `isEnrolledUser()` call via trusted RPC. Mobile devices with intermittent connectivity
may be unable to verify receipts promptly, leaving funds in “non-authoritative” limbo.

**H. Rotation is revoke-then-enroll (not atomic).** Key rotation is performed as
`revokeUser(oldId)` + `enrollUser(newId, ..., tpkMHash, ...)`. The `tpkMHash` field and
`enrollmentsByIdentity` index link old and new enrollments, enabling state reconstruction. Known
gaps: in-flight exits under the old key are permanently stuck; transfer receipts issued under the
old `userId` fail enrollment checks after revocation (TOCTOU, no “was-enrolled-at-time-T” query in
v1). A user who rotates mid-transfer-chain causes recipients to reject unverified receipts from the
old enrollment.

### 11.3 Real-world failure case analysis

| Scenario                                            | Impact                                                                                                                                                                                                                                                                                                                | Mitigation in current design                                                                              | Gap                                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **User loses device**                               | In-flight exits permanently stuck (old key gone); L2 funds recoverable via new enrollment under same `tpkMHash` + state reconstruction from chain history                                                                                                                                                             | `tpkMHash` identity index + revoke/enroll                                                                 | In-flight exits remain stuck; users should complete L1 withdrawals promptly                                                   |
| **User’s Aztec key material (`tsk_m`) compromised** | Attacker can discover/spend notes via compromised Aztec keys. User must exit all L2 funds to L1 (SEP key still works), revoke old enrollment, generate new Aztec keys, re-enroll under new `tpkMHash`, and re-deposit. Requires a clean identity break – the `tpkMHash` index should NOT link old and new identities. | User still has SEP key; can race to withdraw all L2 funds before attacker exploits compromised Aztec keys | Time-sensitive: attacker may spend notes before user completes full exit. No mechanism to freeze L2 notes pending withdrawal. |
| **Device compromised/jailbroken after enrollment**  | Compromised device can produce valid assertions; can withdraw, send receipts, migrate                                                                                                                                                                                                                                 | Admin revokes enrollment                                                                                  | Revocation may come too late; in-flight exits from before revocation are also blocked                                         |
| **Admin key compromised**                           | Attacker controls all enrollments; can enroll their own keys; potential total fund theft                                                                                                                                                                                                                              | Single admin EOA                                                                                          | No timelock, no multisig, no governance; single point of failure                                                              |
| **Admin goes offline permanently**                  | No new enrollments, no revocations, no migration snapshots; system ossifies                                                                                                                                                                                                                                           | `transferAdmin` exists                                                                                    | If admin key is lost, no recovery; system becomes permanently static                                                          |
| **L1 RPC provider compromised**                     | False enrollment status returned to receipt verifiers; toxic notes may be credited as authoritative                                                                                                                                                                                                                   | Trusted RPC + failover (v1 assumption)                                                                    | No local enrollment cache or proof-based verification                                                                         |
| **Key rotation during active transfer chain**       | Sender rotates key; recipients who haven’t verified receipts yet see old `sender_user_id` as revoked; refuse to credit notes                                                                                                                                                                                          | `tpkMHash` identity index links old/new enrollments                                                       | TOCTOU gap: no “was-enrolled-at-time-T” query in v1; recipients must verify before sender rotates                             |
| **L2 permanently fails, no migration occurs**       | All escrowed tokens locked forever                                                                                                                                                                                                                                                                                    | Migration bridge                                                                                          | If migration is never deployed, no fallback; needs L1-only emergency exit                                                     |
| **User initiates exit, then enrollment expires**    | Same as revocation: tokens burned on L2, locked on L1                                                                                                                                                                                                                                                                 | `expiresAt = 0` in v1 (no expiry)                                                                         | If expiry is added later, same stuck-funds problem as revocation                                                              |

---

## 12. L2: Bridged Asset (`ObsidionToken.nr`)

### 12.1 Why a custom token

The AttestedBridge (§5) mints and burns tokens on L2 via the standard `Token` contract interface
(`mint_to_private`, `burn_private`). A standard `Token` contract would suffice for claim/exit flows.
However, the Obsidion transfer receipt protocol (obsidion.local.md §5) requires two capabilities
that the standard Token lacks:

1. **Caller-provided note randomness.** The sender must precompute the inner note hash of the
   recipient’s new note _before_ the transaction is submitted, so that the receipt assertion can
   bind to it (obsidion.local.md §5.4). The standard `create_note` / `PrivateSet.insert` obtains
   randomness from an internal oracle (`unsafe { random() }`), which the sender cannot predict or
   control.
2. **Receipt log emission alongside note creation.** During a transfer between Obsidion users, the
   contract must emit an additional private log containing the signed receipt payload, alongside the
   standard note delivery log for the recipient.

These requirements make a custom token contract necessary. The contract follows the private-side
structure of the existing `Token` contract (`UintNote`, `BalanceSet`, authwit patterns) with
public-side operations removed, and adds a single receipt-aware transfer function.

### 12.2 Storage

```
#[storage]
struct Storage<Context> {
    admin: PublicMutable<AztecAddress, Context>,
    minters: Map<AztecAddress, PublicMutable<bool, Context>, Context>,
    balances: Owned<BalanceSet<Context>, Context>,
    symbol: PublicImmutable<FieldCompressedString, Context>,
    name: PublicImmutable<FieldCompressedString, Context>,
    decimals: PublicImmutable<u8, Context>,
}
```

Based on the standard `Token` contract but with public-side state removed (`total_supply`,
`public_balances`). The contract uses `UintNote` via `BalanceSet` for private balances only.

### 12.3 Standard interfaces (bridge-compatible)

The contract implements the private-side functions from the standard `Token` contract **unchanged**:

- `constructor`, `set_admin`, `set_minter`
- `mint_to_private`, `finalize_mint_to_private`
- `transfer`, `transfer_in_private`
- `burn_private`
- `balance_of_private`
- `cancel_authwit`
- `prepare_private_balance_increase`, `finalize_transfer_to_private`

These are needed for:

- **Bridge compatibility**: `mint_to_private` (called by `AttestedBridge` during claims),
  `burn_private` (called during exits via authwit)
- **Standard wallet UX**: private transfers that don’t require receipts (non-Obsidion flows, etc.)

### 12.4 Receipt-aware transfer: `transfer_with_receipt`

This is the core addition. When an enrolled Obsidion user sends tokens to another enrolled user, the
app invokes this function instead of the standard `transfer`.

### 12.4.1 Sender-side preparation (PXE / app layer, before tx submission)

1. Sample `randomness` from CSPRNG (via PXE oracle `utilityGetRandomField`).
2. Determine the recipient’s `balances` storage slot. The `Owned<BalanceSet>` storage variable
   derives a per-owner slot deterministically:
   `storage_slot = derive_storage_slot(balances_base_slot, recipient)`. This derivation is public
   and reproducible.
3. Precompute the inner note hash of the recipient’s note:

   ```
   partial_commitment = poseidon2_hash_with_separator(
       [recipient, storage_slot, randomness],
       DOM_SEP__NOTE_HASH
   )
   note_hash_inner = poseidon2_hash_with_separator(
       [partial_commitment, amount],
       DOM_SEP__NOTE_HASH
   )
   ```

   This mirrors `UintNote.compute_note_hash(owner, storage_slot, randomness)` exactly.

4. Build receipt plaintext (see §12.5 for byte layout).
5. Compute `clientDataHash = SHA256(canonical_receipt_bytes)` as defined in obsidion.local.md §5.4.
6. Request App Attest assertion over `clientDataHash` from the Secure Enclave.
7. Assemble the complete receipt payload (plaintext fields + assertion signature + auth data).
8. Encrypt the receipt for the recipient and compute the tagged log (see §12.5.3).
9. Submit transaction:
   `transfer_with_receipt(to, amount, randomness, encrypted_receipt_log, receipt_log_length)`.

### 12.4.2 Contract function

```
/// Transfer tokens privately, creating the recipient note with caller-provided
/// randomness and emitting a pre-encrypted receipt log alongside standard note delivery.
///
/// This function is functionally equivalent to `transfer()` except:
///   - The recipient note uses explicit `randomness` (enabling receipt precomputation)
///   - An additional private log (`receipt_log`) is emitted for receipt transport
///
/// The receipt_log is opaque to the contract. The app encrypts and tags it before
/// submission; the contract simply emits it. Receipt verification is performed by
/// the recipient locally (P-256 assertion check + enrollment lookup).
#[external("private")]
fn transfer_with_receipt(
    to: AztecAddress,
    amount: u128,
    randomness: Field,
    receipt_log: [Field; PRIVATE_LOG_SIZE_IN_FIELDS],
    receipt_log_length: u32,
) {
    let from = self.msg_sender();

    // 1. Subtract from sender's private balance.
    //    Uses the same recursive subtraction pattern as the standard `transfer`.
    let change = self.internal.subtract_balance(
        from, amount, INITIAL_TRANSFER_CALL_MAX_NOTES
    );
    self.storage.balances.at(from).add(change)
        .deliver(MessageDelivery.ONCHAIN_UNCONSTRAINED);

    // 2. Create recipient note WITH EXPLICIT RANDOMNESS.
    //    This is the forked path: uses insert_with_randomness instead of insert,
    //    so the resulting note_hash_inner matches what the sender precomputed
    //    and bound into the receipt assertion.
    self.storage.balances.at(to).add_with_randomness(amount, randomness)
        .deliver(MessageDelivery.ONCHAIN_UNCONSTRAINED);

    // 3. Emit the pre-encrypted receipt as a private log.
    //    Field [0] of receipt_log is the tag (set by the app for recipient discovery).
    //    The kernel will silo it with the contract address.
    self.context.emit_private_log(receipt_log, receipt_log_length);

    // 4. Emit standard Transfer event for general-purpose recipient notification.
    self.emit(Transfer { from, to, amount }).deliver_to(
        to,
        MessageDelivery.ONCHAIN_UNCONSTRAINED,
    );
}
```

**Design choice: pre-encrypted receipt log.** The receipt log is passed as a pre-encrypted parameter
rather than being encrypted in-circuit. This avoids:

- AES-128 encryption constraints in the circuit (significant gate cost for a ~310-byte payload)
- In-circuit serialization of byte-heavy fields (P-256 coordinates, signature, authenticator data)
- Complex Noir struct serialization for types that don’t map cleanly to Fields

The contract’s only job is to emit the opaque log. The app handles encryption and tagging using the
same TS cryptographic primitives that PXE already uses for tagged log encryption.

**Security justification:** A malicious sender could pass garbage bytes as `receipt_log`. This is
harmless because:

- The recipient independently verifies the receipt (P-256 assertion signature check, enrollment
  lookup via L1 RPC, amount/note_hash_inner matching). Garbage fails verification.
- The sender already knows the full note preimage (they created it), so they are already trusted
  with the note content.
- The worst case is a missing or invalid receipt, which simply means the recipient does not credit
  the note as authoritative – the same outcome as a standard (non-receipt) transfer.

### 12.4.3 Fork requirements (aztec-nr)

Three layers need a variant that accepts explicit randomness:

**`lifecycle.nr`** – add `create_note_with_randomness`:

```
pub fn create_note_with_randomness<Note>(
    context: &mut PrivateContext,
    owner: AztecAddress,
    storage_slot: Field,
    note: Note,
    randomness: Field,
) -> NoteMessage<Note>
where
    Note: NoteType + NoteHash + Packable,
{
    let note_hash_counter = context.side_effect_counter;
    let note_hash = note.compute_note_hash(owner, storage_slot, randomness);

    notify_created_note(
        owner, storage_slot, randomness,
        Note::get_id(), note.pack(), note_hash, note_hash_counter,
    );

    context.push_note_hash(note_hash);

    NoteMessage::new(
        NewNote::new(note, owner, storage_slot, randomness, note_hash_counter),
        context,
    )
}
```

The only difference from `create_note` is that `randomness` is a parameter instead of an
`unsafe { random() }` oracle call. All downstream behavior (PXE notification, note hash insertion,
message delivery) is identical.

**`private_set.nr`** – add `insert_with_randomness`:

```
pub fn insert_with_randomness(self, note: Note, randomness: Field) -> NoteMessage<Note>
where
    Note: Packable,
{
    create_note_with_randomness(
        self.context, self.owner, self.storage_slot, note, randomness
    )
}
```

**`balance_set.nr`** – add `add_with_randomness`:

```
pub fn add_with_randomness(self: Self, addend: u128, randomness: Field)
    -> MaybeNoteMessage<UintNote>
{
    let maybe_new_note = if addend == 0 as u128 {
        Option::none()
    } else {
        let addend_note = UintNote { value: addend };
        Option::some(
            self.set.insert_with_randomness(addend_note, randomness).get_new_note()
        )
    };
    MaybeNoteMessage::new(maybe_new_note, self.set.context)
}
```

No changes are needed to:

- `NoteHash` trait / `compute_note_hash` – already accepts randomness as a parameter
- `NoteMessage` / `NewNote` – already carry randomness field
- Oracle `notify_created_note` – already accepts randomness parameter
- Note delivery (encryption, logging) – uses the randomness from `NewNote`
- Nullifier computation – uses the stored randomness from `ConfirmedNote`

### 12.5 Receipt log packing and transport

### 12.5.1 Byte-level layout (canonical, v1)

The receipt payload serialized as a contiguous byte stream (310 bytes total):

```
RECEIPT_BYTES :=
    note_hash_inner            [32 bytes]  -- Field, big-endian
    receipt_id                 [32 bytes]  -- Field, big-endian
    recipient_user_id          [32 bytes]  -- Field, big-endian
    amount                     [16 bytes]  -- u128, big-endian
    sender_tpk_m_hash          [32 bytes]  -- Field, big-endian
    sender_p256_pubkey_bytes   [65 bytes]  -- X9.62 uncompressed (0x04 || x32 || y32)
    assertion_auth_data        [37 bytes]  -- App Attest authenticator data
    assertion_sig_raw64        [64 bytes]  -- P-256 signature (r32 || s32)
                                           -- Total: 310 bytes
```

The byte ordering and field encoding must be frozen and identical across the TS SDK (sender-side
packing), Noir (if ever verified in-circuit), and TS again (recipient-side unpacking).

### 12.5.2 Field packing

The 310-byte payload is packed into Field elements at 31 bytes per Field (big-endian, left-aligned
within each field):

| Field | Byte offset | Bytes | Content                                                                      |
| ----- | ----------- | ----- | ---------------------------------------------------------------------------- |
| 0     | 0-30        | 31    | `note_hash_inner[0..31]`                                                     |
| 1     | 31-61       | 31    | `note_hash_inner[31] \|\| receipt_id[0..30]`                                 |
| 2     | 62-92       | 31    | `receipt_id[30..32] \|\| recipient_user_id[0..29]`                           |
| 3     | 93-123      | 31    | `recipient_user_id[29..32] \|\| amount[0..16] \|\| sender_tpk_m_hash[0..12]` |
| 4     | 124-154     | 31    | `sender_tpk_m_hash[12..32] \|\| sender_p256_pubkey_bytes[0..11]`             |
| 5     | 155-185     | 31    | `sender_p256_pubkey_bytes[11..42]`                                           |
| 6     | 186-216     | 31    | `sender_p256_pubkey_bytes[42..65] \|\| assertion_auth_data[0..8]`            |
| 7     | 217-247     | 31    | `assertion_auth_data[8..37] \|\| assertion_sig_raw64[0..2]`                  |
| 8     | 248-278     | 31    | `assertion_sig_raw64[2..33]`                                                 |
| 9     | 279-309     | 31    | `assertion_sig_raw64[33..64]`                                                |

Total: **10 fields** of packed receipt content.

After encryption (AES-128-CBC, 16-byte IV):

- Plaintext: 310 bytes
- PKCS7 padded: 320 bytes (next 16-byte boundary)
- IV: 16 bytes
- Ciphertext total: 336 bytes → `ceil(336 / 31)` = **11 fields**

With tag (1 field) and any additional encryption metadata (ephemeral key, etc.), the total is
approximately **13-14 fields**, well within the `PRIVATE_LOG_SIZE_IN_FIELDS = 16` limit.

### 12.5.3 Encryption and tagging

The app encrypts the receipt and computes the tag before submitting the transaction. The contract
receives and emits the pre-encrypted log as-is.

**Tagging**: The receipt log’s tag (field 0) must use the same directional tagging scheme as other
private logs for the `(sender, recipient, contract)` tuple:

```
tagging_secret = DirectionalAppTaggingSecret.compute(sender, sender_ivsk, recipient, contract)
tag = poseidon2_hash([tagging_secret, index])
```

The tag index must be coordinated with PXE’s tag index tracker. During a `transfer_with_receipt`
call, three tagged logs are emitted (the exact order depends on execution):

1. The sender’s change note log (tagged for sender)
2. The recipient’s balance note log (tagged for recipient)
3. The receipt log (tagged for recipient, next index)

The app must reserve consecutive tag indices for logs 2 and 3 to avoid collisions.

**Encryption**: The app encrypts the 310-byte receipt payload using the same scheme PXE uses for
tagged log encryption (AES-128-CBC with key derived from the directional shared secret). The
recipient decrypts it during log sync using the corresponding shared secret.

**Recipient discovery flow**:

1. PXE syncs tagged logs for the token contract (standard `syncTaggedLogs` path).
2. For each discovered log, PXE decrypts and inspects the content.
3. Logs whose decrypted plaintext parses as a valid receipt (identifiable by size or a type prefix)
   are stored in the receipt index, keyed by `note_hash_inner`.
4. When an incoming note is discovered via the standard note log, the app looks up a matching
   receipt by `note_hash_inner` and performs verification (§5.5 of obsidion.local.md).

### 12.6 Deposit provenance

Per obsidion.local.md §5.0, deposit-derived L2 notes become creditable only after the recipient app
verifies the corresponding L1 deposit event and generates a local assertion binding the claimed note
to the deposit.

This is entirely **client-side** logic (PXE / app layer) and requires no changes to the token
contract. The standard `claim_private` flow via the `AttestedBridge` produces notes
indistinguishable from any other minted notes at the contract level. The Obsidion app’s local ledger
DB tracks provenance separately.

### 12.7 Interaction with AttestedBridge

The `AttestedBridge` must be registered as a **minter** on the `ObsidionToken`:

```
ObsidionToken::set_minter(bridge_address, true)
```

The bridge calls:

- `mint_to_private(recipient, amount)` during `claim_private`
- `burn_private(from, amount, authwit_nonce)` during `exit_to_l1_private`

These are standard `Token` methods and work identically to the existing `TokenBridge` ↔︎ `Token`
pattern. The content hash library (`token_portal_content_hash_lib`) is reused without modification,
since the L1↔︎L2 message formats are unchanged.

The receipt-aware `transfer_with_receipt` is **never called by the bridge** – it is only used for
user-to-user transfers within L2.

### 12.8 Non-receipt transfers

The standard `transfer` and `transfer_in_private` functions remain available for:

- Transfers to non-Obsidion recipients (no receipt needed)
- Any flow where the sender chooses not to attach a receipt

Notes created via non-receipt transfers will not have receipt provenance and will be classified as
**non-authoritative** by the recipient’s local ledger. This is by design: authoritative crediting
requires a verified receipt from an enrolled sender.

### 12.9 Review notes

> **REVIEW NOTE – Receipt log tag index coordination.**
>
> `transfer_with_receipt` emits multiple private logs in a single call: the sender’s change note,
> the recipient’s balance note, the receipt log, and the Transfer event. Each log for the same
> `(sender, recipient, contract)` tuple must use a distinct tag index. The app must pre-allocate
> consecutive indices for all logs in the transaction and ensure PXE’s tag index tracker stays
> synchronized. If the app and PXE disagree on indices (e.g. due to a concurrent transaction or
> stale state), the recipient will fail to discover the receipt log during scanning. The
> implementation must ensure atomic tag index reservation across all logs in a single transaction.
