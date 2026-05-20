/**
 * broadcastSendResult — queue-integration tests (Unit 6).
 *
 * The early-broadcast call site in `usePaymentFlow` passes an
 * `OutgoingBroadcastQueue` instance + `accountAddress` to
 * `broadcastSendResult`. When both are present, the helper enqueues the
 * input into the queue and then drains, so the immediate attempt flows
 * through the queue's persistence + retry-until-sent-or-dropped logic.
 *
 * Tests verify:
 *   1. With `queue` + `accountAddress` → enqueue called with the correct
 *      `BroadcastInput` and ctx, drain called for the same scope, direct
 *      `broadcaster.broadcast` is NOT called by the helper.
 *   2. Without `queue` → direct fire-and-forget broadcast.
 *   3. With `queue` but missing `accountAddress` → falls back to direct broadcast.
 *   4. Empty senderTag is still short-circuited (queue path skipped too).
 *   5. Queue enqueue/drain throws → swallowed (helper returns void, no
 *      unhandled rejection bubbles out).
 */

import { describe, expect, it, vi } from "vitest"

import {
  broadcastSendResult,
  type SendTokenResolvedPayload,
} from "../../../src/backend/xmtp/broadcastSendResult"

const TX_HASH = "0xdeadbeef"
const RECIPIENT_XMTP = "0xRecipient"
const SENDER_TAG = "alice"
const ACCOUNT = "0xSender"
const TOKEN = { address: "0xToken", symbol: "USDC", decimals: 6 }
const NETWORK_ID = "aztec-sandbox"

function makeBaseSendResolved(): SendTokenResolvedPayload {
  return {
    txHash: TX_HASH,
    amount: 1_000_000n,
    transferEventMessage: { stub: "event" } as never,
  }
}

function makeQueue() {
  return {
    enqueue: vi.fn().mockResolvedValue({ inserted: true, record: {} }),
    drain: vi.fn().mockResolvedValue({ sent: 1, retried: 0, givenUp: 0 }),
  }
}

function makeBroadcaster() {
  return { broadcast: vi.fn().mockResolvedValue({ status: "sent", messageId: "m-1" }) }
}

function makeLogger() {
  return { log: vi.fn(), warn: vi.fn() }
}

async function flushMicrotasks() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe("broadcastSendResult — queue integration (Unit 6)", () => {
  it("routes through queue.enqueue + queue.drain when queue + accountAddress are present", async () => {
    const queue = makeQueue()
    const broadcaster = makeBroadcaster()
    const logger = makeLogger()

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      queue: queue as never,
      accountAddress: ACCOUNT,
      logger,
    })

    await flushMicrotasks()

    expect(queue.enqueue).toHaveBeenCalledTimes(1)
    const [input, ctx] = queue.enqueue.mock.calls[0]
    expect(input).toMatchObject({
      recipientXmtpAddress: RECIPIENT_XMTP,
      senderTag: SENDER_TAG,
      token: TOKEN,
      amountAtomic: "1000000",
      networkId: NETWORK_ID,
    })
    expect(ctx).toEqual({
      accountAddress: ACCOUNT,
      networkId: NETWORK_ID,
      txHash: TX_HASH,
    })

    expect(queue.drain).toHaveBeenCalledTimes(1)
    expect(queue.drain).toHaveBeenCalledWith(ACCOUNT, NETWORK_ID)

    // The helper does NOT call broadcaster.broadcast directly when the
    // queue is wired — drain() owns the dispatch.
    expect(broadcaster.broadcast).not.toHaveBeenCalled()

    // Drain result is logged.
    expect(logger.log).toHaveBeenCalledWith(
      "[XmtpBroadcast] queued drain",
      expect.objectContaining({ txHash: TX_HASH, sent: 1 }),
    )
  })

  it("falls back to direct fire-and-forget when queue is omitted", async () => {
    const broadcaster = makeBroadcaster()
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

    expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
  })

  it("falls back to direct broadcast when queue is present but accountAddress is missing", async () => {
    const queue = makeQueue()
    const broadcaster = makeBroadcaster()
    const logger = makeLogger()

    broadcastSendResult({
      broadcaster,
      senderTag: SENDER_TAG,
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      queue: queue as never,
      // accountAddress intentionally omitted
      logger,
    })

    await flushMicrotasks()

    expect(queue.enqueue).not.toHaveBeenCalled()
    expect(queue.drain).not.toHaveBeenCalled()
    expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
  })

  it("short-circuits on empty senderTag even with queue wired", async () => {
    const queue = makeQueue()
    const broadcaster = makeBroadcaster()
    const logger = makeLogger()

    broadcastSendResult({
      broadcaster,
      senderTag: "",
      recipientXmtpAddress: RECIPIENT_XMTP,
      sendResolved: makeBaseSendResolved(),
      token: TOKEN,
      networkId: NETWORK_ID,
      queue: queue as never,
      accountAddress: ACCOUNT,
      logger,
    })

    await flushMicrotasks()

    expect(queue.enqueue).not.toHaveBeenCalled()
    expect(queue.drain).not.toHaveBeenCalled()
    expect(broadcaster.broadcast).not.toHaveBeenCalled()
    expect(logger.log).toHaveBeenCalledWith(
      "[XmtpBroadcast] skipped",
      expect.objectContaining({ reason: "no-sender-tag" }),
    )
  })

  it("swallows queue.enqueue / queue.drain throws", async () => {
    const queue = {
      enqueue: vi.fn().mockRejectedValue(new Error("storage exploded")),
      drain: vi.fn(),
    }
    const broadcaster = makeBroadcaster()
    const logger = makeLogger()

    expect(() =>
      broadcastSendResult({
        broadcaster,
        senderTag: SENDER_TAG,
        recipientXmtpAddress: RECIPIENT_XMTP,
        sendResolved: makeBaseSendResolved(),
        token: TOKEN,
        networkId: NETWORK_ID,
        queue: queue as never,
        accountAddress: ACCOUNT,
        logger,
      }),
    ).not.toThrow()

    await flushMicrotasks()

    expect(logger.warn).toHaveBeenCalledWith(
      "[XmtpBroadcast] queue enqueue/drain threw:",
      expect.any(Error),
    )
    expect(broadcaster.broadcast).not.toHaveBeenCalled()
  })
})
