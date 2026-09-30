/**
 * The Earn history row over the pure move view: what a row says while a move is delayed, which
 * exits it offers and which of them are live, how it signs and qualifies its amount from Earn's
 * side, and that a finished move reads as a plain dated row.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { EARN_RECOVER_NOTE } from "../../front-core/src/core/services/earn/earnCopy"
import {
  earnMoveView,
  type EarnMoveViewOptions,
} from "../../front-core/src/core/services/earn/earnMoveView"
import type { EarnHealth, EarnMove } from "../../front-core/src/core/services/earn/types"

// The DS drags in liquid-glass optics jsdom can't render; the row only needs the badge's label.
vi.mock("@obsidion/web-ds", () => ({
  StatusBadge: ({ label, badgeStyle }: { label: string; badgeStyle: string }) => (
    <span className="zkm-status-badge" data-style={badgeStyle}>
      {label}
    </span>
  ),
}))
// The Earn modules from source, so the test tracks the port without a front-core rebuild, and fixed
// date labels in place of paymentsChat, which pulls in the SDK.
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

const { EarnMoveRow } = await import("../src/features/earn/EarnMoveRow")

const MIN = 60_000
const NOW = 1_700_000_000_000
const WAD = 10n ** 18n
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const OK: EarnHealth = { sky: "ok", depositPortal: "ok", withdrawalPortal: "ok", readAt: NOW }

const move = (patch: Partial<EarnMove> = {}): EarnMove => ({
  id: "earn_1",
  kind: "stake",
  phase: "submitting",
  startTime: NOW - MIN,
  phaseEnteredAt: NOW - MIN,
  inputAtomic: 1000n * WAD,
  inputSymbol: "DAI",
  inputDecimals: 18,
  hashes: {},
  ...patch,
})

const viewOf = (record: EarnMove, health: EarnHealth = OK, opts?: EarnMoveViewOptions) =>
  earnMoveView(record, NOW, health, opts)

describe("EarnMoveRow", () => {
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
    view: ReturnType<typeof viewOf>,
    onCheckAgain: (id: string) => void = vi.fn(),
    onExit?: (id: string, exit: { kind: string }) => void,
  ) => {
    await act(async () => {
      root.render(<EarnMoveRow view={view} onCheckAgain={onCheckAgain} onExit={onExit} />)
    })
  }
  const row = () => container.querySelector<HTMLElement>(".ww-earn-row")!
  const text = (selector: string) => container.querySelector(selector)?.textContent
  const amount = () => container.querySelector<HTMLElement>(".ww-earn-row__amount b")!
  const subline = () => text(".ww-earn-row__subline")
  const badge = () => text(".zkm-status-badge")
  const buttons = () => Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
  const button = (title: string) => buttons().find((b) => b.textContent === title)
  const rungs = () =>
    Array.from(container.querySelectorAll<HTMLLIElement>(".ww-earn-row__ladder li"))

  it("says a delayed stake is taking longer and offers a live Check again", async () => {
    const onCheckAgain = vi.fn()
    await render(
      viewOf(move({ phase: "finalizing_l1", phaseEnteredAt: NOW - 61 * MIN })),
      onCheckAgain,
    )
    expect(row().dataset.pending).toBeDefined()
    expect(text(".ww-earn-row__text b")).toBe("Balance transfer")
    expect(text(".ww-earn-row__text span")).toBe("Home → Earn")
    expect(amount().textContent).toBe("+$1,000.00")
    expect(amount().dataset.positive).toBeDefined()
    expect(badge()).toBe("Moving")
    expect(subline()).toBe("Taking longer than usual")
    expect(buttons().map((b) => b.textContent)).toEqual(["Check again", "Finalize manually"])
    expect(button("Check again")!.disabled).toBe(false)
    expect(button("Finalize manually")!.disabled).toBe(true)
    await act(async () => button("Check again")!.click())
    expect(onCheckAgain).toHaveBeenCalledWith("earn_1")
  })

  it("shows the net stake credit and marks it approximate until settlement", async () => {
    const arrival = { daiNetAtomic: 999_450000000000000000n, settled: false }
    await render(viewOf(move({ phase: "l2_mined", arrival })))
    expect(amount().textContent).toBe("≈ +$999.45")
    await render(viewOf(move({ phase: "claimed", arrival: { ...arrival, settled: true } })))
    expect(amount().textContent).toBe("+$999.45")
  })

  it("climbs the ladder from the view's step index", async () => {
    await render(viewOf(move({ phase: "sweeping", phaseEnteredAt: NOW - 10_000 })))
    expect(subline()).toBe("Converting to savings")
    expect(rungs().map((li) => li.textContent)).toEqual([
      "Sent on Aztec",
      "Releasing to Ethereum",
      "Converting to savings",
      "Added to Earn",
    ])
    expect(rungs().map((li) => li.dataset.state)).toEqual(["done", "done", "current", "todo"])
    expect(rungs()[2].getAttribute("aria-current")).toBe("step")
    expect(buttons()).toEqual([])
  })

  it("reads the proving stage on the subline before the burn is mined", async () => {
    await render(viewOf(move({ stage: "proving" })))
    expect(badge()).toBe("Pending")
    expect(subline()).toBe("Proving privately")
  })

  it("dates a claimed move at once, with nothing in flight", async () => {
    await render(viewOf(move({ phase: "claimed", endTime: NOW })))
    expect(row().dataset.pending).toBeUndefined()
    expect(subline()).toBe("Today, 11:58")
    expect(badge()).toBeUndefined()
    expect(rungs()).toEqual([])
    expect(buttons()).toEqual([])
  })

  it("keeps the pill on an outcome that needs a look", async () => {
    await render(viewOf(move({ phase: "failed", endTime: NOW })))
    expect(badge()).toBe("Failed")
    expect(container.querySelector(".zkm-status-badge")?.getAttribute("data-style")).toBe("failed")
    expect(subline()).toBe("Today, 11:58")
  })

  it("names the recipient of an exit to Ethereum and offers raw sUSDS while Sky is paused", async () => {
    const record = move({
      kind: "exit-l1",
      phase: "finalizing_l1",
      phaseEnteredAt: NOW - 61 * MIN,
      inputSymbol: "zk-sUSDS",
      recipient: RECIPIENT,
      arrival: { daiNetAtomic: 1000_020000000000000000n, settled: false },
    })
    await render(
      viewOf(record, { ...OK, sky: "paused" }, { connectedL1Address: RECIPIENT.toUpperCase() }),
    )
    expect(text(".ww-earn-row__text b")).toBe("Withdrawal")
    expect(text(".ww-earn-row__text span")).toBe("0x1234…5678")
    expect(amount().textContent).toBe("≈ −$1,000.02")
    expect(buttons().map((b) => b.textContent)).toEqual([
      "Check again",
      "Finalize manually",
      "Receive sUSDS instead",
    ])
    expect(button("Receive sUSDS instead")!.disabled).toBe(true)
    expect(rungs()).toHaveLength(3)
  })

  it("debits Earn for an exit to Home, approximately until its figures settle", async () => {
    const exit = move({
      kind: "exit-l2",
      phase: "l2_mined",
      inputAtomic: 951_230000000000000000n,
      inputSymbol: "zk-sUSDS",
      arrival: { daiNetAtomic: 1000_020000000000000000n, settled: false },
    })
    await render(viewOf(exit))
    expect(text(".ww-earn-row__text span")).toBe("Earn → Home")
    expect(amount().textContent).toBe("≈ −$1,000.02")
    expect(amount().dataset.positive).toBeUndefined()

    await render(
      viewOf({ ...exit, arrival: { daiNetAtomic: 1000_020000000000000000n, settled: true } }),
    )
    expect(amount().textContent).toBe("−$1,000.02")

    // No net figure yet: the shares at the quoted price.
    await render(
      viewOf({ ...exit, arrival: { sharePriceAtomic: 1_050000000000000000n, settled: false } }),
    )
    expect(amount().textContent).toBe("≈ −$998.79")

    // No arrival at all: the shares themselves.
    await render(viewOf({ ...exit, arrival: undefined }))
    expect(amount().textContent).toBe("−951.23 zk-sUSDS")
  })

  it("offers Recover alone on a recoverable move, disabled with the recovery note", async () => {
    await render(viewOf(move({ phase: "recoverable", phaseEnteredAt: NOW - 10 * MIN })))
    expect(badge()).toBe("Needs recovery")
    expect(subline()).toBe("Needs recovery")
    expect(buttons().map((b) => b.textContent)).toEqual(["Recover"])
    expect(button("Recover")!.disabled).toBe(true)
    expect(button("Recover")!.title).toBe(EARN_RECOVER_NOTE)
    expect(rungs().map((li) => li.dataset.state)).toEqual(["done", "done", "current", "todo"])
  })

  it("orders a stuck sweep's exits check, sweep, recover", async () => {
    await render(viewOf(move({ phase: "released", phaseEnteredAt: NOW - 5 * MIN })))
    expect(subline()).toBe("Taking longer than usual")
    expect(buttons().map((b) => b.textContent)).toEqual([
      "Check again",
      "Sweep manually",
      "Recover",
    ])
    expect(buttons().map((b) => b.disabled)).toEqual([false, true, true])
  })
})
