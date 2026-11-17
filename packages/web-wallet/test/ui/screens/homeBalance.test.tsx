/**
 * Home's figure is the whole account, Main and Savings together, and its pill opens each figure on
 * its own. Hide balance covers all of them.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it } from "vitest"
import { memoryStore, type HoldingLine } from "@obsidion/front-core"
import type { SavingsLine, SavingsLineFigures } from "../../../src/features/savings/savingsLine"
import { closeSession } from "../../../src/session/session"
import { HomeScreen } from "../../../src/ui/screens/HomeScreen/HomeScreen"
import copy from "../../../src/ui/screens/HomeScreen/HomeScreen.copy"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../src/ui/format"
import { balancesOf } from "../../support/balances"
import { openTestSession } from "../../support/session"

const WAD = 10n ** 18n
const LINE = {
  id: "fea-sky",
  holdingIds: ["fea-sky"] as readonly string[],
  exitOnly: false,
} as HoldingLine
const LEDGER = { basis: 0n, counted: 0, shares: 0n, excluded: [] }

/** One Sky line holding `value` dollars of shares, or with its shares unread. */
const figures = (value?: bigint): SavingsLineFigures => ({
  line: LINE,
  ...(value === undefined ? {} : { shares: value }),
  position:
    value === undefined
      ? null
      : { shares: value, value, sharePrice: WAD, readAt: 1, shareDecimals: 18, assetDecimals: 18 },
  ledger: LEDGER,
})
const savingsOf = (value: bigint): SavingsLine => ({
  lines: [figures(value)],
  hydrated: true,
  linesRead: "ready",
  sharesReadAt: new Map(),
  sharesAnchor: new Map(),
})
const LOADING: SavingsLine = {
  lines: [figures()],
  hydrated: false,
  linesRead: "ready",
  sharesReadAt: new Map(),
  sharesAnchor: new Map(),
}
const FAILED: SavingsLine = {
  lines: [],
  hydrated: false,
  linesRead: "failed",
  sharesReadAt: new Map(),
  sharesAnchor: new Map(),
}

let host: HTMLDivElement | undefined
let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  closeSession()
})

async function home(main: bigint, savings: SavingsLine) {
  const session = openTestSession({
    balances: balancesOf({ main, known: true, readThisSession: true }),
    savingsLine: memoryStore(savings).readonly,
  })
  session.milestones.mark("firstBalance")
  await session.registrations.ready
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={["/"]}>
        <HomeScreen />
      </MemoryRouter>,
    ),
  )
  // The pill's milestone wait yields once before it shows.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

const figure = () => host!.querySelector<HTMLElement>('[data-testid="wallet-balance"]')!
const pill = () => host!.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!
const menu = () => host!.querySelector('[role="listbox"]')
const open = () => act(() => pill().click())
/** The menu's figures: Main's, then Savings', then their total. */
const rows = () => [
  ...[...menu()!.querySelectorAll('[role="option"] strong')].map((row) => row.textContent),
  menu()!.querySelector(":scope > div b")?.textContent,
]

describe("Home's balance", () => {
  it.each([
    ["Main and Savings", 30n * WAD, 10n * WAD],
    ["everything in Savings", 0n, 50n * WAD],
  ])("adds %s, and the pill's menu shows each", async (_, main, savings) => {
    await home(main, savingsOf(savings))
    expect(figure().textContent).toBe(usdAtomicFloor(main + savings))
    expect(figure().getAttribute("aria-busy")).toBe("false")
    open()
    expect(rows()).toEqual([
      usdAtomicFloor(main),
      usdAtomicFloor(savings),
      usdAtomicFloor(main + savings),
    ])
    // Home is the whole account: neither row is the one shown.
    const selected = [...menu()!.querySelectorAll('[role="option"]')].map((row) =>
      row.getAttribute("aria-selected"),
    )
    expect(selected).toEqual(["false", "false"])
  })

  it("shows Main's figure as still loading until Savings is read", async () => {
    await home(30n * WAD, LOADING)
    expect(figure().textContent).toBe(usdAtomicFloor(30n * WAD))
    expect(figure().getAttribute("aria-busy")).toBe("true")
    open()
    const [main, savings, total] = rows()
    expect(main).toBe(usdAtomicFloor(30n * WAD))
    expect(savings).not.toMatch(/\d/)
    expect(total).not.toMatch(/\d/)
  })

  it("says it leaves Savings out when Savings failed to load", async () => {
    await home(30n * WAD, FAILED)
    expect(figure().textContent).toBe(usdAtomicFloor(30n * WAD))
    expect(figure().getAttribute("aria-busy")).toBe("false")
    const note = document.getElementById(figure().getAttribute("aria-describedby") ?? "")
    expect(note?.textContent).toBeTruthy()
  })

  it("hides the figure and every figure in the menu behind Hide balance", async () => {
    await home(30n * WAD, savingsOf(10n * WAD))
    const toggle = host!.querySelector<HTMLButtonElement>(`[aria-label="${copy.toggleBalance}"]`)!
    await act(async () => toggle.click())
    expect(figure().textContent).toBe(HIDDEN_BALANCE)
    open()
    expect(rows()).toEqual([HIDDEN_BALANCE, HIDDEN_BALANCE, HIDDEN_BALANCE])
  })

  it("closes the menu on Escape, back to the pill, and on a press outside it", async () => {
    await home(30n * WAD, savingsOf(10n * WAD))
    open()
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(pill())
    open()
    act(() => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
    })
    expect(menu()).toBeNull()
  })
})
