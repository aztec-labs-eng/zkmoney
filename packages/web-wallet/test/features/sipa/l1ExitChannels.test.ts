// @vitest-environment node
/** An L1 exit's receipt wait on a build that pins OHTTP, where viem retries no read. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { WaitForTransactionReceiptTimeoutError, type Address, type Hex } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { WalletError, walletErrorIn, type ErrorCode } from "@obsidion/core/errors"
import { createWithdrawals, memoryBackend, openDatabase } from "@obsidion/front-core"
import type { OhttpConfig } from "../../../src/config/env"
import { l1PublicClient } from "../../../src/config/oxideTuple"
import { desktopBridgeChannel, waitForL1Receipt } from "../../../src/features/sipa/l1ExitChannels"
import { selfFinalizeWithdrawal } from "../../../src/features/withdraw/selfFinalize"
import { sandboxConfig } from "../../support/seedBootConfig"

const HASH = `0x${"ab".repeat(32)}` as Hex
const BURN_TX = `0x${"0a".repeat(32)}` as Hex
const WITHDRAWAL_ID = `0x${"c1".repeat(32)}` as Hex
const PORTAL = `0x${"cc".repeat(20)}` as Address
const RECIPIENT = `0x${"dd".repeat(20)}` as Address

type Call = { id: number; method: string }

/**
 * A channel over an L1 where `HASH` is pending at the first receipt read and mined at the third;
 * the relay fails the second with `code`.
 */
async function exitChannel(code: ErrorCode) {
  let receiptReads = 0
  const answer = (method: string) => {
    if (method === "eth_blockNumber") return "0x2"
    if (method === "eth_getTransactionByHash") return { hash: HASH, from: RECIPIENT, nonce: "0x0" }
    if (method !== "eth_getTransactionReceipt") throw new TypeError(`unexpected ${method}`)
    receiptReads++
    if (receiptReads === 2) throw new WalletError(code)
    return receiptReads === 1 ? null : { transactionHash: HASH, status: "0x1", blockNumber: "0x1" }
  }
  const ohttpFetch: typeof fetch = async (input, init) => {
    const calls = (await new Request(input, init).json()) as Call[]
    return Response.json(
      calls.map(({ id, method }) => ({ jsonrpc: "2.0", id, result: answer(method) })),
    )
  }
  const config = { ...(await sandboxConfig()), ohttp: {} as OhttpConfig, ohttpFetch }
  return desktopBridgeChannel({
    publicClient: l1PublicClient(config),
    pace: createPace({ maxMs: 1 }),
    destination: RECIPIENT,
    chainId: config.l1ChainId,
    display: { title: "", lines: [] },
  })
}

describe("an L1 exit's receipt wait over OHTTP", () => {
  afterEach(() => vi.useRealTimers())

  it("waits through a relay failure: a self-finalize sends once and saves its hash", async () => {
    const sent: Hex[] = []
    const channel = {
      ...(await exitChannel("ohttp.relayUnreachable")),
      sendTransaction: async (_to: Address, data: Hex) => {
        sent.push(data)
        return HASH
      },
    }
    const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
    const record = await store.create({
      localId: "wdraw_1",
      networkId: "0xnet",
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "210",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      phase: "finalizing_l1",
      startTime: 1_700_000_000_000,
      l2TxHash: BURN_TX,
      withdrawalId: WITHDRAWAL_ID,
    })

    const hash = await selfFinalizeWithdrawal(record, {
      channel,
      portal: PORTAL,
      l1: {} as never,
      store,
      isSpent: async () => false,
      build: async () => ({ to: PORTAL, data: "0xdeadbeef", withdrawalId: WITHDRAWAL_ID }),
    })

    expect(hash).toBe(HASH)
    expect(sent).toEqual(["0xdeadbeef"])
    expect((await store.get(BURN_TX))?.finalizeTxHash).toBe(HASH)
  })

  it("fails on a refusal", async () => {
    const channel = await exitChannel("ohttp.rejected")

    const failure = await channel.waitForReceipt(HASH).then(
      () => undefined,
      (e: unknown) => walletErrorIn(e)?.code,
    )

    expect(failure).toBe("ohttp.rejected")
  })

  const down = () => Promise.reject(new WalletError("ohttp.relayUnreachable"))
  it.each([
    ["the relay stays down", () => down],
    [
      "the transaction never lands",
      () => {
        let waits = 0
        // viem's wait on a pending transaction: it ends at its timeout.
        return ({ timeout }: { timeout?: number }) =>
          waits++ === 0
            ? down()
            : new Promise<never>((_, reject) =>
                setTimeout(
                  () => reject(new WaitForTransactionReceiptTimeoutError({ hash: HASH })),
                  timeout,
                ),
              )
      },
    ],
  ])("ends at the first wait's timeout when %s", async (_, wait) => {
    vi.useFakeTimers()
    let outcome: "landed" | "failed" | undefined
    void waitForL1Receipt({ waitForTransactionReceipt: wait() as never }, HASH, 4_000).then(
      () => (outcome = "landed"),
      () => (outcome = "failed"),
    )

    await vi.advanceTimersByTimeAsync(179_999)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBe("failed")
  })
})
