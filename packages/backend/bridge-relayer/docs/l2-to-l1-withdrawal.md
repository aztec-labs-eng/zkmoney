# L2→L1 Withdrawal: Relayer Changes

## Background: Why is this needed?

The full paylink claim flow has two phases:

1. **L2 phase (user-triggered):** The user calls `L1SendToEmail.claim()` on L2. This verifies
   their JWT, burns the L2 tokens from the paylink contract, and calls `exit_to_l1_private()` on
   the bridge. That last call places an **L2→L1 message** in the Aztec outbox. At this point,
   tokens are gone from L2 but haven't appeared on L1 yet.

2. **L1 phase (relayer-triggered):** Someone must call `ObsidionTokenPortal.withdraw()` on L1
   to consume the outbox message and transfer the ERC20 tokens to the recipient. This is what
   the new relayer code handles.

The relayer is safe to do this because the withdrawal is **permissionless**: when
`exit_to_l1_private` was called, it encoded `address(0)` as `caller_on_l1`. The portal
verifies this value is in the message content, which means anyone can submit the proof —
but the recipient is also fixed in the message, so the relayer cannot redirect funds.

---

## How the L2→L1 Message Works

When `exit_to_l1_private()` runs inside the L2 bridge contract, it calls
`context.message_portal(portal, contentHash)`. This creates a structured message:

```
L2ToL1Msg {
  sender:    { actor: l2BridgeAddress, version: rollupVersion }
  recipient: { actor: portalAddress,   chainId: L1_CHAIN_ID }
  content:   sha256ToField(
               abi.encodeWithSignature(
                 "withdraw(address,uint256,address)",
                 l1Recipient, amount, address(0)
               )
             )
}
```

The `content` is a hash of the exact calldata that `ObsidionTokenPortal.withdraw()` will need
to reconstruct. This hash is what gets committed into the **outbox** — a Merkle tree on L1
that gets updated whenever an epoch is proven.

To consume the message on L1, the caller must provide:
- The raw parameters (`recipient`, `amount`, `address(0)`)
- The **epoch** the message belongs to
- The **leaf index** of the message in the outbox tree
- The **sibling path** (Merkle proof) proving the message exists in that epoch's tree

The portal recomputes the content hash from the parameters, rebuilds the full message, and
calls `outbox.consume(message, epoch, leafIndex, siblingPath)`. If the proof is valid and the
message hasn't been consumed before, it executes the transfer.

---

## New File: `src/L1Withdrawer.ts`

This class handles all five steps needed to finalize an L2→L1 withdrawal.

### `constructor`

```typescript
new L1Withdrawer(aztecNode, wallet, adminAccount, config)
```

Takes the Aztec node (for querying proven block numbers and outbox data), the ObsidionWallet
(for sending empty txs in sandbox mode), the admin account, and a config object containing
the portal address, token address, outbox address, rollup address, L1 RPC URL, and relayer
private key.

The config values for `outboxAddress` and `rollupAddress` come from
`aztecNode.getNodeInfo().l1ContractAddresses` — these are the Aztec protocol contracts
deployed alongside the rollup, not contracts we deployed ourselves.

---

### `waitForProvenBlock(blockNumber)` — private

Before the outbox can be consumed, the L2 block that contained the `claim()` transaction must
be **proven** (i.e. a validity proof for that epoch must have been submitted to the rollup on
L1 and accepted). Until that happens, the outbox tree root for that epoch doesn't exist on L1
and the portal will reject the withdrawal.

This method polls `aztecNode.getProvenBlockNumber()` until it returns a value `>= blockNumber`.

**Sandbox mode:** The sandbox only proves blocks when new blocks arrive. If we just poll, we'd
wait forever. So in sandbox mode the method interleaves calls to `sendEmptyTxs()` — which
sends a couple of no-op L2 transactions to trigger block production — with the proven-block
check. Each iteration: send 2 empty txs → check if proven → repeat until done or timeout.

**Production mode:** Just polls every 5 seconds with a deadline.

---

### `withdrawToL1(params)` — public

The main entry point. Takes `{ blockNumber, amount, recipient, l2BridgeAddress }` and
orchestrates all five steps:

#### Step 1: Wait for proven block

Calls `waitForProvenBlock(params.blockNumber)` as described above. Nothing else can proceed
until the block is proven.

#### Step 2: Get epoch number

```typescript
const rollup = new RollupContract(extendedClient, this.config.rollupAddress)
const checkpoint = CheckpointNumber.fromBlockNumber(BlockNumber(params.blockNumber))
const epoch = await rollup.getEpochNumberForCheckpoint(checkpoint)
```

The Aztec outbox is organized by **epoch** — each epoch covers multiple blocks grouped into
checkpoints. `ObsidionTokenPortal.withdraw()` needs the epoch number to look up the right
outbox tree root on L1. `RollupContract` is an Aztec SDK wrapper around the L1 rollup
contract that exposes this lookup.

`CheckpointNumber.fromBlockNumber` converts the L2 block number (a branded `BlockNumber` type)
to a `CheckpointNumber` — checkpoints and block numbers have a 1:1 relationship in the current
protocol.

#### Step 3: Compute the message leaf

```typescript
const leaf = await portalManager.getL2ToL1MessageLeaf(
  params.amount,
  EthAddress.fromString(params.recipient),
  params.l2BridgeAddress,
  EthAddress.ZERO,  // callerOnL1 = permissionless
)
```

`L1TokenPortalManager.getL2ToL1MessageLeaf` reconstructs the exact same content hash that was
created on L2 when `exit_to_l1_private` ran, then computes the full `L2ToL1Msg` struct and
hashes it to get the **leaf** — the value that was inserted into the outbox Merkle tree.

The `EthAddress.ZERO` for `callerOnL1` is critical: it must match what was encoded in the L2
message content. If you pass a different value, you get a different hash and the proof lookup
will fail.

#### Step 4: Compute membership witness

```typescript
const witness = await computeL2ToL1MembershipWitness(this.aztecNode, epoch, leaf)
```

This asks the Aztec node to traverse the outbox Merkle tree for the given epoch and find the
position of `leaf`. It returns:

- `leafIndex` — which position in the tree the message is at
- `siblingPath` — the sibling hashes needed to reconstruct the root (the Merkle proof)

Internally the Aztec node calls `getL2ToL1Messages(epoch)` which returns the full tree
structure for that epoch, then walks the tree looking for a leaf that matches. If the leaf
isn't found (wrong epoch, wrong parameters, message already consumed), it returns `undefined`
and we throw.

#### Step 5: Call portal withdraw

```typescript
await portalManager.withdrawFunds(
  params.amount,
  EthAddress.fromString(params.recipient),
  epoch,
  witness.leafIndex,
  witness.siblingPath,
)
```

`L1TokenPortalManager.withdrawFunds` calls `ObsidionTokenPortal.withdraw()` on L1 using the
relayer's wallet. The portal:
1. Reconstructs the L2→L1 message from the parameters
2. Calls `outbox.consume(message, epoch, leafIndex, siblingPath)`
3. The outbox verifies the Merkle proof against the stored epoch root
4. Marks the message as consumed (prevents replay)
5. Transfers the ERC20 tokens to `recipient`

`withdrawFunds` returns `void` — it resolves once the L1 transaction is mined, so by the time
it returns the tokens have already been transferred.

---

## Changes to `src/BridgeService.ts`

### `initializeL1Withdrawer()` — private

```typescript
private async initializeL1Withdrawer(): Promise<void>
```

Creates the `L1Withdrawer` instance on first use. Fetches `outboxAddress` and `rollupAddress`
from `aztecNode.getNodeInfo().l1ContractAddresses` (the same `getNodeInfo()` used elsewhere in
the service for chain info). All other config is already available from `BridgeServiceConfig`.

Called lazily the first time `withdrawFromL1` is invoked rather than in the constructor,
because `getNodeInfo()` is async and constructors can't be async.

### `withdrawFromL1(params)` — public

```typescript
async withdrawFromL1(params: {
  blockNumber: number   // block of the claim() tx
  amount: bigint
  recipient: `0x${string}`
}): Promise<`0x${string}`>
```

Public entry point. Lazily initializes the `L1Withdrawer`, resolves the L2 bridge address
from the deployed contract (via `getContractAddress()`), then delegates to
`L1Withdrawer.withdrawToL1`.

The L2 bridge address is needed because it's part of the L2→L1 message content — the outbox
message records which L2 contract sent it, and the message leaf computation needs to match.

---

## Changes to `package.json`

Added `@aztec/ethereum` as a direct dependency. It was previously only a transitive dependency
(pulled in by `@aztec/aztec.js`) and not importable directly. Two things from it are needed:

- **`RollupContract`** (`@aztec/ethereum/contracts/rollup`) — typed wrapper around the L1
  rollup contract ABI, providing `getEpochNumberForCheckpoint` and related methods
- **`createExtendedL1Client`** (`@aztec/ethereum/client`) — creates the
  `ExtendedViemWalletClient` type that `L1TokenPortalManager` requires. This is a viem client
  extended with both public and wallet actions, using a fallback transport. The plain
  `WalletClient` created by viem's `createWalletClient` (used elsewhere in the relayer) is not
  compatible with the Aztec SDK portal manager.

---

## Test: `test/spme.test.ts` — Step 6

Added after the existing assertion that L2 balance is 0:

```typescript
const l1TxHash = await bridgeService.withdrawFromL1({
  blockNumber: tx.blockNumber!,
  amount: DEPOSIT_AMOUNT,
  recipient: funderWallet.account.address,
})
```

`tx.blockNumber` comes from the `claim()` transaction receipt — this is the L2 block that
contains the `exit_to_l1_private` call and is therefore the block whose proof we need to wait
for.

The test reads the recipient's L1 ERC20 balance before and after, and asserts the difference
equals `DEPOSIT_AMOUNT`.

---

## End-to-End Summary

```
User calls claim()  →  L2 tokens burned  →  L2→L1 message in outbox

Relayer:
  waitForProvenBlock(blockNumber)
    └─ sandbox: sendEmptyTxs() → getProvenBlockNumber() → repeat
    └─ prod:    poll getProvenBlockNumber() every 5s

  getEpochNumberForCheckpoint(blockNumber)
    └─ asks the L1 rollup: which epoch does this block belong to?

  getL2ToL1MessageLeaf(amount, recipient, l2Bridge, address(0))
    └─ recomputes the sha256 content hash from withdrawal params
    └─ builds the full L2ToL1Msg struct
    └─ returns the leaf hash for Merkle proof lookup

  computeL2ToL1MembershipWitness(node, epoch, leaf)
    └─ asks the Aztec node for the outbox tree of that epoch
    └─ finds the leaf, returns { leafIndex, siblingPath }

  withdrawFunds(amount, recipient, epoch, leafIndex, siblingPath)
    └─ calls ObsidionTokenPortal.withdraw() on L1
    └─ portal: verify Merkle proof → mark consumed → transfer ERC20
```
