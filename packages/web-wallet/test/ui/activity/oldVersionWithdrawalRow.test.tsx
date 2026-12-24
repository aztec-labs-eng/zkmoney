/** An old-version withdrawal row reads the Page's wall clock, so it turns stuck on the clock's tick. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  memoryStore,
  type FeedItem,
  type OldVersionWithdrawal,
} from "@obsidion/front-core/headless"
import copy from "../../../src/ui/parts/ActivityRow.copy"
import { rowTimestamp } from "../../../src/ui/parts/format"
import { closeTestSession, pageRoot } from "../../support/page"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { openTestSession } = await import("../../support/session")
const { ActivityDetailHost } = await import(
  "../../../src/ui/activity/ActivityDetailHost/ActivityDetailHost"
)
const { ActivityRow } = await import("../../../src/ui/activity/ActivityRow/ActivityRow")

/** How long a refund may take before its row turns stuck: five minutes. */
const REFUND_STUCK_MS = 5 * 60_000
/** When the refund went out, on the test's own clock. */
const SENT = Date.now()
const record: OldVersionWithdrawal = {
  id: "w1",
  startTime: SENT,
  to: `0x${"ab".repeat(20)}`,
  feeUsd: "0",
  fromBlock: "10",
  phase: "sending",
  refunds: [
    { portal: "0xold", ids: ["a"], usd: String(10n ** 18n), l2TxHash: "0x01", sentAt: SENT },
  ],
}
const item: FeedItem = {
  kind: "oldVersionWithdrawal",
  id: "old-version-withdrawal:w1",
  ts: SENT,
  direction: "out",
  pending: true,
  record,
}

let root: Root
let container: HTMLDivElement
const wallClock = memoryStore(SENT)

beforeEach(async () => {
  wallClock.set(SENT)
  await openTestSession({ wallet: { networkId: "0xnet" }, wallClock: wallClock.readonly })
    .registrations.ready
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
  await show(item)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

const show = (shown: FeedItem) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ActivityDetailHost>
          <ActivityRow item={shown} />
        </ActivityDetailHost>
      </MemoryRouter>,
    ),
  )

/** The row's time line, and whether it offers its manual exit. */
const timeLine = () => container.querySelector(".zkm-activity-row__time")?.textContent
const offersExit = () => container.querySelector(".zkm-activity-row__actions") !== null

it("turns stuck on the wall clock's tick past the threshold, with nothing else rendering it", async () => {
  expect(timeLine()).toBe(rowTimestamp(SENT, SENT))
  expect(offersExit()).toBe(false)

  await act(async () => wallClock.set(SENT + REFUND_STUCK_MS))

  expect(timeLine()).not.toBe(rowTimestamp(SENT, SENT + REFUND_STUCK_MS))
  expect(offersExit()).toBe(true)
})

it.each([
  ["sending", copy.status.releasing],
  ["failed", copy.status.failed],
  ["done", undefined],
] as const)("a %s run's status", async (phase, status) => {
  await show({ ...item, pending: phase === "sending", record: { ...record, phase } })

  const text = container.textContent ?? ""
  const shown = Object.values(copy.status).filter((label) => text.includes(label))
  expect(shown).toEqual(status ? [status] : [])
})
