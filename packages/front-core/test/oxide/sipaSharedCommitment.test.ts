// @vitest-environment node
/**
 * A pass over a tracked SIPA and a direct record that share one commitment, through the real
 * observation, pass commit and transition against a fake L1: each deposit lands on the record that
 * sent it.
 */
import { describe, expect, it } from "vitest"
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  multicall3Abi,
  pad,
  parseAbi,
  toFunctionSelector,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import { mainnet } from "viem/chains"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import {
  createSipaDeposits,
  directDepositKey,
  type SipaDeposit,
} from "../../src/engine/sipaDeposits"
import { deriveStealthKey } from "../../src/oxide/oxideAccountKeys"
import { syncSipaDeposits } from "../../src/oxide/sipaClaims"

const HEAD = 1_000_000n
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const PORTAL = "0x92308ce04e2416f20b03e941a14f9238c3603334" as Address
const FACTORY = "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2" as Address
const IMPLEMENTATION = "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4" as Address
const SIPA = "0x00000000000000000000000000000000000000aa" as Address
const RELAYER = "0x00000000000000000000000000000000000000e1" as Address
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11"
const NETWORK = "0x00000000000000000000000000000000000000e1"
const COMMITMENT = `0x${"0c".repeat(32)}` as Hex
const SALT = new Fr(0x1234n).toString()
const RECIPIENT = AztecAddress.fromBigIntUnsafe(0xbeefn)
const TUPLE = {
  sipaFactory: FACTORY,
  portal: PORTAL,
  forwardingTable: "0x00000000000000000000000000000000000000d1",
  token: DAI,
  rollupVersion: "4127419662",
  l2Token: "0x0000000000000000000000000000000000000000000000000000000000001234",
} as unknown as OxideEnvTuple

const events = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)",
])
type Log = { address: Address; topics: Hex[]; data: Hex; block: bigint; tx: Hex; index: number }
const uint = (v: bigint) => encodeAbiParameters([{ type: "uint256" }], [v])

/** Two deposits to the commitment: the tracked SIPA's sweep sends tokens in the first, not the second. */
function history(): Log[] {
  const logs: Log[] = []
  const emit = (
    tx: Hex,
    address: Address,
    eventName: "Transfer" | "Deposit",
    args: object,
    data: Hex,
  ) =>
    logs.push({
      address,
      topics: encodeEventTopics({ abi: events, eventName, args } as never) as Hex[],
      data,
      block: HEAD - 100n,
      tx,
      index: logs.filter((l) => l.tx === tx).length,
    })
  const deposit = (tx: Hex, index: bigint) =>
    emit(
      tx,
      PORTAL,
      "Deposit",
      { recipientCommitment: COMMITMENT },
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
        [10n ** 18n * index, pad(toHex(0x5000n + index), { size: 32 }), index],
      ),
    )
  const swept = pad("0x01", { size: 32 })
  emit(swept, DAI, "Transfer", { from: SIPA, to: PORTAL }, uint(7n * 10n ** 18n))
  deposit(swept, 7n)
  deposit(pad("0x02", { size: 32 }), 8n)
  return logs
}

function l1(logs: Log[]) {
  const answer = (data: Hex): Hex => {
    const selector = data.slice(0, 10)
    if (selector === toFunctionSelector("implementationFor(uint8)"))
      return `0x${IMPLEMENTATION.slice(2).padStart(64, "0")}`
    if (selector === toFunctionSelector("rowFor(address,uint8)"))
      return encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }],
        [PORTAL, zeroAddress, 0n, 0n],
      )
    if (selector === toFunctionSelector("TX_AMOUNT_CAP()")) return uint(10n ** 30n)
    return uint(0n)
  }
  const rpc = (l: Log) => ({
    address: l.address,
    topics: l.topics,
    data: l.data,
    blockNumber: toHex(l.block),
    blockHash: pad(toHex(l.block), { size: 32 }),
    transactionHash: l.tx,
    transactionIndex: "0x0",
    logIndex: toHex(l.index),
    removed: false,
  })
  const matches = (l: Log, filter: { address?: string | string[]; topics?: unknown[] }) =>
    (!filter.address ||
      [filter.address].flat().some((a) => a.toLowerCase() === l.address.toLowerCase())) &&
    (filter.topics ?? []).every(
      (topic, i) =>
        topic == null ||
        [topic].flat().some((t) => (t as string).toLowerCase() === l.topics[i]?.toLowerCase()),
    )
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    const [first] = (params ?? []) as [Record<string, unknown> & { to?: string; data?: Hex }]
    switch (method) {
      case "eth_chainId":
        return "0x1"
      case "eth_blockNumber":
        return toHex(HEAD)
      case "eth_getLogs":
        return logs.filter((l) => matches(l, first)).map(rpc)
      case "eth_call": {
        if (first.to!.toLowerCase() !== MULTICALL3) return answer(first.data!)
        const { args } = decodeFunctionData({ abi: multicall3Abi, data: first.data! }) as never as {
          args: [readonly { callData: Hex }[]]
        }
        return encodeFunctionResult({
          abi: multicall3Abi,
          functionName: "aggregate3",
          result: args[0].map((call) => ({ success: true, returnData: answer(call.callData) })),
        })
      }
      case "eth_getBlockByNumber":
        return {
          number: (params as Hex[])[0],
          hash: pad("0x01", { size: 32 }),
          timestamp: toHex(1_700_000_000n),
          transactions: [],
        }
      case "eth_getTransactionReceipt": {
        const tx = (params as Hex[])[0]!.toLowerCase()
        return {
          transactionHash: tx,
          blockNumber: toHex(HEAD - 100n),
          blockHash: pad("0x01", { size: 32 }),
          logs: logs.filter((l) => l.tx === tx).map(rpc),
          status: "0x1",
          from: RELAYER,
          to: PORTAL,
          transactionIndex: "0x0",
          cumulativeGasUsed: "0x0",
          gasUsed: "0x0",
          effectiveGasPrice: "0x0",
          logsBloom: "0x",
          type: "0x2",
        }
      }
      case "eth_getBalance":
        return "0x0"
      default:
        throw new Error(`unmocked JSON-RPC method ${method}`)
    }
  }
  return createPublicClient({ chain: mainnet, transport: custom({ request }) })
}

const fields = (sipaAddress: Address, over: Partial<SipaDeposit> = {}) => ({
  sipaAddress,
  phase: "broadcast" as const,
  recipientL2Address: RECIPIENT.toString(),
  messageSecret: SALT,
  recipientHash: COMMITMENT,
  recoveryAddress: "",
  l1ChainId: 1,
  networkId: NETWORK,
  amount: "0",
  tokenSymbol: "DAI",
  tokenAddress: DAI,
  startTime: 1,
  ...over,
})

describe("a commitment shared by a tracked SIPA and a direct record", () => {
  it("claims each deposit on the record that sent it", async () => {
    const db = openDatabase(memoryBackend())
    const store = createSipaDeposits({ db, account: true })
    const direct = directDepositKey(COMMITMENT)
    await store.applyAll([
      [SIPA, { type: "derived", fields: fields(SIPA) }],
      [
        direct,
        {
          type: "directBatch",
          fields: fields(direct, { direct: { recipientCommitment: COMMITMENT, portal: PORTAL } }),
        },
      ],
    ])
    const claimed: bigint[] = []

    const result = await syncSipaDeposits({
      publicClient: l1(history()) as never,
      node: {
        getL1ToL2MessageIndex: async () => 0n,
        getBlockData: async () => ({
          header: { state: { l1ToL2MessageTree: { nextAvailableLeafIndex: 1 } } },
        }),
      } as never,
      wallet: { getPrivateEvents: async () => [] } as never,
      tokenServiceFor: async () =>
        ({
          claimSweptDeposit: async ({ inboxIndex }: { inboxIndex: bigint }) =>
            void claimed.push(inboxIndex),
        } as never),
      store,
      db,
      tuple: TUPLE,
      recipient: RECIPIENT,
      stealthPublicKey: deriveStealthKey(new Fr(7n)).publicKey,
      rows: [
        {
          portal: PORTAL,
          l2Token: TUPLE.l2Token,
          token: { address: DAI, symbol: "DAI", decimals: 18 },
          swapped: [],
          intents: ["deposit", "registration", "metadata"],
        },
      ],
      l1ChainId: 1,
      networkId: NETWORK,
      historyStartBlock: async () => HEAD - 1_000n,
    })

    expect(result).toMatchObject({ claimed: 2, failed: 0 })
    expect(claimed.sort()).toEqual([7n, 8n])
    expect(await store.get(SIPA)).toMatchObject({ phase: "claimed", claimedInboxIndexes: ["7"] })
    expect(await store.get(direct)).toMatchObject({ phase: "claimed", claimedInboxIndexes: ["8"] })
  })
})
