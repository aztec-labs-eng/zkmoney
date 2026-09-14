import { describe, expect, test, vi } from "vitest"
import { handleIncomingRequest, type AutoRespondOptions } from "../src/autoRespond.ts"
import type { IncomingRequestInput } from "@obsidion/front-core/dist/xmtp/requestReceiverTypes.js"

const RESOLVED = {
  status: "resolved" as const,
  account: "0x" + "aa".repeat(20),
  l2Address: "0x" + "0c".repeat(32),
  rollupId: "sandbox",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: "0x" + "33".repeat(20),
}

function makeOpts(overrides: Partial<AutoRespondOptions> = {}) {
  const transferToTag = vi.fn(async (_args: { requestId?: string }) => ({
    txHash: "0x" + "00".repeat(31) + "aa",
    amountAtomic: 100n,
  }))
  const applyStatus = vi.fn(async () => ({ updated: true }))
  const sendRequest = vi.fn(async () => "msg-1")
  const sendTransfer = vi.fn(async () => "msg-2")
  const canMessage = vi.fn(async (addrs: string[]) =>
    Object.fromEntries(addrs.map((a) => [a.toLowerCase(), true])),
  )
  const opts: AutoRespondOptions = {
    wallet: {
      transferToTag,
      getBalance: async () => 10_000n,
      tokenDecimals: 6,
      tokenSymbol: "DAI",
      defaultTokenAddress: "0x" + "0d".repeat(32),
    } as never,
    xmtp: { sendRequest, sendTransfer, canMessage } as never,
    pipeline: { resolveTag: vi.fn(async () => RESOLVED) } as never,
    storage: { getItem: async () => null, setItem: async () => {} } as never,
    requests: { applyStatus } as never,
    tag: "sandbox-bot",
    networkId: "aztec-sandbox",
    autoPayMax: 1000n,
    ...overrides,
  }
  return { opts, transferToTag, applyStatus, sendRequest, sendTransfer }
}

function request(amountAtomic: string): IncomingRequestInput {
  return {
    requestId: "req-1",
    requesterTag: "alice",
    amountAtomic,
    tokenAddress: "0x" + "0d".repeat(32),
    tokenSymbol: "DAI",
    decimals: 6,
    networkId: "aztec-sandbox",
  } as IncomingRequestInput
}

describe("handleIncomingRequest auto-pay", () => {
  test("pays a request at the cap boundary with the request id riding the send meta", async () => {
    const { opts, transferToTag, applyStatus, sendRequest } = makeOpts()
    await handleIncomingRequest(opts, request("1000"))
    expect(transferToTag).toHaveBeenCalledOnce()
    expect(transferToTag.mock.calls[0]?.[0]).toMatchObject({ requestId: "req-1" })
    expect(applyStatus).toHaveBeenCalledWith("req-1", "fulfilled", "0x" + "00".repeat(31) + "aa")
    // Nothing rides XMTP on fulfilment — the on-chain meta is the join.
    expect(sendRequest).not.toHaveBeenCalled()
  })

  test("holds a request over the cap", async () => {
    const { opts, transferToTag } = makeOpts()
    await handleIncomingRequest(opts, request("1001"))
    expect(transferToTag).not.toHaveBeenCalled()
  })

  test("zero cap disables auto-pay", async () => {
    const { opts, transferToTag } = makeOpts({ autoPayMax: 0n })
    await handleIncomingRequest(opts, request("10"))
    expect(transferToTag).not.toHaveBeenCalled()
  })

  test("open-amount (0) requests are held for the operator", async () => {
    const { opts, transferToTag } = makeOpts()
    await handleIncomingRequest(opts, request("0"))
    expect(transferToTag).not.toHaveBeenCalled()
  })

  test("insufficient balance holds the request without declining", async () => {
    const { opts, transferToTag, applyStatus } = makeOpts()
    ;(opts.wallet as { getBalance(): Promise<bigint> }).getBalance = async () => 5n
    await handleIncomingRequest(opts, request("100"))
    expect(transferToTag).not.toHaveBeenCalled()
    expect(applyStatus).not.toHaveBeenCalled()
  })
})
