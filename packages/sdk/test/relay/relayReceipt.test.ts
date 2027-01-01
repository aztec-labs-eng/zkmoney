import { zeroAddress, type Address, type Hex, type PublicClient } from "viem"
import { describe, expect, it } from "vitest"
import { readRelayReceipts, type RelayReceipt } from "../../src/relay/relayReceipt.js"

const EXECUTOR = "0x00000000000000000000000000000000000000e1" as Address
const RAN = `0x${"11".repeat(32)}` as Hex
const WAITING = `0x${"22".repeat(32)}` as Hex
const RECEIPT: RelayReceipt = {
  relayer: "0x00000000000000000000000000000000000000a1",
  gasPayment: 700n,
}

/** The `RelayExecutor`'s answers: only `RAN` has a receipt, and any other reads as zeros. */
const l1 = {
  multicall: async ({ contracts }: { contracts: { args: [Hex] }[] }) => {
    if (contracts.length === 0) throw new Error("an empty L1 request")
    return contracts.map(({ args: [requestId] }) =>
      requestId === RAN ? [RECEIPT.relayer, RECEIPT.gasPayment] : [zeroAddress, 0n],
    )
  },
} as unknown as Pick<PublicClient, "multicall">

describe("readRelayReceipts", () => {
  it.each<[string, Hex[], (RelayReceipt | undefined)[]]>([
    [
      "the receipt of a request that ran, and none for one that did not",
      [WAITING, RAN],
      [undefined, RECEIPT],
    ],
    ["nothing for no requests, without asking L1", [], []],
  ])("reads %s", async (_, requestIds, receipts) => {
    expect(await readRelayReceipts(l1, EXECUTOR, requestIds)).toEqual(receipts)
  })
})
