/**
 * The Earn history card over a list of moves: which empty copy it shows, how it orders pending
 * above settled, that the range picker filters by start time, and that the row callbacks and the
 * connected L1 wallet reach each row's view.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { EarnMoveViewOptions } from "../../front-core/src/core/services/earn/earnMoveView"
import type { EarnHealth, EarnMove } from "../../front-core/src/core/services/earn/types"

// The DS drags in liquid-glass optics jsdom can't render; the rows only need the badge's label.
vi.mock("@obsidion/web-ds", () => ({
  StatusBadge: ({ label, badgeStyle }: { label: string; badgeStyle: string }) => (
    <span className="zkm-status-badge" data-style={badgeStyle}>
      {label}
    </span>
  ),
}))
// Read the Earn modules from source with fixed date labels.
vi.mock("@obsidion/front-core", async () => ({
  ...(await import("../../front-core/src/utils/validate")),
  ...(await import("../../front-core/src/utils/amountInput")),
  ...(await import("../../front-core/src/core/services/earn/types")),
  ...(await import("../../front-core/src/core/services/earn/earnCopy")),
  ...(await import("../../front-core/src/core/services/earn/earnSteps")),
  ...(await import("../../front-core/src/core/services/earn/earnMoveView")),
  ...(await import("../../front-core/src/core/services/earn/earnMath")),
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "11:58",
}))

const { EarnHistoryCard } = await import("../src/features/earn/EarnHistoryCard")

const MIN = 60_000
const DAY = 864e5
const NOW = 1_700_000_000_000
const WAD = 10n ** 18n
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const OK: EarnHealth = { sky: "ok", depositPortal: "ok", withdrawalPortal: "ok", readAt: NOW }

const move = (id: string, patch: Partial<EarnMove> = {}): EarnMove => ({
  id,
  kind: "stake",
  phase: "claimed",
  startTime: NOW - DAY,
  phaseEnteredAt: NOW - DAY,
  endTime: NOW - DAY,
  inputAtomic: 1000n * WAD,
  inputSymbol: "DAI",
  inputDecimals: 18,
  hashes: {},
  ...patch,
})

describe("EarnHistoryCard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const render = async (
    moves: EarnMove[],
    props: {
      health?: EarnHealth
      onCheckAgain?: (id: string) => void
      connectedL1Address?: string
      viewOptions?: EarnMoveViewOptions
    } = {},
  ) => {
    await act(async () => {
      root.render(
        <EarnHistoryCard
          moves={moves}
          health={props.health ?? OK}
          now={NOW}
          onCheckAgain={props.onCheckAgain ?? vi.fn()}
          connectedL1Address={props.connectedL1Address}
          viewOptions={props.viewOptions}
        />,
      )
    })
  }
  const rows = () => Array.from(container.querySelectorAll<HTMLElement>(".ww-earn-row"))
  const rowSubtitles = () =>
    rows().map((row) => row.querySelector(".ww-earn-row__text span")?.textContent)
  const empty = () => container.querySelector(".ww-earn-history__empty")?.textContent
  const select = () => container.querySelector<HTMLSelectElement>("select.ww-earn-range")!
  const button = (title: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === title,
    )
  const pickRange = async (value: string) => {
    await act(async () => {
      select().value = value
      select().dispatchEvent(new Event("change", { bubbles: true }))
    })
  }

  it("says there is nothing yet before the first move, with the picker still offered", async () => {
    await render([])
    expect(container.querySelector("section")?.getAttribute("aria-label")).toBe("Savings history")
    expect(rows()).toEqual([])
    expect(empty()).toBe("No transactions yet")
    expect(Array.from(select().options).map((o) => o.textContent)).toEqual([
      "All time",
      "30 days",
      "7 days",
    ])
    expect(container.querySelector(".ww-earn-seg")).toBeNull()
    expect(container.querySelector(".ww-earn-history__controls span")?.textContent).toBe("History")
  })

  it("puts moves still on their way above settled ones, newest first within each", async () => {
    await render([
      move("settled-old", { startTime: NOW - 3 * DAY, endTime: NOW - 3 * DAY }),
      move("pending-old", {
        kind: "exit-l2",
        phase: "l2_mined",
        startTime: NOW - 20 * MIN,
        phaseEnteredAt: NOW - 20 * MIN,
        endTime: undefined,
        inputSymbol: "zk-sUSDS",
        arrival: { daiNetAtomic: 1000n * WAD, settled: false },
      }),
      move("settled-new", { startTime: NOW - DAY, endTime: NOW - DAY }),
      move("pending-new", {
        phase: "awaiting_proven",
        startTime: NOW - 5 * MIN,
        phaseEnteredAt: NOW - 5 * MIN,
        endTime: undefined,
      }),
    ])
    expect(rows().map((row) => row.dataset.phase)).toEqual([
      "awaiting_proven",
      "l2_mined",
      "claimed",
      "claimed",
    ])
    expect(rowSubtitles()).toEqual([
      "Account → Savings",
      "Savings → Account",
      "Account → Savings",
      "Account → Savings",
    ])
    expect(rows().map((row) => row.dataset.pending !== undefined)).toEqual([
      true,
      true,
      false,
      false,
    ])
    expect(empty()).toBeUndefined()
  })

  it("caps the list at five, expands on request and collapses when the period changes", async () => {
    await render(
      Array.from({ length: 8 }, (_, i) =>
        move(`move-${i}`, {
          startTime: NOW - (i + 1) * DAY,
          endTime: NOW - (i + 1) * DAY,
          inputAtomic: BigInt(i + 1) * WAD,
        }),
      ),
    )
    expect(rows()).toHaveLength(5)
    expect(rows()[0].textContent).toContain("+$1.00")
    expect(button("See all")?.getAttribute("aria-expanded")).toBe("false")
    await act(async () => button("See all")!.click())
    expect(rows()).toHaveLength(8)
    await act(async () => button("Show less")!.click())
    expect(rows()).toHaveLength(5)
    await act(async () => button("See all")!.click())
    await pickRange("7d")
    expect(rows()).toHaveLength(5)
    await act(async () => button("See all")!.click())
    expect(rows()).toHaveLength(7)
    await render([move("only")])
    expect(button("See all")).toBeUndefined()
    expect(button("Show less")).toBeUndefined()
  })

  it("uses the mock speed's delayed threshold in history", async () => {
    await render(
      [
        move("fast-stall", {
          phase: "finalizing_l1",
          phaseEnteredAt: NOW - 5000,
          endTime: undefined,
        }),
      ],
      { viewOptions: { thresholds: { release: 1000 } } },
    )
    expect(rows()[0].textContent).toContain("Taking longer than usual")
    expect(button("Check again")?.disabled).toBe(false)
  })

  it("filters by when a move started and says so when the period is empty", async () => {
    await render([
      move("recent", { startTime: NOW - 2 * DAY, endTime: NOW - 2 * DAY }),
      move("older", { startTime: NOW - 10 * DAY, endTime: NOW - 10 * DAY }),
      move("oldest", { startTime: NOW - 40 * DAY, endTime: NOW - 40 * DAY }),
    ])
    expect(rows()).toHaveLength(3)
    await pickRange("30d")
    expect(rows()).toHaveLength(2)
    await pickRange("7d")
    expect(rows()).toHaveLength(1)
    expect(empty()).toBeUndefined()

    await render([move("oldest", { startTime: NOW - 40 * DAY, endTime: NOW - 40 * DAY })])
    expect(rows()).toEqual([])
    expect(empty()).toBe("Nothing in this period.")
  })

  it("passes Check again through to the caller with the move's id", async () => {
    const onCheckAgain = vi.fn()
    await render(
      [
        move("stalled", {
          phase: "finalizing_l1",
          startTime: NOW - 90 * MIN,
          phaseEnteredAt: NOW - 61 * MIN,
          endTime: undefined,
        }),
      ],
      { onCheckAgain },
    )
    expect(button("Check again")).toBeDefined()
    await act(async () => button("Check again")!.click())
    expect(onCheckAgain).toHaveBeenCalledWith("stalled")
  })

  it("hands the connected L1 wallet to each view, so a paused exit offers raw sUSDS", async () => {
    const paused: EarnHealth = { ...OK, sky: "paused" }
    const exit = move("exit", {
      kind: "exit-l1",
      phase: "finalizing_l1",
      startTime: NOW - 90 * MIN,
      phaseEnteredAt: NOW - 61 * MIN,
      endTime: undefined,
      inputSymbol: "zk-sUSDS",
      recipient: RECIPIENT,
      arrival: { daiNetAtomic: 1000n * WAD, settled: false },
    })
    await render([exit], { health: paused, connectedL1Address: RECIPIENT })
    expect(button("Receive sUSDS instead")).toBeDefined()

    await render([exit], { health: paused })
    expect(button("Receive sUSDS instead")).toBeUndefined()
  })
})
