# @obsidion/l1-bridge

CEX-style L1 deposit addresses for Aztec wallet using EIP-7702.

## Overview

This package provides infrastructure for bridging ERC20 tokens from Ethereum L1 to Aztec L2 with a CEX-like UX:

1. User creates an Aztec wallet in the mobile app
2. App shows a permanent L1 deposit address
3. User sends ERC20 tokens to that address (from any source)
4. Wallet UI automatically reflects the increased balance after bridging

## Architecture

### L1 Components

- **BridgePolicy.sol** - EIP-7702 delegation contract that each user's deposit EOA delegates to
- **oxide TEEPortal** (`vendor/oxide/l1-contracts/src/oxide/TEEPortal.sol`) - L1 portal contract
  for bridging tokens to Aztec; replaces the legacy `ObsidionTokenPortal.sol`

### L2 Components

- **AssertedToken** (`vendor/oxide/noir-projects/asserted_token_contract/src/main.nr`) -
  vendored oxide Noir contract that owns balance state and exposes `claim` / `withdraw`;
  replaces the legacy `ObsidionTokenBridge`

### Key Features

- **No user gas required** - Relayer sponsors all L1 transactions
- **Recipient privacy** - L2 recipient address is not revealed on L1
- **recipientHash authorization** - Claims are bound to specific recipients via cryptographic commitment

## How It Works

### 1. Onboarding (Setup Deposit EOA)

```
User                    Wallet                   Relayer                  L1
 |                        |                        |                       |
 |--- Create Account ---->|                        |                       |
 |                        |--- Derive L1 EOA ------|                       |
 |                        |--- Sign 7702 Auth -----|                       |
 |                        |--- Sign Init Params ---|                       |
 |                        |----------------------->|                       |
 |                        |                        |--- Submit 0x04 tx --->|
 |                        |                        |   (7702 delegation    |
 |                        |                        |    + init call)       |
 |<--- Show Deposit Addr--|                        |                       |
```

### 2. Deposit & Sweep

```
User                    L1 EOA                   Relayer                  L1 Portal
 |                        |                        |                       |
 |--- Send ERC20 -------->|                        |                       |
 |                        |                        |--- Detect Transfer -->|
 |                        |<--- sweepToAztec ------|                       |
 |                        |--- approve + bridge ---|---------------------->|
 |                        |                        |                       |
```

### 3. Claim on L2

```
Relayer                  L2 Bridge                Token Contract
 |                        |                        |
 |--- claim_private ----->|                        |
 |                        |--- consume_message --->|
 |                        |--- mint_to_private --->|
 |                        |                        |
```

## Usage

### Key Derivation

```typescript
import { 
  deriveMnemonicFromSecretKey, 
  deriveL1Address,
  deriveL1Accounts 
} from "@obsidion/l1-bridge";
import { Fr } from "@aztec/aztec.js/fields";

// From L2 secret key
const secretKey = Fr.fromString("0x...");

// Derive L1 deposit addresses
const accounts = deriveL1Accounts(secretKey, 10);
console.log(accounts[0].address); // 0x...
```

### Recipient Hash Computation (oxide-aligned)

```typescript
import { computeStealthRecipientHash } from "@obsidion/l1-bridge";
import { AztecAddress } from "@aztec/aztec.js/addresses";

const recipientHash = computeStealthRecipientHash(
  sharedSecret,                          // ECDH(ephemeralPriv, spendingPub).x
  AztecAddress.fromString(aztecRecipient), // L2 recipient
  portalAddress,                         // L1 portal address
  chainId                                // 1n for mainnet
);
```

The legacy `computeRecipientHash(portal, recipient, derivationIndex, chainId)`
helper is retained as a deprecated shim that maps `derivationIndex` onto
`sharedSecret`; prefer the new helper in new code.

### Full Bridge Flow

```typescript
import { BridgeManager } from "@obsidion/l1-bridge";
import { Fr } from "@aztec/aztec.js/fields";

const manager = new BridgeManager({
  l1RpcUrl: "https://...",
  chainId: 1n,
  policyAddress: "0x...",
  portalAddress: "0x...",
  tokenAddress: "0x...",
  l2BridgeAddress: "0x...",
});

// Wallet: Create signatures
const signatures = await manager.createSetupSignatures(
  secretKey,
  aztecRecipient,
  0 // derivationIndex
);

// Display deposit address to user
console.log(`Deposit to: ${signatures.eoaAddress}`);

// Relayer: Submit setup tx
manager.setRelayer(relayerPrivateKey, chain);
const setupResult = await manager.submitSetup(signatures, aztecRecipient, 0);

// After user deposits...
// Relayer: Sweep tokens
const sweepResult = await manager.submitSweep(signatures.eoaAddress);

// On L2: Claim tokens
await l2Bridge.claimPrivate(
  aztecRecipient,
  sweepResult.amount,
  derivationIndex,
  sweepResult.messageLeafIndex
);
```

## Testing

### Solidity Tests (Foundry)

```bash
# Setup dependencies
chmod +x setup.sh && ./setup.sh

# Run tests
forge test -vvv
```

### TypeScript Tests (Vitest)

```bash
pnpm test:ts
```

### E2E Tests (requires Anvil + Sandbox)

```bash
# Terminal 1: Start Anvil with Prague EVM
anvil --hardfork prague

# Terminal 2: Start Aztec Sandbox
aztec start --sandbox

# Terminal 3: Run E2E tests
pnpm test:e2e
```

## Security Considerations

1. **Relayer cannot steal funds** - Funds can only go to the committed recipient
2. **User signs init params** - Prevents relayer from substituting recipients
3. **Portal allowlist** - Only approved portals can be used
4. **recipientHash binds claims** - L2 claims verify the preimage

## Privacy Model

| Data Point | Visible on L1? | Visible on L2? |
|------------|---------------|----------------|
| Deposit amount | Yes | Yes |
| L1 deposit address | Yes | No |
| L2 recipient | No (hash only) | No (private function) |
| Multiple deposits to same EOA | Linkable on L1 | Not linkable on L2 |

**Recommendation**: Use a fresh deposit address (new derivation index) for each deposit to maximize privacy.

## Dependencies

- **Solidity**: OpenZeppelin Contracts v5.1.0
- **TypeScript**: viem, @noble/hashes, @scure/bip32, @scure/bip39
- **Noir**: aztec-nr, token contract

## License

Apache-2.0
