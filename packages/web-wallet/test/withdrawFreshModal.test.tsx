/** The fresh-address sheet: chips, per-leg pricing, MAX, review, the hand-off, resume. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseGwei, parseUnits } from "viem"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { showReportableError } from "../src/errors/errorModal"
import { fireEvent } from "../src/lib/analytics"
import { asOperation, endSigningAndHandOff } from "./support/handOff"
import type { WithdrawalQuoteState } from "../src/features/withdraw/withdrawQuote"
import type { FreshWithdrawStage } from "../src/features/withdraw/freshAddressGateway"

type Route = "USDC" | "USDT" | "ETH" | "DAI"
type Stage = FreshWithdrawStage["stage"]
const submit = vi.fn()
const single = vi.fn()
const resumeSubmit = vi.fn()
const cfg = { network: "sandbox" }
const walletAsset = { balance: 100, balanceAtomic: parseUnits("100", 18) }
const priced = (floor: string, tip: string) => ({
  floor: parseUnits(floor, 18),
  tip: parseUnits(tip, 18),
  status: "ready" as WithdrawalQuoteState["status"],
  amounts: [] as (bigint | undefined)[],
})
const ETH_GAS = { baseFee: parseGwei("2.4"), priorityFee: parseGwei("1") }
/** Each route's live answer: the floor it charges, the tip inside it, and whether it has priced. */
const freshRoutes = (): Record<Route, ReturnType<typeof priced>> => ({
  USDC: priced("0.35", "0.05"),
  USDT: priced("0.3", "0.04"),
  ETH: priced("0.45", "0.15"),
  // The direct route: a DAI funds leg, and what a resume prices in place of the gas leg.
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
  submitFreshAddressSingle: single,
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
    const swapGas = args.receiveAsset === "ETH" ? ETH_GAS : undefined
    const fee = {
      withdrawalRelayerTip: 0n,
      fpcFundingCut: 0n,
      swapRelayerTip,
      swapGas,
      floorAtomic,
    }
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
const MINED = { phase: "pending-l1" }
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
  const quote = (route: Route, amountOut: bigint, decimals: number) => {
    const { tip: relayerTip, floor: floorAtomic } = routes[route]
    return { relayerTip, amountOut, decimals, floorAtomic }
  }
  const fired = (event: string) =>
    vi.mocked(fireEvent).mock.calls.filter(([name]) => name === event).length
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
    vi.mocked(showReportableError).mockClear()
    submit.mockReset().mockImplementation(() => new Promise(() => {}))
    single.mockReset().mockImplementation(() => new Promise(() => {}))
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

  it("offers every gas share, whatever the ETH floor", async () => {
    routes.ETH.floor = parseUnits("20", 18)
    await type("21")
    expect(button("$5").getAttribute("aria-pressed")).toBe("true")
    await click("$1")
    expect(button("$1").getAttribute("aria-pressed")).toBe("true")
    expect(button("Review").disabled).toBe(false)
  })

  it("prices each burn with its own floor on top", async () => {
    await pick("USDC")
    await type("20")
    expect(routes.USDC.amounts.at(-1)).toBe(parseUnits("20.35", 18))
    expect(routes.ETH.amounts.at(-1)).toBe(parseUnits("5.45", 18))
  })

  it("says when the balance cannot cover the gas share, the fees and the minimum", async () => {
    walletAsset.balanceAtomic = parseUnits("6", 18)
    try {
      await click("MAX")
      expect(input().value).toBe("")
      expect(container.textContent).toContain(
        "Your balance can't cover the gas share and fees ($5.55) plus the $1 minimum.",
      )
      expect(button("Review").disabled).toBe(true)
    } finally {
      walletAsset.balanceAtomic = parseUnits("100", 18)
    }
  })

  it("MAX leaves room for the gas and both fees, and follows them until the amount is edited", async () => {
    await pick("USDC")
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

  it("says what the gas leg's tip was priced on, under the fee, and not on a resume", async () => {
    const note = "Includes $0.15 for L1 gas at 3.4 gwei."
    expect(row("Withdrawal fee")).toBe("$0.55")
    expect(container.textContent).toContain(note)
    await pick("USDC")
    await type("20")
    expect(container.textContent).toContain(note)

    routes.ETH.status = "unavailable"
    await type("21")
    expect(container.textContent).not.toContain("for L1 gas")
    expect(container.textContent).not.toContain("Withdraw DAI instead")

    routes = freshRoutes()
    await mount({ groupId: GROUP, fundsDisplay: "20", fundsAsset: "USDT" })
    expect(container.textContent).not.toContain("for L1 gas")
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
    await pick("USDC")
    await type("20")
    expect(row("Withdrawal fee")).toBe("$--")
    expect(container.textContent).not.toContain("for L1 gas")
    expect(button("Review").disabled).toBe(true)
    expect(container.textContent).toContain(copy)
  })

  it("reviews the picked asset's figures, then hands the gateway both quotes", async () => {
    expect(picker().textContent).toBe("DAI")
    expect(row("Withdrawal fee")).toBe("$0.55")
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
    expect(container.textContent).toContain("up to 40 minutes")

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

  it("offers DAI as a direct withdrawal: its own floor, and no swap estimate to review", async () => {
    await pick("DAI")
    await click("MAX")
    expect(input().value).toBe("94.45")
    await type("20")
    expect(routes.DAI.amounts.at(-1)).toBe(parseUnits("20.1", 18))
    await click("Review")
    expect(row("Token")).toBe("DAI")
    expect(row("Send")).toBe("$20")
    expect(row("Withdrawal fee")).toBe("$0.55")
    expect(row("Sending total")).toBe("$25.55")
    await click("Withdraw privately")
    expect(submit.mock.calls[0][1]).toMatchObject({
      fundsAsset: "DAI",
      quotes: { funds: { relayerTip: 0n, floorAtomic: routes.DAI.floor } },
    })
  })

  it("sends ETH funds as one withdrawal, with no gas share", async () => {
    await pick("ETH")
    expect(button("$5")).toBeUndefined()
    expect(container.textContent).not.toContain("Gas for the address")
    expect(row("Withdrawal fee")).toBe("$0.45")
    expect(container.textContent).toContain("Includes $0.15 for L1 gas at 3.4 gwei.")
    await click("MAX")
    expect(input().value).toBe("99.55")

    await type("30")
    expect(routes.ETH.amounts.at(-1)).toBe(parseUnits("30.45", 18))
    await click("Review")
    expect(row("Send")).toBe("$30 ≈ 0.01 ETH")
    expect(row("Arrives as gas")).toBeUndefined()
    expect(row("Sending total")).toBe("$30.45")
    expect(row("Network")).toBe("Ethereum · 1 withdrawal")

    await click("Withdraw privately")
    expect(submit).not.toHaveBeenCalled()
    expect(single).toHaveBeenCalledTimes(1)
    expect(single.mock.calls[0][1]).toMatchObject({
      fundsDisplay: "30",
      fundsAsset: "ETH",
      quotes: { funds: quote("ETH", parseUnits("30", 18) / 3000n, 18) },
    })
  })

  it("keeps the gas pick for when the asset leaves ETH", async () => {
    await click("$10")
    await pick("ETH")
    await pick("USDC")
    expect(button("$10").getAttribute("aria-pressed")).toBe("true")
  })

  it("offers Cancel on the ETH withdrawal while it builds, and returns to confirm when it fails", async () => {
    let onStage!: (s: Stage) => void
    let fail!: () => void
    single.mockImplementation(
      (_deps, _input, advance) =>
        new Promise((_, reject) => {
          onStage = advance
          fail = () => reject(new Error("Withdrawal failed"))
        }),
    )
    await pick("ETH")
    await confirm()
    await act(async () => onStage("building"))
    expect(button("Cancel")).toBeDefined()
    await act(async () => onStage("proving"))
    expect(button("Cancel")).toBeUndefined()

    await act(async () => fail())
    expect(onDone).not.toHaveBeenCalled()
    expect(showReportableError).toHaveBeenCalledOnce()
    expect(fired("withdraw_submitted")).toBe(0)
    expect(button("Withdraw privately")).toBeDefined()
  })

  it.each([
    ["fails, unmounted", true, undefined, 1],
    ["fails, still mounted", false, undefined, 1],
    ["finishes", false, { groupId: GROUP, gas: MINED, funds: MINED }, 2],
  ])("leaves once when signing ends, whatever follows: %s", async (_, unmounts, result, mined) => {
    if (unmounts) onDone.mockImplementation(() => root.render(null))
    let onStage!: (s: FreshWithdrawStage) => void
    let end!: () => void
    submit.mockImplementation(
      asOperation(
        (_deps, _input, advance: typeof onStage) =>
          new Promise((resolve, reject) => {
            onStage = advance
            end = () => (result ? resolve(result) : reject(new Error("Withdrawal failed")))
          }),
        "withdraw",
      ),
    )
    await confirm()
    await act(async () => provingProgress.emitSigningStart())
    expect(onDone).not.toHaveBeenCalled()
    await endSigningAndHandOff()
    expect(onDone).toHaveBeenCalledOnce()

    await act(async () => {
      onStage(stageOf("funds", "building"))
      end()
    })
    expect(onDone).toHaveBeenCalledOnce()
    expect(button("Withdraw privately")).toBeUndefined()
    expect(showReportableError).not.toHaveBeenCalled()
    expect(fired("proving_cancelled")).toBe(0)
    // The funds leg starts only once the gas leg has mined.
    expect(fired("withdraw_submitted")).toBe(mined)
  })

  it.each([
    ["the gas leg left to chain", { gas: { phase: "submitting" } }, 0],
    ["both legs mined", { gas: MINED, funds: MINED }, 2],
    ["the funds leg failed", undefined, 1],
  ])("closes through onDone when the flow ends first: %s", async (_, legs, mined) => {
    submit.mockImplementation(async (_deps, _input, onStage) => {
      if (legs) return { groupId: GROUP, ...legs }
      onStage(stageOf("funds", "building"))
      throw new Error("Withdrawal failed")
    })
    await confirm()
    expect(onDone).toHaveBeenCalledOnce()
    expect(button("Withdraw privately")).toBeUndefined()
    expect(fired("withdraw_submitted")).toBe(mined)
  })

  it("offers Cancel only while the first leg is building, and honors none clicked later", async () => {
    let onStage!: (s: FreshWithdrawStage) => void
    submit.mockImplementation((_deps, _input, advance) => {
      onStage = advance
      return new Promise(() => {})
    })
    await confirm()
    await act(async () => {
      onStage(stageOf("gas", "proving"))
      // React has not yet removed the Cancel handler for the new stage.
      button("Cancel").click()
    })
    expect(button("Cancel")).toBeUndefined()
    await act(async () => {
      onStage(stageOf("gas", "submitting"))
      onStage(stageOf("funds", "building"))
    })
    expect(button("Cancel")).toBeUndefined()
    await act(async () => onStage(stageOf("funds", "proving")))
  })

  it.each([
    ["the full flow", undefined, "gas", "Withdraw privately"],
    ["a resume", { groupId: GROUP, fundsDisplay: "20" }, "funds", "Send remaining funds"],
  ] as const)("honors a cancel at the proving checkpoint: %s", async (_, resume, leg, cta) => {
    let proceed!: () => void
    const gateway = resume ? resumeSubmit : submit
    gateway.mockImplementation(async (_deps, _input, onStage) => {
      onStage(stageOf(leg, "building"))
      await new Promise<void>((resolve) => (proceed = resolve))
      onStage(stageOf(leg, "proving"))
      return { groupId: GROUP }
    })
    if (resume) await mount(resume)
    await confirm(cta)
    await click("Cancel")
    await act(async () => proceed())
    expect(button(cta)).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
  })

  it.each([
    ["a failure", new Error("Withdrawal failed"), 1],
    ["a closed passkey prompt", Object.assign(new Error("Closed"), { name: "NotAllowedError" }), 0],
  ])("returns to confirm on %s before the sheet has left", async (_, error, failures) => {
    submit.mockRejectedValue(error)
    await confirm()
    expect(onDone).not.toHaveBeenCalled()
    expect(showReportableError).toHaveBeenCalledTimes(failures)
    expect(fired("action_failed")).toBe(failures)
    await click("Withdraw privately")
    expect(fired("retry_clicked")).toBe(failures)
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
  })
})
