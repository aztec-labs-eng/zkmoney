import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { SWAP_STUCK_THRESHOLD_MS, type MetadataMigrationRecord } from "@obsidion/front-core"

vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/features/deposit/sipaRecovery", () => ({}))

const { recordUpdateStalled, sendRecordUpdate } = await import(
  "../src/features/migration/recordUpdateSelfSend"
)

const ENTRY_POINT = `0x${"e8".repeat(20)}` as Address
const HASH = `0x${"ab".repeat(32)}` as Hex
const ALREADY_RAN = "A relayer sent your account update first"
const FAILED = "Your account update failed on Ethereum"

describe("a record update the user may send", () => {
  const sentAt = 1_000_000
  const record: MetadataMigrationRecord = {
    id: "run",
    binding: "b",
    phase: "awaitingMessages",
    allowance: "spent",
    plan: "plan",
    bootstrapTx: "0x01",
    bootstrapStatus: "included",
    bootstrapSentAt: sentAt,
    metadataSettled: false,
  }

  it("is offered once its broadcast landed and no relayer ran it within the swap's wait", () => {
    expect(recordUpdateStalled(record, sentAt + SWAP_STUCK_THRESHOLD_MS - 1)).toBe(false)
    expect(recordUpdateStalled(record, sentAt + SWAP_STUCK_THRESHOLD_MS)).toBe(true)
  })

  it.each([
    ["the update ran", { metadataSettled: true }],
    ["the run has not observed it yet", { metadataSettled: undefined }],
    ["the broadcast has not landed", { phase: "broadcasting" as const }],
    ["the run stopped", { phase: "needsAttention" as const }],
  ])("is not offered when %s", (_, patch) => {
    expect(recordUpdateStalled({ ...record, ...patch }, sentAt + SWAP_STUCK_THRESHOLD_MS)).toBe(
      false,
    )
  })

  it("is offered at once on a run saved without its send time", () => {
    expect(recordUpdateStalled({ ...record, bootstrapSentAt: undefined }, sentAt)).toBe(true)
  })
})

describe("sending a record update", () => {
  let status: "pending" | "succeeded" | "failed"
  const read = vi.fn(async () => status)
  const call = vi.fn(async () => ({ to: ENTRY_POINT, data: "0xcafe" as Hex }))
  const channel = {
    sendTransaction: vi.fn(async () => HASH),
    waitForReceipt: vi.fn(async () => true),
  }
  const send = () => sendRecordUpdate({ channel, status: read, call })

  beforeEach(() => {
    status = "pending"
    vi.clearAllMocks()
  })

  it("sends the checked call from the user's wallet", async () => {
    channel.waitForReceipt.mockImplementationOnce(async () => {
      status = "succeeded"
      return true
    })
    expect(await send()).toBe(HASH)
    expect(channel.sendTransaction).toHaveBeenCalledWith(ENTRY_POINT, "0xcafe")
  })

  it.each([
    ["a relayer ran it", "succeeded", ALREADY_RAN],
    ["it can never run", "failed", FAILED],
  ] as const)("sends nothing once %s", async (_, now, message) => {
    status = now
    await expect(send()).rejects.toThrow(message)
    expect(call).not.toHaveBeenCalled()
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("reports a relayer that ran it during the check", async () => {
    call.mockImplementationOnce(async () => {
      status = "succeeded"
      throw new Error("The account sent another operation; prepare the upgrade again")
    })
    await expect(send()).rejects.toThrow(ALREADY_RAN)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("keeps the check's own error when nothing ran", async () => {
    call.mockRejectedValueOnce(new Error("The record update's signed operation reverts"))
    await expect(send()).rejects.toThrow("signed operation reverts")
  })

  it("reports a revert after a relayer's landing as the relayer's", async () => {
    channel.waitForReceipt.mockImplementationOnce(async () => {
      status = "succeeded"
      return false
    })
    await expect(send()).rejects.toThrow(ALREADY_RAN)
  })

  it("reports a revert with nothing run as one to try again", async () => {
    channel.waitForReceipt.mockResolvedValueOnce(false)
    await expect(send()).rejects.toThrow(`Transaction ${HASH} reverted`)
  })

  it("reports a transaction the wallet replaced, whose receipt runs no update", async () => {
    await expect(send()).rejects.toThrow(`Transaction ${HASH} didn't run your account update`)
  })

  it("reports an account call that failed inside a successful transaction", async () => {
    channel.waitForReceipt.mockImplementationOnce(async () => {
      status = "failed"
      return true
    })
    await expect(send()).rejects.toThrow(FAILED)
  })
})
