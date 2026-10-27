import { describe, expect, it } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { RecurringRequestStorage } from "../../src/core/storages/RecurringRequestStorage"
import { RequestReceiver } from "../../src/xmtp/RequestReceiver"
import { incomingSeriesToRow } from "../../src/xmtp/incomingRequestRow"
import type {
  RequestStoreWrites,
  RequestTagBindingResolver,
} from "../../src/xmtp/requestReceiverTypes"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const SERIES = "0x" + "0a".repeat(31)
const ALICE_XMTP = "0x" + "a1".repeat(20)
const MALLORY_XMTP = "0x" + "ee".repeat(20)

const offer: AztecPaymentRequestContent = {
  kind: "recurring-request",
  seriesId: SERIES,
  requesterTag: "alice",
  amountAtomic: "1500000000",
  token: "0x" + "aa".repeat(32),
  tokenSymbol: "DAI",
  decimals: 6,
  networkId: "0x1234",
  note: "Retainer",
  interval: { unit: "month", every: 1 },
  startAt: Date.UTC(2026, 0, 1),
  count: 12,
}

const status = (s: "subscribed" | "declined" | "cancelled"): AztecPaymentRequestContent => ({
  kind: "recurring-status",
  seriesId: SERIES,
  networkId: "0x1234",
  status: s,
})

const binding: RequestTagBindingResolver = {
  resolveXmtpBinding: async (tag) => (tag === "alice" ? ALICE_XMTP : null),
}

function setup() {
  const series = new RecurringRequestStorage(new InMemoryStorageAdapter())
  const writes: RequestStoreWrites = {
    addIncomingRequest: async () => ({ inserted: true }),
    applyStatus: async () => ({ applied: true }),
    findById: async () => null,
    addIncomingSeries: (input) => series.addIfAbsent(incomingSeriesToRow(input)),
    findSeriesById: (id) => series.findById(id),
    applySeriesStatus: (id, next) => series.applyStatus(id, next),
  }
  return { series, receiver: new RequestReceiver(writes, undefined, binding) }
}

describe("RequestReceiver recurring requests", () => {
  it("stores an offer from the bound requester as pending, once", async () => {
    const { series, receiver } = setup()
    const first = await receiver.process({ content: offer, senderXmtpAddresses: [ALICE_XMTP] })
    expect(first).toEqual({ status: "accepted", kind: "recurring-request" })
    const again = await receiver.process({ content: offer, senderXmtpAddresses: [ALICE_XMTP] })
    expect(again).toEqual({ status: "duplicate" })
    expect(await series.findById(SERIES)).toMatchObject({
      direction: "incoming",
      contactTag: "alice",
      amount: 1500,
      status: "pending",
      count: 12,
      note: "Retainer",
    })
  })

  it("skips an offer from a peer that does not own the claimed tag", async () => {
    const { series, receiver } = setup()
    const result = await receiver.process({ content: offer, senderXmtpAddresses: [MALLORY_XMTP] })
    expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(await series.list()).toEqual([])
  })

  it("lets only the requester cancel an incoming series", async () => {
    const { series, receiver } = setup()
    await receiver.process({ content: offer, senderXmtpAddresses: [ALICE_XMTP] })
    expect(
      await receiver.process({ content: status("cancelled"), senderXmtpAddresses: [MALLORY_XMTP] }),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(
      await receiver.process({ content: status("subscribed"), senderXmtpAddresses: [ALICE_XMTP] }),
    ).toEqual({ status: "ignored", reason: "status-not-allowed" })
    expect(
      await receiver.process({ content: status("cancelled"), senderXmtpAddresses: [ALICE_XMTP] }),
    ).toEqual({ status: "accepted", kind: "recurring-status" })
    expect((await series.findById(SERIES))?.status).toBe("cancelled")
  })

  it("takes the payer's answer on an outgoing series", async () => {
    const { series, receiver } = setup()
    const incoming = incomingSeriesToRow({
      seriesId: SERIES,
      requesterTag: "alice",
      amountAtomic: "1500000000",
      decimals: 6,
      tokenAddress: "0x" + "aa".repeat(32),
      networkId: "0x1234",
      interval: { unit: "month", every: 1 },
      startAt: Date.UTC(2026, 0, 1),
    })
    await series.addIfAbsent({ ...incoming, direction: "outgoing" })
    expect(
      await receiver.process({ content: status("cancelled"), senderXmtpAddresses: [ALICE_XMTP] }),
    ).toEqual({ status: "ignored", reason: "status-not-allowed" })
    expect(
      await receiver.process({ content: status("subscribed"), senderXmtpAddresses: [ALICE_XMTP] }),
    ).toEqual({ status: "accepted", kind: "recurring-status" })
    expect(
      await receiver.process({ content: status("declined"), senderXmtpAddresses: [ALICE_XMTP] }),
    ).toEqual({ status: "accepted", kind: "recurring-status" })
    expect(await series.findById(SERIES)).toMatchObject({ status: "declined" })
  })

  it("ignores a status for an unknown series and recurring messages with no series store", async () => {
    const { receiver } = setup()
    expect(
      await receiver.process({ content: status("cancelled"), senderXmtpAddresses: [ALICE_XMTP] }),
    ).toEqual({
      status: "ignored",
      reason: "no-matching-request",
    })
    const bare = new RequestReceiver({
      addIncomingRequest: async () => ({ inserted: true }),
      applyStatus: async () => ({ applied: true }),
    })
    expect(await bare.process({ content: offer })).toEqual({
      status: "ignored",
      reason: "recurring-unsupported",
    })
    expect(await bare.process({ content: status("cancelled") })).toEqual({
      status: "ignored",
      reason: "recurring-unsupported",
    })
  })
})
