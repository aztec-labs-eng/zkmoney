// @vitest-environment node
/**
 * A live transaction row carries the operation its cancel control names, and settles as cancelled
 * or not confirmed with its own copy.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const store = vi.hoisted(() => ({
  upsert: vi.fn(async (_entry: Record<string, unknown>) => ({})),
  dismiss: vi.fn(async () => {}),
}))
vi.mock("@obsidion/front-core", () => ({ AppNotificationStore: { get: () => store } }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))

const { trackClaimProgress, trackCreateProgress, trackSendProgress } = await import(
  "../src/features/notifications/txProgress"
)

const HASH = "0x" + "ab".repeat(32)

function lastWrite() {
  return store.upsert.mock.calls.at(-1)?.[0] as Record<string, unknown>
}

describe("txProgress", () => {
  beforeEach(() => {
    store.upsert.mockClear()
    store.dismiss.mockClear()
  })

  it("puts the operation id on the pending target", () => {
    trackSendProgress("$1 to @bob", "send_1_1").stage("proving")
    expect(lastWrite()).toMatchObject({
      title: "Sending",
      description: "$1 to @bob · Proving privately",
      pending: true,
      target: { type: "transfer.pending", operationId: "send_1_1" },
    })
  })

  it("leaves the operation id off when none was given", () => {
    trackCreateProgress("$5 paylink").stage("building")
    expect(lastWrite().target).toEqual({ type: "transfer.pending" })
  })

  it("settles a cancelled row with its own title and no pending flag", () => {
    const progress = trackCreateProgress("$5 paylink", "paylink-create_2_1")
    progress.stage("proving")
    progress.cancelled()
    expect(lastWrite()).toMatchObject({
      title: "Paylink cancelled",
      description: "$5 paylink",
      severity: "info",
      target: { type: "transfer.pending" },
    })
    expect(lastWrite().pending).toBeUndefined()
    expect(store.dismiss).not.toHaveBeenCalled()
  })

  it("settles an unconfirmed row on the tx detail", () => {
    trackClaimProgress("$4 via paylink", "paylink-claim_3_1").unconfirmed(HASH)
    expect(lastWrite()).toMatchObject({
      title: "Claim not confirmed",
      description: "Check before sending again",
      target: { type: "transfer.txDetail", txHash: HASH },
    })
    expect(lastWrite().pending).toBeUndefined()
  })

  it("still hides the row on a cancel before hand-off", () => {
    trackSendProgress("$1 to @bob", "send_4_1").cancel()
    expect(store.dismiss).toHaveBeenCalledTimes(1)
  })
})
