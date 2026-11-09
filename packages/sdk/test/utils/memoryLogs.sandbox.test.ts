/**
 * The contract test of `memoryLogs.ts`: each case in `memoryLogsCases.ts`, answered by a node and by
 * the fake. Each transaction calls code set at its address that emits exactly its logs.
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

/** Runtime code that emits each log in order once per call: MSTOREs, then LOGn; then STOP. */
function emitter(logs: readonly { topics: readonly Hex[]; data: Hex }[]): Hex {
  const emit = ({ topics, data }: { topics: readonly Hex[]; data: Hex }): Hex[] => [
    ...Array.from({ length: size(data) / 32 }, (_, i): Hex[] => [
      "0x7f",
      `0x${data.slice(2 + i * 64, 66 + i * 64)}`,
      "0x61",
      toHex(i * 32, { size: 2 }),
      "0x52",
    ]).flat(),
    ...[...topics].reverse().flatMap((t): Hex[] => ["0x7f", t]),
    "0x61",
    toHex(size(data), { size: 2 }),
    "0x6000",
    toHex(0xa0 + topics.length, { size: 1 }),
  ]
  return concat([...logs.flatMap(emit), "0x00"])
}

const node = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
const l1 = createTestClient({ chain: foundry, mode: "anvil", transport: http(L1_RPC_URL) })
  .extend(publicActions)
  .extend(walletActions)

describe("memoryLogs against a node", () => {
  const { logs, txs, cases } = logCases(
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
    for (const tx of txs) {
      const emitted = tx.map((i) => logs[i]!)
      const { address } = emitted[0]!
      await l1.setCode({ address, bytecode: emitter(emitted) })
      const hash = await l1.sendTransaction({ account: sender, to: address, chain: foundry })
      const receipt = await l1.waitForTransactionReceipt({ hash })
      held.push(
        ...emitted.map((log) => ({
          ...log,
          blockNumber: receipt.blockNumber,
          transactionHash: hash,
        })),
      )
    }
  })

  it.each(cases)("answers $name as the fake does", async ({ filter, expected, logIndex }) => {
    const query = filter(held.map((log) => log.blockNumber))
    const found = (await node.request({
      method: "eth_getLogs",
      params: [query as LogFilter & { address: Address }],
    })) as { blockNumber: Hex; logIndex: Hex; data: Hex; topics: Hex[] }[]
    const index = (log: { blockNumber: Hex; data: Hex; topics: Hex[] }) =>
      held.findIndex(
        (h) =>
          h.blockNumber === BigInt(log.blockNumber) &&
          h.data === log.data &&
          h.topics.join() === log.topics.join(),
      )
    const faked = getLogs(held, query)
    expect(found.map(index)).toEqual(expected)
    expect(faked.map(index)).toEqual(expected)
    if (logIndex) {
      expect(found.map((log) => Number(log.logIndex))).toEqual(logIndex)
      expect(faked.map((log) => Number(log.logIndex))).toEqual(logIndex)
    }
  })
})
