import { OxidePortalAbi } from "@oxide/l1-contracts"
import { type Hex, type PublicClient, encodeFunctionData } from "viem"
import { describe, expect, it, vi } from "vitest"

import { L1WithdrawalFinalizationReader } from "../../src/oxide/withdrawalFinalization.js"

const PORTAL = ("0x" + "11".repeat(20)) as Hex
const POOL = ("0x" + "22".repeat(20)) as Hex
const SUBSIDY_MANAGER = ("0x" + "33".repeat(20)) as Hex
const RECIPIENT = ("0x" + "44".repeat(20)) as Hex
const OTHER_RECIPIENT = ("0x" + "45".repeat(20)) as Hex
const NOT_POOL = ("0x" + "99".repeat(20)) as Hex
const WRONG_PORTAL = ("0x" + "88".repeat(20)) as Hex

const WID_A = ("0x" + "a1".repeat(32)) as Hex
const WID_B = ("0x" + "b2".repeat(32)) as Hex

const TX1 = ("0x" + "01".repeat(32)) as Hex
const TX2 = ("0x" + "02".repeat(32)) as Hex
const TX3 = ("0x" + "03".repeat(32)) as Hex

const AMOUNT = 1_000_000n

// Same minimal Pool ABI the reader decodes against — used here to *encode* fixtures.
const POOL_ABI = [
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "tip", type: "uint256" },
            ],
          },
        ],
      },
      { name: "_minProcessorReward", type: "uint256" },
    ],
    outputs: [],
  },
] as const

function encodeWithdrawProcessData(withdrawalId: Hex, recipient: Hex, amount: bigint): Hex {
  return encodeFunctionData({
    abi: OxidePortalAbi,
    functionName: "withdraw",
    args: [
      {
        content: { recipient, amount, processorTip: 0n, proverTip: 0n, randomness: 0n },
        epochNumber: 0n,
        numCheckpointsInEpoch: 0n,
        leafIndex: 0n,
        path: [],
        checkpointNumber: 0n,
        withdrawalId,
        teeSignature: "0x",
      },
    ],
  })
}

function encodePoolWithdrawals(portal: Hex, withdrawalIds: Hex[], recipient: Hex, amount: bigint): Hex {
  return encodeFunctionData({
    abi: POOL_ABI,
    functionName: "processWithdrawals",
    args: [
      portal,
      SUBSIDY_MANAGER,
      withdrawalIds.map((id) => ({
        processData: encodeWithdrawProcessData(id, recipient, amount),
        subsidyContext: {
          operationSelector: "0x00000000" as Hex,
          epochNumber: 0n,
          checkpointNumber: 0n,
          messageLeafIndex: 0n,
          tip: 0n,
        },
      })),
      0n,
    ],
  })
}

interface FakeTx {
  to: Hex | null
  input: Hex
  status: "success" | "reverted"
  logs: Array<{ recipient: Hex; amount: bigint }>
}

function makeClient(txs: Record<string, FakeTx>, isSpentValue = false) {
  const getTransaction = vi.fn(async ({ hash }: { hash: Hex }) => {
    const t = txs[hash.toLowerCase()]
    return { to: t.to, input: t.input }
  })
  const getTransactionReceipt = vi.fn(async ({ hash }: { hash: Hex }) => ({ status: txs[hash.toLowerCase()].status }))
  const getContractEvents = vi.fn(async ({ args }: { args: { recipient: Hex } }) => {
    const recip = args.recipient.toLowerCase()
    const out: Array<{ args: { recipient: Hex; amount: bigint }; transactionHash: Hex }> = []
    for (const [hash, t] of Object.entries(txs)) {
      for (const log of t.logs) {
        if (log.recipient.toLowerCase() === recip) {
          out.push({ args: { recipient: log.recipient, amount: log.amount }, transactionHash: hash as Hex })
        }
      }
    }
    return out
  })
  const getBlockNumber = vi.fn(async () => 1000n)
  const readContract = vi.fn(async () => isSpentValue)
  const client = {
    getTransaction,
    getTransactionReceipt,
    getContractEvents,
    getBlockNumber,
    readContract,
  } as unknown as PublicClient
  return { client, getTransaction, readContract }
}

function reader(client: PublicClient) {
  return new L1WithdrawalFinalizationReader(client, { portal: PORTAL, pool: POOL })
}

function releaseTx(portal: Hex, withdrawalIds: Hex[], recipient: Hex, logRecipient: Hex, to: Hex | null): FakeTx {
  return {
    to,
    input: encodePoolWithdrawals(portal, withdrawalIds, recipient, AMOUNT),
    status: "success",
    logs: [{ recipient: logRecipient, amount: AMOUNT }],
  }
}

// Floors-era Pool shape: 7-field subsidyContext (adds pathLength + policyData)
// and a RewardFloors floor pair. Distinct selectors from POOL_ABI above; used to
// encode fixtures from that era the reader must also decode.
const POOL_ABI_NEW = [
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "processWithdrawalsAllowingSkip",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "checkpointNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [{ name: "results", type: "tuple[]", components: [{ name: "success", type: "bool" }] }],
  },
] as const

type NewWithdrawalFn = "processWithdrawals" | "processWithdrawalsAllowingSkip"

function encodePoolWithdrawalsNew(
  portal: Hex,
  withdrawalIds: Hex[],
  recipient: Hex,
  amount: bigint,
  functionName: NewWithdrawalFn,
): Hex {
  return encodeFunctionData({
    abi: POOL_ABI_NEW,
    functionName,
    args: [
      portal,
      SUBSIDY_MANAGER,
      withdrawalIds.map((id) => ({
        processData: encodeWithdrawProcessData(id, recipient, amount),
        subsidyContext: {
          operationSelector: "0x00000000" as Hex,
          epochNumber: 0n,
          checkpointNumber: 0n,
          messageLeafIndex: 0n,
          pathLength: 0n,
          tip: 0n,
          policyData: "0x" as Hex,
        },
      })),
      { perOp: 0n, batch: 0n },
    ],
  })
}

function releaseTxNew(portal: Hex, withdrawalIds: Hex[], recipient: Hex, functionName: NewWithdrawalFn): FakeTx {
  return {
    to: POOL,
    input: encodePoolWithdrawalsNew(portal, withdrawalIds, recipient, AMOUNT, functionName),
    status: "success",
    logs: [{ recipient, amount: AMOUNT }],
  }
}

// Current Pool shape: 3 args, no floor pair — skip-on-failure is the only behavior, so there is
// no `AllowingSkip` sibling. Selector differs from every earlier era.
const POOL_ABI_CURRENT = [
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
    ],
    outputs: [{ name: "results", type: "tuple[]", components: [{ name: "success", type: "bool" }] }],
  },
] as const

function releaseTxCurrent(portal: Hex, withdrawalIds: Hex[], recipient: Hex): FakeTx {
  return {
    to: POOL,
    input: encodeFunctionData({
      abi: POOL_ABI_CURRENT,
      functionName: "processWithdrawals",
      args: [
        portal,
        SUBSIDY_MANAGER,
        withdrawalIds.map((id) => ({
          processData: encodeWithdrawProcessData(id, recipient, AMOUNT),
          subsidyContext: {
            operationSelector: "0x00000000" as Hex,
            epochNumber: 0n,
            messageLeafIndex: 0n,
            pathLength: 0n,
            tip: 0n,
            policyData: "0x" as Hex,
          },
        })),
      ],
    }),
    status: "success",
    logs: [{ recipient, amount: AMOUNT }],
  }
}

describe("isSpent", () => {
  it("returns the mirrored-ABI $isWithdrawalSpent value", async () => {
    const spent = makeClient({}, true)
    expect(await reader(spent.client).isSpent(WID_A)).toBe(true)
    expect(spent.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: PORTAL.toLowerCase(), functionName: "$isWithdrawalSpent", args: [WID_A] }),
    )

    const notSpent = makeClient({}, false)
    expect(await reader(notSpent.client).isSpent(WID_A)).toBe(false)
  })

  it("propagates RPC errors (loud, not swallowed)", async () => {
    const client = { readContract: vi.fn(async () => Promise.reject(new Error("rpc down"))) } as unknown as PublicClient
    await expect(reader(client).isSpent(WID_A)).rejects.toThrow(/rpc down/)
  })
})

describe("resolveL1TxHash", () => {
  it("returns the calldata-matched tx among two identical (recipient, amount) releases", async () => {
    const { client } = makeClient({
      [TX1]: releaseTx(PORTAL, [WID_A], RECIPIENT, RECIPIENT, POOL),
      [TX2]: releaseTx(PORTAL, [WID_B], RECIPIENT, RECIPIENT, POOL),
    })
    const r = reader(client)
    expect(await r.resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBe(TX1)
    expect(await r.resolveL1TxHash(WID_B, RECIPIENT, AMOUNT)).toBe(TX2)
  })

  it("returns undefined on ambiguity (two txs both carrying the target id)", async () => {
    const { client } = makeClient({
      [TX1]: releaseTx(PORTAL, [WID_A], RECIPIENT, RECIPIENT, POOL),
      [TX2]: releaseTx(PORTAL, [WID_A], RECIPIENT, RECIPIENT, POOL),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })

  it("ignores a tx not sent to the pool (spoof guard) even with matching selector + amount", async () => {
    const { client } = makeClient({
      [TX3]: releaseTx(PORTAL, [WID_A], RECIPIENT, RECIPIENT, NOT_POOL),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })

  it("ignores a tx whose decoded portal arg != our portal (spoof guard)", async () => {
    const { client } = makeClient({
      [TX3]: releaseTx(WRONG_PORTAL, [WID_A], RECIPIENT, RECIPIENT, POOL),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })

  it("returns undefined for a skipped withdrawal — calldata ref is not proof of release", async () => {
    // References WID_A in calldata but emitted NO WithdrawFromAztec log for
    // (RECIPIENT, AMOUNT): it was skipped. It must never surface as the release tx,
    // and without a proof-of-release anchor we must not even fetch it.
    const { client, getTransaction } = makeClient({
      [TX1]: {
        to: POOL,
        input: encodePoolWithdrawals(PORTAL, [WID_A], RECIPIENT, AMOUNT),
        status: "success",
        logs: [],
      },
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
    expect(getTransaction).not.toHaveBeenCalled()
  })

  it("returns undefined when the window has no matching release log", async () => {
    const { client } = makeClient({
      [TX1]: releaseTx(PORTAL, [WID_A], OTHER_RECIPIENT, OTHER_RECIPIENT, POOL),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })

  it("never throws — swallows RPC errors and returns undefined (cosmetic link)", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => Promise.reject(new Error("rpc down"))),
    } as unknown as PublicClient
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })
})

describe("multi-era Pool calldata mirror", () => {
  it("still decodes old-shape processWithdrawals (window-safety regression guard)", async () => {
    const { client } = makeClient({
      [TX1]: releaseTx(PORTAL, [WID_A], RECIPIENT, RECIPIENT, POOL),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBe(TX1)
  })

  it("decodes current-shape processWithdrawals (no floors arg)", async () => {
    const { client } = makeClient({
      [TX1]: releaseTxCurrent(PORTAL, [WID_A], RECIPIENT),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBe(TX1)
  })

  it("current-shape spoof guard: decoded portal arg != our portal → undefined", async () => {
    const { client } = makeClient({
      [TX1]: releaseTxCurrent(WRONG_PORTAL, [WID_A], RECIPIENT),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })

  it("decodes new-shape processWithdrawals and extracts the same portal + withdrawalId", async () => {
    const { client } = makeClient({
      [TX1]: releaseTxNew(PORTAL, [WID_A], RECIPIENT, "processWithdrawals"),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBe(TX1)
  })

  it("decodes new-shape processWithdrawalsAllowingSkip", async () => {
    const { client } = makeClient({
      [TX1]: releaseTxNew(PORTAL, [WID_A], RECIPIENT, "processWithdrawalsAllowingSkip"),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBe(TX1)
  })

  it("new-shape spoof guard: decoded portal arg != our portal → undefined", async () => {
    const { client } = makeClient({
      [TX1]: releaseTxNew(WRONG_PORTAL, [WID_A], RECIPIENT, "processWithdrawals"),
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })

  it("unrelated calldata (wrong selector) is safely ignored, not misclassified", async () => {
    const { client } = makeClient({
      [TX1]: { to: POOL, input: "0xdeadbeef" as Hex, status: "success", logs: [{ recipient: RECIPIENT, amount: AMOUNT }] },
    })
    expect(await reader(client).resolveL1TxHash(WID_A, RECIPIENT, AMOUNT)).toBeUndefined()
  })
})
