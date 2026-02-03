# Plan Doc: CEX-style L1 Deposit Addresses for Aztec Wallet Using EIP-7702

## Goals

Deliver a centralized-exchange-like UX for bridging funds from Ethereum L1 into an Aztec mobile
wallet:

1. User creates an Aztec wallet in the mobile app.
2. App shows a **permanent L1 deposit address**.
3. User sends ETH/ERC20 to that address (from anywhere).
4. Wallet UI automatically reflects the increased balance after bridging / claim.

Constraints:

- **No external browser bridge dapp** (no WalletConnect / Reown-based bridge flow).
- **No requirement for the user to pre-fund gas on the deposit address** (new users may have 0 ETH).
- Support **standard ERC20** bridging via Aztec **TokenPortal** pattern (no ERC-777 or variants).
- **No secret management** — use recipient-hash-based claim authorization instead.

---

## Key Idea

Use **EIP-7702** to turn a user's L1 EOA deposit address into a "smart account-like" address by
delegating its execution to a shared onchain implementation contract (the "policy" contract).

- The user's **EOA remains the deposit address** (permanent per index).
- The EOA "runs code" via 7702 delegation, allowing it to:

  - execute `approve()` + `TokenPortal.depositToAztec*()` logic
  - enforce "bridge-only" restrictions (targeted calldata + allowlists)

- A **relayer** submits transactions and **sponsors gas**:

  - including the _first_ delegation transaction (the user has 0 ETH and still works)
  - all future "sweep" transactions as deposits arrive

### Why this fits TokenPortal

TokenPortal pulls ERC20 funds using:

```solidity
underlying.safeTransferFrom(msg.sender, address(this), _amount);
```

So the "msg.sender" must be the actual token holder address (deposit address). With 7702 delegation:

- the relayer sends the tx
- but the delegated code executes **in the context of the EOA**, so the portal sees
  `msg.sender == userDepositEOA` and can `transferFrom` correctly.

---

## NO_SECRET Design: Recipient-Hash Authorization

Instead of using secrets for L1→L2 message claim authorization, we use a **recipient hash check** in
a custom L2 token bridge contract. This eliminates secret management complexity while maintaining
security through dual protection layers.

### How it works

**L1 Side (TokenPortal):**

```solidity
// Instead of passing recipient address, pass hash of recipient
function depositToAztec(bytes32 recipientHash, uint256 amount) {
    // recipientHash = sha256(recipient, nonce) computed off-chain
    // Content hash follows Aztec pattern: sha256ToField(selector || args)
    bytes32 contentHash = Hash.sha256ToField(
        abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount)
    );

    // Use a constant known secret (e.g., 0)
    // L2 will pass secret=0 to consume_l1_to_l2_message, which internally computes hash(0)
    bytes32 secretHash = CONSTANT_SECRET_HASH; // sha256ToField(abi.encode(0))

    // Message is bound to our L2 token bridge contract
    inbox.sendL2Message(L2_TOKEN_BRIDGE, contentHash, secretHash);
}
```

**L2 Side (Custom Token Bridge):**

```noir
fn claim(recipient: AztecAddress, amount: u128, nonce: Field, message_leaf_index: Field) {
    // Compute recipientHash using sha256 (must match L1 computation)
    let recipient_hash = compute_recipient_hash(recipient, nonce); // sha256(recipient, nonce)

    // Content hash follows Aztec pattern: sha256_to_field(selector || args)
    let content_hash = get_claim_content_hash(recipient_hash, amount);

    // Constant secret known to everyone - protocol computes hash(secret) internally
    let secret = 0;

    // Consume message - protected by dual security layers (see below)
    context.consume_l1_to_l2_message(content_hash, secret, portal_address, message_leaf_index);

    // Mint to the specified recipient
    _mint_to_private(recipient, amount);
}
```

### Why this is secure: Dual Protection Layers

The NO_SECRET design uses a publicly known constant secret (`secret = 0`). This raises an important
security question: **Can an attacker steal or grief bridged funds?**

**Answer: NO** — The design is protected by two independent security layers.

#### Layer 1: L2 Contract Binding (Aztec Protocol)

When L1 sends a message via `inbox.sendL2Message(l2Actor, ...)`, the message is **bound to a
specific L2 contract** (`l2Actor`). The Aztec protocol enforces that only the designated L2 contract
can consume that message.

```
L1 Message Structure:
┌─────────────────────────────────────────┐
│ L2Actor: 0xABC...  (our token bridge)   │  ← Message bound to this contract
│ contentHash: hash(recipientHash, amt)   │
│ secretHash: hash(0)                     │
└─────────────────────────────────────────┘
```

**Attack blocked**: If an attacker deploys their own contract and tries to call
`consume_l1_to_l2_message`, the Aztec protocol rejects it because
`attacker_contract ≠ L2_TOKEN_BRIDGE`.

#### Layer 2: Recipient Verification (Our Contract Logic)

Even if someone calls our legitimate L2 token bridge contract, the `claim()` function computes
`contentHash` based on `msg_sender`. Only the intended recipient produces a matching hash.

```
Claim Logic:
┌─────────────────────────────────────────┐
│ msg_sender = CALLER                     │
│ computed_hash = hash(hash(CALLER), amt) │
│                                         │
│ L1 stored: hash(hash(VICTIM), amount)   │
│                                         │
│ If CALLER ≠ VICTIM:                     │
│   computed_hash ≠ L1_stored_hash        │
│   → Message consumption FAILS           │
└─────────────────────────────────────────┘
```

**Attack blocked**: Attacker calls `token_bridge.claim()` → their `msg_sender` produces wrong
`contentHash` → no matching L1 message exists → transaction reverts.

#### Security Analysis: Attack Scenarios

| Attack                              | Result     | Why it fails                                         |
| ----------------------------------- | ---------- | ---------------------------------------------------- |
| Steal via attacker's own contract   | ❌ Blocked | Layer 1: Attacker contract ≠ `L2Actor` in message    |
| Steal via our token bridge contract | ❌ Blocked | Layer 2: `contentHash` mismatch (wrong `msg_sender`) |
| Grief via attacker's own contract   | ❌ Blocked | Layer 1: Attacker contract ≠ `L2Actor` in message    |
| Grief via our token bridge contract | ❌ Blocked | Layer 2: `contentHash` mismatch (wrong `msg_sender`) |

#### Visual Security Flow

```
                    L1 Message Created
                           │
                           ▼
              ┌────────────────────────┐
              │  L2Actor = TokenBridge │
              │  contentHash = H(H(V),a)│
              │  secretHash = H(0)     │
              └────────────────────────┘
                           │
         ┌─────────────────┴─────────────────┐
         │                                   │
         ▼                                   ▼
   Attacker's Contract                 TokenBridge.claim()
         │                                   │
         ▼                                   ▼
   ┌─────────────┐                  ┌─────────────────────┐
   │ LAYER 1     │                  │ Protocol Check: OK  │
   │ Protocol    │                  │ (caller = L2Actor)  │
   │ Check:      │                  └─────────────────────┘
   │ caller ≠    │                           │
   │ L2Actor     │                           ▼
   └─────────────┘                  ┌─────────────────────┐
         │                          │ LAYER 2             │
         ▼                          │ Compute contentHash │
   ❌ REJECTED                      │ from msg_sender     │
                                    └─────────────────────┘
                                             │
                              ┌──────────────┴──────────────┐
                              │                             │
                              ▼                             ▼
                      msg_sender = Victim          msg_sender = Attacker
                              │                             │
                              ▼                             ▼
                      H(H(Victim),a) =              H(H(Attacker),a) ≠
                      H(H(V),a) ✓                   H(H(V),a) ✗
                              │                             │
                              ▼                             ▼
                      ✅ MINT TOKENS               ❌ REJECTED
```

### Benefits over secret-based approach

| Aspect               | Secret-based                     | Recipient-hash (NO_SECRET)           |
| -------------------- | -------------------------------- | ------------------------------------ |
| Wallet must store    | `secret` per deposit             | Nothing extra                        |
| Relayer coordination | Wallet must provide `secretHash` | None — relayer knows `recipientHash` |
| Wallet online needed | Yes (to generate secret)         | No — claim anytime                   |
| Claim flexibility    | Anyone with secret can claim     | Only intended recipient can claim    |
| Implementation       | Complex secret lifecycle         | Simple deterministic flow            |
| Security             | Secret = authorization           | Dual-layer protection                |

---

## Actors & Components

### 1) Mobile Wallet (Client)

Responsibilities:

- Create/manage the Aztec wallet.
- Derive the user's **L1 deposit EOA(s)** (secp256k1) via index-based derivation:

  - L2 secret key → mnemonic (via KDF) → L1 private keys at index 0, 1, 2, ...
  - Multiple deposit addresses allow privacy: user can generate fresh addresses to break L1
    linkability.

- Compute `recipientHash = hash(aztecAddress)` for bridge initialization.
- Claim bridged funds on L2 (no secrets needed).

### 2) L1 Deposit EOA (Per User, Per Index)

- A permanent address displayed to the user (can generate multiple by incrementing index).
- Holds ERC20 balances from user deposits.
- Has **no ETH requirement** for gas.
- Delegates to the shared policy contract using EIP-7702.
- Stores per-user configuration in its own storage (recipientHash, initialization flag).

**Privacy note**: Users can create multiple L1 deposit addresses (by index) to avoid all deposits
being linkable to a single L1 identity.

### 3) L2 Stealth Deposit Account (Optional Privacy Enhancement)

The NO_SECRET design hides the recipient on L1 (only hash is visible). However, if the same
`recipientHash` is used across multiple deposits, they become linkable on L1.

**For enhanced privacy** (optional, not required for MVP):

- Create a **stealth Aztec account** per deposit or per L1 EOA:

  - Same secret key as main account, but with different salt (e.g., salt=2, 3, ...)
  - Obsidion accounts can be created for free (no on-chain deployment until first tx)

- Bridge flow with stealth:

  1. L1 deposit → bridge to stealth account (unique `recipientHash` per stealth)
  2. Stealth account claims + transfers privately to main account (single batched tx)

- This breaks `recipientHash` linkability across deposits.

**MVP simplification**: For MVP, bridge directly to main account. Stealth accounts are a future
privacy enhancement.

### Recommended Privacy Pattern: 1 EOA per Deposit

For optimal privacy, we recommend users generate a **new deposit EOA for each deposit**. This ensures
each deposit uses a unique `recipientHash`, making deposits unlinkable on L1.

**Key insight**: The EOA derivation index IS the nonce for `recipientHash`:

```
L1 Mnemonic (derived from L2 secret key)
    │
    ├── EOA[0] → recipientHash[0] = sha256(DOMAIN || l2Address || 0)
    ├── EOA[1] → recipientHash[1] = sha256(DOMAIN || l2Address || 1)
    ├── EOA[2] → recipientHash[2] = sha256(DOMAIN || l2Address || 2)
    └── ...
```

**Domain Separator for Collision Resistance**:

The `recipientHash` includes a domain separator to prevent cross-chain/cross-protocol collisions:

```solidity
// L1 (Solidity)
bytes32 recipientHash = Hash.sha256ToField(
    abi.encodePacked(
        bytes16("OBSIDION_BRIDGE"),    // Protocol identifier (prevents collision with other protocols)
        uint64(block.chainid),          // L1 chain ID (1=mainnet, 11155111=sepolia)
        address(portal),                // Portal address (implicitly binds token + L2 bridge)
        bytes32(l2Recipient),           // Aztec recipient address
        uint64(derivationIndex)         // EOA derivation index (nonce)
    )
);
```

```noir
// L2 (Noir) - must match exactly
fn compute_recipient_hash(
    portal: EthAddress,
    recipient: AztecAddress,
    nonce: u64,
    l1_chain_id: u64
) -> Field {
    let mut preimage: [u8; 82] = [0; 82];  // 16 + 8 + 20 + 32 + 6 bytes
    
    // "OBSIDION_BRIDGE" as bytes16
    let magic = "OBSIDION_BRIDGE".as_bytes();
    for i in 0..16 { preimage[i] = magic[i]; }
    
    // l1_chain_id as uint64 (big-endian)
    let chain_bytes = l1_chain_id.to_be_bytes::<8>();
    for i in 0..8 { preimage[16 + i] = chain_bytes[i]; }
    
    // portal address (20 bytes)
    let portal_bytes = portal.to_field().to_be_bytes::<32>();
    for i in 0..20 { preimage[24 + i] = portal_bytes[12 + i]; }
    
    // recipient (32 bytes)
    let recipient_bytes = recipient.to_field().to_be_bytes::<32>();
    for i in 0..32 { preimage[44 + i] = recipient_bytes[i]; }
    
    // nonce as uint64 (big-endian)
    let nonce_bytes = nonce.to_be_bytes::<8>();
    for i in 0..8 { preimage[76 + i] = nonce_bytes[i]; }
    
    sha256_to_field(preimage)
}
```

**What each field prevents**:

| Field | Prevents |
|-------|----------|
| `OBSIDION_BRIDGE` | Collision with other protocols using similar patterns |
| `l1_chain_id` | Replay on different L1 networks (mainnet ↔ testnet) |
| `portal` | Collision across portals (implicitly binds token + L2 bridge) |
| `l2Recipient` | Ties to specific user |
| `derivationIndex` | Ties to specific EOA |

**Permissive Reuse Policy**: The `BridgePolicy` contract does NOT enforce single-use. If a user
deposits to the same EOA multiple times:

- All deposits are swept successfully (funds never stuck)
- All deposits use the same `recipientHash` (linkable on L1)
- The L2 recipient is still hidden (only hash is visible)

This is similar to Bitcoin address reuse: it works, but reduces privacy.

**Privacy comparison**:

| Usage Pattern | Privacy | Funds Safety |
|---------------|---------|--------------|
| New EOA per deposit | ✅ Full (unlinkable) | ✅ Safe |
| Reuse same EOA | ⚠️ Linkable on L1 | ✅ Safe |

**UX Guidance**: Wallet should display clear messaging:

```
┌─────────────────────────────────────────────────────────────┐
│ 🔒 Privacy Recommendation                                   │
│                                                             │
│ For maximum privacy, use a new deposit address for each     │
│ deposit. Reusing an address still works but makes your      │
│ deposits linkable to the same recipient.                    │
│                                                             │
│ [Generate New Address]  [Use Previous Address]              │
└─────────────────────────────────────────────────────────────┘
```

### 4) EIP-7702 Policy / Delegation Implementation (Singleton Contract)

A single onchain contract used by many EOAs via delegation. Properties:

- "Bridge-only" logic:

  - only allow calling allowlisted TokenPortal(s)
  - only allow specific portal functions (e.g. `depositToAztec`)
  - only allow the locked `recipientHash`

- Per-user state stored in **EOA storage**:

  - `recipientHash: bytes32` (hash of Aztec recipient address)
  - `initialized: bool`

### 5) Relayer (Wallet Provider Infrastructure)

Responsibilities:

- Watch deposits to user deposit EOAs:

  - ERC20 `Transfer` events to deposit EOA address (standard event indexing)
  - Optional thresholding (ignore dust)

- Submit transactions to L1 and pay gas:

  - initial delegation install (type 0x04 with authorization_list)
  - periodic sweeps (approve+deposit for any tokens held)
  - compute nonce from incoming deposit tx hash for each sweep

- **Execute L2 claims (permissionless)**:

  - Call `claim(recipient, amount, nonce, index)` on L2 token bridge
  - Requires user's **CompleteAddress** (public keys) for note encryption
  - Stored during initial registration

- Provide wallet UI with:

  - deposit detection state
  - bridging status (pending/sweeping/claiming/claimed)

**Data stored per user**:

- L1 EOA address(es)
- Aztec recipient address
- **CompleteAddress** (public keys for note encryption)
- Deposit history with nonces

**Note**: Relayer needs CompleteAddress (public keys only, not secrets) to create encrypted notes
for the user during L2 claim.

---

## End-to-End Flows

### Flow A: User Onboarding (No User ETH)

Goal: user obtains permanent deposit address ready for future sponsored sweeps + automatic L2
claims.

1. Mobile wallet creates Aztec wallet + derives L1 deposit EOA (index 0).
2. Wallet computes `recipientHash = hash(aztecAddress)`.
3. App asks user to sign a **7702 authorization** (offchain signature):

   - "Authorize delegation of my EOA to PolicyContract on Ethereum mainnet"
   - includes chainId + nonce as defined by EIP-7702.

4. Wallet sends to backend relayer:

   - Signed 7702 authorization
   - `recipientHash`
   - **CompleteAddress** (public keys for L2 note encryption)

5. Relayer stores user data and broadcasts a type `0x04` tx containing:

   - `authorization_list` (user signature)
   - `to = userDepositEOA`
   - `data = initRecipientHash(recipientHash)`

6. Result: deposit EOA is delegated to PolicyContract, recipientHash is locked, and relayer is ready
   to auto-claim on L2.

Notes:

- This tx is **fully sponsored**: user deposit EOA has 0 ETH and it still works.
- Delegation write happens before execution, so a single tx can both install delegation and
  initialize.
- **CompleteAddress** enables relayer to create encrypted notes for the user during L2 claim.

### Flow B: User Deposits ERC20 to Deposit Address

Goal: user sends tokens to the deposit EOA.

1. User sends ERC20 transfer to deposit EOA.
2. Relayer detects deposit via **Transfer event indexing**.
3. Relayer sends a sponsored tx that calls deposit EOA:

   - `to = userDepositEOA`
   - `data = sweepToAztec(portal)`

4. Delegated policy code executes "as EOA":

   - read `recipientHash` from EOA storage (fixed at init, includes domain separator)
   - determine token via `portal.underlying()`
   - `amt = token.balanceOf(EOA)`
   - `approve(portal, amt)`
   - `portal.depositToAztec(recipientHash, amt)`

5. TokenPortal emits `DepositToAztec(recipientHash, amount, key, index)`.
6. Relayer stores `{eoaDerivationIndex, messageLeafIndex}` for L2 claim.

**Notes**:
- The `recipientHash` is pre-committed at init time using the EOA's derivation index as nonce
- Relayer cannot modify the recipientHash (fixed in EOA storage, protected by user signature at init)
- Multiple deposits to the same EOA are allowed but linkable (see Privacy Pattern section)

### Flow C: Claim on Aztec L2 (Automatic via Relayer)

Goal: user's wallet reflects final balance on Aztec — **automatically, no user action**.

Inputs (all known to relayer):

- `recipient` (user's Aztec address)
- `amount` (from portal event)
- `nonce` (computed from incoming deposit tx hash)
- `message_leaf_index` (from portal event)
- `CompleteAddress` (stored during onboarding)

Process:

1. Relayer calls the L2 token bridge's claim function:

   ```noir
   token_bridge.claim(recipient, amount, nonce, message_leaf_index)
   ```

2. L2 contract:

   - Computes `recipientHash = hash(recipient, nonce)`
   - Builds `content_hash` using `recipientHash` + `amount`
   - Consumes L1→L2 message (fails if recipient/nonce doesn't match)
   - Mints tokens to `recipient`

3. Balance increases on user's Aztec account automatically.

**Zero-action UX**: User deposits to L1 → balance appears on L2. No manual claim required.

**Security**: Permissionless claim is safe because `contentHash` verification ensures only the
correct recipient receives funds (see Dual Protection Layers above).

---

## Permissionless Claim: Zero-Action L2 UX

### Goal

Achieve the ideal UX where users just send funds to L1 address and automatically see the increased
L2 balance — **no manual claim action required**.

### Approach: Relayer Claims on Behalf of User

Instead of requiring the user to call `claim()` themselves, the relayer can call the claim function
specifying the recipient:

```noir
// L2 Token Bridge - Permissionless claim
#[external("private")]
fn claim(
    recipient: AztecAddress,  // Explicit recipient parameter
    amount: u128,
    nonce: Field,             // Blinding factor for privacy (see below)
    message_leaf_index: Field,
) {
    // recipientHash computed from recipient + nonce using sha256 (matches L1)
    let recipient_hash = compute_recipient_hash(recipient, nonce); // sha256(recipient, nonce)
    let content_hash = get_claim_content_hash(recipient_hash, amount);

    context.consume_l1_to_l2_message(
        content_hash,
        CONSTANT_SECRET,  // = 0
        self.portal_address,
        message_leaf_index
    );

    // Mint to the specified recipient (not msg_sender)
    self._mint_to_private(recipient, amount);
}
```

**Security**: This is secure because:

1. **Layer 1 (Protocol)**: Only our L2 bridge contract can consume these messages
2. **Layer 2 (Logic)**: `contentHash` includes `recipientHash`, so minting to wrong address fails

### Requirement: Recipient's CompleteAddress

For the relayer to create encrypted notes for the user, the relayer's PXE needs the user's
**CompleteAddress** (public keys for note encryption and tagging):

```
CompleteAddress includes:
├── address (AztecAddress)
├── publicKeys
│   ├── masterNullifierPublicKey
│   ├── masterIncomingViewingPublicKey  ← Needed for note encryption
│   ├── masterOutgoingViewingPublicKey
│   └── masterTaggingPublicKey          ← Needed for note discovery
└── partialAddress
```

**Important**: This is NOT sensitive data — these are public keys, not private keys.

### Updated Onboarding Flow

```
Initial Setup (one-time):
1. User creates Aztec account
2. User signs EIP-7702 authorization
3. User sends to relayer:
   - 7702 authorization
   - recipientHash (for L1 portal initialization)
   - CompleteAddress (for L2 note encryption)  ← NEW
4. Relayer stores CompleteAddress for this user

Future Deposits (fully automatic):
1. User deposits ERC20 to L1 EOA
2. Relayer detects deposit, computes nonce from deposit tx hash
3. Relayer sweeps to portal with hash(recipient, nonce)
4. Relayer calls L2 claim(recipient, amount, nonce, index)
5. User's balance increases automatically — NO USER ACTION!
```

### Privacy Comparison

| Approach                   | Relayer Needs                                       | Privacy Impact                      |
| -------------------------- | --------------------------------------------------- | ----------------------------------- |
| **User claims themselves** | Nothing                                             | Best privacy (user in full control) |
| **Delegation module**      | Private notes (`is_initialized`, `enabled_modules`) | Leaky — server knows account state  |
| **Permissionless claim**   | CompleteAddress (public keys only)                  | Minimal — just public key info      |

---

## Privacy Enhancement: Blinding Nonce

### The Linkability Problem

If the same `recipientHash` is used for multiple deposits, observers can link them:

```
Deposit 1: EOA_A → recipientHash_X → 100 USDC
Deposit 2: EOA_B → recipientHash_X → 50 USDC   ← Same hash! Linked!
Conclusion: Both deposits go to same L2 recipient
```

Even with different L1 EOAs (for L1 unlinkability), the L2 recipientHash reveals they're the same
recipient.

### Solution: Nonce-Blinded Recipient Hash

Add a **nonce** (blinding factor) to the recipient hash:

```
recipientHash = hash(recipient, nonce)
```

Different nonces produce different hashes, breaking linkability while maintaining the same
recipient:

```
Deposit 1: recipientHash_1 = hash(alice, nonce_1) = 0xabc...
Deposit 2: recipientHash_2 = hash(alice, nonce_2) = 0xdef...  ← Different!

Observer sees two different hashes → Cannot link!

L2 Claims:
├── claim(alice, amount_1, nonce_1, index_1) → mint to alice ✓
├── claim(alice, amount_2, nonce_2, index_2) → mint to alice ✓
└── Both deposits go to SAME account, but hashes are unlinkable!
```

### Nonce Derivation

**Source**: `nonce = hash(incoming_deposit_tx_hash)`

The nonce is derived from the **incoming deposit transaction hash** (the user's transfer TO the L1
EOA, not the relayer's sweep).

```
Timeline:
1. User sends ERC20 to L1 EOA
   └── incoming_deposit_tx_hash = 0x123...  ← Known here!

2. Relayer detects deposit
   └── nonce = hash(incoming_deposit_tx_hash)  ← Computed here!

3. Relayer constructs sweep tx
   └── recipientHash = hash(recipient, nonce)  ← Used here!

4. Relayer sends sweep to portal
   └── L1 message contains: recipientHash, amount

5. Relayer calls L2 claim
   └── claim(recipient, amount, nonce, index)  ← Nonce passed here!
```

**Why this works**:

- Nonce is known before sweep construction (no circular dependency)
- Unique per deposit (each incoming transfer has different tx hash)
- Deterministic (relayer can always recompute from deposit records)
- No extra storage needed

### Updated Contract Logic

**L1 ObsidionTokenPortal.sol:**

```solidity
// recipientHash now includes nonce, computed off-chain by relayer
// recipientHash = sha256(recipient, nonce) where nonce = keccak256(incoming_deposit_tx_hash)
function depositToAztec(bytes32 recipientHash, uint256 amount) external returns (bytes32, uint256) {
    // contentHash follows Aztec pattern: sha256ToField(selector || args)
    bytes32 contentHash = Hash.sha256ToField(
        abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount)
    );
    // ... rest unchanged
}
```

**L2 TokenBridge.nr:**

```noir
#[external("private")]
fn claim(
    recipient: AztecAddress,
    amount: u128,
    nonce: Field,  // Blinding factor derived from L1 deposit tx hash
    message_leaf_index: Field,
) {
    // Hash includes nonce for unlinkability - uses sha256 to match L1
    let recipient_hash = compute_recipient_hash(recipient, nonce); // sha256(recipient, nonce)
    let content_hash = get_claim_content_hash(recipient_hash, amount);

    context.consume_l1_to_l2_message(
        content_hash,
        CONSTANT_SECRET,  // = 0
        self.portal_address,
        message_leaf_index
    );

    self._mint_to_private(recipient, amount);
}
```

### Security Analysis

| Attack                              | Blocked By                                                         |
| ----------------------------------- | ------------------------------------------------------------------ |
| Attacker guesses recipient          | Must find `r` where `hash(r, nonce) == recipientHash` — infeasible |
| Attacker replays nonce              | Each deposit has unique nonce (from unique deposit tx)             |
| Link deposits via recipientHash     | Different nonces → different hashes → unlinkable                   |
| Attacker claims for wrong recipient | `contentHash` mismatch → L1→L2 message consumption fails           |

### Privacy Model (Updated)

| Layer                                | Privacy Level | Notes                                    |
| ------------------------------------ | ------------- | ---------------------------------------- |
| L1 deposits to same EOA              | Linkable      | Unavoidable; mitigate with multiple EOAs |
| L1 deposits across EOAs              | Unlinkable    | Different addresses                      |
| L1→L2 recipientHash (same recipient) | Unlinkable    | Nonce blinding breaks correlation        |
| L2 claim                             | Private       | Private execution                        |
| L2 balance                           | Private       | Standard Aztec privacy                   |

---

## Contract Design Requirements

### L1: Policy Contract (EIP-7702 Delegation)

**Must-haves:**

1. **RecipientHash lock**

   - One-time `initRecipientHash(bytes32 recipientHash)`
   - stored in EOA storage; cannot be changed

2. **Bridge-only restriction**

   - Only allow calling allowlisted TokenPortal(s)
   - Only allow `depositToAztec` function
   - Always use stored `recipientHash`

3. **Portal verification (Allowlist)**

   - Maintain explicit allowlist of trusted portal addresses
   - `mapping(address => bool) public allowedPortals`
   - Admin can add/remove portals

4. **Full-balance sweeps**

   - simplest: sweep entire `balanceOf(EOA)` each time
   - avoids partial logic and reduces manipulation surface

---

## EIP-7702 Deep Dive: How Delegation Works

This section provides implementation details for the EIP-7702 delegation mechanism.

### How EIP-7702 Delegation Works

EIP-7702 introduces a new transaction type (`0x04`) that allows EOAs to "set their code" by
delegating to an existing contract. Key mechanics:

```
┌─────────────────────────────────────────────────────────────────┐
│ EOA Storage Before Delegation                                    │
├─────────────────────────────────────────────────────────────────┤
│ code: (empty)                                                    │
│ nonce: 0                                                         │
│ balance: 0                                                       │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼  Type 0x04 tx with authorization
┌─────────────────────────────────────────────────────────────────┐
│ EOA Storage After Delegation                                     │
├─────────────────────────────────────────────────────────────────┤
│ code: 0xef0100 || PolicyContractAddress  (23 bytes)              │
│ nonce: 1                                                         │
│ balance: 0                                                       │
│ storage[slot0]: recipientHash  ← Per-EOA storage!                │
│ storage[slot1]: initialized = true                               │
└─────────────────────────────────────────────────────────────────┘
```

**Critical insight**: When code executes via delegation:

- `msg.sender` = EOA address (the delegating account)
- `address(this)` = EOA address
- Storage reads/writes go to **EOA's storage**, not the policy contract's storage

### Authorization Tuple Structure

The user signs an authorization tuple (off-chain):

```
authorization = [chain_id, address, nonce, y_parity, r, s]

Where:
- chain_id: 0 (any chain) or specific chain ID (e.g., 1 for mainnet)
- address: PolicyContract address to delegate to
- nonce: Current nonce of the EOA (must match on-chain nonce)
- y_parity, r, s: ECDSA signature components
```

The signature is computed over:

```
msg = keccak256(0x05 || rlp([chain_id, address, nonce]))
```

### Type 0x04 Transaction Structure

```
TransactionPayload = rlp([
    chain_id,
    nonce,                      // Transaction nonce (different from auth nonce!)
    max_priority_fee_per_gas,
    max_fee_per_gas,
    gas_limit,
    destination,                // Can be the EOA itself for init
    value,
    data,                       // Calldata for init function
    access_list,
    authorization_list,         // [[chain_id, address, nonce, y_parity, r, s], ...]
    signature_y_parity,
    signature_r,
    signature_s
])
```

**Important**: The `authorization_list` is processed BEFORE execution begins. This means:

1. Delegation is set first
2. Then the `data` is executed against the (now delegated) EOA
3. So a single tx can both delegate AND initialize

### BridgePolicy.sol Implementation

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

interface IObsidionTokenPortal {
    function depositToAztec(bytes32 recipientHash, uint256 amount) external returns (bytes32, uint256);
    function underlying() external view returns (IERC20);
}

/**
 * @title BridgePolicy
 * @notice EIP-7702 delegation contract for Aztec bridge deposits
 * @dev This contract is deployed ONCE. Multiple EOAs delegate to this single instance.
 *      Each EOA has its own storage (recipientHash, initialized) via delegation.
 *
 * IMPORTANT: All storage in this contract is per-EOA, not shared!
 * When an EOA delegates to this contract:
 * - `address(this)` returns the EOA address
 * - Storage reads/writes go to the EOA's storage slots
 * - `msg.sender` is the EOA address when called via delegation
 */
contract BridgePolicy {
    using SafeERC20 for IERC20;

    // ============ Storage (Per-EOA via delegation) ============

    // Slot 0: Aztec recipient hash (locked after initialization)
    bytes32 public recipientHash;

    // Slot 1: Initialization flag
    bool public initialized;

    // ============ Shared State (On Policy Contract) ============
    // Note: These are stored in the POLICY CONTRACT's storage, not per-EOA
    // We use a different pattern to access shared state

    // Policy contract address (set at deployment)
    address public immutable policyAddress;

    // Admin for managing portal allowlist
    address public admin;

    // Allowlisted portals (stored in policy contract storage)
    mapping(address => bool) public allowedPortals;

    // ============ Constants ============

    // Domain separator magic: "OBSIDION_BRIDGE\0" (16 bytes)
    bytes16 private constant DOMAIN_MAGIC = bytes16("OBSIDION_BRIDGE");

    // ============ Errors ============

    error AlreadyInitialized();
    error NotInitialized();
    error PortalNotAllowed(address portal);
    error OnlyAdmin();
    error ZeroRecipientHash();
    error InvalidUserSignature();

    // ============ Events ============

    event Initialized(address indexed eoa, bytes32 recipientHash);
    event SweptToAztec(address indexed eoa, address indexed portal, uint256 amount, bytes32 recipientHash);
    event PortalAllowlistUpdated(address indexed portal, bool allowed);

    // ============ Constructor ============

    constructor(address _admin) {
        policyAddress = address(this);
        admin = _admin;
    }

    // ============ Modifiers ============

    modifier onlyAdmin() {
        // Must read admin from policy contract storage, not EOA storage
        if (msg.sender != BridgePolicy(policyAddress).admin()) {
            revert OnlyAdmin();
        }
        _;
    }

    // ============ Admin Functions ============

    /**
     * @notice Add or remove a portal from the allowlist
     * @dev Only callable by admin, modifies POLICY CONTRACT storage
     */
    function setPortalAllowed(address portal, bool allowed) external onlyAdmin {
        allowedPortals[portal] = allowed;
        emit PortalAllowlistUpdated(portal, allowed);
    }

    // ============ Helper Functions ============

    /**
     * @notice Compute recipientHash with domain separator for collision resistance
     * @dev Layout (84 bytes): DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || index(8)
     * @param _portal The TokenPortal address
     * @param _recipient The Aztec recipient address (bytes32)
     * @param _derivationIndex The EOA derivation index (used as nonce)
     * @return The recipientHash (Field-compatible, < 2^254)
     */
    function computeRecipientHash(
        address _portal,
        bytes32 _recipient,
        uint64 _derivationIndex
    ) public view returns (bytes32) {
        return Hash.sha256ToField(
            abi.encodePacked(
                DOMAIN_MAGIC,           // 16 bytes
                uint64(block.chainid),  // 8 bytes
                _portal,                // 20 bytes (auto-packed as address)
                _recipient,             // 32 bytes
                _derivationIndex        // 8 bytes
            )
        );
    }

    // ============ EOA Functions (Called via Delegation) ============

    /**
     * @notice Initialize the EOA with a locked recipient hash
     * @dev Called once during onboarding. Can be in same tx as delegation.
     *      Computes recipientHash internally from components (more secure than accepting pre-computed).
     *      Stores in EOA's storage (slot 0 and 1).
     *      SECURITY: Requires user signature over init params to prevent relayer substitution attack.
     * @param _recipient The Aztec recipient address (bytes32)
     * @param _derivationIndex The EOA derivation index (used as nonce in recipientHash)
     * @param _portal The TokenPortal address to use
     * @param _token The ERC20 token address
     * @param userSignature User's signature over (eoa, recipient, derivationIndex, portal, token)
     */
    function initRecipientHash(
        bytes32 _recipient,
        uint64 _derivationIndex,
        address _portal,
        address _token,
        bytes calldata userSignature
    ) external {
        // These read from EOA's storage (via delegation)
        if (initialized) {
            revert AlreadyInitialized();
        }
        if (_recipient == bytes32(0)) {
            revert ZeroRecipientHash();
        }

        // SECURITY: Verify user signed these exact parameters
        // This prevents relayer from substituting their own recipient/index
        bytes32 digest = keccak256(abi.encodePacked(
            address(this),      // EOA address (prevents replay to other EOAs)
            _recipient,
            _derivationIndex,
            _portal,
            _token
        ));
        
        address signer = ECDSA.recover(digest, userSignature);
        if (signer != address(this)) {
            revert InvalidUserSignature();
        }

        // Compute recipientHash internally (cannot be tampered by relayer)
        bytes32 _recipientHash = computeRecipientHash(_portal, _recipient, _derivationIndex);

        // Write to EOA's storage
        recipientHash = _recipientHash;
        initialized = true;

        emit Initialized(address(this), _recipientHash);
    }

    /**
     * @notice Sweep all tokens to Aztec via the portal
     * @dev Called by relayer. Executes in EOA's context via delegation.
     *      The portal sees msg.sender = EOA, so transferFrom works.
     *
     *      PERMISSIVE DESIGN: No hasSwept check - multiple deposits allowed.
     *      - If user deposits to same EOA multiple times, all deposits are swept
     *      - All deposits use the same recipientHash (linkable on L1)
     *      - For privacy, users should generate new EOA per deposit
     *      - Funds are NEVER stuck (no revert on second deposit)
     *
     * @param portal The TokenPortal to use (must be allowlisted)
     */
    function sweepToAztec(address portal) external {
        // Verify EOA is initialized (reads from EOA storage)
        if (!initialized) {
            revert NotInitialized();
        }

        // Verify portal is allowlisted (reads from POLICY CONTRACT storage)
        if (!BridgePolicy(policyAddress).allowedPortals(portal)) {
            revert PortalNotAllowed(portal);
        }

        IObsidionTokenPortal tokenPortal = IObsidionTokenPortal(portal);
        IERC20 token = tokenPortal.underlying();

        // Get full balance of EOA (address(this) = EOA via delegation)
        uint256 amount = token.balanceOf(address(this));

        if (amount == 0) {
            return; // Nothing to sweep
        }

        // Approve portal to spend EOA's tokens
        // Safe approve pattern: reset to 0 first for tokens that require it
        token.forceApprove(portal, amount);

        // Call portal with stored recipientHash (fixed at init, cannot be changed)
        // msg.sender will be EOA, so transferFrom succeeds
        tokenPortal.depositToAztec(recipientHash, amount);

        emit SweptToAztec(address(this), portal, amount, recipientHash);
    }

    /**
     * @notice Check if a portal is allowed
     * @dev Reads from policy contract storage, not EOA storage
     */
    function isPortalAllowed(address portal) external view returns (bool) {
        return BridgePolicy(policyAddress).allowedPortals(portal);
    }

    // Accept ETH (for future ETH bridging support)
    receive() external payable {}
}
```

### TypeScript: Signing EIP-7702 Authorization

```typescript
import { keccak256, encodePacked, toRlp, toHex, Hex } from "viem"
import { secp256k1 } from "@noble/curves/secp256k1"

interface AuthorizationTuple {
  chainId: bigint
  address: Hex // Policy contract address
  nonce: bigint // EOA's current nonce
  yParity: number
  r: Hex
  s: Hex
}

/**
 * Sign an EIP-7702 authorization tuple
 * @param privateKey - EOA's private key
 * @param policyAddress - Address of the BridgePolicy contract
 * @param chainId - Chain ID (0 for any chain, or specific chain)
 * @param nonce - Current nonce of the EOA
 */
async function signAuthorization(
  privateKey: Hex,
  policyAddress: Hex,
  chainId: bigint,
  nonce: bigint,
): Promise<AuthorizationTuple> {
  // EIP-7702 magic byte
  const MAGIC = 0x05

  // Construct the message to sign
  // msg = keccak256(0x05 || rlp([chain_id, address, nonce]))
  const rlpEncoded = toRlp([toHex(chainId), policyAddress, toHex(nonce)])

  const message = keccak256(encodePacked(["uint8", "bytes"], [MAGIC, rlpEncoded]))

  // Sign with secp256k1
  const signature = secp256k1.sign(message.slice(2), privateKey.slice(2))

  return {
    chainId,
    address: policyAddress,
    nonce,
    yParity: signature.recovery,
    r: `0x${signature.r.toString(16).padStart(64, "0")}`,
    s: `0x${signature.s.toString(16).padStart(64, "0")}`,
  }
}

// Domain separator magic: "OBSIDION_BRIDGE\0" (16 bytes)
const DOMAIN_MAGIC = "OBSIDION_BRIDGE\0"

/**
 * Compute recipientHash with domain separator for collision resistance
 * Must match L1 BridgePolicy.computeRecipientHash() and L2 compute_recipient_hash()
 * 
 * Layout (84 bytes): DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || index(8)
 */
function computeRecipientHash(
  chainId: bigint,
  portal: Hex,
  recipient: Hex,  // Aztec address as bytes32
  derivationIndex: bigint,
): Hex {
  // Use sha256 and reduce to Field (same as Aztec's sha256ToField)
  const preimage = encodePacked(
    ["bytes16", "uint64", "address", "bytes32", "uint64"],
    [
      toHex(DOMAIN_MAGIC, { size: 16 }),
      chainId,
      portal,
      recipient,
      derivationIndex,
    ]
  )
  
  // sha256ToField: hash and ensure result < 2^254 (Aztec Field constraint)
  const hash = sha256(preimage)
  // Zero the top 2 bits to fit in Field
  const hashBytes = hexToBytes(hash)
  hashBytes[0] &= 0x3f  // Clear top 2 bits
  return bytesToHex(hashBytes)
}

/**
 * Sign init parameters to prevent relayer substitution attack
 * This is Signature 2 (in addition to the 7702 authorization)
 * 
 * Signs over: (eoaAddress, recipient, derivationIndex, portal, token)
 * Contract computes recipientHash internally from these components.
 */
async function signInitParams(
  privateKey: Hex,
  eoaAddress: Hex,
  recipient: Hex,           // L2 Aztec address as bytes32
  derivationIndex: bigint,  // EOA derivation index (nonce)
  portal: Hex,
  token: Hex,
): Promise<Hex> {
  // Pack the parameters exactly as the contract expects
  const message = keccak256(
    encodePacked(
      ["address", "bytes32", "uint64", "address", "address"],
      [eoaAddress, recipient, derivationIndex, portal, token]
    )
  )
  
  // Sign with secp256k1
  const signature = secp256k1.sign(message.slice(2), privateKey.slice(2))
  
  // Return signature in compact format (r || s || v)
  const r = signature.r.toString(16).padStart(64, "0")
  const s = signature.s.toString(16).padStart(64, "0")
  const v = (signature.recovery + 27).toString(16).padStart(2, "0")
  
  return `0x${r}${s}${v}` as Hex
}

/**
 * Build a type 0x04 transaction with authorization list
 */
function buildSetCodeTransaction(
  authorization: AuthorizationTuple,
  eoaAddress: Hex,
  initCalldata: Hex,
  gasParams: {
    maxFeePerGas: bigint
    maxPriorityFeePerGas: bigint
    gasLimit: bigint
  },
) {
  return {
    type: "0x04" as const,
    to: eoaAddress, // Call the EOA itself to run init
    data: initCalldata, // initRecipientHash(recipientHash, portal, token, userSig) calldata
    value: 0n,
    authorizationList: [authorization],
    ...gasParams,
  }
}

/**
 * Complete example: Setup deposit EOA with both signatures
 */
async function setupDepositEOA(
  privateKey: Hex,
  l2Address: Hex,         // Aztec address as bytes32
  derivationIndex: bigint,
  policyAddress: Hex,
  portal: Hex,
  token: Hex,
  chainId: bigint,        // L1 chain ID for domain separator
) {
  const eoaAddress = deriveEOAAddress(privateKey) // derives from private key
  
  // 1. Sign init params (Signature 2 - prevents relayer substitution)
  // Signs over raw components; contract computes recipientHash internally
  const initParamsSig = await signInitParams(
    privateKey,
    eoaAddress,
    l2Address,          // recipient (bytes32)
    derivationIndex,    // nonce (uint64)
    portal,
    token,
  )
  
  // 2. Sign 7702 authorization (Signature 1 - delegation)
  const nonce = await getEOANonce(eoaAddress)
  const authorization = await signAuthorization(
    privateKey,
    policyAddress,
    chainId,
    nonce,
  )
  
  // 3. Build init calldata with user signature
  // Contract will compute recipientHash = computeRecipientHash(portal, l2Address, derivationIndex)
  const initCalldata = encodeFunctionData({
    abi: bridgePolicyAbi,
    functionName: "initRecipientHash",
    args: [l2Address, derivationIndex, portal, token, initParamsSig],
  })
  
  // 4. Compute recipientHash client-side (for L2 claim reference)
  const recipientHash = computeRecipientHash(chainId, portal, l2Address, derivationIndex)
  
  // 5. Return both for relayer to broadcast
  return {
    authorization,
    initCalldata,
    eoaAddress,
    recipientHash,  // Include for L2 claim verification
  }
}
```

### Storage Considerations

**Per-EOA Storage** (via delegation):

```
EOA Storage Layout:
├── Slot 0: recipientHash (bytes32) - Locked Aztec recipient hash
├── Slot 1: initialized (bool) - Initialization flag
└── ... (unused)
```

**Policy Contract Storage** (shared):

```
Policy Contract Storage Layout:
├── Slot 0: policyAddress (immutable)
├── Slot 1: admin (address)
├── Slot 2+: allowedPortals mapping
└── ... (other admin state)
```

**Critical**: When reading shared state (like `allowedPortals`) from within a delegated call, we
must explicitly reference the policy contract: `BridgePolicy(policyAddress).allowedPortals(portal)`.
Otherwise, we'd read from the EOA's storage (which would be empty).

### Security Considerations for Policy Contract

1. **Initialization Front-Running**:

   - Risk: Attacker front-runs init with their own recipientHash
   - Mitigation: Include init in the same type 0x04 tx as delegation
   - The authorization is processed BEFORE execution, so atomicity is guaranteed

2. **Relayer Init Substitution Attack** (CRITICAL):

   - Risk: Relayer substitutes user's `recipientHash` with their own during init
   - The 7702 authorization only covers delegation, NOT init parameters
   - Malicious relayer could set `recipientHash = sha256(relayerL2Address, nonce)` and steal funds
   - **Mitigation**: User must sign init params separately (see Two-Signature Requirement below)

3. **Delegation Persistence**:

   - Even if the init call fails, the delegation persists
   - Ensure init logic is simple and unlikely to revert

4. **Storage Collision**:

   - If user later delegates to a different contract, storage may conflict
   - Use ERC-7201 namespaced storage for production

5. **Admin Key Security**:

   - Admin can add malicious portals to allowlist
   - Consider multisig or timelock for admin operations

6. **Nonce Management**:
   - Authorization nonce must match EOA's current nonce exactly
   - If nonce is wrong, authorization is invalid (not dangerous, just fails)

### Two-Signature Requirement

Because the EIP-7702 authorization only covers the delegation (which contract to delegate to), but NOT the
init parameters, users must sign TWO messages to prevent relayer substitution attacks:

**Signature 1: EIP-7702 Authorization**
```
Signs: keccak256(0x05 || rlp([chain_id, policy_address, nonce]))
Purpose: Authorizes EOA to delegate to BridgePolicy
```

**Signature 2: Init Params Authorization**
```
Signs: keccak256(abi.encodePacked(eoa_address, recipient, derivationIndex, portal, token))
Purpose: Proves user authorized these specific init parameters
```

The BridgePolicy contract verifies Signature 2 during `initRecipientHash()`:

```solidity
function initRecipientHash(
    bytes32 _recipient,           // L2 Aztec address
    uint64 _derivationIndex,      // EOA derivation index (nonce)
    address _portal,
    address _token,
    bytes calldata userSignature  // User's signature over init params
) external {
    require(!initialized, "Already initialized");
    
    // Verify user signed these exact parameters (raw components, not hash)
    bytes32 digest = keccak256(abi.encodePacked(
        address(this),      // EOA address (prevents replay to other EOAs)
        _recipient,
        _derivationIndex,
        _portal,
        _token
    ));
    
    address signer = ECDSA.recover(digest, userSignature);
    require(signer == address(this), "Invalid user signature");
    
    // Compute recipientHash internally (cannot be tampered by relayer)
    recipientHash = computeRecipientHash(_portal, _recipient, _derivationIndex);
    initialized = true;
}
```

**UX Note**: Both signatures are off-chain (no gas cost). Wallet UI can prompt for both with a single
"Confirm Setup" button.

### Future Optimization: CREATE2 Single Signature

For improved UX, a future optimization could use CREATE2 deterministic addresses to combine both
authorizations into a single signature:

1. Deploy a `BridgePolicyFactory` that creates minimal proxies at deterministic addresses
2. Proxy address is derived from: `CREATE2(salt = hash(recipientHash, portal, token), bytecode)`
3. User signs 7702 auth for this specific proxy address
4. If relayer changes params → different address → 7702 signature invalid

```
User signs ONE thing: 7702 auth for proxy address at hash(recipientHash, portal, token)
Implicitly authorizes both delegation AND init params!
```

**Trade-off**: Requires deploying minimal proxy per user (~45k gas extra), but reduces signatures from 2 to 1.
This is recommended for future optimization when UX is critical.

### Sequence Diagram: First-Time Setup

```
┌──────────┐    ┌─────────┐    ┌──────────────┐    ┌───────────┐
│  Wallet  │    │ Relayer │    │ L1 (Ethereum)│    │  EOA      │
└────┬─────┘    └────┬────┘    └──────┬───────┘    └─────┬─────┘
     │               │                │                  │
     │ 1. Sign init params (Sig 2)   │                  │
     │ (eoa, recipientHash, portal, token)              │
     │ (off-chain, prevents relayer substitution)       │
     │               │                │                  │
     │ 2. Sign 7702 auth (Sig 1)     │                  │
     │ (chainId, policyAddr, nonce)  │                  │
     │               │                │                  │
     │ 3. Send both sigs + params    │                  │
     │──────────────>│                │                  │
     │               │                │                  │
     │               │ 4. Build type 0x04 tx            │
     │               │ - auth_list: [7702_auth]         │
     │               │ - to: EOA                        │
     │               │ - data: initRecipientHash(       │
     │               │     recipientHash, portal,       │
     │               │     token, initParamsSig)        │
     │               │───────────────>│                  │
     │               │                │                  │
     │               │                │ 5. Process auth_list
     │               │                │ - Verify 7702 signature
     │               │                │ - Set EOA.code = 0xef0100||policyAddr
     │               │                │ - Increment EOA nonce
     │               │                │──────────────────>│
     │               │                │                  │
     │               │                │ 6. Execute tx.data
     │               │                │ - CALL to EOA
     │               │                │ - Delegated code runs
     │               │                │ - initRecipientHash() verifies Sig 2
     │               │                │ - Stores recipientHash in EOA
     │               │                │──────────────────>│
     │               │                │                  │
     │               │                │ 7. Tx confirmed  │
     │               │<───────────────│                  │
     │               │                │                  │
     │ 8. EOA ready for deposits     │                  │
     │<──────────────│                │                  │
```

**Security Note**: The relayer cannot substitute init params because the contract verifies
the user's signature (Sig 2) over the exact parameters. If relayer changes any parameter,
signature verification fails.

### L1: Custom TokenPortal

Modification to standard TokenPortal to use `recipientHash` instead of raw recipient:

```solidity
// Constant secret: use 0 as preimage, compute hash once at deploy
bytes32 public constant CONSTANT_SECRET_HASH = Hash.sha256ToField(abi.encode(uint256(0)));

function depositToAztec(bytes32 recipientHash, uint256 amount) external returns (bytes32, uint256) {
    // Content hash follows Aztec pattern: sha256ToField(selector || args)
    // Selector must match the L2 function that consumes this message
    bytes32 contentHash = Hash.sha256ToField(
        abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount)
    );

    // Use constant secret hash (publicly known, secret = 0)
    bytes32 secretHash = CONSTANT_SECRET_HASH;

    underlying.safeTransferFrom(msg.sender, address(this), amount);

    (bytes32 key, uint256 index) = inbox.sendL2Message(l2Bridge, contentHash, secretHash);

    emit DepositToAztec(recipientHash, amount, key, index);

    return (key, index);
}
```

### L2: Custom Token Bridge Contract

New L2 contract that:

1. Receives L1→L2 messages from the custom portal
2. Verifies `recipient + nonce` matches `recipientHash` in the message
3. Mints tokens to the specified recipient (permissionless — anyone can call)

```noir
#[external("private")]
fn claim(
    recipient: AztecAddress,  // Explicit recipient (permissionless claim)
    amount: u128,
    nonce: Field,             // Blinding factor for privacy
    message_leaf_index: Field,
) {
    // Hash includes nonce for cross-deposit unlinkability - uses sha256 to match L1
    let recipient_hash = compute_recipient_hash(recipient, nonce); // sha256(recipient, nonce)
    let content_hash = get_claim_content_hash(recipient_hash, amount);

    // Constant secret (publicly known, e.g., 0)
    // Protocol internally computes hash(secret) for message verification
    let secret = CONSTANT_SECRET; // = 0

    // This fails if:
    // 1. Caller contract ≠ designated L2Actor (Layer 1 protection)
    // 2. content_hash doesn't match (Layer 2 protection - wrong recipient/nonce)
    context.consume_l1_to_l2_message(
        content_hash,
        secret,
        self.portal_address,
        message_leaf_index
    );

    // Mint to the specified recipient
    self._mint_to_private(recipient, amount);
}
```

**Note**: This is a permissionless design — the relayer (or anyone with the correct parameters) can
call `claim()` on behalf of the user. Security is guaranteed by `contentHash` verification.

### L2 Helper Functions (Following Aztec Pattern)

```noir
use dep::aztec::protocol_types::hash::sha256_to_field;
use dep::aztec::protocol_types::address::{AztecAddress, EthAddress};

// Constant secret (preimage) - publicly known
global CONSTANT_SECRET: Field = 0;

// Domain separator magic bytes: "OBSIDION_BRIDGE\0" (16 bytes)
global DOMAIN_MAGIC: [u8; 16] = [
    0x4f, 0x42, 0x53, 0x49, 0x44, 0x49, 0x4f, 0x4e,  // "OBSIDION"
    0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x00   // "_BRIDGE\0"
];

/// Compute recipientHash with domain separator for collision resistance
/// Must match L1: sha256(abi.encodePacked("OBSIDION_BRIDGE", chainId, portal, recipient, nonce))
/// 
/// Layout (84 bytes total):
/// - [0..16]:  DOMAIN_MAGIC ("OBSIDION_BRIDGE\0")
/// - [16..24]: l1_chain_id (uint64 big-endian)
/// - [24..44]: portal address (20 bytes)
/// - [44..76]: recipient (32 bytes)
/// - [76..84]: nonce/derivationIndex (uint64 big-endian)
fn compute_recipient_hash(
    portal: EthAddress,
    recipient: AztecAddress,
    derivation_index: u64,
    l1_chain_id: u64
) -> Field {
    let mut hash_bytes: [u8; 84] = [0; 84];
    
    // Domain magic (16 bytes)
    for i in 0..16 {
        hash_bytes[i] = DOMAIN_MAGIC[i];
    }
    
    // L1 chain ID as uint64 big-endian (8 bytes)
    let chain_bytes = (l1_chain_id as Field).to_be_bytes::<8>();
    for i in 0..8 {
        hash_bytes[16 + i] = chain_bytes[i];
    }
    
    // Portal address (20 bytes, extract from 32-byte field representation)
    let portal_bytes = portal.to_field().to_be_bytes::<32>();
    for i in 0..20 {
        hash_bytes[24 + i] = portal_bytes[12 + i];  // Skip leading 12 zero bytes
    }
    
    // Recipient (32 bytes)
    let recipient_bytes = recipient.to_field().to_be_bytes::<32>();
    for i in 0..32 {
        hash_bytes[44 + i] = recipient_bytes[i];
    }
    
    // Derivation index as uint64 big-endian (8 bytes)
    let index_bytes = (derivation_index as Field).to_be_bytes::<8>();
    for i in 0..8 {
        hash_bytes[76 + i] = index_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// Compute contentHash following Aztec pattern: sha256_to_field(selector || args)
/// Must match L1: sha256ToField(abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount))
fn get_claim_content_hash(recipient_hash: Field, amount: u128) -> Field {
    let mut hash_bytes: [u8; 68] = [0; 68];
    let recipient_hash_bytes: [u8; 32] = recipient_hash.to_be_bytes();
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();

    // Selector: keccak256("claim(bytes32,uint256)")[0:4]
    let selector = comptime { keccak256::keccak256("claim(bytes32,uint256)".as_bytes(), 22) };

    for i in 0..4 {
        hash_bytes[i] = selector[i];
    }

    for i in 0..32 {
        hash_bytes[i + 4] = recipient_hash_bytes[i];
        hash_bytes[i + 36] = amount_bytes[i];
    }

    sha256_to_field(hash_bytes)
}
```

---

## Relayer + Indexing Design

### Deposit detection

- Track per deposit EOA:

  - **Transfer event** indexing (standard ERC20 only)
  - optional thresholding (ignore dust)

- Maintain "pending deposit" state in backend to show UX immediately.

### Sweep scheduling

- When a deposit is detected, trigger sweep immediately or with confirmation policy:

  - e.g., wait N confirmations
  - avoid reorg issues

- **No wallet coordination needed** — relayer knows `recipientHash` from init, can sweep
  autonomously.

### Portal log parsing

- Parse `DepositToAztec` events:

  - capture `recipientHash`, `amount`, `key`, and especially `index`

- Provide `index` to wallet so it can claim.

---

## Key Derivation

### L1 Private Key Derivation

- **Source**: L2 secret key (the master secret for Obsidion account)
- **Process**:

  1. Use L2 secret key as entropy
  2. Derive BIP-39 mnemonic via KDF
  3. Derive secp256k1 private keys at standard path (e.g., `m/44'/60'/0'/0/index`)

- **Multiple addresses**: Increment index to generate fresh L1 deposit EOAs

### L2 Stealth Account Derivation (Future)

- **Source**: Same L2 secret key
- **Process**:

  - Use `ObsidionAccountContractManager.create(secretKey, salt)`
  - Default account: salt = 1
  - Stealth accounts: salt = 2, 3, 4, ...

- **Mapping**: L1 EOA index `i` → L2 stealth salt `i + 2`

### Recovery

**TBD**: Recovery mechanism for L1 keys is out of scope for MVP. Future consideration.

---

## UX States in Wallet

For each token deposit:

1. **Detected on L1** (seen transfer to deposit EOA)
2. **Sweeping** (relayer broadcasting approve+deposit)
3. **Bridged to Aztec (message created)** (L1 portal tx mined, index available)
4. **Claiming** (relayer broadcasting L2 claim tx)
5. **Claimed** (L2 balance updated)

**Note**: With permissionless claim, there's no "Claimable" state requiring user action. The relayer
handles the L2 claim automatically, achieving zero-action UX for users.

**User Experience**: User deposits to L1 → balance appears on L2 automatically. No manual claim step
required.

---

## Security Considerations

### Relayer cannot steal funds

- Relayer can't redirect tokens because:

  - Policy contract forces portal call only
  - Portal uses stored `recipientHash` (locked at init)
  - **Init params require user signature** — relayer cannot substitute their own recipientHash
  - Only the address that hashes to `recipientHash` can claim on L2 (dual protection)

- Relayer can only delay or censor sweeps.

### L2 Claim Security (Dual Protection)

See [NO_SECRET Design](#no_secret-design-recipient-hash-authorization) section above for detailed
security analysis. In summary:

- **Layer 1 (Protocol)**: Messages bound to specific L2 contract; attacker's contracts rejected
- **Layer 2 (Logic)**: `contentHash` computed from `msg_sender`; wrong caller = wrong hash = fails

### Front-running / init safety

- Avoid multi-tx init flows if possible.
- Prefer atomic `0x04` tx that both installs delegation and sets recipientHash.
- Ensure the policy code won't revert easily (because delegation persists even if execution
  reverts).

### Token risk surface

- Standard ERC20 only (no ERC-777 or other variants).
- ERC20 quirks around `approve`:

  - use safe approve patterns (`approve(0)` then `approve(amt)`)

- Restrict to allowlisted portals/tokens at first to reduce attack surface.

### Key derivation hygiene

- L1 keys derived from L2 secret key via mnemonic (not direct reuse).
- Standard derivation path method.

### Privacy model

| Layer        | Privacy Level | Notes                                                        |
| ------------ | ------------- | ------------------------------------------------------------ |
| L1 deposits  | Public        | Deposits to EOA visible; mitigate with multiple EOAs (index) |
| L1→L2 bridge | Private       | Only `recipientHash` visible; cannot reverse to get address  |
| L2 claim     | Private       | Private execution; no one sees who claims                    |
| L2 balance   | Private       | Standard Aztec privacy                                       |

**Address Reuse Privacy Impact**:

| Usage Pattern | L1 Linkability | L2 Recipient Hidden | Funds Safety |
| ------------- | -------------- | ------------------- | ------------ |
| New EOA per deposit | ✅ Unlinkable | ✅ Yes | ✅ Safe |
| Reuse same EOA | ⚠️ Linkable | ✅ Yes | ✅ Safe |

**Recommendation**: For maximum privacy, generate a new deposit address for each deposit.
Reusing addresses works (funds never stuck) but makes deposits linkable on L1.

---

## MVP Scope

### In Scope

- Single token support (one specific ERC20)
- Multiple L1 deposit EOAs per user (index-based derivation for privacy)
- Recommended pattern: 1 EOA per deposit for full unlinkability
- Permissive reuse: multiple deposits to same EOA allowed (but linkable)
- Direct bridge to main Aztec account (no stealth accounts)
- NO_SECRET design (recipient-hash authorization with dual protection)
- Portal allowlist verification
- Transfer event detection (standard ERC20)

### Out of Scope (Future)

- Multi-token batching (`sweepMany`)
- Stealth accounts for `recipientHash` unlinkability
- Recovery mechanism for L1 keys
- Registry-based portal verification

---

## Implementation Checklist

### 1. L1 Contracts (`packages/l1-bridge`)

- [ ] `BridgePolicy.sol` — EIP-7702 delegation contract
  - [ ] `DOMAIN_MAGIC` constant (`"OBSIDION_BRIDGE\0"`)
  - [ ] `computeRecipientHash(portal, recipient, derivationIndex)` — with domain separator
  - [ ] `initRecipientHash(recipient, derivationIndex, portal, token, userSignature)` — computes hash internally
  - [ ] `sweepToAztec(address portal)` — reads recipientHash from EOA storage
  - [ ] Portal allowlist management
  - [ ] Safe approve handling (approve(0) then approve(amt))
  - [ ] User signature verification (ECDSA.recover)
- [ ] `ObsidionTokenPortal.sol` — Custom portal with recipientHash
  - [ ] `depositToAztec(bytes32 recipientHash, uint256 amount)`
  - [ ] Constant secretHash (`sha256ToField(abi.encode(0))`)
  - [ ] L1→L2 message with contentHash following Aztec pattern
- [ ] Foundry tests

### 2. L2 Contracts (`packages/aztec-contracts`)

- [ ] Custom token bridge contract (Noir)
  - [ ] `DOMAIN_MAGIC` constant (must match L1)
  - [ ] `compute_recipient_hash(portal, recipient, derivation_index, l1_chain_id)` — with domain separator
  - [ ] `claim(recipient, amount, derivation_index, message_leaf_index)` — permissionless design
  - [ ] `get_claim_content_hash(recipientHash, amount)` following Aztec pattern
  - [ ] `_mint_to_private(recipient, amount)`
  - [ ] Portal address + L1 chain ID storage
  - [ ] Constant secret configuration (secret = 0)
- [ ] Integration with existing Token contract or new bridged token

### 3. TypeScript SDK (`packages/l1-bridge/src` or `packages/aztec-contracts/src`)

- [ ] L1 key derivation from L2 secret key (BIP-39 mnemonic → BIP-44 path)
- [ ] EIP-7702 authorization signing (`sign7702Authorization`)
- [ ] Init params signing (`signInitParams`) — for relayer tamper protection
- [ ] `computeRecipientHash(chainId, portal, recipient, derivationIndex)` — with domain separator
- [ ] `sha256ToField` implementation (zero top 2 bits for Aztec Field)
- [ ] CompleteAddress serialization for relayer registration

### 4. Relayer (`packages/backend/l1-bridge` or similar)

- [ ] Indexer for ERC20 Transfer events into deposit EOAs
- [ ] **Store user CompleteAddress** for L2 note encryption
- [ ] **Store derivationIndex** per EOA for recipientHash computation
- [ ] Builder for type 0x04 tx with auth list (first-time setup)
- [ ] Tx sender for sweep calls (sponsored)
  - [ ] Call `sweepToAztec(portal)` — recipientHash read from EOA storage
- [ ] Log parser for portal events to obtain `messageLeafIndex`
- [ ] **L2 claim execution** (permissionless)
  - [ ] Call `claim(recipient, amount, derivationIndex, messageLeafIndex)` on L2
  - [ ] Use stored CompleteAddress for note encryption
- [ ] Wallet notification API for deposit status updates

---

## Repository Structure

```
obsidion-wallet/
├── packages/
│   ├── aztec-contracts/          # Existing: L2 contracts + TS wallet SDK
│   │   ├── contracts/
│   │   │   ├── account/          # ObsidionAccount contract
│   │   │   └── token_bridge/     # NEW: L2 bridge contract (Noir)
│   │   └── src/
│   │       └── obsidion/         # ObsidionWallet, ObsidionAccount TS
│   │
│   ├── l1-bridge/                # NEW: L1 bridge infrastructure
│   │   ├── contracts/            # Solidity contracts
│   │   │   ├── BridgePolicy.sol  # EIP-7702 delegation contract
│   │   │   ├── ObsidionTokenPortal.sol  # Custom portal
│   │   │   └── test/             # Foundry tests
│   │   ├── src/                  # TypeScript utilities
│   │   │   ├── derivation.ts     # L1 key derivation from L2 secret
│   │   │   ├── authorization.ts  # EIP-7702 authorization signing
│   │   │   ├── hash.ts           # recipientHash computation
│   │   │   ├── constants.ts      # Portal addresses, constant secret, etc.
│   │   │   └── index.ts
│   │   ├── foundry.toml
│   │   └── package.json
│   │
│   └── backend/
│       └── l1-bridge/            # TBD: Relayer service
```

---

## Open Questions (TBD)

1. **Multi-token batching**: How to handle `sweepMany` for multiple tokens in single tx?

2. **Confirmation policy**: How many L1 confirmations before triggering sweep?

3. **Dust threshold**: What's the minimum deposit amount to trigger a sweep?

4. **Error handling**: What happens if sweep or L2 claim fails? Retry logic?

5. **Recovery**: Future mechanism for recovering L1 deposit keys?

6. **L2 claim retry**: If L2 claim fails, how does relayer detect and retry?

7. **Relayer batching**: How to batch multiple operations for efficiency?
   - **L1**: Use multi-call contract or EIP-7702's built-in batch capability (account abstraction
     allows multiple calls in single tx)
   - **L2**: Aztec accounts can execute up to 5 function calls per tx. Relayer could batch multiple
     users' claims in a single L2 transaction for gas efficiency.

8. **Relayer security & anti-abuse**: How to prevent relayer gas drain attacks?

   The relayer sponsors gas for user transactions, creating a potential DDoS/drain vector. Key
   considerations:

   - **User registration gate**: Only sponsor txs for users registered with Obsidion (wallet creates
     account → backend stores allowlist entry). Prevents random addresses from requesting sponsored
     txs.

   - **Economic validation**: Before sweeping, verify deposit value exceeds gas cost by a margin
     (e.g., `depositValueUSD > gasCostUSD * 2`). Don't sweep $0.01 deposits.

   - **Rate limiting**: Per-user limits on EOA setups (e.g., max 10 EOAs per L2 account, max 1 setup
     per hour) and sweeps (e.g., max 1 sweep per EOA per 10 minutes).

   - **Token allowlist**: Only support known tokens (USDC, USDT, WETH, DAI, etc.). Reject requests
     for unsupported/worthless tokens.

   - **Dust threshold**: Minimum deposit value to trigger sweep (e.g., $5 USD). Ignore smaller
     deposits.

   - **Gas price circuit breaker**: Pause non-urgent operations when gas price exceeds threshold
     (e.g., > 100 gwei). Queue requests for later.

   - **Signature freshness**: 7702 authorization includes EOA nonce — replaying old signatures fails.
     Each EOA can only be initialized once.

   - **Request queue backpressure**: If pending queue > N requests, reject new ones temporarily.

   **Decision flow**:
   ```
   Request received
       → Is user registered?        No → REJECT
       → Is token in allowlist?     No → REJECT
       → Is user rate-limited?      Yes → REJECT
       → Is deposit > threshold?    No → IGNORE (don't sweep)
       → Is signature valid?        No → REJECT
       → Is gas price reasonable?   No → QUEUE for later
       → All checks pass            → EXECUTE
   ```

## Resolved Decisions

- **Hash function**: Use `sha256` on both L1 (Solidity) and L2 (Noir) for `recipientHash`
  computation. This matches the existing TokenPortal pattern and avoids the complexity of
  implementing poseidon2 in Solidity.

- **recipientHash format with domain separator**: For collision resistance across chains/protocols:

  ```
  recipientHash = sha256(
      "OBSIDION_BRIDGE\0" ||  // 16 bytes: protocol identifier
      l1_chain_id ||          // 8 bytes: uint64 big-endian
      portal_address ||       // 20 bytes: EthAddress
      recipient ||            // 32 bytes: AztecAddress
      derivation_index        // 8 bytes: uint64 big-endian (EOA derivation index)
  )
  ```

  - L1 (Solidity): `Hash.sha256ToField(abi.encodePacked(...))`
  - L2 (Noir): `sha256_to_field([u8; 84])`

  What each field prevents:
  | Field | Prevents |
  |-------|----------|
  | `OBSIDION_BRIDGE\0` | Collision with other protocols using similar hash patterns |
  | `l1_chain_id` | Replay/collision across L1 networks (mainnet ↔ testnet) |
  | `portal_address` | Collision across different portals (implicitly binds token + L2 bridge) |
  | `recipient` | Ties to specific L2 user |
  | `derivation_index` | Ties to specific L1 EOA (used as nonce for unlinkability) |

- **contentHash format**: Follow the Aztec TokenPortal pattern exactly:

  - L1:
    `contentHash = sha256ToField(abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount))`
  - L2: `contentHash = sha256_to_field(selector || recipientHash_bytes || amount_bytes)`
  - Selector is `keccak256("claim(bytes32,uint256)")[0:4]`

- **Constant secret**: Use `secret = 0` (the preimage, not the hash).

  - L1: `secretHash = sha256ToField(abi.encode(0))`
  - L2: Pass `secret = 0` to `consume_l1_to_l2_message` — Aztec protocol internally computes
    `hash(secret)` and verifies against the L1 message's `secretHash`.

- **CompleteAddress**: Never changes for an account. Store once during registration, no update
  mechanism needed.

- **Derivation index as nonce**: The EOA's derivation index (from BIP-44 path) serves as the nonce
  in `recipientHash`. This is fixed at init time and stored in EOA storage — no dynamic computation
  needed per sweep.

---

## Future Extension: One-Click Withdrawal (Out of MVP Scope)

This section describes how the deposit infrastructure can be extended to provide a similar
"one-click" UX for withdrawals (L2 → L1). This is **not part of MVP** but is documented for future
implementation.

### Current Withdrawal Flow (Multi-Step)

Without this extension, withdrawals require multiple user actions:

1. **User initiates L2 tx**: Call `exit_to_l1_private(recipient, amount, caller_on_l1, ...)`
2. **Wait for proving**: L2 block must be proven on L1 (could be hours)
3. **User calls L1 tx**: Call `withdraw()` on L1 portal with merkle proof
   - Requires user to have ETH for gas
   - Requires user to compute/obtain merkle proof

### Key Enabler: `caller_on_l1` Parameter

The existing TokenBridge has a `caller_on_l1` parameter:

```noir
fn exit_to_l1_private(
    token: AztecAddress,
    recipient: EthAddress,
    amount: u128,
    caller_on_l1: EthAddress,  // If 0x0, ANYONE can call L1 withdraw!
    authwit_nonce: Field,
)
```

**If `caller_on_l1 = 0x0`, the L1 withdraw function becomes permissionless** — the relayer can
execute it on behalf of the user.

### One-Click Withdrawal Flow

```
User Action (ONE click):
├── User clicks "Withdraw to L1" in wallet
├── Signs L2 transaction with:
│   ├── recipient = user's L1 EOA (same as deposit address)
│   ├── caller_on_l1 = 0x0 (permissionless)
│   └── amount
└── Done! User waits.

Relayer (automatic):
├── Monitors L2→L1 messages for registered users
├── Waits for L2 block to be proven on L1
├── Computes merkle proof
├── Calls withdraw() on L1 portal (sponsors gas)
└── Tokens arrive at user's L1 EOA
```

### Integration with Deposit Infrastructure

The deposit scheme already provides all necessary infrastructure:

| Component       | Deposit Flow                  | Withdrawal Flow                      |
| --------------- | ----------------------------- | ------------------------------------ |
| L1 Address      | User's EOA (index-based)      | Same EOA → natural destination       |
| Relayer         | Sweeps deposits, claims on L2 | Monitors L2→L1, calls withdraw on L1 |
| User Action     | Just send tokens              | Just sign L2 tx                      |
| Gas Sponsorship | Relayer pays L1 sweep         | Relayer pays L1 withdraw             |

### Relayer Requirements (New)

For withdrawal support, the relayer needs additional functionality:

1. **L2→L1 Message Indexing**: Monitor for `exit_to_l1_*` events from token bridge
2. **User Filtering**: Only process withdrawals for registered users
3. **Proof Computation**: Compute merkle proof once L2 block is proven
4. **L1 Execution**: Call `portal.withdraw()` with proof

### UX Comparison

| Aspect              | Current (No Extension) | With Extension        |
| ------------------- | ---------------------- | --------------------- |
| User actions        | 2 (L2 tx + L1 tx)      | 1 (L2 tx only)        |
| User needs L1 gas   | Yes                    | No (relayer sponsors) |
| Wait time           | ~hours (proving)       | Same                  |
| Complexity for user | High (merkle proofs)   | Low (just sign)       |

### Economic Model Options

The relayer sponsors L1 gas for withdrawals. Possible fee structures:

1. **Percentage fee**: Take X% from withdrawal amount
2. **Flat fee**: Fixed fee per withdrawal (e.g., $1)
3. **Subscription**: Included in premium tier
4. **Hybrid**: Free up to N withdrawals/month, then fee

### Wallet UI Flow

```
1. User clicks "Withdraw to L1"
2. Wallet shows:
   ┌────────────────────────────────────┐
   │ Withdraw 100 USDC to L1            │
   │                                    │
   │ Destination: 0xABC...123           │
   │ (Your L1 deposit address)          │
   │                                    │
   │ ⚠️ Estimated arrival: 2-6 hours    │
   │ (Depends on L2 proving time)       │
   │                                    │
   │ Fee: 0.1 USDC                      │
   │                                    │
   │ [Confirm Withdrawal]               │
   └────────────────────────────────────┘

3. User confirms → L2 tx signed
4. Status updates:
   - "Withdrawal initiated"
   - "Waiting for L2 block to be proven..."
   - "Executing L1 transfer..."
   - "Complete! Funds in your L1 wallet"
```

### Implementation Checklist (Future)

- [ ] Relayer: L2→L1 message indexer
- [ ] Relayer: Merkle proof computation (use Aztec node APIs)
- [ ] Relayer: L1 withdraw execution
- [ ] Relayer: Fee deduction logic
- [ ] Wallet: Withdrawal UI with status tracking
- [ ] Wallet: Estimated time display
- [ ] L2 Bridge: Ensure `caller_on_l1 = 0x0` is supported

### Challenges

1. **Proving delay**: Users must understand the ~hours wait time
2. **Proof computation**: Relayer needs access to Aztec node for merkle proofs
3. **Gas volatility**: L1 gas costs can spike; fee model must account for this
4. **Failure handling**: What if relayer fails to execute? Retry logic needed

### Security Notes

- Using `caller_on_l1 = 0x0` is safe because the L2→L1 message content includes the recipient
- Only the designated recipient receives funds, regardless of who calls `withdraw()`
- The merkle proof ensures the message was actually sent from L2

---

## References

- [EIP-7702 Specification](https://eip7702.io/)
- [Aztec Documentation](https://docs.aztec.network/)
- [Aztec TokenPortal Pattern](https://github.com/AztecProtocol/aztec-packages/tree/master/l1-contracts/test/portals)
