/**
 * The contract test of `memoryLogs.ts`: the cases its unit test runs, against anvil. Each log is
 * emitted by code set at its address that logs exactly it, one transaction each.
 */
import { beforeAll, describe, expect, it } from "vitest"
import {
  concat,
  createPublicClient,
  createTestClient,
  http,
  publicActions,
  size,
  toHex,
  walletActions,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL } from "./constants.js"
import { getLogs, type HeldLog, type LogFilter } from "./memoryLogs.js"
import { logCases } from "./memoryLogsCases.js"

/** Runtime code that emits `topics` and `data` once per call: MSTOREs, then LOGn. */
function emitter(topics: readonly Hex[], data: Hex): Hex {
  const words = Array.from(
    { length: size(data) / 32 },
    (_, i) => `0x${data.slice(2 + i * 64, 66 + i * 64)}` as Hex,
  )
  return concat([
    ...words.flatMap((w, i) => ["0x7f", w, "0x61", toHex(i * 32, { size: 2 }), "0x52"] as Hex[]),
    ...[...topics].reverse().flatMap((t) => ["0x7f", t] as Hex[]),
    "0x61",
    toHex(size(data), { size: 2 }),
    "0x6000",
    toHex(0xa0 + topics.length, { size: 1 }),
    "0x00",
  ])
}

const node = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
const l1 = createTestClient({ chain: foundry, mode: "anvil", transport: http(L1_RPC_URL) })
  .extend(publicActions)
  .extend(walletActions)

describe("memoryLogs against a node", () => {
  const { logs, cases } = logCases(
    privateKeyToAddress(generatePrivateKey()),
    privateKeyToAddress(generatePrivateKey()),
  )
  let held: HeldLog[] = []

  beforeAll(async () => {
    try {
      await l1.getChainId()
    } catch (err) {
      throw new Error(`No L1 RPC at ${L1_RPC_URL} (SANDBOX_L1_RPC_URL): ${String(err)}`)
    }
    const sender: Address = privateKeyToAddress(generatePrivateKey())
    await l1.impersonateAccount({ address: sender })
    await l1.setBalance({ address: sender, value: 10n ** 18n })
    held = []
    for (const log of logs) {
      await l1.setCode({ address: log.address, bytecode: emitter(log.topics, log.data) })
      const hash = await l1.sendTransaction({ account: sender, to: log.address, chain: foundry })
      const receipt = await l1.waitForTransactionReceipt({ hash })
      held.push({ ...log, blockNumber: receipt.blockNumber, transactionHash: hash })
    }
  })

  it.each(cases)("answers $name as the fake does", async ({ filter, expected }) => {
    const blocks = held.map((log) => log.blockNumber)
    const query = filter(blocks)
    const found = (await node.request({
      method: "eth_getLogs",
      params: [query as LogFilter & { address: Address }],
    })) as { blockNumber: Hex; data: Hex; topics: Hex[] }[]
    const index = (log: { blockNumber: Hex }) => blocks.indexOf(BigInt(log.blockNumber))
    expect(found.map(index)).toEqual(expected)
    expect(getLogs(held, query).map(index)).toEqual(expected)
    expect(found.map(({ data, topics }) => ({ data, topics }))).toEqual(
      expected.map((i) => ({ data: logs[i]!.data, topics: logs[i]!.topics })),
    )
  })
})
