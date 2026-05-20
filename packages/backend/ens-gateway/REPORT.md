# Obsidion Stealth Address Protocol & ENS Resolver — Technical Report

## 1. Problem Statement

A user wants to receive tokens on Aztec L2 via a simple, human-readable name (e.g. `alice.obsidion.eth`). But naively resolving an ENS name to a fixed address creates two problems:

1. **Linkability** — Every sender deposits to the same address, so an on-chain observer can see "these 5 deposits all go to alice"
2. **L2 identity leakage** — If the resolved address contains the L2 recipient, observers learn who owns what on Aztec

The stealth address protocol solves both problems. Each ENS resolution returns a **fresh, one-time-use CREATE2 address** that is cryptographically unlinkable to the recipient.

---

## 2. Protocol Overview

The system has four layers:

```
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 4: ENS Resolution (ObsidionStealthResolver + CCIP-Read)     │
│  "alice.obsidion.eth" → fresh stealth address every time           │
├─────────────────────────────────────────────────────────────────────┤
│  Layer 3: Sweep Automation (SweepPoller + Bridge Relayer)          │
│  Detects funded addresses → deploys contract → claims on L2       │
├─────────────────────────────────────────────────────────────────────┤
│  Layer 2: CREATE2 Stealth Deposits (StealthDeposit + Factory)      │
│  Deterministic addresses from hashed params, auto-sweep on deploy  │
├─────────────────────────────────────────────────────────────────────┤
│  Layer 1: ECDH Stealth Keys (secp256k1 key derivation)            │
│  Fresh ephemeral key per deposit → unlinkable shared secrets       │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 3. Layer 1: ECDH Stealth Keys

**Files:** `packages/l1-bridge/src/stealth.ts`, `packages/l1-bridge/src/hash.ts`

### Key Derivation

Each user derives a secp256k1 keypair from their Aztec secret key:

```
spendingPrivateKey = sha256("OBSIDION_STEALTH_SPENDING:" || aztecSecretKey) mod n
spendingPublicKey  = spendingPrivateKey * G   (compressed, 33 bytes)
```

The `spendingPublicKey` is registered publicly (e.g. with the ENS gateway). The `spendingPrivateKey` never leaves the user's device.

### Per-Deposit ECDH

For each deposit, a fresh ephemeral keypair is generated:

```
ephemeralPrivateKey  = random()
ephemeralPublicKey   = ephemeralPrivateKey * G
sharedSecret         = ECDH(ephemeralPrivateKey, recipientSpendingPublicKey).x
```

The shared secret is the x-coordinate of the ECDH shared point. Only two parties can compute it:
- **The sender/gateway** — knows `ephemeralPrivateKey` + `recipientSpendingPublicKey`
- **The recipient** — knows `spendingPrivateKey` + `ephemeralPublicKey`

### Stealth Tag

The stealth tag binds the shared secret to the specific L2 recipient:

```
stealthTag = sha256ToField(sharedSecret || recipientL2Address)
```

This is a one-way hash. Knowing the `stealthTag` does NOT reveal the `recipientL2Address` (you'd need the `sharedSecret` to reverse it).

### Recipient Hash

The recipient hash is what goes on-chain. It further hashes the stealth tag with domain parameters:

```
recipientHash = sha256ToField(DOMAIN_MAGIC || chainId || portalAddress || stealthTag || nonce)
```

This is doubly protected — an observer would need to reverse two layers of hashing to learn the L2 address.

### Privacy Guarantee

Since each deposit uses a **fresh ephemeral key**, every deposit produces a unique `sharedSecret → stealthTag → recipientHash`, even for the same recipient. Deposits are **unlinkable on-chain**.

---

## 4. Layer 2: CREATE2 Stealth Deposits

**Files:** `packages/l1-bridge/contracts/StealthDeposit.sol`, `packages/l1-bridge/contracts/StealthDepositFactory.sol`, `packages/l1-bridge/src/create2.ts`

### How CREATE2 Works Here

The deposit address is computed deterministically **off-chain** without any transaction:

```
salt           = keccak256(recipientHash || refundAddress || tokenAddress)
initCode       = StealthDeposit.creationCode + abi.encode(recipientHash, refundAddress, token, portal)
depositAddress = keccak256(0xff || factoryAddress || salt || keccak256(initCode))[12:]
```

The sender transfers ERC20 tokens to this `depositAddress` — which is just an empty address with no code yet.

### The Sweep (Deployment)

When someone calls `StealthDepositFactory.deploy(salt, recipientHash, refundAddress, token, portal)`:

1. A `StealthDeposit` contract is deployed via CREATE2 at the predicted address
2. The constructor **atomically** checks its own token balance and sweeps everything to the `ObsidionTokenPortal`
3. The portal creates an L1→L2 message with the `recipientHash` for Aztec to process

This is a single transaction: deploy + sweep + bridge message.

### Permissionless Sweep

`factory.deploy()` has **no access control**. Anyone can call it. But they MUST provide the exact same constructor args that were used to compute the address — otherwise the CREATE2 address won't match and there are no tokens there.

This means:
- A malicious caller cannot redirect funds (changing any param changes the address)
- The sweep is a "public good" — anyone triggering it completes the deposit correctly
- The recipient always gets their funds on L2 regardless of who sweeps

### Token Recovery

If wrong tokens are sent, the `refundAddress` (set to a protocol-owned address in the ENS flow)
can call `StealthDeposit.recover(token, amount, destination)` to retrieve them.

---

## 5. Layer 3: Sweep Automation

**Files:** `packages/backend/ens-gateway/src/services/SweepPoller.ts`, `packages/backend/bridge-relayer/app.ts` (`POST /sweep-stealth`)

### SweepPoller

A background process that runs every 15 seconds:

1. Iterates all `pending` stealth addresses from `StealthAddressStore`
2. Calls `balanceOf(depositAddress)` on the ERC20 token contract
3. When balance > 0, sends a `POST /sweep-stealth` to the bridge relayer with all the stored parameters
4. The bridge relayer handles: factory deployment → L2 claim (using the `sharedSecret` and `stealthTag`)

### What the Relayer Receives

```json
{
  "salt": "0x...",
  "recipientHash": "0x...",
  "refundAddress": "0x...",
  "recipient": "0x...",
  "sharedSecret": "123...",
  "stealthTag": "0x...",
  "ephemeralPubKey": "0x...",
  "nonce": "42"
}
```

The relayer needs the raw L2 address and shared secret to construct the L2 claim. This is the trust trade-off — the relayer learns who receives what, but the on-chain data reveals nothing.

### Self-Sovereignty

The relayer is a **convenience layer**, not a trust requirement. Without it, a user can:
1. Derive the shared secret from their spending key + the ephemeral public key
2. Call `factory.deploy()` themselves to sweep
3. Claim on L2 using the shared secret

The protocol is fully permissionless. The relayer automates what users could do manually.

---

## 6. Layer 4: ENS Resolution

**Files:** `packages/l1-bridge/contracts/ObsidionStealthResolver.sol`, `packages/backend/ens-gateway/`

### The Problem with Standard ENS

A normal ENS resolver returns the same address every time. We need each resolution to return a different stealth address. This is solved using **EIP-3668 CCIP-Read** — a standard that lets on-chain resolvers redirect queries to an off-chain gateway.

### Resolution Flow

```
Step 1: Wallet calls resolver.resolve("alice.obsidion.eth", addr(namehash))
        ↓
Step 2: Resolver REVERTS with OffchainLookup(sender, urls, callData, callback, extraData)
        (This is not an error — it's a signal to the wallet)
        ↓
Step 3: Wallet fetches GET https://gateway.obsidion.com/{sender}/{data}
        ↓
Step 4: Gateway:
        a. Decodes DNS name → extracts "alice"
        b. Looks up alice's spendingPublicKey and l2Address
        c. Generates fresh ephemeral key → ECDH → stealthTag → recipientHash
        d. Computes CREATE2 deposit address
        e. Stores params for SweepPoller
        f. Signs: keccak256(resolverAddress || extraData || depositAddress || expires)
        g. Returns ABI-encoded (depositAddress, expires, signature)
        ↓
Step 5: Wallet calls resolver.resolveWithProof(response, extraData)
        ↓
Step 6: Resolver:
        a. Checks expiry (block.timestamp <= expires)
        b. Reconstructs the signed message hash
        c. Recovers signer via ECDSA
        d. Verifies recovered address matches the trusted signer
        e. Returns the stealth deposit address
        ↓
Step 7: Wallet receives a fresh stealth address — sends tokens there
```

Every resolution produces a **different address** for the same name, because a new ephemeral key is generated each time.

### On-Chain Resolver Contract

`ObsidionStealthResolver.sol` is minimal:
- `resolve()` — always reverts with `OffchainLookup` (no computation)
- `resolveWithProof()` — verifies ECDSA signature and expiry, returns address
- Admin functions to rotate signer key, gateway URLs, and response TTL
- Implements `IExtendedResolver` (ENSIP-10) and ERC-165

### User Registration

Before the ENS flow works, a user must register their stealth public key:

```
POST /register
{
  "username": "alice",
  "spendingPublicKey": "0x02abc...",
  "l2Address": "0x...",
  "signature": "0x..."
}
```

The gateway stores `username → (spendingPublicKey, l2Address)` in a JSON file. This is the only piece of user data the gateway needs.

---

## 7. Privacy Analysis

### What an On-Chain Observer Sees

| Data | Visible? | Can derive recipient? |
|------|----------|----------------------|
| Deposit address (CREATE2) | Yes | No — unique per deposit |
| recipientHash | Yes | No — double-hashed (stealthTag inside sha256) |
| refundAddress | Yes | No — same protocol address for all deposits |
| Token + amount | Yes | N/A |
| Factory + portal addresses | Yes | N/A |

**Verdict: An on-chain observer learns nothing about the L2 recipient.**

### What Different Parties Know

| Party | Knows L2 address? | Knows shared secret? | Can link deposits? |
|-------|-------------------|---------------------|-------------------|
| On-chain observer | No | No | No |
| L1 sender | No | No | No |
| ENS gateway | Yes | Yes | Yes (for names it serves) |
| Bridge relayer | Yes | Yes | Yes (for sweeps it processes) |
| Recipient | Yes (it's them) | Yes (derived from spending key) | Yes (their own) |

### Key Privacy Properties

1. **Unlinkability**: Two deposits to "alice.obsidion.eth" produce completely different on-chain footprints. No shared addresses, no shared hashes.

2. **Recipient hiding**: The L2 Aztec address is never on-chain. It's buried inside `stealthTag = sha256(sharedSecret || l2Address)`, which is itself inside `recipientHash = sha256(... || stealthTag || ...)`.

3. **Self-sovereignty**: The recipient can independently:
   - Scan for deposits using their spending key + published ephemeral public keys
   - Sweep deposits by calling `factory.deploy()` directly
   - Claim on L2 using the derived shared secret
   - No dependency on gateway or relayer being online

4. **Relayer trust**: The relayer/gateway are trusted with privacy (they know the mapping) but NOT with custody (they cannot steal funds — the on-chain contracts are permissionless and deterministic).

---

## 8. Files Created / Modified

### New Files

| File | Purpose |
|------|---------|
| `packages/l1-bridge/contracts/ObsidionStealthResolver.sol` | On-chain CCIP-Read ENS resolver |
| `packages/l1-bridge/test/ObsidionStealthResolver.t.sol` | Foundry tests (19 tests, all passing) |
| `packages/backend/ens-gateway/app.ts` | Express server entry point |
| `packages/backend/ens-gateway/package.json` | Package configuration |
| `packages/backend/ens-gateway/tsconfig.json` | TypeScript configuration |
| `packages/backend/ens-gateway/src/routes/resolve.ts` | CCIP-Read gateway endpoint |
| `packages/backend/ens-gateway/src/routes/register.ts` | User registration with signature verification |
| `packages/backend/ens-gateway/src/services/StealthAddressService.ts` | Wraps l1-bridge stealth + CREATE2 functions |
| `packages/backend/ens-gateway/src/services/SigningService.ts` | ECDSA signing for gateway responses |
| `packages/backend/ens-gateway/src/services/SweepPoller.ts` | Background balance checker (15s interval) |
| `packages/backend/ens-gateway/src/stores/UserStore.ts` | JSON-backed username → stealth key storage |
| `packages/backend/ens-gateway/src/stores/StealthAddressStore.ts` | JSON-backed generated address tracking |
| `packages/backend/ens-gateway/src/utils/dnsName.ts` | DNS wire-format name parser |
| `packages/backend/ens-gateway/src/utils/config.ts` | Environment variable configuration |

### Modified Files

| File | Change |
|------|--------|
| `packages/l1-bridge/src/contracts/index.ts` | Added `ObsidionStealthResolverAbi` |
| `packages/l1-bridge/src/index.ts` | Re-exported `ObsidionStealthResolverAbi` |
| `pnpm-workspace.yaml` | Added `packages/backend/ens-gateway` |

### Pre-existing Files (unchanged, reused)

| File | What it provides |
|------|-----------------|
| `packages/l1-bridge/src/stealth.ts` | `generateStealthDeposit()`, `deriveStealthKeys()`, ECDH |
| `packages/l1-bridge/src/create2.ts` | `computeSalt()`, `computeDepositAddress()`, `loadStealthDepositBytecode()` |
| `packages/l1-bridge/src/hash.ts` | `computeStealthTag()`, `computeStealthRecipientHash()` |
| `packages/l1-bridge/contracts/StealthDeposit.sol` | Auto-sweeping CREATE2 deposit contract |
| `packages/l1-bridge/contracts/StealthDepositFactory.sol` | Permissionless CREATE2 factory |
| `packages/backend/bridge-relayer/app.ts` | `POST /sweep-stealth` endpoint for L1 deploy + L2 claim |

---

## 9. Complete Data Flow (End to End)

```
1. Alice registers:
   POST /register { username: "alice", spendingPublicKey: "0x02abc...", l2Address: "0x..." }
   → Gateway stores: alice → { spendingPublicKey, l2Address }

2. Bob's wallet resolves alice.obsidion.eth:
   → Calls resolver.resolve(dnsEncode("alice.obsidion.eth"), addr(namehash))
   → Resolver reverts with OffchainLookup → wallet fetches gateway

3. Gateway generates stealth address:
   → ephemeralKey = random()
   → sharedSecret = ECDH(ephemeralKey, alice.spendingPublicKey)
   → stealthTag = sha256(sharedSecret || alice.l2Address)
   → recipientHash = sha256(DOMAIN_MAGIC || chainId || portal || stealthTag || nonce)
   → salt = keccak256(recipientHash || refundAddress || token)
   → depositAddress = CREATE2(factory, salt, initCode(recipientHash, ...))
   → Signs response, stores all params for poller

4. Bob sends 100 USDC to depositAddress (a plain ERC20 transfer)

5. SweepPoller detects balance at depositAddress:
   → Calls bridge-relayer POST /sweep-stealth with all params

6. Bridge relayer:
   → Calls factory.deploy(salt, recipientHash, refundAddress, token, portal)
   → StealthDeposit constructor sweeps 100 USDC to portal
   → Portal creates L1→L2 message with recipientHash
   → Relayer claims on L2 using sharedSecret + stealthTag

7. Alice receives 100 USDC on Aztec L2.
   Bob never learned Alice's L2 address.
   An on-chain observer cannot link this deposit to Alice.
```

---

## 10. Build & Run

### Prerequisites

Build the l1-bridge package first (ens-gateway depends on it):

```bash
pnpm --filter @obsidion/l1-bridge build
```

### Install & Start

```bash
pnpm install
pnpm --filter ens-gateway start
```

### Required Environment Variables

```
GATEWAY_SIGNER_PRIVATE_KEY=0x...   # Signs CCIP-Read responses
FACTORY_ADDRESS=0x...               # StealthDepositFactory
PORTAL_ADDRESS=0x...                # ObsidionTokenPortal
TOKEN_ADDRESS=0x...                 # ERC20 token
REFUND_ADDRESS=0x...                # Protocol refund address
RESOLVER_ADDRESS=0x...              # On-chain resolver (for signature domain)
```

### Optional Environment Variables

```
L1_RPC_URL=http://localhost:8545
L1_CHAIN_ID=31337
RELAYER_URL=http://localhost:3457
PORT=5030
RESPONSE_TTL=300                    # Seconds before signed response expires
SWEEP_POLL_INTERVAL=15000           # Milliseconds between balance checks
```

### Run Foundry Tests

```bash
cd packages/l1-bridge
forge test --match-path test/ObsidionStealthResolver.t.sol -vv
```

All 19 tests pass.
