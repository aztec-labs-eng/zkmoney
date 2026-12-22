import { describe, expect, it } from "vitest"
import {
  type Address,
  type Hex,
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  getAbiItem,
  sha256,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem"

import { AccountMetadataRegistryAbi } from "./artifacts.js"
import {
  readLatestResolverSharedSecretHandover,
  readOperatorPublicKey,
  readResolverSharedSecretHandovers,
} from "./resolver_shared_secret_events.js"

const registry: Address = "0x1111111111111111111111111111111111111111"
const user: Address = "0x2222222222222222222222222222222222222222"
const operator: Address = "0x3333333333333333333333333333333333333333"
const otherOperator: Address = "0x4444444444444444444444444444444444444444"
const range = { fromBlock: 1n, toBlock: 100n }

const bytesOf = (byte: number, length: number): Hex => toHex(new Uint8Array(length).fill(byte))
const keyOf = (byte: number) => bytesOf(byte, 1665)
const handoverOf = (byte: number) => bytesOf(byte, 1714)

type RawLog = { topics: Hex[]; data: Hex; blockNumber: bigint; logIndex: number }
type EventName = "ResolverSharedSecretSealed" | "ResolverOperatorUpdated"

/** A log as the registry emits it: indexed arguments in topics, the others ABI-encoded in data. */
function emitted(
  eventName: EventName,
  args: Record<string, unknown>,
  blockNumber: bigint,
  logIndex: number,
): RawLog {
  const event = getAbiItem({ abi: AccountMetadataRegistryAbi, name: eventName }) as {
    inputs: readonly { name: string; type: string; indexed?: boolean }[]
  }
  const unindexed = event.inputs.filter((input) => !input.indexed)
  return {
    topics: encodeEventTopics({
      abi: AccountMetadataRegistryAbi,
      eventName,
      args,
    } as never) as Hex[],
    data: encodeAbiParameters(
      unindexed as never,
      unindexed.map((input) => args[input.name]) as never,
    ),
    blockNumber,
    logIndex,
  }
}

const entry = (publicKey: Hex) => ({
  publicKeyHash: sha256(publicKey),
  l2Address: `0x${"55".repeat(32)}` as Hex,
  url: "https://resolver.example",
  oxidePortal: "0x6666666666666666666666666666666666666666" as Address,
})
const operatorUpdated = (key: Hex, blockNumber: bigint, logIndex = 0, owner = operator) =>
  emitted(
    "ResolverOperatorUpdated",
    { resolverOperator: owner, entry: entry(key), publicKey: key },
    blockNumber,
    logIndex,
  )
const sharedSecretSealed = (
  handover: Hex,
  blockNumber: bigint,
  logIndex = 0,
  to = operator,
  from = user,
) =>
  emitted(
    "ResolverSharedSecretSealed",
    { user: from, resolverOperator: to, handover },
    blockNumber,
    logIndex,
  )

/**
 * A node that holds `logs` and the operator entry `stored`. It answers eth_getLogs by topics and
 * range.
 */
function node(logs: RawLog[], stored?: ReturnType<typeof entry>) {
  const matches = (log: RawLog, filter: { topics: (Hex | null)[]; fromBlock: Hex; toBlock: Hex }) =>
    log.blockNumber >= BigInt(filter.fromBlock) &&
    log.blockNumber <= BigInt(filter.toBlock) &&
    filter.topics.every(
      (topic, i) => topic === null || topic.toLowerCase() === log.topics[i]?.toLowerCase(),
    )
  const request = async ({ method, params }: { method: string; params: any[] }) => {
    if (method === "eth_getLogs") {
      return logs
        .filter((log) => matches(log, params[0]))
        .map((log) => ({
          address: registry,
          topics: log.topics,
          data: log.data,
          blockNumber: toHex(log.blockNumber),
          logIndex: toHex(log.logIndex),
          blockHash: zeroHash,
          transactionHash: zeroHash,
          transactionIndex: "0x0",
          removed: false,
        }))
    }
    if (method === "eth_call") {
      const value = stored ?? {
        publicKeyHash: zeroHash,
        l2Address: zeroHash,
        url: "",
        oxidePortal: zeroAddress,
      }
      return encodeFunctionResult({
        abi: AccountMetadataRegistryAbi,
        functionName: "resolverOperators",
        result: [value.publicKeyHash, value.l2Address, value.url, value.oxidePortal],
      } as never)
    }
    throw new Error(`unexpected ${method}`)
  }
  return createPublicClient({ transport: custom({ request }) })
}

describe("readLatestResolverSharedSecretHandover", () => {
  it("returns the latest handover of the user's shared secret to the operator", async () => {
    const client = node([
      sharedSecretSealed(handoverOf(1), 5n),
      sharedSecretSealed(handoverOf(2), 9n, 3),
      sharedSecretSealed(handoverOf(3), 9n, 1),
      sharedSecretSealed(handoverOf(4), 12n, 0, otherOperator),
      sharedSecretSealed(
        handoverOf(5),
        13n,
        0,
        operator,
        "0x7777777777777777777777777777777777777777",
      ),
    ])
    expect(
      await readLatestResolverSharedSecretHandover(client, registry, user, operator, range),
    ).toBe(handoverOf(2))
    expect(
      await readLatestResolverSharedSecretHandover(client, registry, user, otherOperator, range),
    ).toBe(handoverOf(4))
  })

  it("returns undefined when the range holds no handover for the pair", async () => {
    const client = node([
      sharedSecretSealed(handoverOf(1), 5n),
      sharedSecretSealed(handoverOf(2), 200n),
    ])
    expect(
      await readLatestResolverSharedSecretHandover(client, registry, user, otherOperator, range),
    ).toBeUndefined()
    expect(
      await readLatestResolverSharedSecretHandover(client, registry, user, operator, {
        fromBlock: 6n,
        toBlock: 100n,
      }),
    ).toBe(undefined)
  })
})

describe("readResolverSharedSecretHandovers", () => {
  it("returns every handover to the operator in the range, in chain order", async () => {
    const other: Address = "0x7777777777777777777777777777777777777777"
    const client = node([
      sharedSecretSealed(handoverOf(1), 9n, 3),
      sharedSecretSealed(handoverOf(2), 5n, 0, operator, other),
      sharedSecretSealed(handoverOf(3), 9n, 1),
      sharedSecretSealed(handoverOf(4), 7n, 0, otherOperator),
      sharedSecretSealed(handoverOf(5), 200n),
    ])
    expect(await readResolverSharedSecretHandovers(client, registry, operator, range)).toEqual([
      { user: other, handover: handoverOf(2), blockNumber: 5n, logIndex: 0 },
      { user, handover: handoverOf(3), blockNumber: 9n, logIndex: 1 },
      { user, handover: handoverOf(1), blockNumber: 9n, logIndex: 3 },
    ])
  })
})

describe("readOperatorPublicKey", () => {
  it("returns the key of the operator's latest entry", async () => {
    const client = node(
      [
        operatorUpdated(keyOf(1), 3n),
        operatorUpdated(keyOf(2), 8n),
        operatorUpdated(keyOf(3), 9n, 0, otherOperator),
      ],
      entry(keyOf(2)),
    )
    expect(await readOperatorPublicKey(client, registry, operator, range)).toBe(keyOf(2))
  })

  it.each([
    {
      name: "the operator has no entry",
      logs: [operatorUpdated(keyOf(1), 3n)],
      stored: undefined,
      error: /no resolver operator entry/,
    },
    {
      name: "the range holds no event of the operator",
      logs: [],
      stored: entry(keyOf(1)),
      error: /no ResolverOperatorUpdated/,
    },
    {
      name: "the latest key does not hash to the entry's hash",
      logs: [operatorUpdated(keyOf(1), 3n), operatorUpdated(keyOf(2), 4n)],
      stored: entry(keyOf(1)),
      error: /not to its entry's hash/,
    },
  ])("throws when $name", async ({ logs, stored, error }) => {
    await expect(
      readOperatorPublicKey(node(logs, stored), registry, operator, range),
    ).rejects.toThrow(error)
  })
})
