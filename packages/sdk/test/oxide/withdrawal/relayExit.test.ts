import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import { requestMessageLeaf } from "@aztec-relay/relay-lib/outbox.js"
import { relayRequest, relayRequestId } from "@obsidion/app-client/relay_calls.js"
import { RelayWithdrawalAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  StablecoinWithdrawalRoute,
  encodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { EnclaveUnavailable } from "@oxide/oxide-client/errors.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import {
  encodeFinalizationData,
  getFinalizationDataContentHash,
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import {
  decodeAbiParameters,
  getAddress,
  toFunctionSelector,
  type Hex,
  type PublicClient,
} from "viem"
import {
  buildRelayExitRequest,
  burnCheckpointArchive,
  isBurnCheckpointed,
  relayExitKind,
  relayExitMessage,
  RelayExitNotCheckpointedError,
  RelayExitTippedError,
  type PendingRelayExit,
} from "../../../src/oxide/withdrawal/relayExit.js"
import { WithdrawFinalizationError } from "../../../src/oxide/withdrawal/withdrawFinalizationCall.js"
import {
  RELAY_GAS_LIMITS,
  RELAY_TTL_SECONDS,
  type RelayOperationKind,
} from "../../../src/services/relay/relayQuote.js"
import type { SponsoredRelay } from "../../../src/services/relay/sponsoredRelay.js"

const address = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const ADAPTER = address("ad")
const PORTAL = address("11")
const EXECUTOR = address("44")
const ROLLUP = address("a1")
const RECIPIENT = EthAddress.fromString(address("66"))
const USER = AztecAddress.fromBigIntUnsafe(0xa11cen)
const SPONSOR = AztecAddress.fromBigIntUnsafe(0x5b0n)
const NOW = 1_800_000_000n
const BURN_TX = TxHash.fromField(new Fr(0xb0b0n))
const BURN_BLOCK = 42
const CHECKPOINT = 7
const ARCHIVE_ROOT = new Fr(0xa7c41en)
const ANCHOR_BLOCK_HASH = { anchor: true }
const TEE_SIGNATURE = `0x${"aa".repeat(32)}${"bb".repeat(32)}1b` as Hex

const portal = {
  l2Token: AztecAddress.fromBigIntUnsafe(10n),
  l1Portal: EthAddress.fromString(PORTAL),
  teeRegistry: EthAddress.fromString(address("7e")),
  rollupVersion: 3n,
  l1ChainId: 31337n,
}

const finalizationData = (userPayload: Buffer): WithdrawalFinalizationData => ({
  executor: EthAddress.fromString(EXECUTOR),
  amount: 1_000n * 10n ** 18n,
  proverTip: 0n,
  randomness: new Fr(0x5eedn),
  withdrawalSignature: { sLo: new Fr(1n), sHi: new Fr(2n), rLo: new Fr(3n), rHi: new Fr(4n) },
  userPayload,
})
const PLAIN = finalizationData(
  encodePlainWithdrawalPayload({ recipient: RECIPIENT, relayerTip: 0n }),
)

const pendingExit = (data = PLAIN, over: Partial<PendingRelayExit> = {}): PendingRelayExit => ({
  adapter: ADAPTER,
  portal: PORTAL,
  executor: EXECUTOR,
  burnTxHash: BURN_TX.toString(),
  finalizationRequest: `0x${encodeFinalizationData(data).toString("hex")}`,
  ...over,
})

/** A node that holds the burn in block 42 of checkpoint 7, whose last block is 43. */
function nodeStub(status: TxStatus = TxStatus.CHECKPOINTED) {
  const mined = status !== TxStatus.PENDING && status !== TxStatus.DROPPED
  return {
    getTxReceipt: vi.fn(async () => ({ status, blockNumber: mined ? BURN_BLOCK : undefined })),
    getBlockData: vi.fn(async (param: number | { archive: Fr }) =>
      typeof param === "number"
        ? { checkpointNumber: CHECKPOINT }
        : { checkpointNumber: CHECKPOINT, header: { end: 43, archive: param.archive } },
    ),
    getCheckpointsData: vi.fn(async ({ from }: { from: number }) => [
      { checkpointNumber: from, startBlock: 40, blockCount: 4, archive: { root: ARCHIVE_ROOT } },
    ]),
  }
}

/** A RelaySponsor that pays for every adapter function, with a latency tip cap of 50. */
function relayStub(subscribed = true): SponsoredRelay {
  const simulated = (result: unknown) => ({ simulate: async () => ({ result }) })
  const relays = Object.fromEntries(
    [16, 32, 64, 128, 256, 512, 1024, 2048].map((size) => [
      `relay_${size}_fields`,
      (user: AztecAddress, params: unknown, fields: Fr[]) => ({
        call: `relay_${size}_fields`,
        user,
        params,
        fields,
      }),
    ]),
  )
  return {
    sponsor: {
      address: SPONSOR,
      methods: {
        ...relays,
        subscribe: (user: AztecAddress) => ({ call: "subscribe", user }),
        is_subscribed: () => simulated(subscribed),
        get_tip_caps: () => simulated({ max_relay_tip: 10n ** 20n, max_latency_tip: 50n }),
        get_max_gas_limit: () => simulated(10_000_000n),
      },
    } as never,
    user: USER,
    l1Client: {
      getBlock: async () => ({ baseFeePerGas: 10n ** 10n, timestamp: NOW }),
      estimateMaxPriorityFeePerGas: async () => 10n ** 9n,
      readContract: async () => 2n * 10n ** 7n,
    } as unknown as PublicClient,
    rollup: ROLLUP,
  }
}

/** What a build needs, with the oxide-client steps replaced: they read a real tx effect and call an enclave. */
function harness(
  opts: { status?: TxStatus; spent?: boolean; data?: WithdrawalFinalizationData } = {},
) {
  const data = opts.data ?? PLAIN
  const messageHash = relayExitMessage(portal, data)
  const node = nodeStub(opts.status)
  const located = { txHash: BURN_TX, finalizationData: data, messageHash, messageIndexInTx: 0 }
  const steps = {
    burnWithdrawal: vi.fn(async () => ({ ...located, contentHash: Fr.ZERO, withdrawalIndex: 0 })),
    resolveWithdrawal: vi.fn(async () => ({ ...located, anchorBlockHash: ANCHOR_BLOCK_HASH })),
    signWithdrawalFinalization: vi.fn(async () => ({
      withdrawalId: computeWithdrawalId(BURN_TX, messageHash),
      signature: { toString: () => TEE_SIGNATURE },
    })),
  }
  const deps = {
    node,
    signer: { teeRegistry: portal.teeRegistry },
    portal,
    executor: EXECUTOR,
    l1: { readContract: vi.fn(async () => opts.spent ?? false) },
  }
  const build = (exit = pendingExit(data), options = {}, relay = relayStub()) =>
    buildRelayExitRequest(deps as never, exit, relay, options, steps as never)
  return { build, steps, node, messageHash, deps }
}

const adapterFunction = (name: string) =>
  RelayWithdrawalAdapterAbi.find((item) => item.type === "function" && item.name === name)!

describe("isBurnCheckpointed", () => {
  it.each([
    [TxStatus.DROPPED, false],
    [TxStatus.PENDING, false],
    [TxStatus.PROPOSED, false],
    [TxStatus.CHECKPOINTED, true],
    [TxStatus.PROVEN, true],
    [TxStatus.FINALIZED, true],
  ])("reads a %s burn as ready: %s", (status, ready) => {
    expect(isBurnCheckpointed(status)).toBe(ready)
  })
})

describe("relayExitMessage", () => {
  it("is the Outbox leaf of the token's message to the portal, as relay-lib hashes a leaf", () => {
    // relay-lib hashes its request message with these roles: an L2 sender, an L1 recipient and a content.
    const leaf = requestMessageLeaf(getFinalizationDataContentHash(PLAIN).toString(), {
      ledger: portal.l2Token,
      vault: PORTAL,
      rollupVersion: portal.rollupVersion,
      chainId: portal.l1ChainId,
    })

    expect(relayExitMessage(portal, PLAIN)).toEqual(leaf)
  })

  it("differs by portal domain and by withdrawal", () => {
    const message = relayExitMessage(portal, PLAIN)
    expect(relayExitMessage({ ...portal, rollupVersion: 4n }, PLAIN)).not.toEqual(message)
    expect(relayExitMessage(portal, { ...PLAIN, randomness: new Fr(1n) })).not.toEqual(message)
  })
})

describe("burnCheckpointArchive", () => {
  it("anchors at the archive that ends the burn's own checkpoint", async () => {
    const node = nodeStub(TxStatus.CHECKPOINTED)

    const archive = await burnCheckpointArchive(node as never, BURN_TX)

    expect(archive.root).toEqual(ARCHIVE_ROOT)
    expect(archive.checkpointNumber).toBe(CHECKPOINT)
    expect(node.getBlockData).toHaveBeenCalledWith(BURN_BLOCK)
    expect(node.getCheckpointsData).toHaveBeenCalledWith({ from: CHECKPOINT, limit: 1 })
    expect(node.getBlockData).toHaveBeenCalledWith({ archive: ARCHIVE_ROOT })
  })

  it.each([TxStatus.PENDING, TxStatus.PROPOSED])("has no archive for a %s burn", async (status) => {
    const node = nodeStub(status)

    await expect(burnCheckpointArchive(node as never, BURN_TX)).rejects.toThrow(
      RelayExitNotCheckpointedError,
    )
    expect(node.getCheckpointsData).not.toHaveBeenCalled()
  })

  it("has no archive while the node lists no checkpoint that holds the burn's block", async () => {
    const node = nodeStub()
    node.getCheckpointsData.mockResolvedValue([
      {
        checkpointNumber: CHECKPOINT,
        startBlock: 30,
        blockCount: 4,
        archive: { root: ARCHIVE_ROOT },
      },
    ])

    await expect(burnCheckpointArchive(node as never, BURN_TX)).rejects.toThrow(
      RelayExitNotCheckpointedError,
    )
  })
})

describe("relayExitKind", () => {
  const stablecoin = (route: StablecoinWithdrawalRoute, daiForGas = 0n, relayerTip = 0n) =>
    encodeStablecoinWithdrawalPayload({
      route,
      recipient: RECIPIENT,
      daiForGas,
      minOut: route === StablecoinWithdrawalRoute.DAI ? 0n : 5n,
      recoveryCommitment: `0x00${"01".repeat(31)}`,
      relayerTip,
    })

  it.each<[string, Buffer, RelayOperationKind]>([
    ["a plain payout", PLAIN.userPayload, "withdrawal"],
    ["a DAI payout", stablecoin(StablecoinWithdrawalRoute.DAI), "withdrawal"],
    ["a USDC payout", stablecoin(StablecoinWithdrawalRoute.USDC), "withdrawalSwap"],
    [
      "a DAI payout with a gas share",
      stablecoin(StablecoinWithdrawalRoute.DAI, 9n),
      "withdrawalSwap",
    ],
    ["a payload past withdraw4", Buffer.alloc(129), "withdrawalMultiStep"],
    ["a payload past withdraw32", Buffer.alloc(1025), "withdrawalLarge"],
  ])("gives %s its gas limit", (_, payload, kind) => {
    expect(relayExitKind("0x01", payload)).toBe(kind)
  })

  it.each([
    ["plain", encodePlainWithdrawalPayload({ recipient: RECIPIENT, relayerTip: 3n })],
    ["stablecoin", stablecoin(StablecoinWithdrawalRoute.DAI, 0n, 3n)],
  ])("refuses a %s payload that offers a relayer tip", (_, payload) => {
    expect(() => relayExitKind("0x01", payload)).toThrow(RelayExitTippedError)
  })
})

describe("buildRelayExitRequest", () => {
  it("requests the adapter call that releases the burn, anchored at the burn's checkpoint", async () => {
    const { build, steps, messageHash } = harness()

    const { interactions, requests, withdrawalId } = await build()

    expect(withdrawalId).toBe(computeWithdrawalId(BURN_TX, messageHash).toString())
    const [{ operation, kind, quote, id }] = requests as [(typeof requests)[number]]
    expect(kind).toBe("withdrawal")
    expect(quote.gasLimit).toBe(RELAY_GAS_LIMITS.withdrawal)
    expect(quote.deadline).toBe(NOW + RELAY_TTL_SECONDS.withdrawal)
    expect([quote.latencyTip, quote.latencyDeadline]).toEqual([0n, 0n])

    // The call is `withdraw4` with every argument before the Outbox witness, which the executor appends.
    const withdraw4 = adapterFunction("withdraw4")
    expect(operation.target).toEqual(EthAddress.fromString(ADAPTER))
    expect(`0x${operation.calldata.subarray(0, 4).toString("hex")}`).toBe(
      toFunctionSelector(withdraw4),
    )
    const [withdrawal, words] = decodeAbiParameters(
      withdraw4.inputs.slice(0, -4),
      `0x${operation.calldata.subarray(4).toString("hex")}`,
    ) as [Record<string, unknown>, Hex[]]
    const content = toOutboxWithdrawal(PLAIN)
    expect(withdrawal).toEqual({
      portal: PORTAL,
      content: {
        executor: EXECUTOR,
        userPayloadHash: content.userPayloadHash.toString(),
        amount: PLAIN.amount,
        proverTip: 0n,
        randomness: PLAIN.randomness.toBigInt(),
      },
      userPayloadLength: 64n,
      checkpointNumber: BigInt(CHECKPOINT),
      withdrawalId,
      teeSignatureR: `0x${"aa".repeat(32)}`,
      teeSignatureS: `0x${"bb".repeat(32)}`,
      teeSignatureV: 0x1b,
    })
    expect(Buffer.from(words.join("").replaceAll("0x", ""), "hex").subarray(0, 64)).toEqual(
      PLAIN.userPayload,
    )

    // The precondition is the withdrawal's message, which the burn's tx sent.
    expect(operation.precondition).toEqual({ message: messageHash, txHash: BURN_TX })
    expect(relayRequest(SPONSOR, operation, quote).hasPrecondition).toBe(true)
    expect(id).toBe(relayRequestId(SPONSOR, operation, quote))
    expect(interactions).toEqual([
      expect.objectContaining({
        call: "relay_32_fields",
        user: USER,
        params: expect.objectContaining({
          precondition_message: messageHash,
          precondition_message_tx: BURN_TX.hash,
        }),
      }),
    ])

    // The TEE signs over the archive of the burn's checkpoint, proven or not.
    expect(steps.signWithdrawalFinalization).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        txHash: BURN_TX,
        anchorBlockHash: ANCHOR_BLOCK_HASH,
        withdrawalSignature: PLAIN.withdrawalSignature,
        messageHash,
        archive: expect.objectContaining({ root: ARCHIVE_ROOT, checkpointNumber: CHECKPOINT }),
      }),
    )
  })

  it("subscribes a user without an allowance in the same tx", async () => {
    const { build } = harness()

    const { interactions } = await build(undefined, {}, relayStub(false))

    expect(interactions).toEqual([
      { call: "subscribe", user: USER },
      expect.objectContaining({ call: "relay_32_fields" }),
    ])
  })

  it("offers a latency tip and takes a lifetime", async () => {
    const { build } = harness()

    const { requests } = await build(undefined, {
      ttlSeconds: 7200n,
      latency: { tip: 80n, ttlSeconds: 1800n },
    })

    expect(requests[0]!.quote).toMatchObject({
      deadline: NOW + 7200n,
      latencyTip: 50n,
      latencyDeadline: NOW + 1800n,
    })
  })

  it("does not ask the enclave before the burn's checkpoint is on L1", async () => {
    const { build, steps } = harness({ status: TxStatus.PROPOSED })

    await expect(build()).rejects.toThrow(RelayExitNotCheckpointedError)
    expect(steps.signWithdrawalFinalization).not.toHaveBeenCalled()
  })

  it("refuses a withdrawal that is already released, before the enclave signs", async () => {
    const { build, steps } = harness({ spent: true })

    await expect(build()).rejects.toMatchObject({
      name: "WithdrawFinalizationError",
      reason: "already-finalized",
    })
    expect(steps.signWithdrawalFinalization).not.toHaveBeenCalled()
  })

  it("reports an enclave that cannot be reached", async () => {
    const { build, steps } = harness()
    steps.signWithdrawalFinalization.mockRejectedValue(new EnclaveUnavailable("down"))

    const failed = build()

    await expect(failed).rejects.toThrow(WithdrawFinalizationError)
    await expect(failed).rejects.toMatchObject({ reason: "enclave-unavailable" })
  })

  it("refuses a burn that offers a relayer tip, another executor's burn and another portal's", async () => {
    const tipped = finalizationData(
      encodePlainWithdrawalPayload({ recipient: RECIPIENT, relayerTip: 1n }),
    )
    await expect(harness({ data: tipped }).build()).rejects.toThrow(RelayExitTippedError)

    const { build, steps } = harness()
    await expect(build(pendingExit(PLAIN, { executor: address("45") }))).rejects.toThrow(
      /does not withdraw through executor/,
    )
    await expect(build(pendingExit(PLAIN, { portal: address("12") }))).rejects.toThrow(
      /released by portal/,
    )
    expect(steps.signWithdrawalFinalization).not.toHaveBeenCalled()
  })

  it("reads the data of an exit without its request from the owner's recovery events", async () => {
    const { build, steps } = harness()
    const exit = pendingExit(PLAIN, { finalizationRequest: undefined })

    await expect(build(exit)).rejects.toThrow(/needs the account that burned/)
    await build(exit, { owner: USER })

    expect(steps.burnWithdrawal).toHaveBeenCalledWith(
      expect.anything(),
      { owner: USER, withdrawalIndex: undefined, burnTxHash: BURN_TX.toString() },
      BURN_TX,
    )
  })
})
