/**
 * broadcastSendResult — fire-and-forget bridge from usePaymentFlow's post-
 * sendToken block to TransferBroadcaster.broadcast. Tests confirm the
 * BroadcastInput is built correctly across each input shape, that the
 * three status outcomes log via the injected logger, and that broadcaster
 * rejections are swallowed by the .catch belt-and-suspenders.
 */

import { describe, expect, it, vi } from "vitest"

import {
  broadcastSendResult,
  type SendTokenResolvedPayload,
} from "../../../src/backend/xmtp/broadcastSendResult"

const TX_HASH = "0xdeadbeef"
const RECIPIENT_XMTP = "0xRecipient"
const SENDER_TAG = "alice"
const TOKEN = { address: "0xToken", symbol: "USDC", decimals: 6 }
const NETWORK_ID = "aztec-sandbox"

function makeBaseSendResolved(
  overrides: Partial<SendTokenResolvedPayload> = {},
): SendTokenResolvedPayload {
  return {
    txHash: TX_HASH,
    amount: 1_000_000n,
    transferEventMessage: { stub: "event" } as never,
    ...overrides,
  }
}

function makeBroadcaster(status: unknown) {
  return { broadcast: vi.fn().mockResolvedValue(status) }
}

function makeLogger() {
  return { log: vi.fn(), warn: vi.fn() }
}

async function flushMicrotasks() {
  // The helper returns void; the broadcast chain runs on later microtasks.
  // Two yields cover the .broadcast().then().catch() chain plus the
  // logger call inside the .then handler.
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe("broadcastSendResult", () => {
  it("returns synchronously and invokes broadcast on a later microtask", () => {
    const broadcaster = makeBroadcaster({ status: "sent", messageId: "m-1" })

    const ret = broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      logger: makeLogger(),
    })

    expect(ret).toBeUndefined()
    expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
  })

  it("builds BroadcastInput from happy-path inputs", async () => {
    const broadcaster = makeBroadcaster({ status: "sent", messageId: "m-42" })
    const logger = makeLogger()
    const sendResolved = makeBaseSendResolved()

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved,
      token: TOKEN,
      networkId: NETWORK_ID,
      memo: "thanks",
      logger,
    })

    await flushMicrotasks()

    expect(broadcaster.broadcast).toHaveBeenCalledWith({
      recipientXmtpAddress: RECIPIENT_XMTP,
      senderTag: SENDER_TAG,
      token: TOKEN,
      amountAtomic: "1000000",
      networkId: NETWORK_ID,
      memo: "thanks",
      transferEventMessage: sendResolved.transferEventMessage,
    })
    expect(logger.log).toHaveBeenCalledWith("[XmtpBroadcast] sent", {
      txHash: TX_HASH,
      messageId: "m-42",
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it("passes through undefined transferEventMessage rather than pre-filtering", async () => {
    const broadcaster = makeBroadcaster({ status: "sent", messageId: "m-1" })

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved({ transferEventMessage: undefined }),
      token: TOKEN,
      networkId: NETWORK_ID,
      logger: makeLogger(),
    })

    await flushMicrotasks()

    const call = broadcaster.broadcast.mock.calls[0]?.[0]
    expect(call?.transferEventMessage).toBeUndefined()
  })

  it("short-circuits without calling the broadcaster when senderTag is empty", async () => {
    const broadcaster = makeBroadcaster({ status: "sent", messageId: "should-not-fire" })
    const logger = makeLogger()

    broadcastSendResult({
      broadcaster,
      senderTag: "",
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      logger,
    })

    await flushMicrotasks()

    expect(broadcaster.broadcast).not.toHaveBeenCalled()
    expect(logger.log).toHaveBeenCalledWith("[XmtpBroadcast] skipped", {
      txHash: TX_HASH,
      reason: "no-sender-tag",
    })
  })

  it("passes null xmtpAddress through so the broadcaster owns the skip decision", async () => {
    const broadcaster = makeBroadcaster({
      status: "skipped",
      reason: "no-xmtp-address",
    })
    const logger = makeLogger()

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: null,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      logger,
    })

    await flushMicrotasks()

    expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
    expect(broadcaster.broadcast.mock.calls[0]?.[0]?.recipientXmtpAddress).toBeNull()
    expect(logger.log).toHaveBeenCalledWith("[XmtpBroadcast] skipped", {
      txHash: TX_HASH,
      reason: "no-xmtp-address",
    })
  })

  it("logs warn when broadcaster returns failed status", async () => {
    const cause = new Error("xmtp send rejected")
    const broadcaster = makeBroadcaster({
      status: "failed",
      reason: "xmtp send rejected",
      cause,
    })
    const logger = makeLogger()

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      logger,
    })

    await flushMicrotasks()

    expect(logger.warn).toHaveBeenCalledWith("[XmtpBroadcast] failed", {
      txHash: TX_HASH,
      reason: "xmtp send rejected",
      cause,
    })
    // The "starting" log line always fires, but no "sent" / "skipped" line
    // when the broadcaster returned failed.
    const successOrSkippedCalls = logger.log.mock.calls.filter(
      (call) => call[0] === "[XmtpBroadcast] sent" || call[0] === "[XmtpBroadcast] skipped",
    )
    expect(successOrSkippedCalls).toHaveLength(0)
  })

  it("swallows broadcaster promise rejections (defensive)", async () => {
    const broadcaster = {
      broadcast: vi.fn().mockRejectedValue(new Error("contract violation")),
    }
    const logger = makeLogger()

    expect(() =>
      broadcastSendResult({
        broadcaster,
        senderTag: SENDER_TAG,
        recipientXmtpAddress: RECIPIENT_XMTP,
        sendResolved: makeBaseSendResolved(),
        token: TOKEN,
        networkId: NETWORK_ID,
        logger,
      }),
    ).not.toThrow()

    await flushMicrotasks()

    expect(logger.warn).toHaveBeenCalledWith(
      "[XmtpBroadcast] unexpected throw:",
      expect.any(Error),
    )
  })

  it("defaults the logger to console when none is provided", async () => {
    const broadcaster = makeBroadcaster({ status: "sent", messageId: "m-1" })
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {})

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
    })

    await flushMicrotasks()

    expect(consoleLog).toHaveBeenCalledWith(
      "[XmtpBroadcast] sent",
      expect.objectContaining({ txHash: TX_HASH }),
    )
    consoleLog.mockRestore()
  })
})
