import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { prepareHandoffTransfer, TransferExpired } from "./handoff"
import { SERVICE_ORIGIN, SERVICE_TENANT } from "./service"
import type { VerifiedBridgeTransfer } from "./bridgeWebhook"

vi.mock("./credential", async (original) => ({
  ...(await original<typeof import("./credential")>()),
  loadCredentialKey: vi.fn(async () => ({})),
  signCredential: vi.fn(async () => "signed-credential"),
}))

const NOW = Date.parse("2026-09-13T12:00:00Z")
const transfer = (): VerifiedBridgeTransfer => ({
  id: "transfer-1",
  state: "awaiting_funds",
  createdAt: NOW - 60_000,
  deposit: { toAddress: "0x123", amount: "313.760001", currency: "usdc", chain: "ethereum" },
})
const input = () => ({ intentId: "intent-1", transferId: "transfer-1", transfer: transfer() })
const statusUrl = `${SERVICE_ORIGIN}/tenants/${SERVICE_TENANT}/intents/intent-1/transfer/transfer-1`
const statusResponse = (state = "awaiting_funds", transferId = "transfer-1") =>
  Response.json({ transferId, state, awaitingFunds: state === "awaiting_funds" || state === "underfunded" })
const fetchStub = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW)
  fetchStub.mockReset().mockImplementation(async (url, options) => {
    if (url === statusUrl && options?.method === "GET") return statusResponse()
    return new Response("Cannot POST this route", { status: 404 })
  })
  vi.stubGlobal("fetch", fetchStub)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("preparing a local wallet handoff", () => {
  it("works with a service that has only the existing status route", async () => {
    const prepared = await prepareHandoffTransfer(input())
    expect(prepared).toEqual({ deposit: transfer().deposit, expiresAt: NOW + 14 * 60_000 })
    expect(fetchStub).toHaveBeenCalledTimes(1)
    expect(fetchStub).toHaveBeenCalledWith(statusUrl, {
      method: "GET",
      headers: { "x-obsidion-invoice-signature": "signed-credential" },
    })
  })

  it("retains the original funding deadline when a handoff is retried", async () => {
    const first = await prepareHandoffTransfer(input())
    vi.mocked(Date.now).mockReturnValue(NOW + 5 * 60_000)
    expect(await prepareHandoffTransfer(input())).toEqual(first)
  })

  it.each(["underfunded", "funds_received", "payment_processed", "canceled"])(
    "refuses a transfer that is now %s even though the signed creation event awaited funds",
    async (state) => {
      fetchStub.mockResolvedValue(statusResponse(state))
      await expect(prepareHandoffTransfer(input())).rejects.toThrow("no longer awaiting its first payment")
    },
  )

  it("requires a fresh transfer once its original window expires", async () => {
    const args = input()
    args.transfer.createdAt = NOW - 15 * 60_000
    await expect(prepareHandoffTransfer(args)).rejects.toThrow(TransferExpired)
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })

  it("does not replace an expired transfer that has received funds", async () => {
    const args = input()
    args.transfer.createdAt = NOW - 30 * 60_000
    fetchStub.mockResolvedValue(statusResponse("funds_received"))
    await expect(prepareHandoffTransfer(args)).rejects.toThrow("no longer awaiting its first payment")
  })

  it("rejects another transfer in either the signed delivery or the status response", async () => {
    const args = input()
    args.transfer.id = "another"
    await expect(prepareHandoffTransfer(args)).rejects.toThrow("signed delivery is for another transfer")
    expect(fetchStub).not.toHaveBeenCalled()
    fetchStub.mockResolvedValue(statusResponse("awaiting_funds", "another"))
    await expect(prepareHandoffTransfer(input())).rejects.toThrow("another transfer's status")
  })

  it("rejects a transfer creation time far ahead of the device clock", async () => {
    const args = input()
    args.transfer.createdAt = NOW + 2 * 60_000
    await expect(prepareHandoffTransfer(args)).rejects.toThrow("check this device's clock")
  })

  it("identifies a missing service route, but preserves an unknown-transfer refusal", async () => {
    fetchStub.mockResolvedValueOnce(new Response("Cannot GET this route", { status: 404 }))
    await expect(prepareHandoffTransfer(input())).rejects.toThrow(
      `has no GET /tenants/${SERVICE_TENANT}/intents/intent-1/transfer/transfer-1 route`,
    )
    fetchStub.mockResolvedValueOnce(Response.json({ error: "unknown transfer" }, { status: 404 }))
    await expect(prepareHandoffTransfer(input())).rejects.toThrow("unknown transfer")
  })
})
