/**
 * The self-finalize call builder, off-chain. The node-replay collaborators (archive resolution,
 * ancestry hints, signer approval, DA metadata) are mocked — they say nothing about the calldata —
 * while the ABI encoding, the addresses and the failure classification run for real. The batch is
 * decoded back with `PoolAbi`, its one entry's `processData` with `OxidePortalAbi`, and both are
 * compared field-for-field against what the relayer builds for the same burn
 * (`buildProcessWithdrawalRequest` + `toWithdrawalRequest`).
 */
import { describe, expect, it, vi, beforeEach } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  getAbiItem,
  getAddress,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Hex,
  type PublicClient,
} from "viem"
import { Fr } from "@aztec/aztec.js/fields"
import { Buffer32 } from "@aztec/foundation/buffer"
import { EthAddress } from "@aztec/foundation/eth-address"
import { OxidePortalAbi, PoolAbi } from "@oxide/l1-contracts"
import { EnclaveUnavailable } from "@oxide/oxide-client/errors.js"

const mocks = vi.hoisted(() => ({
  fetchWithdrawalsWithIds: vi.fn(),
  resolveArchive: vi.fn(),
  resolveBurnCheckpointArchive: vi.fn(),
  produceArchivedTxEffectsHints: vi.fn(),
  fetchSignerApprovalWitness: vi.fn(),
  extractMetadata: vi.fn(),
}))

vi.mock("../../src/oxide/publishedWithdrawal.js", () => ({
  fetchWithdrawalsWithIds: mocks.fetchWithdrawalsWithIds,
}))
vi.mock("@oxide/oxide-client/archive_ref.js", () => ({
  resolveArchive: mocks.resolveArchive,
  resolveBurnCheckpointArchive: mocks.resolveBurnCheckpointArchive,
}))
vi.mock("@oxide/oxide-client/produce_tx_effects_hints.js", () => ({
  produceArchivedTxEffectsHints: mocks.produceArchivedTxEffectsHints,
}))
vi.mock("@oxide/oxide-client/signer_approval.js", () => ({
  fetchSignerApprovalWitness: mocks.fetchSignerApprovalWitness,
}))
vi.mock("@oxide/oxide-lib/da_extractors.js", () => ({ extractMetadata: mocks.extractMetadata }))

const { buildWithdrawFinalizationCall, WithdrawFinalizationError } = await import(
  "../../src/oxide/withdrawFinalizationCall.js"
)

const PORTAL = ("0x" + "11".repeat(20)) as Hex
const POOL = ("0x" + "22".repeat(20)) as Hex
const SUBSIDY_MANAGER = ("0x" + "33".repeat(20)) as Hex
const RECIPIENT = ("0x" + "44".repeat(20)) as Hex
const BURN_TX = ("0x" + "0a".repeat(32)) as Hex
const TEE_SIGNATURE = ("0x" + "5e".repeat(65)) as Hex

const WITHDRAW_SELECTOR = toFunctionSelector(
  getAbiItem({ abi: OxidePortalAbi as Abi, name: "withdraw" }) as AbiFunction,
)

const PORTAL_CONTEXT = {
  l1Portal: PORTAL,
  l2Portal: "0x" + "0b".repeat(32),
  rollupVersion: 3n,
  l1ChainId: 11155111n,
}

const AMOUNT = 1_234_000_000_000_000_000n
/** The flat tip every burn now carries; the Pool pays it to whoever submits. */
const PROCESSOR_TIP = 100_000_000_000_000_000n
const PROVER_TIP = 7n
const RANDOMNESS = new Fr(0x1234n)
const MESSAGE_HASH = new Fr(0xfeedn)
const WITHDRAWAL_ID = Buffer32.fromString("0x" + "c1".repeat(32))
const ARCHIVE_ROOT = new Fr(0xa11cen)
const SIBLING_PATH = [new Fr(1n), new Fr(2n), new Fr(3n)]

const OUTBOX_WITNESS = {
  epochNumber: 9,
  numCheckpointsInEpoch: 4,
  leafIndex: 6n,
  siblingPath: { toFields: () => SIBLING_PATH },
}

/** The burn log plus its derived keys, as `fetchWithdrawalsWithIds` returns them. */
function publishedWithdrawal() {
  return {
    l1Recipient: EthAddress.fromString(RECIPIENT),
    amount: AMOUNT,
    processorTip: PROCESSOR_TIP,
    proverTip: PROVER_TIP,
    randomness: RANDOMNESS,
    signature: { sLo: new Fr(1n), sHi: new Fr(2n), rLo: new Fr(3n), rHi: new Fr(4n) },
    messageHash: MESSAGE_HASH,
    withdrawalId: WITHDRAWAL_ID,
  }
}

function enclaveOutput() {
  return {
    withdrawalId: WITHDRAWAL_ID,
    finalDigest: WITHDRAWAL_ID,
    signature: { toString: () => TEE_SIGNATURE },
  }
}

interface ScenarioOptions {
  /** Absent means the outbox has no covering root yet. */
  witness?: unknown
  spent?: boolean
  signs?: () => Promise<unknown>
}

function scenario(options: ScenarioOptions = {}) {
  const node = {
    getL2ToL1MembershipWitness: vi.fn(async () =>
      "witness" in options ? options.witness : OUTBOX_WITNESS,
    ),
    getBlockHashMembershipWitness: vi.fn(async () => ({ leafIndex: 0n })),
    getTxEffect: vi.fn(async () => ({ data: {} })),
  }
  const signer = {
    signWithdrawalFinalization: vi.fn(options.signs ?? (async () => enclaveOutput())),
  }
  const l1 = { readContract: vi.fn(async () => options.spent ?? false) }
  return {
    node,
    signer,
    l1,
    deps: {
      node: node as never,
      signer: signer as never,
      portalContext: PORTAL_CONTEXT,
      pool: POOL,
      withdrawalSubsidyManager: SUBSIDY_MANAGER,
      l1: l1 as unknown as PublicClient,
    },
  }
}

/** The single batch entry, decoded back out of the built `processWithdrawals` calldata. */
function decodeBatch(data: Hex) {
  const decoded = decodeFunctionData({ abi: PoolAbi, data })
  expect(decoded.functionName).toBe("processWithdrawals")
  const [portal, subsidyManager, withdrawals] = decoded.args as [
    Hex,
    Hex,
    readonly { processData: Hex; subsidyContext: Record<string, unknown> }[],
  ]
  expect(withdrawals).toHaveLength(1)
  return { portal, subsidyManager, entry: withdrawals[0]! }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fetchWithdrawalsWithIds.mockResolvedValue({
    withdrawals: [publishedWithdrawal()],
    anchorBlockHash: { toString: () => "anchor" },
  })
  mocks.resolveBurnCheckpointArchive.mockResolvedValue(ARCHIVE_ROOT)
  mocks.resolveArchive.mockResolvedValue({
    root: ARCHIVE_ROOT,
    checkpointNumber: 12,
    checkpointEndBlockHeader: {},
    witnessReferenceBlockNumber: 99,
  })
  mocks.produceArchivedTxEffectsHints.mockResolvedValue({
    txEffectsHints: { txBlockHeader: { hash: async () => "blockhash" } },
  })
  mocks.extractMetadata.mockResolvedValue({ publicKey: () => ({ x: 1n, y: 2n }) })
  mocks.fetchSignerApprovalWitness.mockResolvedValue({ leafSlot: 1n })
})

describe("buildWithdrawFinalizationCall", () => {
  it("submits to the Pool, batching the one burn against the withdrawal subsidy manager", async () => {
    const call = await buildWithdrawFinalizationCall(scenario().deps, { burnTxHash: BURN_TX })

    expect(call.to).toBe(POOL)
    expect(call.withdrawalId).toBe(WITHDRAWAL_ID.toString())

    const { portal, subsidyManager } = decodeBatch(call.data)
    expect(portal).toBe(getAddress(PORTAL))
    // The withdrawal-flow manager, not the deposit-flow one; the Pool rejects the zero address.
    expect(subsidyManager).toBe(getAddress(SUBSIDY_MANAGER))
  })

  it("carries the portal's own `withdraw` call as the entry's processData", async () => {
    const call = await buildWithdrawFinalizationCall(scenario().deps, { burnTxHash: BURN_TX })

    const decoded = decodeFunctionData({
      abi: OxidePortalAbi,
      data: decodeBatch(call.data).entry.processData,
    })
    expect(decoded.functionName).toBe("withdraw")
    expect(decoded.args[0]).toEqual({
      content: {
        recipient: getAddress(RECIPIENT),
        amount: AMOUNT,
        processorTip: PROCESSOR_TIP,
        proverTip: PROVER_TIP,
        randomness: RANDOMNESS.toBigInt(),
      },
      epochNumber: 9n,
      numCheckpointsInEpoch: 4n,
      leafIndex: 6n,
      path: SIBLING_PATH.map((field) => field.toString()),
      checkpointNumber: 12n,
      withdrawalId: WITHDRAWAL_ID.toString(),
      teeSignature: TEE_SIGNATURE,
    })
  })

  it("states the reward context the portal will report back, so the Pool's cross-check passes", async () => {
    const call = await buildWithdrawFinalizationCall(scenario().deps, { burnTxHash: BURN_TX })

    expect(decodeBatch(call.data).entry.subsidyContext).toEqual({
      operationSelector: WITHDRAW_SELECTOR,
      epochNumber: 9n,
      messageLeafIndex: 6n,
      pathLength: BigInt(SIBLING_PATH.length),
      // The tip the burn offered, paid out to whoever submits this batch.
      tip: PROCESSOR_TIP,
      // `netAfterTips`, which is what the portal puts in its own policy data.
      policyData: encodeAbiParameters(
        [
          {
            type: "tuple",
            components: [
              { name: "recipient", type: "address" },
              { name: "recipientAmount", type: "uint256" },
            ],
          },
        ],
        [{ recipient: RECIPIENT, recipientAmount: AMOUNT - PROCESSOR_TIP - PROVER_TIP }],
      ),
    })
  })

  it("builds a zero-tip burn down the same single path", async () => {
    mocks.fetchWithdrawalsWithIds.mockResolvedValue({
      withdrawals: [{ ...publishedWithdrawal(), processorTip: 0n }],
      anchorBlockHash: { toString: () => "anchor" },
    })
    const call = await buildWithdrawFinalizationCall(scenario().deps, { burnTxHash: BURN_TX })

    expect(call.to).toBe(POOL)
    const context = decodeBatch(call.data).entry.subsidyContext
    expect(context.tip).toBe(0n)
  })

  it("proves the burn's own message against the archive of its own checkpoint", async () => {
    const s = scenario()
    await buildWithdrawFinalizationCall(s.deps, { burnTxHash: BURN_TX })
    expect(mocks.resolveBurnCheckpointArchive.mock.calls[0]![1].toString()).toBe(BURN_TX)
    expect(mocks.resolveArchive).toHaveBeenCalledWith(expect.anything(), ARCHIVE_ROOT)
    expect(s.node.getL2ToL1MembershipWitness.mock.calls[0]![1]).toBe(MESSAGE_HASH)
  })

  it("names the index when the burn published no such withdrawal", async () => {
    await expect(
      buildWithdrawFinalizationCall(scenario().deps, { burnTxHash: BURN_TX, withdrawalIndex: 2 }),
    ).rejects.toThrow(/published 1 withdrawals; no index 2/)
  })

  describe("failure classification", () => {
    it("reports an already-released withdrawal before doing any work", async () => {
      const s = scenario({ spent: true })
      const err = await buildWithdrawFinalizationCall(s.deps, { burnTxHash: BURN_TX }).catch(
        (e) => e,
      )
      expect(err).toBeInstanceOf(WithdrawFinalizationError)
      expect(err.reason).toBe("already-finalized")
      expect(s.node.getL2ToL1MembershipWitness).not.toHaveBeenCalled()
      expect(s.signer.signWithdrawalFinalization).not.toHaveBeenCalled()
    })

    it("reports a burn whose epoch is not proven yet, and never calls the enclave", async () => {
      const s = scenario({ witness: undefined })
      const err = await buildWithdrawFinalizationCall(s.deps, { burnTxHash: BURN_TX }).catch(
        (e) => e,
      )
      expect(err).toBeInstanceOf(WithdrawFinalizationError)
      expect(err.reason).toBe("not-yet-finalizable")
      // The signature replays the burn checkpoint's blocks; nothing runs that speculatively.
      expect(mocks.produceArchivedTxEffectsHints).not.toHaveBeenCalled()
      expect(s.signer.signWithdrawalFinalization).not.toHaveBeenCalled()
    })

    it("reports an unreachable enclave off the vendored error type, keeping the cause", async () => {
      const cause = new EnclaveUnavailable("no healthy enclave", { status: 503 })
      const s = scenario({
        signs: async () => {
          throw cause
        },
      })
      const err = await buildWithdrawFinalizationCall(s.deps, { burnTxHash: BURN_TX }).catch(
        (e) => e,
      )
      expect(err).toBeInstanceOf(WithdrawFinalizationError)
      expect(err.reason).toBe("enclave-unavailable")
      expect(err.cause).toBe(cause)
    })

    it("propagates an enclave refusal rather than dressing it as an outage", async () => {
      const cause = new Error("enclave rejected the finalization")
      const s = scenario({
        signs: async () => {
          throw cause
        },
      })
      await expect(buildWithdrawFinalizationCall(s.deps, { burnTxHash: BURN_TX })).rejects.toBe(
        cause,
      )
    })

    it("asks the enclave to sign the published withdrawal's own message hash", async () => {
      // The enclave rejects a hash the burn tx did not attest, so handing it the right one is the
      // whole of the wallet's side of that check.
      const s = scenario()
      await buildWithdrawFinalizationCall(s.deps, { burnTxHash: BURN_TX })
      expect(s.signer.signWithdrawalFinalization).toHaveBeenCalledWith(
        expect.objectContaining({ messageHash: MESSAGE_HASH }),
      )
    })
  })
})
