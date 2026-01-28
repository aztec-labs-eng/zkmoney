# Brainstorm: Recipient Hash + Nonce Design

**Date**: 2025-01-27  
**Status**: Brainstorming (not finalized)

This document captures our discussion on achieving trustless, private L1→L2 bridging with proper
handling of recipient hash nonces and refund logic.

---

## Problem Statement

### Original Design Issue

The original PLAN.md proposed that the relayer provides `recipientHash` at sweep time. This creates
a **trust issue**:

- **Relayer can steal**: If relayer provides `sha256(RELAYER_L2_ADDRESS, nonce)` instead of the
  user's hash, the relayer can claim funds on L2.
- **Relayer can grief**: If relayer provides garbage hash, funds get stuck forever.

**Conclusion**: Trusting the relayer is NOT acceptable.

### Privacy/Linkability Concern

If the same `recipientHash` is used for multiple deposits

- Observers can tell deposits go to the same L2 recipient
- Even though they can't see the actual L2 address, linkability is a privacy leak

**Goal**: Different `recipientHash` per deposit to break correlation.

---

## Solutions Explored

### Solution 1: Pre-Commit Multiple Hashes (Merkle Tree)

**Idea**: User pre-commits multiple `recipientHash` values at init time.

**Direct Storage Approach**:

```solidity
mapping(uint256 => bytes32) public recipientHashes;  // index → hash

function init(bytes32[] calldata hashes) {
    for (uint i = 0; i < hashes.length; i++) {
        recipientHashes[i] = hashes[i];
    }
}
```

**Gas Cost Problem**:

- 100 hashes = 100 SSTOREs = 2,000,000 gas (~0.06 ETH at 30 gwei)
- Too expensive!

**Merkle Optimization**:

```solidity
bytes32 public recipientHashesRoot;  // Single Merkle root
uint256 public nextDepositIndex;

function init(bytes32 merkleRoot) {
    recipientHashesRoot = merkleRoot;
}

function sweep(bytes32 recipientHash, bytes32[] calldata proof) {
    // Verify hash is in tree at current index
    require(verifyMerkle(...), "Invalid proof");
    nextDepositIndex++;
    // ... sweep with verified recipientHash
}
```

**Gas Cost**:

- Init: ~40k gas (much better!)
- Per-sweep: ~8k extra for proof verification

**Drawbacks**:

- Complexity: Merkle proof generation/verification
- Limited to N deposits (tree size)
- Need to generate proofs off-chain

---

### Solution 2: 1 EOA = 1 Deposit (Recommended)

**Key Insight**: The derivation index used for the EOA is also the nonce!

```
L1 Mnemonic (from L2 secret key)
    │
    ├── EOA[0] → recipientHash[0] = sha256(l2Address, 0)
    ├── EOA[1] → recipientHash[1] = sha256(l2Address, 1)
    ├── EOA[2] → recipientHash[2] = sha256(l2Address, 2)
    └── ...
```

**Benefits**:

- No mapping needed - 1 storage slot per EOA
- Index is deterministic (derivation index = nonce)
- Trustless: `recipientHash` fixed at init
- Perfect privacy: each deposit uses different EOA → different hash

**Simple Contract**:

```solidity
contract BridgePolicy {
    bytes32 public recipientHash;  // sha256(l2Address, derivationIndex)
    address public portal;
    address public token;
    bool public hasSwept;

    function init(bytes32 _recipientHash, address _portal, address _token) external {
        recipientHash = _recipientHash;
        portal = _portal;
        token = _token;
    }

    function sweep() external {
        require(!hasSwept, "Already swept");
        hasSwept = true;

        uint256 amount = IERC20(token).balanceOf(address(this));
        IERC20(token).approve(portal, amount);
        ITokenPortal(portal).depositToAztec(recipientHash, amount);
    }
}
```

**Gas Cost**:

- Init: ~60k gas (3 SSTOREs)
- Sweep: ~80k gas

---

## Refund Logic

### Problem: Accidental Second Deposit

If user accidentally deposits to the same EOA twice:

- First deposit: swept normally
- Second deposit: needs refund mechanism (funds shouldn't be locked)

### Option A: Allow Multiple Sweeps (Accept Linkability)

```solidity
function sweep() external {
    // No hasSwept check - sweep entire balance each time
    uint256 amount = IERC20(token).balanceOf(address(this));
    ITokenPortal(portal).depositToAztec(recipientHash, amount);
}
```

**Trade-off**: Multiple deposits to same EOA are linkable but never locked.

### Option B: Pre-Registered Refund Address

```solidity
address public refundAddress;  // Set at init

function sweep() external {
    if (!hasSwept) {
        hasSwept = true;
        // Bridge first deposit
    } else {
        // Refund subsequent deposits
        IERC20(token).transfer(refundAddress, amount);
    }
}
```

**Problem**:

- User might not have L1 address (e.g., CEX withdrawal)
- Need to predict refund address at init time

### Option C: Self-Call Refund (Recommended)

**Key Insight**: With EIP-7702, when EOA calls itself:

- `msg.sender == address(this)` (EOA is calling EOA)
- Only the private key holder can do this

```solidity
contract BridgePolicy {
    bytes32 public recipientHash;
    bool public hasSwept;

    function sweep() external {
        require(!hasSwept, "Already swept - use refund()");
        hasSwept = true;
        // ... bridge to Aztec
    }

    function refund(address to) external {
        // Only EOA owner can call (self-call check)
        require(msg.sender == address(this), "Only EOA owner");

        uint256 amount = IERC20(token).balanceOf(address(this));
        IERC20(token).transfer(to, amount);
    }
}
```

**How User Refunds**:

1. Export EOA private key to MetaMask
2. Send tx FROM the EOA TO the EOA calling `refund(myWallet)`
3. `msg.sender == address(this)` passes ✅
4. Funds sent to user's wallet

**Benefits**:

- No pre-registered address needed
- User specifies destination at refund time
- Fully trustless (only key holder can refund)
- Funds never locked

---

## Final Recommended Design

### Architecture

- **1 EOA = 1 Deposit** for privacy
- **Pre-committed recipientHash** at init (trustless)
- **Self-call refund** for excess deposits

### Privacy Model

| Scenario                   | Privacy                            |
| -------------------------- | ---------------------------------- |
| 1 deposit per EOA          | ✅ Full (different hash each time) |
| Multiple deposits same EOA | ⚠️ Linkable (same hash)            |
| Refund                     | ✅ User controls destination       |

### User Guidance

> "Generate a new deposit address for each deposit. If you accidentally reuse an address, use the
> refund function to recover excess funds."

### Contract Storage (Per EOA)

```solidity
bytes32 recipientHash;  // Fixed at init
address portal;         // TokenPortal address
address token;          // ERC20 token address
bool hasSwept;          // Tracks first sweep
bool initialized;       // Init guard
```

Total: 5 storage slots

---

## Open Questions

1. **Multi-token support**: Should one EOA support multiple tokens, or one EOA per token?

   - Current assumption: 1 EOA = 1 token
   - Alternative: mapping(token => hasSwept)

2. **Batch initialization**: Can relayer batch-init multiple EOAs in one tx?

   - Reduces per-EOA gas cost
   - Need to design init flow carefully

3. **Refund UX**: How to make refund easy for non-technical users?

   - Wallet could auto-detect excess deposits
   - Provide "Refund" button that exports key + constructs tx

4. **Portal allowlist**: Should we validate portal address, or trust init params?
   - Current: Trust init params (user/wallet provides)
   - Alternative: Hardcode known portals

---

## Summary Table

| Approach              | Trustless | Private | Gas (Init) | Complexity |
| --------------------- | --------- | ------- | ---------- | ---------- |
| Relayer provides hash | ❌        | ✅      | Low        | Low        |
| Pre-commit (direct)   | ✅        | ✅      | Very High  | Medium     |
| Pre-commit (Merkle)   | ✅        | ✅      | Medium     | High       |
| **1 EOA = 1 Deposit** | ✅        | ✅      | Low        | Low        |

**Recommendation**: 1 EOA = 1 Deposit with self-call refund
