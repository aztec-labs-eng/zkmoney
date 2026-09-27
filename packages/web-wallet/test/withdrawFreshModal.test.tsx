/** The fresh-address sheet: chips, per-leg pricing, MAX, review, the two-leg ladder, resume. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { fireEvent } from "../src/lib/analytics"
import { asOperation, endSigningAndHandOff } from "./support/handOff"
import type { WithdrawalQuoteState } from "../src/features/withdraw/withdrawQuote"
import type { FreshWithdrawStage } from "../src/features/withdraw/freshAddressGateway"

type Route = "USDC" | "USDT" | "ETH" | "DAI"
type Stage = FreshWithdrawStage["stage"]
const submit = vi.fn()
const resumeSubmit = vi.fn()
const cfg = { network: "sandbox" }
const walletAsset = { balance: 100, balanceAtomic: parseUnits("100", 18) }
const priced = (floor: string, tip: string) => ({
  floor: parseUnits(floor, 18),
  tip: parseUnits(tip, 18),
  status: "ready" as WithdrawalQuoteState["status"],
  amounts: [] as (bigint | undefined)[],
})
/** Each route's live answer: the floor it charges, the tip inside it, and whether it has priced. */
const freshRoutes = (): Record<Route, ReturnType<typeof priced>> => ({
  USDC: priced("0.35", "0.05"),
  USDT: priced("0.3", "0.04"),
  ETH: priced("0.45", "0.15"),
  // The direct route a resume prices in place of the gas leg; its answer is ignored.
  DAI: priced("0.1", "0"),
})
let routes = freshRoutes()

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ walletAsset, walletBalance: "100", assetsLoaded: true }),
  upsertSavedL1WalletContact: vi.fn(),
}))
vi.mock("../src/features/withdraw/freshAddressGateway", () => ({
  submitFreshAddressWithdrawal: submit,
  resumeFreshAddressFunds: resumeSubmit,
  freshLegBurnAmount: (display: string, floor: bigint) => parseUnits(display, 18) + floor,
}))
vi.mock("../src/config/env", () => ({ getConfig: () => cfg }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// One synchronous quote per route: the fee always, the estimate for a burn above the floor. The
// stable routes pay out the burn less their floor, the ETH route that at $3000 an ether.
vi.mock("../src/features/withdraw/withdrawQuote", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/withdraw/withdrawQuote")>()),
  useSwapSimulation: (args: { receiveAsset: Route; amountAtomic?: bigint }) => {
    const { floor: floorAtomic, tip: swapRelayerTip, status, amounts } = routes[args.receiveAsset]
    amounts.push(args.amountAtomic)
    if (status === "unavailable") return { status }
    const fee = { withdrawalRelayerTip: 0n, fpcFundingCut: 0n, swapRelayerTip, floorAtomic }
    const net = (args.amountAtomic ?? 0n) - floorAtomic
    if (status !== "ready" || net <= 0n) return { status, fee }
    const eth = args.receiveAsset === "ETH"
    const amountOut = net / (eth ? 3000n : 10n ** 12n)
    return { status, fee, estimate: { amountOut, decimals: eth ? 18 : 6 } }
  },
}))

const { FEE_UNAVAILABLE_COPY } = await import("../src/features/withdraw/withdrawQuote")
const sheet = await import("../src/features/withdraw/WithdrawFreshModal")

const RECIPIENT = "0x1111111111111111111111111111111111111111" as const
const GROUP = "0x0102030405060708090a0b0c0d0e0f10" as const
const stageOf = (leg: "gas" | "funds", stage: Stage) =>
  ({ leg, index: leg === "gas" ? 1 : 2, stage } as FreshWithdrawStage)
const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!

describe("WithdrawFreshModal", () => {
  let container: HTMLDivElement
  let root: Root
  const onDone = vi.fn()

  const input = () => container.querySelector("input") as HTMLInputElement
  const buttons = () => Array.from(container.querySelectorAll("button"))
  const button = (text: string) =>
    buttons().find((b) => (b.getAttribute("aria-label") ?? b.textContent) === text)!
  const click = (text: string) => act(async () => button(text).click())
  const picker = () => container.querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!
  const pick = async (symbol: string) => {
    await act(async () => picker().click())
    const opts = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
    await act(async () => opts.find((o) => o.querySelector("b")?.textContent === symbol)!.click())
  }
  const type = (value: string) =>
    act(async () => {
      setValue.call(input(), value)
      input().dispatchEvent(new Event("input", { bubbles: true }))
    })
  const row = (label: string) =>
    Array.from(container.querySelectorAll(".ww-sheet__fact"))
      .find((f) => f.querySelector("span")?.textContent === label)
      ?.querySelector("b")?.textContent
  const step = (title: string) =>
    Array.from(container.querySelectorAll(".ww-fresh__step")).find(
      (s) => s.querySelector("b")?.textContent === title,
    )
  const quote = (route: Route, amountOut: bigint, decimals: number) => {
    const { tip: relayerTip, floor: floorAtomic } = routes[route]
    return { relayerTip, amountOut, decimals, floorAtomic }
  }
  const submittedCount = () =>
    vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "withdraw_submitted").length
  // The recipient is screened before the CTA can enable.
  const mount = async (resume?: Parameters<typeof sheet.WithdrawFreshModal>[0]["resume"]) => {
    const props = { recipient: RECIPIENT, walletName: "Cold", resume, onClose: vi.fn(), onDone }
    await act(async () => root.render(null))
    await act(async () =>
      root.render(
        <ScreeningProvider screener={passThroughScreener}>
          <sheet.WithdrawFreshModal {...props} />
        </ScreeningProvider>,
      ),
    )
    await act(() => new Promise((r) => setTimeout(r, 350)))
  }
  const confirm = async (cta = "Withdraw privately") => {
    await type("20")
    await click("Review")
    await click(cta)
  }

  beforeEach(async () => {
    vi.mocked(fireEvent).mockClear()
    submit.mockReset().mockImplementation(() => new Promise(() => {}))
    resumeSubmit.mockReset().mockImplementation(() => new Promise(() => {}))
    onDone.mockReset()
    routes = freshRoutes()
    cfg.network = "sandbox"
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await mount()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("disables the chips under the ETH floor and moves the selection to the smallest left", async () => {
    routes.ETH.floor = parseUnits("7", 18)
    await type("20")
    expect(button("$5").getAttribute("aria-disabled")).toBe("true")
    expect(button("$10").getAttribute("aria-pressed")).toBe("true")
    // A disabled chip cannot be picked; an enabled one can.
    await click("$1")
    expect(button("$10").getAttribute("aria-pressed")).toBe("true")
    await click("$15")
    expect(button("$15").getAttribute("aria-pressed")).toBe("true")
    expect(button("Review").disabled).toBe(false)

    routes.ETH.floor = parseUnits("20", 18)
    await type("21")
    expect(container.textContent).toContain(sheet.NO_GAS_CHIP_COPY)
    expect(button("Review").disabled).toBe(true)
  })

  it("prices each burn with its own floor on top", async () => {
    await type("20")
    expect(routes.USDC.amounts.at(-1)).toBe(parseUnits("20.35", 18))
    expect(routes.ETH.amounts.at(-1)).toBe(parseUnits("5.45", 18))
  })

  it("MAX leaves room for the gas and both fees, and follows them until the amount is edited", async () => {
    await click("MAX")
    expect(input().value).toBe("94.2")
    expect(button("Review").disabled).toBe(false)
    await click("$10")
    expect(input().value).toBe("89.2")

    // One cent over the balance closes Review, and an edited amount stops following.
    await type("89.21")
    expect(button("Review").disabled).toBe(true)
    await click("$15")
    expect(input().value).toBe("89.21")
  })

  it("keeps Review closed until both routes have priced the amount", async () => {
    routes.ETH.status = "loading"
    await type("20")
    expect(button("Review").disabled).toBe(true)
  })

  it.each([
    ["sandbox", FEE_UNAVAILABLE_COPY],
    ["testnet", sheet.NO_SWAP_STACK_COPY],
  ])("closes Review and says why when a route cannot be priced on %s", async (network, copy) => {
    cfg.network = network
    routes.USDC.status = "unavailable"
    await type("20")
    expect(row("Withdrawal fee")).toBe("$--")
    expect(button("Review").disabled).toBe(true)
    expect(container.textContent).toContain(copy)
  })

  it("reviews the picked asset's figures, then hands the gateway both quotes", async () => {
    expect(picker().textContent).toBe("USDC")
    expect(row("Withdrawal fee")).toBe("$0.80")
    await pick("USDT")
    await type("20")
    expect(routes.USDT.amounts.at(-1)).toBe(parseUnits("20.3", 18))
    await click("Review")
    expect(row("To")).toBe(`Cold${RECIPIENT}`)
    expect(row("Token")).toBe("USDT")
    expect(row("Send")).toBe("$20 ≈ 20 USDT")
    expect(row("Arrives as gas")).toBe("$5 ≈ 0.00167 ETH")
    expect(row("Withdrawal fee")).toBe("$0.75")
    expect(row("Sending total")).toBe("$25.75")
    expect(row("Network")).toBe("Ethereum · 2 withdrawals")

    await click("Back")
    expect(input().value).toBe("20")
    await click("Review")
    await click("Withdraw privately")
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0][1]).toEqual({
      recipient: RECIPIENT,
      recipientAlias: "Cold",
      fundsDisplay: "20",
      gasDisplay: "5",
      fundsAsset: "USDT",
      quotes: {
        funds: quote("USDT", 20_000_000n, 6),
        gas: quote("ETH", parseUnits("5", 18) / 3000n, 18),
      },
    })
    expect(fireEvent).toHaveBeenCalledWith("withdraw_confirmed")
  })

  it("walks the ladder and hands off only once the funds leg proves", async () => {
    onDone.mockImplementation(() => root.render(null))
    let onStage!: (s: FreshWithdrawStage) => void
    let settle!: (result: unknown) => void
    submit.mockImplementation(
      asOperation(
        (_deps, _input, advance: typeof onStage) =>
          new Promise((resolve) => {
            onStage = advance
            settle = resolve
          }),
        "withdraw",
      ),
    )
    await confirm()
    const reach = (...stage: Parameters<typeof stageOf>) =>
      act(async () => onStage(stageOf(...stage)))

    await reach("gas", "building")
    expect(button("Cancel")).toBeDefined()
    await reach("gas", "proving")
    expect(step("Withdrawal 1 of 2: gas")?.textContent).toContain("Proving privately")
    expect(button("Cancel")).toBeUndefined()
    // The first signature ending is not the hand-off: the sheet holds for the second leg.
    await act(async () => provingProgress.emitSigningStart())
    await endSigningAndHandOff()
    expect(onDone).not.toHaveBeenCalled()

    await reach("funds", "building")
    expect(step("Withdrawal 1 of 2: gas")?.classList.contains("ww-fresh__step--done")).toBe(true)
    expect(button("Cancel")).toBeUndefined()
    await endSigningAndHandOff()
    expect(onDone).not.toHaveBeenCalled()

    await reach("funds", "proving")
    await act(async () => provingProgress.emitSigningStart())
    await endSigningAndHandOff()
    expect(onDone).toHaveBeenCalledOnce()

    const mined = { phase: "pending-l1" }
    await act(async () => settle({ groupId: GROUP, gas: mined, funds: mined }))
    expect(onDone).toHaveBeenCalledOnce()
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it("shows the notice when the gas leg was left to chain and the funds leg not sent", async () => {
    submit.mockResolvedValue({ groupId: GROUP, gas: { phase: "submitting" } })
    await confirm()
    expect(container.textContent).toContain(sheet.GAS_LEG_PENDING_COPY)
    expect(onDone).not.toHaveBeenCalled()
    expect(submittedCount()).toBe(0)
    await click("Done")
    expect(onDone).toHaveBeenCalledOnce()
  })

  it("returns to confirm on a cancel accepted before the gas burn", async () => {
    let proceed!: () => void
    submit.mockImplementation(async (_deps, _input, onStage) => {
      onStage(stageOf("gas", "building"))
      await new Promise<void>((resolve) => (proceed = resolve))
      onStage(stageOf("gas", "proving"))
      return { groupId: GROUP }
    })
    await confirm()
    await click("Cancel")
    await act(async () => proceed())
    expect(button("Withdraw privately")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("ends in the notice, not at confirm, when the funds leg fails after the gas leg mined", async () => {
    submit.mockImplementation(async (_deps, _input, onStage) => {
      for (const leg of ["gas", "funds"] as const) onStage(stageOf(leg, "building"))
      throw new Error("Withdrawal failed")
    })
    await confirm()
    expect(container.textContent).toContain(sheet.FUNDS_LEG_FAILED_COPY)
    expect(button("Withdraw privately")).toBeUndefined()
    expect(fireEvent).toHaveBeenCalledWith("action_failed", {
      action: "withdraw:submit",
      code: "x",
    })
    expect(submittedCount()).toBe(1)
  })

  it("resumes with the funds leg alone, in the asset the failed leg was to land", async () => {
    await mount({ groupId: GROUP, fundsDisplay: "20", fundsAsset: "USDT" })
    expect(input().value).toBe("20")
    expect(picker().textContent).toBe("USDT")
    expect(button("$5")).toBeUndefined()
    expect(row("Withdrawal fee")).toBe("$0.30")

    await click("Review")
    expect(row("Arrives as gas")).toBeUndefined()
    expect(row("Sending total")).toBe("$20.30")
    expect(row("Network")).toBe("Ethereum · 1 withdrawal")
    await click("Send remaining funds")
    expect(submit).not.toHaveBeenCalled()
    const [, sent] = resumeSubmit.mock.calls[0]
    expect(sent).toMatchObject({ groupId: GROUP, fundsDisplay: "20", gasDisplay: "0" })
    expect(sent.quotes.funds.floorAtomic).toBe(routes.USDT.floor)
    expect(step("Withdrawal 2 of 2: funds")).toBeDefined()
    expect(step("Withdrawal 1 of 2: gas")).toBeUndefined()
  })
})
