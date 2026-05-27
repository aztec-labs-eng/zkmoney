# Obsidion CREATE2 Stealth Deposit Flow — Full Technical Walkthrough

This document traces every step in the CREATE2 E2E test (`create2flow.test.ts`), from key derivation
through ENS resolution, deposit, sweep, bridging, and L2 claim.

---

## Table of Contents

1. [The Big Picture](#1-the-big-picture)
2. [Stealth Key Derivation from the Aztec Secret](#2-stealth-key-derivation-from-the-aztec-secret)
3. [The HD Viewing Key Node](#3-the-hd-viewing-key-node)
4. [Deterministic Ephemeral Keys (Deposit)](#4-deterministic-ephemeral-keys-deposit)
5. [Deterministic Refund Addresses](#5-deterministic-refund-addresses)
6. [ECDH Shared Secret and Stealth Tag](#6-ecdh-shared-secret-and-stealth-tag)
7. [The CREATE2 Factory and Deposit Address](#7-the-create2-factory-and-deposit-address)
8. [The ENS Resolver — CCIP-Read (EIP-3668)](#8-the-ens-resolver--ccip-read-eip-3668)
9. [Server-Side: What Happens When a User Queries an ENS Name](#9-server-side-what-happens-when-a-user-queries-an-ens-name)
10. [Deposit Polling — How the SweepPoller Works](#10-deposit-polling--how-the-sweeppoller-works)
11. [Sweeping and Bridging to L2](#11-sweeping-and-bridging-to-l2)
12. [L2 Claim — Consuming the L1→L2 Message](#12-l2-claim--consuming-the-l1l2-message)
13. [The Resolver Is UX — Users Could Do All of This Themselves](#13-the-resolver-is-ux--users-could-do-all-of-this-themselves)
14. [Summary: Full E2E Timeline](#14-summary-full-e2e-timeline)

---

## 1. The Big Picture

The goal: Alice registers a human-readable name like `alice.obsidion.eth`. Bob resolves that name
and gets back a fresh, unique Ethereum address. Bob sends ERC20 tokens to that address. A relayer
detects the deposit, deploys a contract at that address via CREATE2, which atomically sweeps the
tokens through the oxide L1 `TEEPortal` into an Aztec L2 inbox message. The relayer then claims
that message on L2 — driving the oxide TEE-attested submit pipeline so the asserted-token bridge
mints private tokens to Alice's Aztec address.

Every resolution produces a new address. No two deposits are linkable on L1. The privacy comes from
the CREATE2 stealth contracts that can be called by either the relayer or the user to get funds into
the L2 inbox and then claimed onto Aztec

---

## 2. Stealth Key Derivation from the Aztec Secret

**File:** `packages/l1-bridge/src/stealth.ts` — `deriveStealthKeys()`

Alice starts with a single Aztec secret key (`Fr.random()` in the test). From this one secret, two
secp256k1 keypairs are derived using domain-separated SHA-256:

```
spendingPrivateKey = sha256("OBSIDION_STEALTH_SPENDING:" || secretKeyBytes) mod n
viewingPrivateKey  = sha256("OBSIDION_STEALTH_VIEWING:"  || secretKeyBytes) mod n
```

Where `n` is the secp256k1 curve order

The compressed public keys (33-byte, `02`/`03` prefix) are computed:

```
spendingPublicKey = spendingPrivateKey * G   (compressed)
viewingPublicKey  = viewingPrivateKey * G    (compressed)
```

**What each key is for:**

- **Spending key** — proves Alice's identity. She signs her ENS registration with it. The public key
  is stored on the gateway. Anyone who intercepts a deposit's ephemeral public key can compute a
  shared secret with the spending public key, but only Alice (with the spending _private_ key) can
  verify which deposits are hers.
- **Viewing key** — used to derive the HD node that the gateway needs for deterministic ephemeral
  key generation. The viewing private key is _not_ shared directly; instead, an HD child node is
  extracted and shared.

The keys for the app will be made using webauthn. We can wither derive them directly from the master
secret key. The alternative is to get the users to sign a message and we can derive the spending key
and viewing key from this sigature. This is useful for someone that already has an account (i.e
existing k1 account), this is the appoach used by both umbra and fluidkey.
[https://github.com/ScopeLift/umbra-protocol] ,
[https://github.com/fluidkey/fluidkey-stealth-account-kit]

---

## 3. The HD Viewing Key Node

**File:** `packages/l1-bridge/src/stealth.ts` — `extractViewingKeyNode()`

The viewing private key (32 bytes) is used as a BIP-32 master seed:

```typescript
const master = HDKey.fromMasterSeed(viewingKeyBytes)
const viewingKeyNode = master.derive("m/5564'/0'")
```

The path `m/5564'/0'` uses purpose `5564'` (a nod to EIP-5564 stealth addresses). The resulting
`HDKey` node can be serialized as an `xpriv` string and shared with the ENS gateway.

**Why share an HD node instead of the raw viewing key?**

The HD node can derive an unlimited number of child keys (one per deposit nonce), but it _cannot_
derive keys outside its subtree. The gateway can compute deterministic ephemeral keys for address
generation, but it cannot derive the spending private key — so it cannot steal funds. The spending
key lives only on Alice's device.

In the test:

```typescript
const aliceViewingKeyNodeXpriv = aliceViewingKeyNode.privateExtendedKey
// This xpriv string is sent to the gateway during registration
```

---

## 4. Deterministic Ephemeral Keys (Deposit)

**File:** `packages/l1-bridge/src/stealth.ts` — `generateDeterministicEphemeralKey()`

For each deposit (identified by a sequential `nonce`), a unique ephemeral private key is derived
from the viewing key node:

```
coinType = (0x80000000 | chainId) >>> 0       // ENSIP-11 coin type encoding
coinTypePart1 = (coinType >>> 16) & 0xFFFF    // upper 16 bits
coinTypePart2 = coinType & 0xFFFF             // lower 16 bits

parentNonce = nonce >> 28                      // upper bits (for large nonces)
childNonce  = nonce & 0x0FFFFFFF               // lower 28 bits

path = m/{coinTypePart1}'/{coinTypePart2}'/0'/{parentNonce}'/{childNonce}'
ephemeralPrivateKey = viewingKeyNode.derive(path).privateKey
```

**Why split the nonce?** BIP-32 child indices are 31-bit max (`2^31 - 1`). Splitting the nonce at
bit 28 allows up to `2^56` unique deposits per user.

**Why purpose `0'`?** `STEALTH_PURPOSE.DEPOSIT = 0` distinguishes deposit keys from refund keys
(purpose `1`).

For nonce `0` on Foundry chain (chainId `31337`):

```
coinType = 0x80007A69
path = m/32768'/31337'/0'/0'/0'
```

The ephemeral public key (`ephemeralPrivateKey * G`, compressed) is stored by the gateway and made
available for recipient scanning.

---

## 5. Deterministic Refund Addresses

**File:** `packages/l1-bridge/src/stealth.ts` — `generateDeterministicRefundAddress()`

Each deposit also has a paired refund address, derived from the same viewing key node but with
purpose `1'` (REFUND) instead of `0'` (DEPOSIT):

```
path = m/{coinTypePart1}'/{coinTypePart2}'/1'/{parentNonce}'/{childNonce}'
refundKey = viewingKeyNode.derive(path)
```

The Ethereum address is derived the standard way:

```
uncompressedPubkey = secp256k1.getPublicKey(refundKey.privateKey, false)
pubkeyWithoutPrefix = uncompressedPubkey[1:]          // strip 0x04 prefix
hash = keccak256(pubkeyWithoutPrefix)
refundAddress = hash[12:]                              // last 20 bytes
```

**Why a per-deposit refund address?** If tokens get stuck (wrong token sent, partial deposit, etc.),
the refund address can call `StealthDeposit.recover()`. Because the refund address is derived from
Alice's viewing key node, only Alice (or the gateway, which holds the xpriv) can claim refunds. This
prevents the protocol from being a custodian of stuck funds.

---

## 6. ECDH Shared Secret and Stealth Tag

**File:** `packages/l1-bridge/src/stealth.ts` — `generateStealthDeposit()`, `computeSharedSecret()`
**File:** `packages/l1-bridge/src/hash.ts` — `computeStealthTag()`, `computeStealthRecipientHash()`

### Shared Secret (ECDH)

```
sharedSecret = ECDH(ephemeralPrivateKey, spendingPublicKey)
             = (ephemeralPrivateKey * spendingPublicKey).x
```

Specifically, `secp256k1.getSharedSecret(ephemeralPrivKey, spendingPubKeyBytes, true)` returns a
compressed point. Bytes `[1..33]` are the x-coordinate — that's the shared secret.

Alice can independently compute the same shared secret:
`ECDH(spendingPrivateKey, ephemeralPublicKey)` gives the same x-coordinate (ECDH commutativity).

### Stealth Tag

```
stealthTag = sha256ToField(sharedSecret[32 bytes] || recipientL2Address[32 bytes])
```

`sha256ToField` computes SHA-256 and reduces the result into the BN254 scalar field (Aztec's native
field). The shared secret is first reduced `mod Fr.MODULUS` to match Noir's `Field` semantics.

The stealth tag is unique per deposit (because the ephemeral key changes with each nonce). It
replaces Alice's raw L2 address everywhere on-chain, so an L1 observer never sees Alice's actual
Aztec address.

### Stealth Recipient Hash

```
recipientHash = sha256ToField(
  DOMAIN_MAGIC[16]  ||   // "OBSIDION_BRIDGE\0"
  chainId[8]        ||   // big-endian uint64
  portalAddress[20] ||   // L1 portal address
  stealthTag[32]    ||   // replaces raw recipient
  nonce[8]               // big-endian uint64
)
```

Layout: 84 bytes total. This is what goes on-chain as the `recipientHash` field of the oxide
`TEEPortal.Deposit` event and inside the L1→L2 inbox message's content hash. The same layout is
used in the Noir contract's `compute_stealth_recipient_hash`, ensuring the L2 claim can verify it
matches.

---

## 7. The CREATE2 Factory and Deposit Address

### Computing the Deposit Address (Off-Chain)

**File:** `packages/l1-bridge/src/create2.ts` — `computeSalt()`, `computeDepositAddress()`

The salt combines all the deposit parameters:

```
salt = keccak256(recipientHash || refundAddress || tokenAddress)
```

The deposit address uses the standard EIP-1014 CREATE2 formula:

```
encodedArgs = abi.encode([bytes32, address, address, address],
                          [recipientHash, refundAddress, tokenAddress, portalAddress])

initCode = StealthDeposit.creationBytecode ++ encodedArgs

initCodeHash = keccak256(initCode)

depositAddress = keccak256(0xFF || factoryAddress || salt || initCodeHash)[12:]
```

The `stealthDepositBytecode` is loaded from the Foundry artifact
(`out/StealthDeposit.sol/StealthDeposit.json`) at startup via `loadStealthDepositBytecode()`.

**This is entirely off-chain.** No transaction is needed. The address is deterministic — if you know
the factory address, the salt, and the bytecode, you can compute the address anyone can
independently verify.

### The StealthDepositFactory Contract

**File:** `packages/l1-bridge/contracts/StealthDepositFactory.sol`

A minimal factory with three functions:

- `deploy(salt, recipientHash, refundAddress, token, portal)` — deploys `StealthDeposit` via
  CREATE2, emits `StealthDepositDeployed`
- `computeAddress(...)` — pure CREATE2 address computation (on-chain equivalent of the TypeScript
  function)
- `computeSalt(recipientHash, refundAddress, token)` — pure salt computation

### The StealthDeposit Contract

**File:** `packages/l1-bridge/contracts/StealthDeposit.sol`

The entire bridging logic is in the constructor:

```solidity
constructor(bytes32 _recipientHash, address _refundAddress, address _token, address _portal) {
    refundAddress = _refundAddress;

    IERC20 token = IERC20(_token);
    uint256 balance = token.balanceOf(address(this));

    if (balance > 0) {
        token.forceApprove(_portal, balance);
        // Oxide TEEPortal `deposit(bytes32,uint256,bytes)`. The third arg is
        // `predicateAuth` — empty here because the vendored MockPredicate used
        // in sandbox/test deploys accepts any caller.
        ITEEPortal(_portal).deposit(_recipientHash, balance, "");
    }
}
```

When the factory calls `new StealthDeposit{salt: salt}(...)`:

1. The contract is deployed at the pre-computed CREATE2 address
2. The constructor checks its own ERC20 balance (tokens Bob sent earlier)
3. It approves the portal and calls `portal.deposit(recipientHash, balance, "")`
4. The portal pulls the tokens, computes the claim content hash, and pushes an L1→L2 message to
   the Aztec inbox

All of this happens in a **single transaction**: deploy + sweep + bridge.

The contract also has a `recover(token, amount)` function callable only by the refund address, for
recovering tokens that got stuck (e.g., wrong token type sent).

---

## 8. The ENS Resolver — CCIP-Read (EIP-3668)

**File:** `packages/l1-bridge/contracts/ObsidionStealthResolver.sol`

The on-chain resolver implements ENSIP-10 (wildcard resolution) with EIP-3668 (CCIP-Read):

### `resolve(name, data)` — Always Reverts

```solidity
function resolve(bytes calldata name, bytes calldata data) external view override returns (bytes memory) {
    bytes memory callData = abi.encode(name, data);
    revert OffchainLookup(
        address(this),
        gatewayURLs,
        callData,
        this.resolveWithProof.selector,
        callData  // extraData
    );
}
```

This is **not** a failure. EIP-3668 defines `OffchainLookup` as a structured revert that
CCIP-Read-aware clients (MetaMask, viem, ethers.js) handle automatically:

1. The client sees the `OffchainLookup` revert
2. It fetches the gateway URL with the encoded call data
3. It calls back to `resolveWithProof()` with the gateway's response

### `resolveWithProof(response, extraData)` — Verifies and Returns

```solidity
function resolveWithProof(bytes calldata response, bytes calldata extraData) external view returns (bytes memory) {
    (address depositAddress, uint64 expires, bytes memory sig) = abi.decode(response, (address, uint64, bytes));

    if (block.timestamp > expires) revert ResponseExpired();

    bytes32 messageHash = keccak256(abi.encodePacked(address(this), extraData, depositAddress, expires));
    bytes32 ethSignedHash = _toEthSignedMessageHash(messageHash);

    address recovered = ethSignedHash.recover(sig);
    if (recovered != signer) revert InvalidSignature();

    return abi.encode(depositAddress);
}
```

The signature binds: `resolverAddress || originalCallData || depositAddress || expires`. This
prevents replay across different resolvers, different queries, or expired responses.

The `signer` is set at deployment — it's the gateway's signing key.

---

## 9. Server-Side: What Happens When a User Queries an ENS Name

### Step 1: Registration (One-Time Setup)

**File:** `packages/backend/ens-gateway/src/routes/register.ts`

Alice registers by POSTing to `/register`:

```json
{
  "username": "alice",
  "spendingPublicKey": "0x02abc...",
  "l2Address": "0x1234...",
  "viewingKeyNodeXpriv": "xprv9s21...",
  "signature": "0xdef..."
}
```

The gateway:

1. Validates the username (ENSIP normalization)
2. Validates the spending public key (33 bytes, valid secp256k1 point)
3. Validates the xpriv (can be deserialized by `HDKey.fromExtendedKey()`)
4. Recomputes
   `messageHash = sha256("OBSIDION_ENS_REGISTER:" || username || spendingPublicKey || l2Address || viewingKeyNodeXpriv)`
5. Recovers the signer from the ECDSA signature and verifies it matches the spending public key
6. Stores the record in `UserStore` (persisted to `data/users.json`)

### Step 2: Resolution (Every Lookup)

**File:** `packages/backend/ens-gateway/src/routes/resolve.ts`

When Bob's wallet resolves `alice.obsidion.eth`:

1. The on-chain resolver reverts with `OffchainLookup`, directing the client to the gateway
2. The client calls `GET /{resolverAddress}/{callData}` on the gateway

The gateway handler:

```
a. Decode callData → [dnsName, innerCallData]
b. Parse DNS name → "alice" (extractUsername strips the domain labels)
c. Look up Alice in UserStore → { spendingPublicKey, l2Address, viewingKeyNodeXpriv }
d. Call stealthService.generate(spendingPublicKey, l2Address, "alice", viewingKeyNodeXpriv)
```

### Step 3: StealthAddressService.generate()

**File:** `packages/backend/ens-gateway/src/services/StealthAddressService.ts`

```typescript
generate(spendingPublicKey, l2Address, username, viewingKeyNodeXpriv) {
  // 1. Get next sequential nonce for this user (0, 1, 2, ...)
  const nonce = StealthAddressStore.nextNonce(username)

  // 2. Deserialize the HD viewing key node
  const viewingKeyNode = HDKey.fromExtendedKey(viewingKeyNodeXpriv)

  // 3. Generate stealth deposit params (calls into l1-bridge/stealth.ts):
  //    - Derives ephemeral key at path m/.../0'/{nonce}'
  //    - Computes ECDH shared secret with Alice's spending public key
  //    - Computes stealth tag: sha256ToField(sharedSecret || l2Address)
  //    - Computes recipient hash: sha256ToField(DOMAIN || chainId || portal || stealthTag || nonce)
  const stealthParams = generateStealthDeposit(
    spendingPublicKey, l2Address, nonce,
    config.portalAddress, config.l1ChainId, viewingKeyNode
  )

  // 4. Derive refund address at path m/.../1'/{nonce}'
  const refundAddress = generateDeterministicRefundAddress(viewingKeyNode, nonce, config.l1ChainId)

  // 5. Compute CREATE2 salt and address
  const salt = computeSalt(stealthParams.recipientHash, refundAddress, config.tokenAddress)
  const depositAddress = computeDepositAddress(
    config.factoryAddress, salt, stealthParams.recipientHash,
    refundAddress, config.tokenAddress, config.portalAddress, this.bytecode
  )

  // 6. Persist all params for the sweep poller
  StealthAddressStore.addAddress({
    depositAddress, salt, recipientHash, refundAddress,
    ephemeralPublicKey, sharedSecret,
    nonce, recipient: l2Address, username, status: "pending"
  })

  return { depositAddress, salt, recipientHash, ... }
}
```

### Step 4: Signing the Response

**File:** `packages/backend/ens-gateway/src/services/SigningService.ts`

```typescript
const messageHash = keccak256(
  encodePacked(
    ["address", "bytes", "address", "uint64"],
    [resolverAddress, callData, depositAddress, expires],
  ),
)

const signature = account.signMessage({ message: { raw: hexToBytes(messageHash) } })
// EIP-191 personal sign: "\x19Ethereum Signed Message:\n32" prefix
```

The response is ABI-encoded as `(address depositAddress, uint64 expires, bytes signature)` and
returned to the client.

### Step 5: On-Chain Verification

The client calls `resolver.resolveWithProof(response, extraData)`. The resolver recomputes the
message hash, recovers the signer from the signature, and verifies it matches the trusted signer
address. If valid, it returns the deposit address.

---

## 10. Deposit Polling — How the SweepPoller Works

**File:** `packages/backend/ens-gateway/src/services/SweepPoller.ts`

The `SweepPoller` is a background service in the ENS gateway that monitors all generated stealth
addresses for incoming deposits:

```typescript
// Runs every config.sweepPollInterval ms (default 15s)
private async tick() {
  if (this.isRunning) return  // concurrency guard
  this.isRunning = true

  const pending = StealthAddressStore.getPendingAddresses()  // all status="pending" records

  for (const record of pending) {
    const balance = await publicClient.readContract({
      address: config.tokenAddress,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [record.depositAddress],
    })

    if (balance > 0n) {
      await this.triggerSweep(record)
    }
  }

  this.isRunning = false
}
```

When a balance is detected:

1. Update status to `"sweeping"`
2. POST to the bridge relayer's `/sweep` endpoint with the stored parameters:
   ```json
   {
     "depositAddress": "0x...",
     "salt": "0x...",
     "recipientHash": "0x...",
     "refundAddress": "0x...",
     "recipient": "0x...",
     "ephemeralPubKey": "0x...",
     "sharedSecret": "0x..."
   }
   ```
3. Store the returned `jobId` on the record
4. If the POST fails, revert status to `"pending"` for retry on next tick

**Note:** In the E2E test, the poller interval is set to ~999,999,999ms (effectively disabled). The
test manually POSTs to `/sweep` to trigger the sweep synchronously.

---

## 11. Sweeping and Bridging to L2

### Bridge Relayer `/sweep` Handler

**File:** `packages/backend/bridge-relayer/src/routes/sweep.ts`

The relayer receives the sweep request, validates it against `sweepRequestSchema`
(`{ salt, recipientHash, refundAddress, recipient, sharedSecret }`), creates a
`Job` with a random UUID, and enqueues it in a `JobQueue` (concurrency 10). The
job worker drives the two-phase flow described next.

### BridgeService — sweep + claim flow

**File:** `packages/backend/bridge-relayer/src/BridgeService.ts`

**Step 1: Deploy the StealthDeposit contract (L1)**

```typescript
const sweep = await this.getSweepManager().submitSweep(salt, recipientHash, refundAddress)
```

`SweepManager.submitSweep()` (`packages/l1-bridge/src/SweepManager.ts`) sends the transaction:

```typescript
const txHash = await relayerClient.writeContract({
  address: factoryAddress,
  abi: StealthDepositFactoryAbi,
  functionName: "deploy",
  args: [salt, recipientHash, refundAddress, tokenAddress, portalAddress],
})
```

This single L1 transaction:

1. **Deploys** `StealthDeposit` at the CREATE2 address via the factory
2. The **constructor** runs: checks `balanceOf(this)`, finds Bob's tokens
3. Calls `token.forceApprove(portal, balance)`
4. Calls `portal.deposit(recipientHash, balance, "")` (oxide `TEEPortal`; empty `predicateAuth`)
5. The **portal** transfers the tokens to itself, computes
   `contentHash = sha256ToField(selector("claim(bytes32,uint256)") || recipientHash || amount)`, and
   calls `inbox.sendL2Message(l2Bridge, contentHash, CONSTANT_SECRET_HASH)` to push an L1→L2 message

The portal emits `Deposit(recipientHash, amount, key, index)`. The `SweepManager` parses this
event to extract:

- `amount` — how many tokens were bridged
- `messageLeafIndex` — the position of the message in the Aztec inbox tree
- `messageKey` — the message's unique key

**Step 2: Claim on L2 — see next section.**

---

## 12. L2 Claim — Consuming the L1→L2 Message

**File:** `packages/backend/bridge-relayer/src/L2Claimer.ts`

### Waiting for the Message

After the L1 sweep, the relayer needs to wait for the Aztec rollup to process the L1→L2 message:

```typescript
// Re-derive the stealth recipient hash to match what the Noir contract will verify
const stealthRecipientHash = computeStealthRecipientHash(portalAddress, stealthTag, nonce, chainId)

// Build claim params
const claimParams = {
  recipient: aliceL2Address,
  amount,
  recipientHash: stealthRecipientHash,
  messageLeafIndex,
  ...
}

// Compute the full L1→L2 message hash
const contentHash = computeClaimContentHash(recipientHash, amount)
const message = new L1ToL2Message(
  L1Actor(portalAddress, chainId),
  L2Actor(l2BridgeAddress, rollupVersion),
  Fr(contentHash),
  Fr(CONSTANT_SECRET_HASH),
  Fr(messageLeafIndex)
)
const messageHash = message.hash()
```

In sandbox mode, the claimer loops:

1. Send 2 empty L2 transactions to advance the epoch (force block production)
2. Check `isL1ToL2MessageReady(node, messageHash)` — is the inbox tree updated?
3. Repeat until ready (up to 300s timeout)

### Executing the L2 Claim

The L2 bridge is the vendored oxide `AssertedToken` Noir contract — it owns the
private balance state directly, so there is no separate `Token` contract to mint
into. The relayer drives the claim through `@oxide/oxide-client/l2_operations.js::submit()`,
which orchestrates the TEE-attested capsule payload required by the
asserted-token PXE-side validation predicates. The on-chain call shape is:

```typescript
bridge.methods.claim(
  aliceL2Address,        // recipient's Aztec address
  amount,                // amount to mint
  Fr(sharedSecret),      // ECDH shared secret (mod Fr)
  Fr(messageLeafIndex),  // position in inbox tree
)
```

`submit()` first simulates the claim with only a seed capsule to collect
offchain effects, builds a `TokenOperation` (claim has empty `spentNotes`, one
`createdNote`, one `DepositClaim` with inbox membership witness), asks the TEE
signer to sign the created note's siloed hash, then resubmits with all
capsules attached (`TEE_NOTES`, `TEE_REQUIRED_NULLIFIERS`, `TEE_METADATA`,
`TEE_EXIT_MESSAGE_HASHES`). Without this orchestration the PXE silently drops
the freshly-minted note during discovery — `validation.nr`'s seven predicates
AND-fail.

The `AssertedToken` contract's `claim` then:

1. Reads the L1 portal address and chain id it was constructed with.
2. Recomputes `compute_stealth_recipient_hash(sharedSecret, recipient, portal, chainId)`
   internally — the stealth tag is no longer trusted from the caller; it is
   derived from arguments the contract already has.
3. Computes the `contentHash` the same way the L1 portal did
   (`sha256("claim(bytes32,uint256)" || recipientHash || amount)`).
4. Consumes the L1→L2 message from the inbox via
   `consume_l1_to_l2_message(content_hash, CONSTANT_SECRET, portal, message_leaf_index)`,
   which reverts if any field of the recomputed message doesn't match.
5. Inserts an `AssertedNote` of `amount` into the recipient's `balances` map and
   delivers it.

The portal address and chain ID that feed step 2 are read from contract storage
/ message context, not from the caller. The caller only supplies the recipient
and the shared secret — anyone with both can reconstruct the stealth tag, but
only Alice (who knows her spending key) can have computed the shared secret in
the first place.

After claiming, Alice's private balance increases:

```typescript
const balance = await l2Token.methods.balance_of_private(aliceL2Address).simulate()
// balance === 100n * 10n**18n
```

---

## 13. The Resolver Is UX — Users Could Do All of This Themselves

The ENS resolver and gateway are purely **convenience infrastructure**. Every step in the flow uses
permissionless, deterministic operations that any user could execute manually:

### What Alice could do without the gateway:

1. **Derive her own stealth keys:** Call `deriveStealthKeys(myAztecSecret)` locally
2. **Extract her own viewing key node:** Call `extractViewingKeyNode(viewingPrivateKey)` locally
3. **Share her spending public key out-of-band** — post it on a website, share via QR code, put it
   in her Twitter bio

### What Bob could do without the resolver:

1. **Get Alice's spending public key** from wherever she published it
2. **Generate an ephemeral key:** Call
   `generateStealthDeposit(aliceSpendingPubKey, aliceL2Address, nonce, portal, chainId)` — this can
   use a random ephemeral key (no viewing key node needed)
3. **Compute the refund address** — or use his own address
4. **Compute the CREATE2 deposit address:** Call `computeSalt()` and `computeDepositAddress()` with
   the StealthDeposit bytecode
5. **Send ERC20 tokens** to the computed address
6. **Publish the ephemeral public key** so Alice can scan for it

### What anyone (including Alice) could do to complete the bridge:

1. **Call `StealthDepositFactory.deploy()`** with the correct parameters — the factory is
   permissionless, anyone can deploy the StealthDeposit contract
2. The constructor auto-sweeps to the portal — no special access needed
3. **Claim on L2** — the Noir contract verifies the math, not the caller's identity. Anyone can
   submit the claim transaction as long as they have the correct shared secret and stealth tag

### What the gateway/resolver automates:

- **Nonce management:** The gateway tracks per-user nonces to ensure no collisions
- **Deterministic ephemeral keys:** Using the viewing key node, the gateway derives the same keys
  Alice would — no out-of-band key exchange needed for each deposit
- **ENS integration:** Bob just resolves a name. His wallet doesn't need to know about stealth
  addresses, ECDH, or CREATE2
- **Deposit monitoring:** The SweepPoller watches for funded addresses and triggers the sweep
  automatically
- **L2 claiming:** The relayer waits for the inbox message and submits the L2 claim

The gateway is a **trust-for-liveness** component: if it goes down, deposits can still be manually
swept by anyone who has the parameters. It's a **trust-for-privacy** component in that it learns
Alice's L2 address (it needs it to compute stealth tags), but it **cannot steal funds** because the
on-chain contracts are permissionless and the math is deterministic.

---

## 14. Summary: Full E2E Timeline

```
┌─────────────────────────────────────────────────────────────────┐
│ SETUP (one-time)                                                │
│                                                                 │
│ Alice:                                                          │
│   aztecSecret = Fr.random()                                     │
│   stealthKeys = deriveStealthKeys(aztecSecret)                  │
│   viewingKeyNode = extractViewingKeyNode(viewingPrivateKey)     │
│   POST /register { username, spendingPubKey, l2Address, xpriv } │
│                                                                 │
│ Contracts deployed:                                             │
│   L1: StealthDepositFactory, oxide TEEPortal, MockPredicate,   │
│       MockERC20, ObsidionStealthResolver                        │
│       (resolver carries gateway URL + signer)                   │
│   L2: AssertedToken (vendored oxide bridge; owns balances)     │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ RESOLUTION (each deposit)                                       │
│                                                                 │
│ Bob's wallet: resolver.resolve("alice.obsidion.eth")            │
│   → OffchainLookup revert → client fetches gateway              │
│                                                                 │
│ Gateway:                                                        │
│   nonce = nextNonce("alice")           // 0, 1, 2, ...          │
│   ephemeralKey = derive(viewingKeyNode, nonce)                  │
│   sharedSecret = ECDH(ephemeralKey, alice.spendingPubKey)       │
│   stealthTag = sha256ToField(sharedSecret || alice.l2Address)   │
│   recipientHash = sha256ToField(DOMAIN || chain || portal       │
│                                  || stealthTag || nonce)        │
│   refundAddr = derive(viewingKeyNode, nonce, purpose=REFUND)    │
│   salt = keccak256(recipientHash || refundAddr || token)        │
│   depositAddr = CREATE2(factory, salt, initCode)                │
│   sig = sign(resolver || callData || depositAddr || expires)    │
│   → return (depositAddr, expires, sig)                          │
│                                                                 │
│ On-chain: resolveWithProof verifies sig → returns depositAddr   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ DEPOSIT                                                         │
│                                                                 │
│ Bob: ERC20.transfer(depositAddr, 100 tokens)                    │
│   (no contract at this address yet — just an ERC20 balance)     │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ SWEEP DETECTION                                                 │
│                                                                 │
│ SweepPoller (every 15s):                                        │
│   for each pending address:                                     │
│     balance = ERC20.balanceOf(depositAddr)                      │
│     if balance > 0:                                             │
│       POST /sweep { salt, recipientHash, refundAddr,            │
│                     recipient, sharedSecret }                    │
│       (no stealthTag/nonce — bridge recomputes the tag)         │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ L1 SWEEP + BRIDGE (single transaction)                          │
│                                                                 │
│ Relayer: factory.deploy(salt, recipientHash, refundAddr,        │
│                          token, portal)                         │
│                                                                 │
│   → CREATE2 deploys StealthDeposit at depositAddr               │
│   → Constructor: balanceOf(this) = 100 tokens                   │
│   → Constructor: token.approve(portal, 100)                     │
│   → Constructor: portal.deposit(recipientHash, 100, "")         │
│                  (oxide TEEPortal; empty predicateAuth)         │
│   → Portal: transferFrom(deposit, portal, 100)                  │
│   → Portal: inbox.sendL2Message(l2Bridge, contentHash, secret)  │
│   → Event: Deposit(recipientHash, 100, key, leafIndex)          │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ L2 CLAIM                                                        │
│                                                                 │
│ Relayer waits for L1→L2 message to be consumable:               │
│   → Polls isL1ToL2MessageReady(messageHash)                     │
│   → In sandbox: sends empty txs to advance epoch                │
│                                                                 │
│ Relayer drives oxide-client submit() (TEE-attested capsules):   │
│   bridge.claim(                                                 │
│     aliceL2Address, amount, sharedSecret, messageLeafIndex      │
│   )                                                             │
│                                                                 │
│ AssertedToken Noir contract:                                    │
│   → Recomputes recipientHash = compute_stealth_recipient_hash(  │
│       sharedSecret, recipient, portal, chainId)                 │
│       — derived from args + storage, not trusted from caller    │
│   → Recomputes contentHash and consume_l1_to_l2_message,        │
│     which reverts if any field doesn't match the inbox entry    │
│   → Inserts AssertedNote(amount) into balances[recipient]       │
│                                                                 │
│ Result: Alice has 100 tokens in her private L2 balance           │
└─────────────────────────────────────────────────────────────────┘
```

---

## Key Files Reference

| File                                                                 | Purpose                                                        |
| -------------------------------------------------------------------- | -------------------------------------------------------------- |
| `packages/l1-bridge/src/stealth.ts`                                  | Stealth key derivation, ECDH, ephemeral keys, refund addresses |
| `packages/l1-bridge/src/hash.ts`                                     | Stealth tag, recipient hash, content hash computation          |
| `packages/l1-bridge/src/create2.ts`                                  | CREATE2 salt and address computation                           |
| `packages/l1-bridge/src/SweepManager.ts`                             | L1 factory.deploy() and event parsing                          |
| `packages/l1-bridge/contracts/StealthDeposit.sol`                    | Auto-sweeping deposit contract                                 |
| `packages/l1-bridge/contracts/StealthDepositFactory.sol`             | CREATE2 factory                                                |
| `packages/l1-bridge/contracts/ObsidionStealthResolver.sol`           | CCIP-Read ENS resolver                                         |
| `vendor/oxide/l1-contracts/src/oxide/TEEPortal.sol`                  | L1→L2 bridge portal (oxide vendored)                           |
| `vendor/oxide/noir-projects/asserted_token_contract/src/main.nr`     | L2 bridge / token (vendored; `claim`, `withdraw`, balance)     |
| `packages/backend/ens-gateway/src/routes/resolve.ts`                 | CCIP-Read gateway handler                                      |
| `packages/backend/ens-gateway/src/services/StealthAddressService.ts` | Orchestrates stealth address generation                        |
| `packages/backend/ens-gateway/src/services/SigningService.ts`        | Signs gateway responses                                        |
| `packages/backend/ens-gateway/src/services/SweepPoller.ts`           | Background deposit monitoring                                  |
| `packages/backend/bridge-relayer/src/BridgeService.ts`               | Orchestrates sweep + L2 claim                                  |
| `packages/backend/bridge-relayer/src/L2Claimer.ts`                   | L2 message waiting + claim execution                           |
| `packages/backend/bridge-relayer/test/create2flow.test.ts`           | The E2E test                                                   |
