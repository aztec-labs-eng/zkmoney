/**
 * Unit tests for L1Withdrawer (src/L1Withdrawer.ts).
 *
 * External edges are mocked at the module boundary:
 *   - @aztec/ethereum/client   → createExtendedL1Client
 *   - @aztec/stdlib/messaging  → computeL2ToL1MembershipWitness, getL2ToL1MessageLeafId
 *   - @aztec/aztec.js/ethereum → L1TokenPortalManager
 *   - viem                     → getContract (pass-through for the rest)
 *   - @obsidion/sdk            → sendEmptyTxs (Network preserved)
 *
 * waitForProvenBlock polls every 5s in production mode, so those tests use
 * fake timers + vi.advanceTimersByTimeAsync. Rejection assertions are
 * attached BEFORE advancing time so the catch handler is in place when the
 * promise settles (otherwise Vitest flags unhandled rejections).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { Address, Chain, Hex } from "viem"
import { foundry } from "viem/chains"

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

const mockCreateExtendedL1Client = vi.fn()
const mockComputeL2ToL1MembershipWitness = vi.fn()
const mockGetL2ToL1MessageLeafId = vi.fn()
const mockGetL2ToL1MessageLeaf = vi.fn()
const mockGetContract = vi.fn()
const mockSendEmptyTxs = vi.fn()
const mockWithdrawPublished = vi.fn()
const mockTEEPortalContract = vi.fn()

vi.mock("@aztec/ethereum/client", () => ({
  createExtendedL1Client: (...args: unknown[]) => mockCreateExtendedL1Client(...args),
}))

vi.mock("@aztec/stdlib/messaging", () => ({
  computeL2ToL1MembershipWitness: (...args: unknown[]) =>
    mockComputeL2ToL1MembershipWitness(...args),
  getL2ToL1MessageLeafId: (...args: unknown[]) => mockGetL2ToL1MessageLeafId(...args),
}))

vi.mock("@aztec/aztec.js/ethereum", () => ({
  L1TokenPortalManager: vi.fn().mockImplementation(() => ({
    getL2ToL1MessageLeaf: mockGetL2ToL1MessageLeaf,
  })),
}))

vi.mock("viem", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    getContract: (...args: unknown[]) => mockGetContract(...args),
  }
})

vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    sendEmptyTxs: (...args: unknown[]) => mockSendEmptyTxs(...args),
  }
})

// L1Withdrawer.withdrawFunds delegates to oxide-client's `withdrawPublished`
// — mock it at the module boundary so tests assert the invocation shape
// (portal, node, signer, contract, txHash, archiveRoot) without exercising
// the real fetchPublishedWithdrawal / TEE-sign / portal.write.withdraw
// pipeline.
vi.mock("@oxide/oxide-client/l1_operations.js", () => ({
  withdrawPublished: (...args: unknown[]) => mockWithdrawPublished(...args),
}))

vi.mock("@oxide/l1-contracts", () => ({
  TEEPortalContract: vi
    .fn()
    .mockImplementation((...args: unknown[]) => mockTEEPortalContract(...args)),
}))

import { L1Withdrawer, AlreadyConsumedError } from "../src/L1Withdrawer.js"
import type { L1WithdrawerConfig, WithdrawParams } from "../src/L1Withdrawer.js"
import { Network } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { L1_RPC_URL } from "@obsidion/core/constants"

// ── Fixtures ─────────────────────────────────────────────────────────────────

const PORTAL_ADDRESS = "0x1111111111111111111111111111111111111111" as Address
const TOKEN_ADDRESS = "0x2222222222222222222222222222222222222222" as Address
const OUTBOX_ADDRESS = "0x3333333333333333333333333333333333333333" as Address
const ROLLUP_ADDRESS = "0x4444444444444444444444444444444444444444" as Address
const RECIPIENT = "0x5555555555555555555555555555555555555555" as Address
const RELAYER_PK = ("0x" + "11".repeat(32)) as Hex
// TxHash.fromString validates against the BN254 scalar-field modulus; the
// leading 0x01 byte keeps the value below the cap.
const L2_TX_HASH = ("0x01" + "ab".repeat(31)) as Hex

function makeConfig(overrides: Partial<L1WithdrawerConfig> = {}): L1WithdrawerConfig {
  return {
    portalAddress: PORTAL_ADDRESS,
    tokenAddress: TOKEN_ADDRESS,
    outboxAddress: OUTBOX_ADDRESS,
    rollupAddress: ROLLUP_ADDRESS,
    l1RpcUrl: L1_RPC_URL.LOCAL,
    relayerPrivateKey: RELAYER_PK,
    l1Chain: foundry as Chain,
    network: Network.TESTNET,
    timeoutSeconds: 300,
    ...overrides,
  }
}

function makeAztecNode(
  overrides: Partial<{
    getProvenBlockNumber: () => unknown
    getBlock: () => unknown
    getBlockByArchive: () => unknown
    getBlockNumber: () => unknown
  }> = {},
): any {
  return {
    getProvenBlockNumber: vi.fn().mockResolvedValue(100),
    // `withdrawToL1` reads the burn block's `checkpointNumber` to derive
    // the archive checkpoint passed into `withdrawPublished`.
    getBlock: vi.fn().mockResolvedValue({ checkpointNumber: 42 }),
    // `ensureWitnessReferenceBlock` looks up the checkpoint-end block by
    // archive root, then checks the current tip is at least one block past
    // it. Defaults: checkpoint-end block #100, tip #1000 — fast-path hit.
    getBlockByArchive: vi.fn().mockResolvedValue({ number: 100 }),
    getBlockNumber: vi.fn().mockResolvedValue(1000),
    ...overrides,
  }
}

function makeExtendedClient(
  overrides: Partial<{
    getBlockNumber: () => unknown
    getContractEvents: () => unknown
    writeContract: () => unknown
    waitForTransactionReceipt: () => unknown
  }> = {},
): any {
  return {
    getBlockNumber: vi.fn().mockResolvedValue(1_000_000n),
    getContractEvents: vi.fn().mockResolvedValue([]),
    writeContract: vi.fn().mockResolvedValue("0xl1txsent"),
    waitForTransactionReceipt: vi.fn().mockResolvedValue({ transactionHash: "0xl1txmined" }),
    ...overrides,
  }
}

function makeWitness(overrides: Partial<{ leafIndex: bigint; epochNumber: number }> = {}) {
  return {
    leafIndex: 7n,
    epochNumber: 42,
    siblingPath: {
      pathSize: 16,
      toBufferArray: () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)],
    },
    ...overrides,
  }
}

function makeOutboxContract(
  hasMessageBeenConsumedAtEpoch: ReturnType<typeof vi.fn> | ((args: unknown[]) => unknown) = vi
    .fn()
    .mockResolvedValue(false),
) {
  return {
    read: {
      hasMessageBeenConsumedAtEpoch:
        typeof hasMessageBeenConsumedAtEpoch === "function" &&
        !("mock" in hasMessageBeenConsumedAtEpoch)
          ? vi.fn(hasMessageBeenConsumedAtEpoch as (args: unknown) => unknown)
          : hasMessageBeenConsumedAtEpoch,
    },
  }
}

function makePortalContract(
  simulateWithdraw: ReturnType<typeof vi.fn> = vi
    .fn()
    .mockResolvedValue({ request: { mock: true } }),
) {
  return { simulate: { withdraw: simulateWithdraw } }
}

/**
 * Mock rollup contract for the third `getContract` call that
 * `L1Withdrawer.withdrawFunds` makes to read `archiveAt(epoch)`.
 */
function makeRollupContract(
  // Leading 0x01 keeps the value below the BN254 field modulus so Fr.fromString
  // doesn't reject. The actual root value doesn't matter — withdrawPublished is
  // mocked and never reads it.
  archiveAt: ReturnType<typeof vi.fn> = vi
    .fn()
    .mockResolvedValue(("0x01" + "ab".repeat(31)) as Hex),
) {
  return {
    read: {
      archiveAt,
    },
  }
}

function makeParams(overrides: Partial<WithdrawParams> = {}): WithdrawParams {
  return {
    blockNumber: 100,
    amount: 1_000_000_000_000_000_000n,
    recipient: RECIPIENT,
    // Top byte 0x00 keeps us below the BN254 field modulus.
    l2BridgeAddress: AztecAddress.fromStringUnsafe("0x00" + "cc".repeat(31)),
    l2TxHash: L2_TX_HASH,
    ...overrides,
  }
}

/**
 * Wire the downstream-of-waitForProvenBlock mocks so the call chain reaches
 * `withdrawPublished` and succeeds. The only `getContract` call is for the
 * rollup (to read `archiveAt(checkpointNumber)`); the vendored
 * `TEEPortalContract` wrapper is instantiated once and passed to
 * `withdrawPublished`, which returns the mined L1 txHash. The `outbox` /
 * `portal` fixture args are kept for API stability with the legacy tests
 * (and to support a future restore of the already-consumed precheck) but
 * are no longer wired into `getContract`.
 */
function wireSuccessfulWithdrawDownstream(
  _outbox: ReturnType<typeof makeOutboxContract> = makeOutboxContract(),
  _portal: ReturnType<typeof makePortalContract> = makePortalContract(),
  client: ReturnType<typeof makeExtendedClient> = makeExtendedClient(),
  rollup: ReturnType<typeof makeRollupContract> = makeRollupContract(),
  withdrawPublishedResult: { txHash: Hex } | undefined = { txHash: "0xl1txmined" as Hex },
) {
  mockCreateExtendedL1Client.mockReturnValue(client)
  mockGetContract.mockReturnValueOnce(rollup)
  mockTEEPortalContract.mockReturnValue({
    /* unused — withdrawPublished is mocked */
  })
  if (withdrawPublishedResult !== undefined) {
    mockWithdrawPublished.mockResolvedValue(withdrawPublishedResult)
  }
  return { outbox: _outbox, portal: _portal, client, rollup }
}

function resetAllModuleMocks() {
  mockCreateExtendedL1Client.mockReset()
  mockComputeL2ToL1MembershipWitness.mockReset()
  mockGetL2ToL1MessageLeafId.mockReset()
  mockGetL2ToL1MessageLeaf.mockReset()
  mockGetContract.mockReset()
  mockSendEmptyTxs.mockReset()
  mockWithdrawPublished.mockReset()
  mockTEEPortalContract.mockReset()
}

// ── waitForProvenBlock: production mode ─────────────────────────────────────

// `wireSuccessfulWithdrawDownstream` now wires three `getContract` calls
// (outbox + portal + rollup) plus the `withdrawPublished` mock; the
// `waitForProvenBlock` logic itself is unchanged.
describe("L1Withdrawer.waitForProvenBlock (production mode)", () => {
  beforeEach(() => {
    resetAllModuleMocks()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("proceeds immediately when the block is already proven", async () => {
    const aztecNode = makeAztecNode({ getProvenBlockNumber: vi.fn().mockResolvedValue(100) })
    wireSuccessfulWithdrawDownstream()
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams({ blockNumber: 100 }))).resolves.toBeDefined()

    expect(aztecNode.getProvenBlockNumber).toHaveBeenCalledTimes(1)
  })

  it("polls until the proven block reaches the target", async () => {
    const getProvenBlockNumber = vi
      .fn()
      .mockResolvedValueOnce(95)
      .mockResolvedValueOnce(98)
      .mockResolvedValue(100)
    const aztecNode = makeAztecNode({ getProvenBlockNumber })
    wireSuccessfulWithdrawDownstream()
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    const assertion = expect(
      withdrawer.withdrawToL1(makeParams({ blockNumber: 100 })),
    ).resolves.toBeDefined()
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    await assertion

    expect(getProvenBlockNumber).toHaveBeenCalledTimes(3)
  })

  it("tolerates up to 2 consecutive node errors before succeeding", async () => {
    const getProvenBlockNumber = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient 5xx"))
      .mockRejectedValueOnce(new Error("transient 5xx"))
      .mockResolvedValue(100)
    const aztecNode = makeAztecNode({ getProvenBlockNumber })
    wireSuccessfulWithdrawDownstream()
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    const assertion = expect(
      withdrawer.withdrawToL1(makeParams({ blockNumber: 100 })),
    ).resolves.toBeDefined()
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    await assertion

    expect(getProvenBlockNumber).toHaveBeenCalledTimes(3)
  })

  it("rejects after 3 consecutive node errors", async () => {
    const nodeError = new Error("biggity boogity im dead")
    const getProvenBlockNumber = vi.fn().mockRejectedValue(nodeError)
    const aztecNode = makeAztecNode({ getProvenBlockNumber })
    // No downstream wiring needed — we fail before reaching it.
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    const assertion = expect(
      withdrawer.withdrawToL1(makeParams({ blockNumber: 100 })),
    ).rejects.toBe(nodeError)
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    await assertion

    expect(getProvenBlockNumber).toHaveBeenCalledTimes(3)
  })

  it("rejects with a timeout error when the deadline passes without the block being proven", async () => {
    const getProvenBlockNumber = vi.fn().mockResolvedValue(50) // never reaches target
    const aztecNode = makeAztecNode({ getProvenBlockNumber })
    const withdrawer = new L1Withdrawer(
      aztecNode,
      {} as any,
      {} as any,
      {} as any,
      makeConfig({ timeoutSeconds: 1 }),
    )

    const assertion = expect(
      withdrawer.withdrawToL1(makeParams({ blockNumber: 100 })),
    ).rejects.toThrow(/Timed out waiting for block 100 to be proven/)
    await vi.advanceTimersByTimeAsync(6000)
    await assertion
  })
})

// ── waitForProvenBlock: sandbox mode ────────────────────────────────────────

describe("L1Withdrawer.waitForProvenBlock (sandbox mode)", () => {
  beforeEach(() => {
    resetAllModuleMocks()
  })

  it("interleaves sendEmptyTxs between polls to advance the chain", async () => {
    // Sandbox branch awaits sendEmptyTxs instead of setTimeout, so real
    // timers are fine here.
    const getProvenBlockNumber = vi
      .fn()
      .mockResolvedValueOnce(95)
      .mockResolvedValueOnce(98)
      .mockResolvedValue(100)
    const aztecNode = makeAztecNode({ getProvenBlockNumber })
    mockSendEmptyTxs.mockResolvedValue(undefined)
    wireSuccessfulWithdrawDownstream()
    const withdrawer = new L1Withdrawer(
      aztecNode,
      {} as any,
      {} as any,
      {} as any,
      makeConfig({ network: Network.SANDBOX }),
    )

    await expect(withdrawer.withdrawToL1(makeParams({ blockNumber: 100 }))).resolves.toBeDefined()

    // Two sendEmptyTxs calls: after block=95, after block=98. Then block=100 exits.
    expect(mockSendEmptyTxs).toHaveBeenCalledTimes(2)
    expect(getProvenBlockNumber).toHaveBeenCalledTimes(3)
  })
})

// ── Burn block resolution ──────────────────────────────────────────────────

// `withdrawToL1` reads the burn block's `checkpointNumber` to drive the
// archive lookup that `withdrawPublished` verifies against. If the node
// can't return the block, we fail fast before any L1 work.
describe("L1Withdrawer burn block resolution", () => {
  beforeEach(() => {
    resetAllModuleMocks()
  })

  it("rejects when the burn block is not found on the node", async () => {
    const aztecNode = makeAztecNode({ getBlock: vi.fn().mockResolvedValue(null) })
    mockCreateExtendedL1Client.mockReturnValue(makeExtendedClient())
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/Burn block .* not found/)
    expect(mockWithdrawPublished).not.toHaveBeenCalled()
  })
})

// ── withdrawFunds: archive lookup → withdrawPublished ───────────────────────

// `withdrawFunds` delegates the actual L1 send to oxide's `withdrawPublished`
// helper from `@oxide/oxide-client/l1_operations.js`. What it still owns
// directly: archive-root lookup via `rollup.archiveAt(checkpointNumber)`,
// the typed `TEEPortalContract` wrapper instantiation, and surfacing the L1
// txHash. The already-consumed precheck + post-tx integrity check are
// dropped: they relied on `L1TokenPortalManager.getL2ToL1MessageLeaf`,
// which builds an obsidion-shaped leaf the oxide bridge no longer emits.
// TODO: Restoring the precheck via oxide-side witness helpers is a follow-up.
describe("L1Withdrawer withdrawFunds path", () => {
  beforeEach(() => {
    resetAllModuleMocks()
  })

  it("invokes withdrawPublished and returns the mined tx hash when fresh", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const outbox = makeOutboxContract()
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    const result = await withdrawer.withdrawToL1(makeParams())

    expect(result).toBe("0xl1txmined")
    expect(mockWithdrawPublished).toHaveBeenCalledTimes(1)
    expect(aztecNode.getBlock).toHaveBeenCalledTimes(1)
  })

  it("passes the expected context + payload + options shape to withdrawPublished", async () => {
    // The 8-arg portal.withdraw call shape is now internal to oxide-client's
    // `withdrawPublished`. We pin the higher-level invocation contract:
    //   ctx:      { portal, node, signer, contract: l2BridgeAddress }
    //   payload:  { txHash, archiveRoot }
    //   options:  { waitForReceipt: true }
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const outbox = makeOutboxContract()
    const portal = makePortalContract()
    const teeSigner = { _name: "tee-signer" } as any
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, teeSigner, makeConfig())
    await withdrawer.withdrawToL1(makeParams())

    expect(mockWithdrawPublished).toHaveBeenCalledTimes(1)
    const [ctx, payload, options] = mockWithdrawPublished.mock.calls[0]!
    expect(ctx).toEqual(
      expect.objectContaining({
        portal: expect.anything(),
        node: aztecNode,
        signer: teeSigner,
        contract: expect.anything(),
      }),
    )
    // L2 bridge address is forwarded from withdrawParams.l2BridgeAddress.
    expect((ctx as any).contract.toString()).toBe(
      AztecAddress.fromStringUnsafe("0x00" + "cc".repeat(31)).toString(),
    )
    // payload: txHash + archiveRoot (derived from the burn block's checkpoint).
    expect(payload).toEqual(
      expect.objectContaining({
        txHash: expect.anything(),
        archiveRoot: expect.anything(),
      }),
    )
    // The TxHash forwarded matches the input l2TxHash.
    expect((payload as any).txHash.toString()).toBe(L2_TX_HASH)
    expect(options).toEqual({ waitForReceipt: true })
  })

  it("propagates errors from withdrawPublished without claiming a successful send", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const outbox = makeOutboxContract()
    const portal = makePortalContract()
    // Override the default success behavior — make withdrawPublished reject.
    wireSuccessfulWithdrawDownstream(outbox, portal, client, undefined, undefined)
    mockWithdrawPublished.mockRejectedValue(new Error("revert: insufficient balance"))

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/insufficient balance/)
  })

  it("throws when withdrawPublished resolves without an L1 txHash", async () => {
    // Defensive: withdrawPublished must return a hash for the worker to file
    // an `l1TxHash` on the job. A nullish hash means the call landed but the
    // wrapper lost track of it — surface that loudly instead of silently
    // marking the job done.
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const outbox = makeOutboxContract()
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client, undefined, undefined)
    mockWithdrawPublished.mockResolvedValue({ txHash: undefined })

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/returned no L1 txHash/)
  })
})
