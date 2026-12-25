/**
 * What an L1 exit learns when the user speeds up or cancels its transaction in their wallet: the
 * receipt that comes back is of the call that took its nonce.
 */
import { createPace } from "@obsidion/core/cadence"
import { createPublicClient, custom, numberToHex, zeroHash, type Address, type Hex } from "viem"
import { describe, expect, it, vi } from "vitest"
import { desktopBridgeChannel } from "../../src/session/l1ExitChannels"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [SENT, MINED] = ["5e", "5f"].map(hash)
const [USER, PORTAL, OTHER] = ["44", "cc", "0e"].map((b) => `0x${b.repeat(20)}` as Address)
const BLOCK = numberToHex(9)

const call = (hash: Hex, to: Address, input: Hex) => ({
  hash,
  from: USER,
  to,
  input,
  value: "0x0",
  nonce: "0x1",
  type: "0x2",
})
const RELEASE = "0xfeed"

/** A node that dropped the sent call for `mined`, which took its nonce. */
function nodeWith(mined: ReturnType<typeof call>) {
  const answers: Record<string, (params: unknown[]) => unknown> = {
    eth_blockNumber: () => BLOCK,
    eth_getTransactionByHash: () => call(SENT, PORTAL, RELEASE),
    eth_getBlockByNumber: () => ({ number: BLOCK, hash: zeroHash, transactions: [mined] }),
    eth_getTransactionReceipt: ([hash]) =>
      hash === mined.hash
        ? { transactionHash: mined.hash, blockNumber: BLOCK, status: "0x1", logs: [] }
        : null,
  }
  const request = async ({ method, params }: { method: string; params?: unknown }) =>
    answers[method]((params ?? []) as unknown[])
  return createPublicClient({ transport: custom({ request }, { retryCount: 0 }) })
}

describe("an exit whose transaction another took the nonce of", () => {
  it.each([
    ["is the same call sped up", call(MINED, PORTAL, RELEASE), "repriced"],
    ["is the user's cancel", call(MINED, USER, "0x"), "cancelled"],
    ["is some other call", call(MINED, OTHER, RELEASE), "replaced"],
  ])("learns that it %s, and which mined", async (_, mined, reason) => {
    const onReplaced = vi.fn()
    const channel = desktopBridgeChannel({
      destination: USER,
      chainId: 1,
      publicClient: nodeWith(mined),
      display: { title: "", lines: [] },
      pace: createPace(),
      clock: {} as never,
    })
    expect(await channel.waitForReceipt(SENT, onReplaced)).toBe(true)
    expect(onReplaced.mock.calls).toEqual([[{ reason, hash: MINED }]])
  })
})
