/** Which recovery of a refund's escrow the reader finds, and how far it looks. */
import { RecoveryEscrowAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  HttpRequestError,
  isAddressEqual,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { describe, expect, it } from "vitest"
import { L1RecoveryEscrowReader } from "../../../src/oxide/withdrawal/recoveryEscrowReader.js"

const at = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const tx = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [ESCROW, OTHER, TARGET, USDC, DAI] = [at("e5"), at("99"), at("7a"), at("c0"), at("da")]
const RELEASE = tx("aa")

/** The escrow's `EscrowRecovered` of 7 units of `token`. */
const recovered = (hash: Hex, blockNumber: bigint, token = USDC, address: Address = ESCROW) => ({
  address,
  blockNumber,
  transactionHash: hash,
  logIndex: 0,
  topics: encodeEventTopics({
    abi: RecoveryEscrowAbi,
    eventName: "EscrowRecovered",
    args: { token, target: TARGET },
  }),
  data: encodeAbiParameters([{ type: "uint256" }], [7n]),
})
type Log = ReturnType<typeof recovered>

/** A node at block `head` that holds `logs`, and whose release tx landed in block `released`. */
function readerOver(logs: Log[], { released = 0n, head = 0n } = {}) {
  const client = {
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => ({
      blockNumber: released,
      logs: logs.filter((log) => log.transactionHash === hash),
    }),
    // viem answers from its cache, a block behind here, unless told not to.
    getBlockNumber: async (o?: { cacheTime?: number }) => (o?.cacheTime === 0 ? head : head - 1n),
    getContractEvents: async (query: {
      address: Address
      args: { token: Address }
      fromBlock: bigint
      toBlock: bigint
    }) =>
      parseEventLogs({
        abi: RecoveryEscrowAbi,
        eventName: "EscrowRecovered",
        logs: logs as never[],
      }).filter(
        ({ address, args, blockNumber }) =>
          isAddressEqual(address, query.address) &&
          isAddressEqual(args.token, query.args.token) &&
          blockNumber >= query.fromBlock &&
          blockNumber <= query.toBlock,
      ),
  }
  return new L1RecoveryEscrowReader(client as unknown as PublicClient)
}

describe("recoveredSince", () => {
  it("takes the escrow's first recovery of the token from the release on", async () => {
    const reader = readerOver(
      [
        recovered(tx("01"), 90n),
        recovered(tx("02"), 96n, USDC, OTHER),
        recovered(tx("03"), 97n, DAI),
        recovered(tx("04"), 98n),
        recovered(tx("05"), 99n),
      ],
      { released: 95n, head: 100n },
    )
    await expect(reader.recoveredSince(ESCROW, USDC, RELEASE)).resolves.toEqual({
      txHash: tx("04"),
      target: TARGET,
      token: USDC,
      amount: 7n,
    })
  })

  it("reads the live head, so it finds a recovery in the latest block", async () => {
    const reader = readerOver([recovered(tx("01"), 100n)], { released: 95n, head: 100n })
    await expect(reader.recoveredSince(ESCROW, USDC, RELEASE)).resolves.toMatchObject({
      txHash: tx("01"),
    })
  })

  it.each<[string, bigint[], number | undefined]>([
    ["soon after it, ahead of a later one", [1_200n, 990_000n], 0],
    ["near the head, when none followed it", [990_000n], 0],
    ["in neither window", [500_000n], undefined],
  ])("after an old release, finds a recovery %s", async (_, blocks, found) => {
    const logs = blocks.map((block, i) => recovered(tx(`0${i + 1}`), block))
    const reader = readerOver(logs, { released: 1_000n, head: 1_000_000n })
    const recovery = await reader.recoveredSince(ESCROW, USDC, RELEASE)
    expect(recovery?.txHash).toBe(found === undefined ? undefined : logs[found]!.transactionHash)
  })

  it("lets an RPC failure through instead of reading it as no recovery", async () => {
    const reader = new L1RecoveryEscrowReader({
      getTransactionReceipt: async () => ({ blockNumber: 95n }),
      getBlockNumber: async () => 100n,
      getContractEvents: async () => {
        throw new HttpRequestError({ url: "http://rpc", details: "socket hang up" })
      },
    } as unknown as PublicClient)
    await expect(reader.recoveredSince(ESCROW, USDC, RELEASE)).rejects.toThrow(/socket hang up/)
  })
})

describe("recoveredIn", () => {
  it("reads the escrow's own recovery from the tx's logs", async () => {
    const reader = readerOver([
      recovered(tx("01"), 5n, USDC, OTHER),
      recovered(tx("01"), 5n),
      recovered(tx("02"), 6n, USDC, OTHER),
    ])
    await expect(reader.recoveredIn(tx("01"), ESCROW)).resolves.toEqual({
      txHash: tx("01"),
      target: TARGET,
      token: USDC,
      amount: 7n,
    })
    await expect(reader.recoveredIn(tx("02"), ESCROW)).resolves.toBeUndefined()
  })
})
