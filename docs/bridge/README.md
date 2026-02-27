# Obsidion Token Bridge: CEX-Style L1→L2 Deposits

A gas-sponsored, zero-action bridging system that delivers centralized-exchange-like UX for
onboarding users from Ethereum L1 into Aztec L2.

## Overview (TL;DR)

The Obsidion Bridge enables users to deposit ERC20 tokens from Ethereum L1 to Aztec L2 with a single
action: **just send tokens to your deposit address**. No gas, no manual claims, no secrets to
manage. Under the hood, we use EIP-7702 to turn the user's L1 EOA into a "smart account" that
delegates execution to a shared `BridgePolicy` contract, allowing a relayer to sponsor all gas costs
and automate the entire flow. Security is maintained through a "NO_SECRET" design with dual-layer
protection: (1) Aztec protocol binds L1→L2 messages to a specific L2 contract, and (2) the message's
`contentHash` includes a `recipientHash` computed from the user's Aztec address, meaning only the
intended recipient can claim funds. The relayer monitors deposits via Transfer events, sweeps tokens
to the L1 portal, and automatically claims on L2—all without requiring user secrets or additional
signatures. From the user's perspective: deposit to L1 address → balance appears on L2. Done.

---

## Table of Contents

- [Why This Bridge?](#why-this-bridge)
- [Architecture](#architecture)
- [How It Works](#how-it-works)
  - [User Onboarding Flow](#1-user-onboarding-flow)
  - [Deposit Flow](#2-deposit-flow)
  - [Security: Dual-Layer Protection](#security-dual-layer-protection)
- [Components](#components)
  - [L1 Contracts](#l1-contracts)
  - [L2 Contracts](#l2-contracts)
  - [Relayer Service](#relayer-service)
- [Key Design Decisions](#key-design-decisions)
- [Comparison: Obsidion vs Traditional Bridges](#comparison-obsidion-vs-traditional-bridges)
  - [Privacy & Security Dimensions](#privacy--security-dimensions)
  - [UX & Operational Dimensions](#ux--operational-dimensions)
  - [Risk & Trust Dimensions](#risk--trust-dimensions)
  - [Additional Considerations](#additional-considerations)
- [Future Improvements](#future-improvements)

---

## Why This Bridge?

Traditional Aztec bridges require users to:

1. Fund their L1 address with ETH for gas
2. Manually approve and deposit tokens
3. Wait and manually claim on L2 with a secret

This creates significant UX friction, especially for new users who may not have ETH on mainnet.

**Obsidion Bridge solves this with:**

- **Zero gas requirement**: Relayer sponsors all L1 and L2 transactions
- **Zero manual claims**: L2 claim happens automatically
- **Zero secret management**: NO_SECRET design eliminates secret storage/transmission
- **Permanent deposit addresses**: Users get a stable address derived from their L2 account

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           OBSIDION BRIDGE ARCHITECTURE                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│    L1 (Ethereum)                           L2 (Aztec)                       │
│    ─────────────                           ──────────                       │
│                                                                             │
│    ┌──────────────┐                        ┌──────────────────┐             │
│    │ User's L1    │  EIP-7702              │ ObsidionToken    │             │
│    │ Deposit EOA  │──────────┐             │ Bridge           │             │
│    │              │          │             │                  │             │
│    │ storage:     │          ▼             │ claim_private()  │             │
│    │ recipientHash│    ┌───────────┐       │ claim_public()   │             │
│    │ initialized  │    │BridgePolicy│      └────────┬─────────┘             │
│    └──────┬───────┘    │(singleton)│               │                        │
│           │            │           │               │ mint                   │
│           │            │sweepToAztec│              ▼                        │
│           │            └─────┬─────┘       ┌──────────────────┐             │
│           │                  │             │ Token Contract   │             │
│           │                  ▼             │ (Wonderland)     │             │
│           │         ┌────────────────┐     └──────────────────┘             │
│           │         │ObsidionToken   │                                      │
│           └────────►│Portal          │                                      │
│    ERC20 transfer   │                │                                      │
│                     │depositToAztec()├─────────► L1→L2 Message              │
│                     └────────────────┘           (Aztec Inbox)              │
│                                                                             │
│    ┌─────────────────────────────────────────────────────────┐             │
│    │                    RELAYER SERVICE                       │             │
│    │  • Watches Transfer events to deposit EOAs               │             │
│    │  • Sponsors all gas (L1 setup, L1 sweep, L2 claim)       │             │
│    │  • Stores user CompleteAddress for L2 note encryption    │             │
│    └─────────────────────────────────────────────────────────┘             │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## How It Works

### 1. User Onboarding Flow

When a user creates an Obsidion wallet, we derive a permanent L1 deposit address from their L2
secret key and set it up for gas-sponsored bridging.

```mermaid
sequenceDiagram
    participant Wallet as Mobile Wallet
    participant Relayer as Relayer Service
    participant L1 as Ethereum L1
    participant EOA as User's Deposit EOA

    Note over Wallet: User creates Aztec wallet

    Wallet->>Wallet: Derive L1 private key from L2 secret
    Wallet->>Wallet: Compute recipientHash(portal, l2Address, index, chainId)

    Wallet->>Wallet: Sign EIP-7702 authorization (Sig 1)
    Wallet->>Wallet: Sign init params (Sig 2)

    Wallet->>Relayer: Send both signatures + CompleteAddress

    Relayer->>L1: Submit Type 0x04 tx
    Note over L1: authorization_list processes first
    L1->>EOA: Set code = 0xef0100 || BridgePolicy

    Note over L1: Then execute tx.data
    L1->>EOA: Call initRecipientHash(recipientHash, sig)
    EOA->>EOA: Verify user signature (Sig 2)
    EOA->>EOA: Store recipientHash (L2 address hidden!)
    EOA->>EOA: Set initialized = true

    Relayer-->>Wallet: EOA ready for deposits!
```

**Two signatures are required to prevent relayer tampering:**

| Signature           | Purpose                   | What it signs                                          |
| ------------------- | ------------------------- | ------------------------------------------------------ |
| Sig 1 (EIP-7702)    | Authorize delegation      | `hash(0x05 \|\| rlp([chainId, policyAddress, nonce]))` |
| Sig 2 (Init Params) | Prevent hash substitution | `hash(eoaAddress, recipientHash)` ← Only the hash!     |

**Privacy**: The raw L2 address is **never on-chain**. Only the `recipientHash` appears in calldata,
which cannot be reversed to reveal the recipient.

### 2. Deposit Flow

Once setup is complete, the user can deposit tokens at any time. The relayer handles everything else
automatically.

```mermaid
sequenceDiagram
    participant User as User (any wallet)
    participant EOA as Deposit EOA
    participant Relayer as Relayer Service
    participant Portal as TokenPortal
    participant Inbox as Aztec Inbox
    participant Bridge as L2 TokenBridge
    participant Token as L2 Token

    User->>EOA: Transfer 100 USDC

    Relayer->>Relayer: Detect Transfer event

    Relayer->>EOA: Call sweepToAztec(portal)
    Note over EOA: Delegated code executes
    EOA->>EOA: Read recipientHash from storage
    EOA->>Portal: approve(portal, 100)
    EOA->>Portal: depositToAztec(recipientHash, 100)

    Portal->>Inbox: sendL2Message(bridge, contentHash, secretHash)
    Portal-->>Relayer: Emit DepositToAztec event (index)

    Note over Relayer: Wait for L1→L2 message to be consumable

    Relayer->>Bridge: claim_private(token, portal, chainId, recipient, 100, index, leafIndex)
    Bridge->>Bridge: Compute recipientHash
    Bridge->>Bridge: Compute contentHash
    Bridge->>Inbox: consume_l1_to_l2_message()
    Bridge->>Token: mint_to_private(recipient, 100)

    Note over User: Balance appears automatically!
```

### Security: Dual-Layer Protection

The "NO_SECRET" design uses a publicly known constant secret (`secret = 0`). Security comes from two
independent protection layers:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         DUAL-LAYER PROTECTION                                │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│    L1 Message Created:                                                      │
│    ┌─────────────────────────────────┐                                      │
│    │ l2Actor = TokenBridge (0xABC)   │                                      │
│    │ contentHash = H(recipientHash, amount)                                 │
│    │ secretHash = H(0)  ← publicly known!                                   │
│    └─────────────────────────────────┘                                      │
│                                                                             │
│                         │                                                   │
│         ┌───────────────┴───────────────┐                                  │
│         │                               │                                   │
│         ▼                               ▼                                   │
│    Attacker's Contract            TokenBridge.claim()                       │
│         │                               │                                   │
│         ▼                               ▼                                   │
│    ┌─────────────────┐         ┌─────────────────┐                         │
│    │ LAYER 1 CHECK   │         │ LAYER 1 CHECK   │                         │
│    │                 │         │                 │                         │
│    │ Is caller the   │         │ Is caller the   │                         │
│    │ designated      │         │ designated      │                         │
│    │ l2Actor?        │         │ l2Actor?        │                         │
│    │                 │         │                 │                         │
│    │ NO! ❌          │         │ YES! ✓         │                         │
│    └────────┬────────┘         └────────┬────────┘                         │
│             │                           │                                   │
│             ▼                           ▼                                   │
│        REJECTED                  ┌─────────────────┐                       │
│                                  │ LAYER 2 CHECK   │                       │
│                                  │                 │                       │
│                                  │ Does computed   │                       │
│                                  │ contentHash     │                       │
│                                  │ match L1 msg?   │                       │
│                                  └────────┬────────┘                       │
│                                           │                                 │
│                           ┌───────────────┴───────────────┐                │
│                           │                               │                 │
│                           ▼                               ▼                 │
│                    recipient = Alice              recipient = Bob           │
│                           │                               │                 │
│                           ▼                               ▼                 │
│                    H(H(Alice), amt) =             H(H(Bob), amt) ≠          │
│                    stored hash ✓                  stored hash ✗            │
│                           │                               │                 │
│                           ▼                               ▼                 │
│                    ✅ MINT TO ALICE              ❌ REJECTED                │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

**Attack Analysis:**

| Attack Vector                                         | Result           | Why It Fails                                                    |
| ----------------------------------------------------- | ---------------- | --------------------------------------------------------------- |
| Attacker deploys own L2 contract to consume message   | ❌ Blocked       | Layer 1: Contract address ≠ `l2Actor` in message                |
| Attacker calls legitimate bridge with wrong recipient | ❌ Blocked       | Layer 2: `contentHash` computed from recipient doesn't match    |
| Attacker front-runs claim with correct params         | ✅ Works, but... | ...funds still go to intended recipient (permissionless design) |

---

## Components

### L1 Contracts

#### BridgePolicy.sol

The EIP-7702 delegation contract that turns EOAs into "bridge-only" smart accounts.

```solidity
// From packages/l1-bridge/contracts/BridgePolicy.sol

/// @notice Initialize the EOA with a locked recipient hash
/// PRIVACY: The recipientHash is computed OFF-CHAIN by the wallet.
/// Only the hash is passed on-chain - the L2 address is NEVER revealed.
function initRecipientHash(
    bytes32 _recipientHash,      // Pre-computed hash (L2 address hidden!)
    bytes calldata userSignature // User signs (eoaAddress, recipientHash)
) external {
    if (initialized) revert AlreadyInitialized();
    if (_recipientHash == bytes32(0)) revert ZeroRecipientHash();

    // Verify user signed this hash for this EOA
    bytes32 digest = keccak256(abi.encodePacked(address(this), _recipientHash));
    address signer = ECDSA.recover(digest, userSignature);
    if (signer != address(this)) revert InvalidUserSignature();

    recipientHash = _recipientHash;
    initialized = true;
}

/// @notice Sweep all tokens to Aztec via the portal
function sweepToAztec(address portal) external {
    if (!initialized) revert NotInitialized();
    if (!BridgePolicy(policyAddress).allowedPortals(portal)) revert PortalNotAllowed(portal);

    bytes32 _recipientHash = recipientHash;  // Read from EOA storage
    IERC20 token = IObsidionTokenPortal(portal).underlying();
    uint256 amount = token.balanceOf(address(this));

    if (amount == 0) return;

    token.forceApprove(portal, amount);
    IObsidionTokenPortal(portal).depositToAztec(_recipientHash, amount);
}
```

**Privacy Model**: The `recipientHash` is computed off-chain using:

```
recipientHash = sha256ToField(DOMAIN_MAGIC || chainId || portal || recipient || derivationIndex)
```

Only the hash is stored on-chain. An observer sees the hash but cannot reverse it to discover the L2
recipient address.

**Key insight**: When code executes via EIP-7702 delegation:

- `address(this)` = EOA address (not the BridgePolicy contract)
- Storage reads/writes go to the EOA's storage slots
- The portal sees `msg.sender = EOA`, so `transferFrom` works correctly

#### ObsidionTokenPortal.sol

Custom L1 portal using the NO_SECRET design:

```solidity
// From packages/l1-bridge/contracts/ObsidionTokenPortal.sol

/// @notice Constant secret hash: poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH)
bytes32 public constant CONSTANT_SECRET_HASH =
    bytes32(0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250);

function depositToAztec(bytes32 _recipientHash, uint256 _amount)
    external
    returns (bytes32, uint256)
{
    // Content hash must match L2 exactly
    bytes32 contentHash = _sha256ToField(
        abi.encodeWithSignature("claim(bytes32,uint256)", _recipientHash, _amount)
    );

    underlying.safeTransferFrom(msg.sender, address(this), _amount);

    // Send L1→L2 message with constant secret (NO_SECRET design)
    (bytes32 key, uint256 index) = inbox.sendL2Message(
        DataStructures.L2Actor(l2Bridge, rollupVersion),
        contentHash,
        CONSTANT_SECRET_HASH
    );

    emit DepositToAztec(_recipientHash, _amount, key, index);
    return (key, index);
}
```

### L2 Contracts

#### ObsidionTokenBridge (Noir)

```noir
// From packages/aztec-contracts/contracts/token_bridge/src/main.nr

#[external("private")]
fn claim_private(
    token: AztecAddress,
    portal: EthAddress,
    l1_chain_id: Field,
    recipient: AztecAddress,
    amount: u128,
    derivation_index: u64,
    message_leaf_index: Field,
) {
    // Verify config via enqueued public call (prevents tampering)
    self.enqueue_self.assert_config(token, portal, l1_chain_id);

    // Compute recipient hash (must match L1 exactly)
    let recipient_hash = compute_recipient_hash(
        portal, recipient, derivation_index, l1_chain_id,
    );

    // Compute content hash (must match L1 portal's format)
    let content_hash = get_claim_content_hash(recipient_hash, amount);

    // Consume L1→L2 message using CONSTANT_SECRET = 0
    self.context.consume_l1_to_l2_message(
        content_hash,
        CONSTANT_SECRET,  // = 0
        portal,
        message_leaf_index,
    );

    // Mint to recipient's private balance
    self.call(Token::at(token).mint_to_private(recipient, amount));
}
```

#### Recipient Hash Computation (Noir)

```noir
// From packages/aztec-contracts/contracts/token_bridge/src/content_hash.nr

/// Domain magic: "OBSIDION_BRIDGE\0" (16 bytes)
global DOMAIN_MAGIC: [u8; 16] = [
    0x4f, 0x42, 0x53, 0x49, 0x44, 0x49, 0x4f, 0x4e,  // "OBSIDION"
    0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x00,  // "_BRIDGE\0"
];

/// Layout (84 bytes):
///   DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || derivation_index(8)
pub fn compute_recipient_hash(
    portal: EthAddress,
    recipient: AztecAddress,
    derivation_index: u64,
    l1_chain_id: Field,
) -> Field {
    let mut hash_bytes: [u8; 84] = [0; 84];

    // Domain magic at offset 0
    for i in 0..16 { hash_bytes[i] = DOMAIN_MAGIC[i]; }

    // Chain ID at offset 16
    let chain_id_bytes: [u8; 8] = l1_chain_id.to_be_bytes();
    for i in 0..8 { hash_bytes[16 + i] = chain_id_bytes[i]; }

    // Portal at offset 24 (last 20 bytes of 32-byte field)
    let portal_bytes: [u8; 32] = portal.to_field().to_be_bytes();
    for i in 0..20 { hash_bytes[24 + i] = portal_bytes[12 + i]; }

    // Recipient at offset 44
    let recipient_bytes: [u8; 32] = recipient.to_field().to_be_bytes();
    for i in 0..32 { hash_bytes[44 + i] = recipient_bytes[i]; }

    // Derivation index at offset 76
    let index_bytes: [u8; 8] = (derivation_index as Field).to_be_bytes();
    for i in 0..8 { hash_bytes[76 + i] = index_bytes[i]; }

    sha256_to_field(hash_bytes)
}
```

### Relayer Service

The `BridgeService` orchestrates the full L1→L2 flow:

```
┌─────────────────────────────────────────────────────────────────┐
│                      BridgeService                               │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  ┌───────────────────────┐    ┌─────────────────────────┐      │
│  │   BridgeManager       │    │     L2Claimer           │      │
│  │   (L1 Operations)     │    │  (L2 Operations)        │      │
│  ├───────────────────────┤    ├─────────────────────────┤      │
│  │ • getDepositAddress() │    │ • claimPrivate()        │      │
│  │ • createSetupSigs()   │    │ • claimPublic()         │      │
│  │ • submitSetup()       │    │ • waitForMessageConsumable()   │
│  │ • submitSweep()       │    │                         │      │
│  │ • getRecipientHash()  │    │                         │      │
│  └───────────────────────┘    └─────────────────────────┘      │
│                                                                 │
│  Public API:                                                    │
│  • registerUser(secretKey, recipient, derivationIndex)          │
│  • processDeposit(eoaAddress, recipient, derivationIndex, ...)  │
│  • getDepositAddress(secretKey, derivationIndex)                │
│  • setupDepositEOA(signatures)                                  │
│  • sweepDeposit(eoaAddress)                                     │
│  • claimOnL2Private/Public(params, feePaymentMethod?)           │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Key Design Decisions

### Why EIP-7702?

TokenPortal uses `transferFrom(msg.sender, ...)`. For the relayer to call this on behalf of the
user, `msg.sender` must be the EOA holding the tokens. EIP-7702 delegation achieves this:

```
Traditional EOA call:
  Relayer → Portal.depositToAztec()
  msg.sender = Relayer ❌ (Relayer doesn't hold tokens)

With EIP-7702:
  Relayer → EOA (delegated code) → Portal.depositToAztec()
  msg.sender = EOA ✅ (EOA holds tokens, transferFrom works)
```

### Why NO_SECRET?

| Aspect                | Secret-Based               | NO_SECRET (Ours)        |
| --------------------- | -------------------------- | ----------------------- |
| Wallet stores         | Secret per deposit         | Nothing                 |
| Relayer coordination  | Wallet provides secretHash | None needed             |
| Wallet must be online | Yes (to generate secret)   | No                      |
| Who can claim         | Anyone with secret         | Only intended recipient |
| Security model        | Secret = authorization     | Dual-layer protection   |

### Why Domain Separator in recipientHash?

```
recipientHash = sha256(
    "OBSIDION_BRIDGE\0" ||  // Protocol identifier
    chainId ||              // Prevents cross-chain replay
    portal ||               // Binds to specific portal/token
    recipient ||            // L2 destination
    derivationIndex         // EOA derivation index (nonce)
)
```

| Field               | Prevents                                                  |
| ------------------- | --------------------------------------------------------- |
| `OBSIDION_BRIDGE\0` | Collision with other protocols using similar patterns     |
| `chainId`           | Replay attacks across L1 networks (mainnet ↔ testnet)     |
| `portal`            | Collision across different token portals                  |
| `recipient`         | Ties message to specific L2 user                          |
| `derivationIndex`   | Ties to specific L1 EOA (used as nonce for unlinkability) |

### Why Mutable Config in L2 Bridge?

The L2 bridge uses `PublicMutable` for config to break a circular deployment dependency:

```
Problem (with immutable config):
  Token needs bridge address (for minter)
  Bridge needs token address (in config)
  → Chicken and egg!

Solution:
  1. Deploy bridge with token = ZERO
  2. Deploy token with bridge as minter
  3. Call bridge.set_token(tokenAddress)
```

---

## Comparison: Obsidion vs Traditional Bridges

This section compares Obsidion's NO_SECRET relayer-assisted model with traditional secret-based
bridges (like standard Aztec TokenPortal or Holonym-style bridges).

### Privacy & Security Dimensions

| Aspect                     | Obsidion (NO_SECRET)    | Traditional (Secret-based)     |
| -------------------------- | ----------------------- | ------------------------------ |
| **Who knows recipient?**   | Relayer (trusted party) | Only user                      |
| **Who knows amount?**      | Relayer + L1 observers  | L1 observers                   |
| **L1 deposit linkability** | Linkable if same EOA    | Unlinkable (different secrets) |
| **L1→L2 correlation**      | Relayer can correlate   | Only user can correlate        |
| **recipientHash on L1**    | Hidden (can't reverse)  | N/A (uses secretHash instead)  |

### UX & Operational Dimensions

| Aspect                         | Obsidion (NO_SECRET) | Traditional (Secret-based)                  |
| ------------------------------ | -------------------- | ------------------------------------------- |
| **Secret management**          | None                 | Generate, store, backup, never lose         |
| **Claim process**              | Automatic (relayer)  | Manual (user)                               |
| **User must be online?**       | No (after setup)     | Yes (to generate secretHash, then to claim) |
| **Gas costs**                  | Sponsored (L1 + L2)  | User pays                                   |
| **Deposit-to-balance latency** | Fast (automated)     | Variable (user-dependent)                   |

### Risk & Trust Dimensions

| Aspect                      | Obsidion (NO_SECRET)                       | Traditional (Secret-based)           |
| --------------------------- | ------------------------------------------ | ------------------------------------ |
| **Trust assumption**        | Relayer won't censor/delay (can't steal)   | Trust no one (self-custody)          |
| **Funds at risk if...**     | Relayer offline → stuck (recoverable)      | Secret lost → **funds lost forever** |
| **Frontrunning protection** | Dual-layer (l2Actor + contentHash)         | Secret (only holder claims)          |
| **Recovery**                | User has L1 key + can derive recipientHash | User has secret → always works       |
| **MEV exposure**            | Lower (relayer controls timing)            | Higher (user-submitted claim)        |

### Additional Considerations

**Censorship resistance:**

- Obsidion: Relayer could censor/delay claims (but funds aren't lost)
- Traditional: User has full control, no censorship possible

**Auditability:**

- Obsidion: Relayer can audit all flows (for compliance if needed)
- Traditional: Fully anonymous (harder for compliance)

**Scalability:**

- Obsidion: Relayer is bottleneck but can batch/optimize
- Traditional: Each user independent, no bottleneck

**Wallet requirements:**

- Obsidion: Any wallet can send to deposit address (even CEX withdrawals!)
- Traditional: Wallet must support secret generation + Aztec claiming

**Best Practice**: Generate a new deposit address (increment derivation index) for each deposit to
maximize privacy and reduce L1 linkability.

---

## Future Improvements

### 1. One-Click Withdrawals (L2→L1)

Extend the relayer to handle L2→L1 withdrawals using the existing `caller_on_l1 = 0x0` pattern in
Aztec bridges. User signs one L2 tx; relayer handles L1 execution after proving.

### 2. Multi-Token Support

Add `sweepMany()` to batch multiple token sweeps in a single transaction.

### 3. Stealth Accounts

For maximum privacy, bridge to a stealth L2 account (same secret key, different salt), then transfer
privately to main account. Breaks recipientHash linkability across deposits.

### 4. CREATE2-Based Single Signature

Deploy per-user minimal proxies at deterministic addresses derived from init params. This allows
combining both signatures into one:

- User signs 7702 auth for `CREATE2(hash(recipientHash, portal, token))`
- If relayer changes params → different address → signature invalid

### 5. Rate Limiting & Anti-Abuse

- Per-user limits on EOA setups
- Minimum deposit thresholds
- Gas price circuit breakers
- Token allowlists

### 6. Deposit From EVM L2s (Auto-Sweep → Bridge to L1 → Aztec)

Extend the relayer + EIP-7702 “delegated EOA” pattern to supported **EVM L2s** (starting with
Arbitrum/Base): users send funds to the **same deposit address** on L2, the L2 relayer auto-sweeps
to bridge **L2→L1** back to that same address, and then the existing L1 relayer completes the
L1→Aztec flow.

See `DEPOSIT-FROM-L2.md`.

---

## Repository Structure

```
obsidion-wallet/
├── packages/
│   ├── l1-bridge/                    # L1 bridge infrastructure
│   │   ├── contracts/
│   │   │   ├── BridgePolicy.sol      # EIP-7702 delegation
│   │   │   ├── ObsidionTokenPortal.sol
│   │   │   └── interfaces/
│   │   └── src/
│   │       ├── BridgeManager.ts      # L1 operation utilities
│   │       ├── derivation.ts         # L1 key derivation
│   │       └── hash.ts               # recipientHash computation
│   │
│   ├── aztec-contracts/
│   │   ├── contracts/
│   │   │   └── token_bridge/         # L2 bridge contract (Noir)
│   │   │       ├── src/main.nr
│   │   │       └── src/content_hash.nr
│   │   └── src/artifacts/            # Generated TypeScript
│   │
│   ├── backend/
│   │   └── bridge-relayer/           # Relayer service
│   │       ├── src/
│   │       │   ├── BridgeService.ts  # Main orchestrator
│   │       │   └── L2Claimer.ts      # L2 claim logic
│   │       └── test/
│   │           └── bridge.test.ts    # E2E integration tests
│   │
│   └── docs/bridge/                  # This documentation
│       ├── README.md
│       └── PLAN.md
```

---

## Running Tests

```bash
# Start Aztec sandbox with Prague EVM (EIP-7702 support)
aztec start --local-network

# Run E2E bridge tests
cd packages/backend/bridge-relayer
pnpm test
```

The E2E test covers:

1. L1 contract deployment (BridgePolicy, TokenPortal, TestERC20)
2. L2 contract deployment (TokenBridge, Token)
3. EOA setup with EIP-7702 delegation
4. Token deposit and sweep
5. L2 claim and balance verification

---

## References

- [EIP-7702 Specification](https://eip7702.io/)
- [Aztec Documentation](https://docs.aztec.network/)
- [Aztec Cross-Chain Messaging](https://docs.aztec.network/aztec/concepts/communication/cross_chain_calls)
