/**
 * Unit tests for L1Withdrawer (src/L1Withdrawer.ts).
 *
 * External edges are mocked at the module boundary:
 *   - @aztec/ethereum/client     → createExtendedL1Client
 *   - @aztec/stdlib/messaging    → getL2ToL1MessageLeafId
 *   - @aztec/aztec.js/ethereum   → L1TokenPortalManager
 *   - viem                       → getContract (pass-through for the rest)
 *   - @obsidion/sdk              → sendEmptyTxs (Network preserved)
 *   - ./findWitnessMatchingL1Root → findWitnessMatchingL1Root (the truncation
 *     search has its own unit tests; mocking the module boundary keeps these
 *     tests focused on `withdrawToL1` orchestration)
 *
 * waitForProvenBlock polls every 5s in production mode, so those tests use
 * fake timers + vi.advanceTimersByTimeAsync. Rejection assertions are
 * attached BEFORE advancing time so the catch handler is in place when the
 * promise settles (otherwise Vitest flags unhandled rejections).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { Address, Chain, Hex } from "viem"
import { foundry } from "viem/chains"
import { zeroHash } from "viem"

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

const mockCreateExtendedL1Client = vi.fn()
const mockGetL2ToL1MessageLeafId = vi.fn()
const mockGetL2ToL1MessageLeaf = vi.fn()
const mockGetContract = vi.fn()
const mockSendEmptyTxs = vi.fn()
const mockFindWitnessMatchingL1Root = vi.fn()

vi.mock("@aztec/ethereum/client", () => ({
  createExtendedL1Client: (...args: unknown[]) => mockCreateExtendedL1Client(...args),
}))

vi.mock("@aztec/stdlib/messaging", () => ({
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

vi.mock("../src/utils/findWitnessMatchingL1Root.js", () => ({
  findWitnessMatchingL1Root: (...args: unknown[]) => mockFindWitnessMatchingL1Root(...args),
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
const WITNESS_ROOT = ("0x" + "44".repeat(32)) as Hex
const L1_ROOT = ("0x" + "55".repeat(32)) as Hex
const EPOCH_NUMBER = 42
const BLOCK_NUMBER = 100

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
    getTxReceipt: () => unknown
  }> = {},
): any {
  return {
    getProvenBlockNumber: vi.fn().mockResolvedValue(BLOCK_NUMBER),
    getTxReceipt: vi
      .fn()
      .mockResolvedValue({ epochNumber: EPOCH_NUMBER, blockNumber: BLOCK_NUMBER }),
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

function makeWitness(
  overrides: Partial<{
    leafIndex: bigint
    epochNumber: number
    root: { toString: () => string }
  }> = {},
) {
  return {
    leafIndex: 7n,
    epochNumber: EPOCH_NUMBER,
    root: { toString: () => WITNESS_ROOT },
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
  getRootData: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(L1_ROOT),
) {
  return {
    read: {
      hasMessageBeenConsumedAtEpoch:
        typeof hasMessageBeenConsumedAtEpoch === "function" &&
        !("mock" in hasMessageBeenConsumedAtEpoch)
          ? vi.fn(hasMessageBeenConsumedAtEpoch as (args: unknown) => unknown)
          : hasMessageBeenConsumedAtEpoch,
      getRootData,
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

function makeParams(overrides: Partial<WithdrawParams> = {}): WithdrawParams {
  return {
    blockNumber: 100,
    amount: 1_000_000_000_000_000_000n,
    recipient: RECIPIENT,
    // Top byte 0x00 keeps us below the BN254 field modulus.
    l2BridgeAddress: AztecAddress.fromString("0x00" + "cc".repeat(31)),
    l2TxHash: L2_TX_HASH,
    ...overrides,
  }
}

/**
 * Wire the downstream-of-waitForProvenBlock mocks so the call chain reaches
 * portal.withdraw and succeeds. Individual tests can override parts.
 *
 * Default behavior: tx receipt yields a valid epoch+block, outbox returns a
 * non-zero L1 root, witness search returns a `match`, and the consumed-bitmap
 * check transitions false→true across the simulate+write.
 */
function wireSuccessfulWithdrawDownstream(
  outbox: ReturnType<typeof makeOutboxContract> = makeOutboxContract(
    // isConsumedBefore=false, isConsumedAfter=true.
    vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
  ),
  portal: ReturnType<typeof makePortalContract> = makePortalContract(),
  client: ReturnType<typeof makeExtendedClient> = makeExtendedClient(),
) {
  mockCreateExtendedL1Client.mockReturnValue(client)
  mockGetL2ToL1MessageLeafId.mockReturnValue(0x1234n)
  mockGetL2ToL1MessageLeaf.mockResolvedValue({ toString: () => "0xleaf" })
  mockGetContract.mockReturnValueOnce(outbox).mockReturnValueOnce(portal)
  mockFindWitnessMatchingL1Root.mockResolvedValue({
    kind: "match",
    witness: makeWitness(),
    truncatedTo: 3,
  })
  return { outbox, portal, client }
}

function resetAllModuleMocks() {
  mockCreateExtendedL1Client.mockReset()
  mockGetL2ToL1MessageLeafId.mockReset()
  mockGetL2ToL1MessageLeaf.mockReset()
  mockGetContract.mockReset()
  mockSendEmptyTxs.mockReset()
  mockFindWitnessMatchingL1Root.mockReset()
}

// ── waitForProvenBlock: production mode ─────────────────────────────────────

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
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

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
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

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
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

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
    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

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
      makeConfig({ network: Network.SANDBOX }),
    )

    await expect(withdrawer.withdrawToL1(makeParams({ blockNumber: 100 }))).resolves.toBeDefined()

    // Two sendEmptyTxs calls: after block=95, after block=98. Then block=100 exits.
    expect(mockSendEmptyTxs).toHaveBeenCalledTimes(2)
    expect(getProvenBlockNumber).toHaveBeenCalledTimes(3)
  })
})

// ── Witness lookup ─────────────────────────────────────────────────────────

// ── withdrawToL1: getTxReceipt → outbox.getRootData → findWitness → simulate ─
//
// `findWitnessMatchingL1Root` is mocked at the module boundary; its truncation
// search has its own unit tests. These tests cover `withdrawToL1` orchestration
// (epoch lookup, L1-root branch, helper-result branch) and `withdrawFunds`
// behavior (already-consumed recovery, simulate → write → post-tx check).

describe("L1Withdrawer withdrawToL1 (L1-root reconciliation + withdrawFunds)", () => {
  beforeEach(() => {
    resetAllModuleMocks()
  })

  // ── new-path branches: epoch unsettled / zero L1 root / no witness match ──

  it("throws when the tx receipt has no epoch yet (block not settled)", async () => {
    const aztecNode = makeAztecNode({
      getTxReceipt: vi.fn().mockResolvedValue({ epochNumber: undefined, blockNumber: undefined }),
    })
    wireSuccessfulWithdrawDownstream()

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/has no epoch yet/)
    expect(mockGetContract).not.toHaveBeenCalled()
    expect(mockFindWitnessMatchingL1Root).not.toHaveBeenCalled()
  })

  it("throws when the L1 outbox has no committed root for the epoch yet (zeroHash)", async () => {
    const aztecNode = makeAztecNode()
    const outbox = makeOutboxContract(
      vi.fn().mockResolvedValue(false),
      vi.fn().mockResolvedValue(zeroHash),
    )
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/not yet submitted/)
    expect(outbox.read.getRootData).toHaveBeenCalledWith([BigInt(EPOCH_NUMBER)])
    expect(mockFindWitnessMatchingL1Root).not.toHaveBeenCalled()
    expect(portal.simulate.withdraw).not.toHaveBeenCalled()
  })

  it("throws when no truncation matches the L1 root (node ahead of rollup proof)", async () => {
    const aztecNode = makeAztecNode()
    const outbox = makeOutboxContract()
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal)
    mockFindWitnessMatchingL1Root.mockResolvedValue({ kind: "no-match", checkpointCount: 5 })

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(
      /No truncation of epoch 42 produces L1 root/,
    )
    expect(portal.simulate.withdraw).not.toHaveBeenCalled()
  })

  it("throws when the witness helper reports missing tx/block/epoch data on the node", async () => {
    const aztecNode = makeAztecNode()
    const outbox = makeOutboxContract()
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal)
    mockFindWitnessMatchingL1Root.mockResolvedValue({ kind: "missing-data" })

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/No truncation of epoch 42/)
    expect(portal.simulate.withdraw).not.toHaveBeenCalled()
  })

  // ── existing-path coverage: rewired to the new flow ──────────────────────

  it("returns the prior l1 tx hash when the message is already consumed and a MessageConsumed log is found", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient({
      getContractEvents: vi.fn().mockResolvedValue([{ transactionHash: "0xprior" as Hex }]),
    })
    const outbox = makeOutboxContract(vi.fn().mockResolvedValue(true)) // consumed
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    const result = await withdrawer.withdrawToL1(makeParams())

    expect(result).toBe("0xprior")
    expect(portal.simulate.withdraw).not.toHaveBeenCalled()
    expect(client.writeContract).not.toHaveBeenCalled()
  })

  it("throws AlreadyConsumedError when consumed but the log scan misses", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient({
      getContractEvents: vi.fn().mockResolvedValue([]), // no hit
    })
    const outbox = makeOutboxContract(vi.fn().mockResolvedValue(true))
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toBeInstanceOf(AlreadyConsumedError)
    expect(portal.simulate.withdraw).not.toHaveBeenCalled()
  })

  it("still throws AlreadyConsumedError when the log scan itself fails (getContractEvents rejects)", async () => {
    // findMessageConsumedTxHash swallows the log error and returns null, so
    // the outer path treats it identically to "log not found".
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient({
      getContractEvents: vi.fn().mockRejectedValue(new Error("eth_getLogs rejected")),
    })
    const outbox = makeOutboxContract(vi.fn().mockResolvedValue(true))
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toBeInstanceOf(AlreadyConsumedError)
  })

  it("submits portal.withdraw and returns the mined tx hash when the message is fresh", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const hasMessageBeenConsumedAtEpoch = vi
      .fn()
      .mockResolvedValueOnce(false) // isConsumedBefore
      .mockResolvedValueOnce(true) // isConsumedAfter
    const outbox = makeOutboxContract(hasMessageBeenConsumedAtEpoch)
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    const result = await withdrawer.withdrawToL1(makeParams())

    expect(result).toBe("0xl1txmined")
    expect(aztecNode.getTxReceipt).toHaveBeenCalledTimes(1)
    expect(outbox.read.getRootData).toHaveBeenCalledWith([BigInt(EPOCH_NUMBER)])
    expect(mockFindWitnessMatchingL1Root).toHaveBeenCalledTimes(1)
    // Helper invoked with (node, leaf, txHash, l1Root) — last arg is the L1 root.
    expect(mockFindWitnessMatchingL1Root.mock.calls[0][3]).toBe(L1_ROOT)
    expect(portal.simulate.withdraw).toHaveBeenCalledTimes(1)
    expect(client.writeContract).toHaveBeenCalledWith({ mock: true })
    expect(client.waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ hash: "0xl1txsent", timeout: 180_000 }),
    )
    expect(hasMessageBeenConsumedAtEpoch).toHaveBeenCalledTimes(2)
  })

  it("rejects when the post-tx consumption check returns false", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const hasMessageBeenConsumedAtEpoch = vi
      .fn()
      .mockResolvedValueOnce(false) // before
      .mockResolvedValueOnce(false) // after — inconsistent state
    const outbox = makeOutboxContract(hasMessageBeenConsumedAtEpoch)
    const portal = makePortalContract()
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(
      /not consumed after withdrawal/,
    )
  })

  it("propagates errors from portal.simulate.withdraw without writing", async () => {
    const aztecNode = makeAztecNode()
    const client = makeExtendedClient()
    const outbox = makeOutboxContract(vi.fn().mockResolvedValue(false))
    const portal = makePortalContract(
      vi.fn().mockRejectedValue(new Error("revert: insufficient balance")),
    )
    wireSuccessfulWithdrawDownstream(outbox, portal, client)

    const withdrawer = new L1Withdrawer(aztecNode, {} as any, {} as any, makeConfig())

    await expect(withdrawer.withdrawToL1(makeParams())).rejects.toThrow(/insufficient balance/)
    expect(client.writeContract).not.toHaveBeenCalled()
  })
})
