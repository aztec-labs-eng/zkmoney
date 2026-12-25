/**
 * The reader runs against a real viem client over an in-memory `eth_getLogs`, so the event filter
 * is encoded to topics and the portal's `WithdrawalOrRefund` logs are decoded exactly as on L1.
 */
import { MAX_L2_TO_L1_MSGS_PER_TX } from "@aztec-labs/constants"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  type Hex,
  type PublicClient,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  isAddressEqual,
  multicall3Abi,
  numberToHex,
  parseAbi,
  TransactionReceiptNotFoundError,
} from "viem"
import { describe, expect, it, vi } from "vitest"

import { MAINNET_WETH } from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import { L1WithdrawalFinalizationReader } from "../../../src/oxide/withdrawal/withdrawalFinalization.js"
import { MULTICALL3_ADDRESS } from "../../../src/services/sipa/sipaClaim.js"
import { getLogs, type HeldLog, type LogFilter } from "../../utils/memoryLogs.js"

const PORTAL = ("0x" + "1A".repeat(20)) as Hex
const OTHER_PORTAL = ("0x" + "88".repeat(20)) as Hex
const EXECUTOR = ("0x" + "e0".repeat(20)) as Hex

const WID_A = ("0x" + "a1".repeat(32)) as Hex
const WID_B = ("0x" + "b2".repeat(32)) as Hex

const TX1 = ("0x" + "01".repeat(32)) as Hex
const TX2 = ("0x" + "02".repeat(32)) as Hex
const TX3 = ("0x" + "03".repeat(32)) as Hex

/** `IExecutor.Flow`. */
const Flow = { Withdrawal: 0, FrozenNotesRefund: 1 } as const

interface Release {
  portal?: Hex
  flow: number
  nullifier: Hex
  block: bigint
  tx: Hex
}

/** A viem client whose node holds `releases`, recording each `eth_getLogs` range it serves. */
function chain(releases: Release[], head = 1_000n) {
  const ranges: [bigint, bigint][] = []
  const logs: HeldLog[] = releases.map((release) => ({
    address: release.portal ?? PORTAL,
    topics: encodeEventTopics({
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      args: { flow: release.flow, nullifier: release.nullifier, executor: EXECUTOR },
    }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }], [1_000n]),
    blockNumber: release.block,
    transactionHash: release.tx,
  }))
  const request = vi.fn(async ({ method, params }: { method: string; params?: unknown }) => {
    if (method === "eth_blockNumber") return numberToHex(head)
    if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`)
    const [filter] = params as [LogFilter]
    ranges.push([BigInt(filter.fromBlock), BigInt(filter.toBlock)])
    return getLogs(logs, filter)
  })
  const client = createPublicClient({ transport: custom({ request }) }) as PublicClient
  return { client, request, ranges }
}

function reader(
  client: PublicClient,
  config: { maxLookbackBlocks?: bigint; logRangeBlocks?: bigint } = {},
) {
  return new L1WithdrawalFinalizationReader(client, { portal: PORTAL, ...config })
}

describe("isSpent", () => {
  it("reads $isWithdrawalSpent on the portal", async () => {
    // Our portal has spent WID_A only.
    const readContract = async (read: { address: Hex; functionName: string; args: [Hex] }) =>
      read.address.toLowerCase() === PORTAL.toLowerCase() &&
      read.functionName === "$isWithdrawalSpent" &&
      read.args[0] === WID_A
    const client = { readContract } as unknown as PublicClient
    expect(await reader(client).isSpent(WID_A)).toBe(true)
    expect(await reader(client).isSpent(WID_B)).toBe(false)
  })

  it("propagates RPC errors (loud, not swallowed)", async () => {
    const client = {
      readContract: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    await expect(reader(client).isSpent(WID_A)).rejects.toThrow(/rpc down/)
  })
})

describe("spentMany", () => {
  /**
   * A reader over a node that answers a Multicall3 call from `block`, the withdrawals it holds as
   * spent. The portal reverts for `unreadable`, and `onCall` runs before each answer.
   */
  function node(l1: { block: ReadonlySet<Hex>; unreadable?: Hex }, onCall = () => {}) {
    const request = async ({ method, params }: { method: string; params?: unknown }) => {
      if (method !== "eth_call") throw new Error(`unexpected ${method}`)
      onCall()
      const [{ to, data }] = params as [{ to: Hex; data: Hex }]
      if (!isAddressEqual(to, MULTICALL3_ADDRESS)) return "0x"
      const { args } = decodeFunctionData({ abi: multicall3Abi, data })
      const calls = args![0] as { target: Hex; callData: Hex }[]
      const result = calls.map(({ target, callData }) => {
        const { args } = decodeFunctionData({ abi: OxidePortalAbi, data: callData })
        const [id] = args as [Hex]
        const success = target.toLowerCase() === PORTAL.toLowerCase() && id !== l1.unreadable
        const returnData = encodeAbiParameters([{ type: "bool" }], [l1.block.has(id)])
        return { success, returnData: success ? returnData : ("0x" as const) }
      })
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result })
    }
    const transport = custom({ request }, { retryDelay: 0 })
    return reader(createPublicClient({ transport }) as PublicClient)
  }

  it("answers all a burn can make, in order, from one block through a retry and a reorg", async () => {
    const ids = Array.from({ length: MAX_L2_TO_L1_MSGS_PER_TX }, (_, i) =>
      numberToHex(i + 1, { size: 32 }),
    )
    // The two blocks spend between them every withdrawal, and share none.
    const blocks = [0, 1].map((odd) => new Set(ids.filter((_, i) => i % 2 === odd)))
    const l1 = { block: blocks[0] }
    let dropped = false
    const l1Reader = node(l1, () => {
      l1.block = blocks[blocks.indexOf(l1.block) ^ 1]
      if (dropped) return
      dropped = true
      throw new Error("rpc down")
    })
    expect(await l1Reader.spentMany(ids)).toEqual(
      ids.map((id) => ({ status: "success", result: l1.block.has(id) })),
    )
  })

  it("keeps what it read beside an answer that failed", async () => {
    const l1Reader = node({ block: new Set([WID_A, WID_B]), unreadable: WID_B })
    expect(await l1Reader.spentMany([WID_A, WID_B])).toMatchObject([
      { status: "success", result: true },
      { status: "failure", error: expect.any(Error) },
    ])
  })

  it("answers nothing of any when the call fails", async () => {
    const l1Reader = node({ block: new Set([WID_A, WID_B]) }, () => {
      throw new Error("rpc down")
    })
    const reads = await l1Reader.spentMany([WID_A, WID_B])
    expect(reads.map((read) => read.status)).toEqual(["failure", "failure"])
  })
})

describe("resolveL1TxHash", () => {
  it("returns the tx of the withdrawal release that nullifies the id", async () => {
    const { client } = chain([
      { flow: Flow.Withdrawal, nullifier: WID_B, block: 900n, tx: TX2 },
      { flow: Flow.Withdrawal, nullifier: WID_A, block: 950n, tx: TX1 },
    ])
    expect(await reader(client).resolveL1TxHash(WID_A)).toBe(TX1)
    expect(await reader(client).resolveL1TxHash(WID_B)).toBe(TX2)
  })

  it("filters on the withdrawal flow, so a refund with the same nullifier is not the release", async () => {
    const { client } = chain([
      { flow: Flow.FrozenNotesRefund, nullifier: WID_A, block: 900n, tx: TX3 },
    ])
    expect(await reader(client).resolveL1TxHash(WID_A)).toBeUndefined()
  })

  it("reads only our portal's logs", async () => {
    const { client } = chain([
      { portal: OTHER_PORTAL, flow: Flow.Withdrawal, nullifier: WID_A, block: 900n, tx: TX3 },
    ])
    expect(await reader(client).resolveL1TxHash(WID_A)).toBeUndefined()
  })

  it("scans the lookback window up to head in bounded chunks, stopping at the release", async () => {
    const { client, ranges } = chain(
      [{ flow: Flow.Withdrawal, nullifier: WID_A, block: 18n, tx: TX1 }],
      25n,
    )
    const r = reader(client, { maxLookbackBlocks: 20n, logRangeBlocks: 10n })
    expect(await r.resolveL1TxHash(WID_A)).toBe(TX1)
    expect(ranges).toEqual([
      [5n, 14n],
      [15n, 24n],
    ])

    ranges.length = 0
    expect(await r.resolveL1TxHash(WID_B)).toBeUndefined()
    expect(ranges).toEqual([
      [5n, 14n],
      [15n, 24n],
      [25n, 25n],
    ])
  })

  it("starts at genesis when head is inside the lookback, and honours explicit bounds", async () => {
    const { client, request, ranges } = chain([], 30n)
    await reader(client).resolveL1TxHash(WID_A)
    expect(ranges).toEqual([[0n, 30n]])

    ranges.length = 0
    request.mockClear()
    await reader(client).resolveL1TxHash(WID_A, { fromBlock: 100n, toBlock: 120n })
    expect(ranges).toEqual([[100n, 120n]])
    expect(request.mock.calls.map(([{ method }]) => method)).toEqual(["eth_getLogs"])
  })

  it("propagates RPC errors: the release decides whether a payout was recovered", async () => {
    const headDown = {
      getBlockNumber: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    await expect(reader(headDown).resolveL1TxHash(WID_A)).rejects.toThrow("rpc down")

    const logsDown = {
      getBlockNumber: vi.fn(async () => 10n),
      getContractEvents: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    await expect(reader(logsDown).resolveL1TxHash(WID_A)).rejects.toThrow("rpc down")
  })
})

describe("l1TxTimestampMs", () => {
  it("reads the release block's time, and undefined when unreadable", async () => {
    const client = {
      getTransactionReceipt: vi.fn(async () => ({ blockNumber: 7n })),
      getBlock: vi.fn(async () => ({ timestamp: 1_700_000_000n })),
    } as unknown as PublicClient
    expect(await reader(client).l1TxTimestampMs!(TX1)).toBe(1_700_000_000_000)
    expect(client.getBlock).toHaveBeenCalledWith({ blockNumber: 7n })

    const missing = {
      getTransactionReceipt: vi.fn(async () => Promise.reject(new Error("not found"))),
    } as unknown as PublicClient
    expect(await reader(missing).l1TxTimestampMs!(TX1)).toBeUndefined()
  })
})

describe("recoveryIn", () => {
  const TO = ("0x" + "c3".repeat(20)) as Hex
  const recovered = (executor: Hex, withdrawalId: Hex) => ({
    address: executor,
    topics: encodeEventTopics({
      abi: StablecoinWithdrawalExecutorAbi,
      eventName: "Recovered",
      args: { withdrawalId, recipient: TO },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [99n]),
    blockNumber: 7n,
    transactionHash: TX1,
    logIndex: 0,
  })
  const receipt = (logs: ReturnType<typeof recovered>[]) =>
    ({ getTransactionReceipt: vi.fn(async () => ({ logs })) } as unknown as PublicClient)

  it("reads who the executor's recover paid for the withdrawal, and how much", async () => {
    const client = receipt([recovered(EXECUTOR, WID_B), recovered(EXECUTOR, WID_A)])
    expect(await reader(client).recoveryIn!(TX1, EXECUTOR, WID_A)).toEqual({
      recipient: expect.stringMatching(new RegExp(TO, "i")),
      amount: 99n,
    })
  })

  it("is undefined for a usual release, or another contract's log", async () => {
    expect(await reader(receipt([])).recoveryIn!(TX1, EXECUTOR, WID_A)).toBeUndefined()
    const other = receipt([recovered(OTHER_PORTAL, WID_A)])
    expect(await reader(other).recoveryIn!(TX1, EXECUTOR, WID_A)).toBeUndefined()
  })

  it("propagates RPC errors: the answer decides the record's phase", async () => {
    const down = {
      getTransactionReceipt: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    await expect(reader(down).recoveryIn!(TX1, EXECUTOR, WID_A)).rejects.toThrow("rpc down")
  })
})

describe("releaseIn", () => {
  const released = (portal: Hex, flow: number, nullifier: Hex, logIndex: number) => ({
    address: portal,
    topics: encodeEventTopics({
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      args: { flow, nullifier, executor: EXECUTOR },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [1_000n]),
    blockNumber: 7n,
    transactionHash: TX1,
    logIndex,
  })
  const receipt = (logs: ReturnType<typeof released>[]) =>
    ({ getTransactionReceipt: vi.fn(async () => ({ logs })) } as unknown as PublicClient)

  it("places the portal's release of the withdrawal in the tx, past another portal's and another flow's", async () => {
    const client = receipt([
      released(OTHER_PORTAL, Flow.Withdrawal, WID_A, 1),
      released(PORTAL, Flow.FrozenNotesRefund, WID_A, 2),
      released(PORTAL, Flow.Withdrawal, WID_B, 3),
      released(PORTAL, Flow.Withdrawal, WID_A, 4),
    ])
    expect(await reader(client).releaseIn!(TX1, WID_A)).toEqual({ blockNumber: 7n, logIndex: 4 })
    expect(await reader(receipt([])).releaseIn!(TX1, WID_A)).toBeUndefined()
  })

  it("propagates RPC errors", async () => {
    const down = {
      getTransactionReceipt: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    await expect(reader(down).releaseIn!(TX1, WID_A)).rejects.toThrow("rpc down")
  })

  it("places nothing for a release tx with no receipt, such as one a reorg dropped", async () => {
    const dropped = {
      getTransactionReceipt: vi.fn(async () =>
        Promise.reject(new TransactionReceiptNotFoundError({ hash: TX1 })),
      ),
    } as unknown as PublicClient
    expect(await reader(dropped).releaseIn!(TX1, WID_A)).toBeUndefined()
  })
})

describe("gasShareIn", () => {
  const WETH = MAINNET_WETH.toString() as Hex
  const WITHDRAWAL = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"])
  const unwrapped = (weth: Hex, src: Hex, wad: bigint) => ({
    address: weth,
    topics: encodeEventTopics({ abi: WITHDRAWAL, eventName: "Withdrawal", args: { src } }),
    data: encodeAbiParameters([{ type: "uint256" }], [wad]),
    blockNumber: 7n,
    transactionHash: TX1,
    logIndex: 0,
  })
  const receipt = (logs: ReturnType<typeof unwrapped>[]) =>
    ({ getTransactionReceipt: vi.fn(async () => ({ logs })) } as unknown as PublicClient)

  it("reads the ETH the executor unwrapped from WETH, and none when it skipped the share", async () => {
    const paid = receipt([unwrapped(WETH, OTHER_PORTAL, 5n), unwrapped(WETH, EXECUTOR, 7n)])
    expect(await reader(paid).gasShareIn!(TX1, EXECUTOR)).toBe(7n)
    expect(await reader(receipt([])).gasShareIn!(TX1, EXECUTOR)).toBe(0n)
    const forged = receipt([unwrapped(OTHER_PORTAL, EXECUTOR, 7n)])
    expect(await reader(forged).gasShareIn!(TX1, EXECUTOR)).toBe(0n)
  })

  it("propagates RPC errors: the answer decides what the screens say arrived", async () => {
    const down = {
      getTransactionReceipt: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    await expect(reader(down).gasShareIn!(TX1, EXECUTOR)).rejects.toThrow("rpc down")
  })
})
