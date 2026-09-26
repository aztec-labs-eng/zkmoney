/**
 * The fresh-address modal's figures and its two-leg working view: the gas chips against the ETH
 * route's floor, the funds asset picked from the swap outputs, the fee row summing both floors,
 * MAX leaving room for the gas and the fees and following them, the review rows, what the gateway
 * is handed, the ladder over the stage callbacks, and the hand-off that waits for the funds leg.
 * Plus the resume mode that sends the funds leg alone.
 */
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

const submit = vi.fn()
const resumeSubmit = vi.fn()
const balance = { walletAsset: null as { balance: number; balanceAtomic: bigint } | null }
const ONE = 10n ** 18n

/** Each route's live answer: the floor it charges, the tip inside it, and whether it has priced. */
const routes = vi.hoisted(() => ({
  USDC: { floor: 350_000_000_000_000_000n, tip: 50_000_000_000_000_000n, status: "ready" },
  USDT: { floor: 300_000_000_000_000_000n, tip: 40_000_000_000_000_000n, status: "ready" },
  ETH: { floor: 450_000_000_000_000_000n, tip: 150_000_000_000_000_000n, status: "ready" },
  // The direct route a resume prices in place of the gas leg; its answer is ignored.
  DAI: { floor: 100_000_000_000_000_000n, tip: 0n, status: "ready" },
  amounts: {
    USDC: [] as (bigint | undefined)[],
    USDT: [] as (bigint | undefined)[],
    ETH: [] as (bigint | undefined)[],
    DAI: [] as (bigint | undefined)[],
  },
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ ...balance, walletBalance: "100", assetsLoaded: true }),
  upsertSavedL1WalletContact: vi.fn(),
}))
vi.mock("../src/features/withdraw/freshAddressGateway", () => ({
  submitFreshAddressWithdrawal: submit,
  resumeFreshAddressFunds: resumeSubmit,
  freshLegBurnAmount: (display: string, floor: bigint) => parseUnits(display, 18) + floor,
}))
const cfg = vi.hoisted(() => ({ network: "sandbox" }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: cfg.network }) }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  GradientSpinner: () => null,
  Icon: () => null,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick?: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))
// One synchronous quote per route: the fee always, the estimate for a burn above the floor. The
// stable routes pay out the burn less their floor, the ETH route that at $3000 an ether.
vi.mock("../src/features/withdraw/withdrawQuote", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/withdraw/withdrawQuote")>()),
  useSwapSimulation: ({
    receiveAsset,
    amountAtomic,
  }: {
    receiveAsset: "USDC" | "USDT" | "ETH"
    amountAtomic?: bigint
  }): WithdrawalQuoteState => {
    const route = routes[receiveAsset]
    routes.amounts[receiveAsset].push(amountAtomic)
    const status = route.status as WithdrawalQuoteState["status"]
    if (status === "unavailable") return { status }
    const fee = {
      withdrawalRelayerTip: 100_000_000_000_000_000n,
      fpcFundingCut: 250_000_000_000_000_000n,
      swapRelayerTip: route.tip,
      floorAtomic: route.floor,
    }
    if (status !== "ready" || amountAtomic === undefined || amountAtomic <= route.floor) {
      return { status, fee }
    }
    const net = amountAtomic - route.floor
    return {
      status,
      fee,
      estimate:
        receiveAsset === "ETH"
          ? { amountOut: net / 3000n, decimals: 18 }
          : { amountOut: net / 10n ** 12n, decimals: 6 },
    }
  },
}))

const {
  WithdrawFreshModal,
  GAS_LEG_PENDING_COPY,
  FUNDS_LEG_FAILED_COPY,
  NO_GAS_CHIP_COPY,
  NO_SWAP_STACK_COPY,
} = await import("../src/features/withdraw/WithdrawFreshModal")

const RECIPIENT = "0x1111111111111111111111111111111111111111" as const
const GROUP = "0x0102030405060708090a0b0c0d0e0f10" as const

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("WithdrawFreshModal", () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()
  const onDone = vi.fn()

  const input = () => container.querySelector("input") as HTMLInputElement
  const buttons = () => Array.from(container.querySelectorAll("button"))
  const button = (text: string) => buttons().find((b) => b.textContent === text)!
  const labeled = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  const picker = () =>
    container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!
  const option = (symbol: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
      (o) => o.querySelector("b")?.textContent === symbol,
    )!
  const pick = async (symbol: string) => {
    if (picker().getAttribute("aria-expanded") !== "true") await act(async () => picker().click())
    await act(async () => option(symbol).click())
  }
  const chip = (text: string) =>
    buttons().find((b) => b.classList.contains("zkm-amount-chip") && b.textContent === text)!
  const type = (value: string) => act(async () => typeInto(input(), value))
  const click = (text: string) => act(async () => button(text).click())
  const row = (label: string) =>
    Array.from(container.querySelectorAll(".ww-deposit__fact"))
      .find((f) => f.querySelector("span")?.textContent === label)
      ?.querySelector("b")?.textContent
  const step = (title: string) =>
    Array.from(container.querySelectorAll(".ww-fresh__step")).find(
      (s) => s.querySelector("b")?.textContent === title,
    )
  const render = (
    props: {
      resume?: {
        groupId: typeof GROUP
        fundsDisplay?: string
        fundsAsset?: "USDC" | "USDT" | "ETH"
      }
    } = {},
  ) =>
    act(async () => {
      root.render(
        <ScreeningProvider screener={passThroughScreener}>
          <WithdrawFreshModal
            recipient={RECIPIENT}
            walletName="Cold"
            onClose={onClose}
            onDone={onDone}
            {...props}
          />
        </ScreeningProvider>,
      )
    })
  // The recipient is screened before the CTA can enable.
  const screened = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
  const stageOf = (leg: "gas" | "funds", stage: FreshWithdrawStage["stage"]) =>
    ({ leg, index: leg === "gas" ? 1 : 2, stage } as FreshWithdrawStage)

  beforeEach(async () => {
    vi.mocked(fireEvent).mockClear()
    submit.mockReset()
    submit.mockImplementation(() => new Promise(() => {}))
    resumeSubmit.mockReset()
    resumeSubmit.mockImplementation(() => new Promise(() => {}))
    onClose.mockReset()
    onDone.mockReset()
    routes.USDC = { floor: 350_000_000_000_000_000n, tip: 50_000_000_000_000_000n, status: "ready" }
    routes.USDT = { floor: 300_000_000_000_000_000n, tip: 40_000_000_000_000_000n, status: "ready" }
    routes.ETH = { floor: 450_000_000_000_000_000n, tip: 150_000_000_000_000_000n, status: "ready" }
    routes.amounts.USDC.length = 0
    routes.amounts.USDT.length = 0
    routes.amounts.ETH.length = 0
    balance.walletAsset = { balance: 100, balanceAtomic: 100n * ONE }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
    await screened()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("disables the chips under the ETH floor and moves the selection to the smallest left", async () => {
    routes.ETH.floor = parseUnits("2.5", 18)
    await type("20")
    expect(chip("$1").getAttribute("aria-disabled")).toBe("true")
    expect(chip("$5").getAttribute("aria-disabled")).toBeNull()
    expect(chip("$5").getAttribute("aria-pressed")).toBe("true")

    routes.ETH.floor = parseUnits("7", 18)
    await type("21")
    expect(chip("$5").getAttribute("aria-disabled")).toBe("true")
    expect(chip("$10").getAttribute("aria-pressed")).toBe("true")
    expect(container.textContent).toContain("About $10 of ETH lands with the funds.")

    // A disabled chip cannot be picked; an enabled one can.
    await act(async () => chip("$1").click())
    expect(chip("$10").getAttribute("aria-pressed")).toBe("true")
    await act(async () => chip("$15").click())
    expect(chip("$15").getAttribute("aria-pressed")).toBe("true")
    expect(container.textContent).toContain("About $15 of ETH lands with the funds.")
  })

  it("says so when no chip clears the ETH floor, and keeps Review closed", async () => {
    routes.ETH.floor = parseUnits("20", 18)
    await type("21")
    expect(chip("$15").getAttribute("aria-disabled")).toBe("true")
    expect(container.textContent).toContain(NO_GAS_CHIP_COPY)
    expect(button("Review").disabled).toBe(true)
  })

  it("names the missing swap stack, not the connection, on a network without one", async () => {
    cfg.network = "testnet"
    routes.USDC.status = "unavailable"
    try {
      await type("20")
      expect(container.textContent).toContain(NO_SWAP_STACK_COPY)
      expect(container.textContent).not.toContain("The fee can't be read right now.")
    } finally {
      cfg.network = "sandbox"
    }
  })

  it("prices each burn with its own floor on top", async () => {
    await type("20")
    expect(routes.amounts.USDC.at(-1)).toBe(parseUnits("20.35", 18))
    expect(routes.amounts.ETH.at(-1)).toBe(parseUnits("5.45", 18))
  })

  it("sums both floors into the fee row", async () => {
    expect(row("Withdrawal fee")).toBe("$0.80")
  })

  it("offers the swap outputs for the funds, USDC first, and prices the picked one", async () => {
    expect(picker().textContent).toBe("USDC")
    await act(async () => picker().click())
    expect(
      Array.from(container.querySelectorAll('[role="option"] b')).map((b) => b.textContent),
    ).toEqual(["USDC", "USDT", "ETH"])
    await pick("USDT")
    expect(picker().textContent).toBe("USDT")
    expect(container.querySelector('[role="listbox"]')).toBeNull()
    await type("20")
    expect(routes.amounts.USDT.at(-1)).toBe(parseUnits("20.3", 18))
    expect(row("Withdrawal fee")).toBe("$0.75")

    await click("Review")
    expect(row("Token")).toBe("USDT")
    expect(row("Send")).toBe("$20 ≈ 20 USDT")
    expect(row("Sending total")).toBe("$25.75")
    await click("Withdraw privately")
    expect(submit.mock.calls[0][1]).toMatchObject({ fundsAsset: "USDT", fundsDisplay: "20" })
    expect(submit.mock.calls[0][1].quotes.funds.floorAtomic).toBe(routes.USDT.floor)
  })

  it("MAX is the balance less the gas and both fees", async () => {
    await click("MAX")
    expect(input().value).toBe("94.2")
    expect(container.textContent).not.toContain("Balance not enough")
    expect(button("Review").disabled).toBe(false)
  })

  it("MAX follows the chip, the asset and the fee until the amount is edited", async () => {
    await click("MAX")
    await act(async () => chip("$10").click())
    expect(input().value).toBe("89.2")
    await pick("USDT")
    expect(input().value).toBe("89.25")
    expect(container.textContent).not.toContain("Balance not enough")

    await type("10")
    await act(async () => chip("$15").click())
    expect(input().value).toBe("10")
  })

  it("MAX fills before the fee is priced and settles once it is", async () => {
    routes.USDC.status = "unavailable"
    await render()
    await click("MAX")
    expect(input().value).toBe("95")
    routes.USDC.status = "ready"
    await render()
    expect(input().value).toBe("94.2")
  })

  it("returns from review to the amount step with the amount kept", async () => {
    await type("20")
    await click("Review")
    expect(container.querySelector("input")).toBeNull()
    await act(async () => labeled("Back").click())
    expect(input().value).toBe("20")
    expect(button("Review")).toBeDefined()
  })

  it("blocks a total above the balance", async () => {
    await type("94.21")
    expect(container.textContent).toContain("Balance not enough")
    expect(button("Review").disabled).toBe(true)
  })

  it("keeps Review closed until both routes have priced the amount", async () => {
    routes.ETH.status = "loading"
    await type("20")
    expect(button("Review").disabled).toBe(true)
    routes.ETH.status = "ready"
    await type("21")
    expect(button("Review").disabled).toBe(false)
  })

  it("says why there is no figure when a route cannot be priced", async () => {
    routes.USDC.status = "unavailable"
    await type("20")
    expect(row("Withdrawal fee")).toBe("$--")
    expect(container.textContent).toContain("The fee can't be read right now.")
    expect(button("Review").disabled).toBe(true)
  })

  it("reviews both estimates and the total, then hands the gateway both quotes", async () => {
    await type("20")
    await click("Review")
    expect(row("To")).toBe(`Cold${RECIPIENT}`)
    expect(row("Token")).toBe("USDC")
    expect(row("Send")).toBe("$20 ≈ 20 USDC")
    expect(row("Arrives as gas")).toBe("$5 ≈ 0.00167 ETH")
    expect(row("Withdrawal fee")).toBe("$0.80")
    expect(row("Sending total")).toBe("$25.80")
    expect(row("Network")).toBe("Ethereum · 2 withdrawals")

    await click("Withdraw privately")
    expect(submit).toHaveBeenCalledTimes(1)
    const [, input] = submit.mock.calls[0]
    expect(input).toMatchObject({
      recipient: RECIPIENT,
      recipientAlias: "Cold",
      fundsDisplay: "20",
      gasDisplay: "5",
      fundsAsset: "USDC",
    })
    expect(input.quotes.funds).toEqual({
      relayerTip: routes.USDC.tip,
      amountOut: 20_000_000n,
      decimals: 6,
      floorAtomic: routes.USDC.floor,
    })
    expect(input.quotes.gas).toEqual({
      relayerTip: routes.ETH.tip,
      amountOut: (5n * ONE) / 3000n,
      decimals: 18,
      floorAtomic: routes.ETH.floor,
    })
    expect(fireEvent).toHaveBeenCalledWith("withdraw_confirmed")
  })

  it("walks the ladder off the stage callbacks and hands off only once the funds leg proves", async () => {
    onDone.mockImplementation(() => root.render(null))
    let advance!: (s: FreshWithdrawStage) => void
    let settle!: (result: unknown) => void
    submit.mockImplementation(
      asOperation(
        (_deps, _input, onStage: (s: FreshWithdrawStage) => void) =>
          new Promise((resolve) => {
            advance = onStage
            settle = resolve
          }),
        "withdraw",
      ),
    )
    await type("20")
    await click("Review")
    await click("Withdraw privately")
    expect(container.textContent).toContain(
      "Don't close this screen until both withdrawals are sent.",
    )

    await act(async () => advance(stageOf("gas", "building")))
    expect(step("Withdrawal 1 of 2: gas")?.textContent).toContain("Preparing")
    expect(step("Withdrawal 1 of 2: gas")?.getAttribute("aria-current")).toBe("step")
    expect(button("Cancel")).toBeDefined()
    await act(async () => advance(stageOf("gas", "proving")))
    expect(step("Withdrawal 1 of 2: gas")?.textContent).toContain("Proving privately")
    expect(button("Cancel")).toBeUndefined()

    // The first signature ending is not the hand-off: the sheet holds for the second leg.
    await act(async () => provingProgress.emitSigningStart())
    await endSigningAndHandOff()
    expect(onDone).not.toHaveBeenCalled()

    await act(async () => advance(stageOf("gas", "submitting")))
    expect(step("Withdrawal 1 of 2: gas")?.textContent).toContain("Confirming on Aztec")
    await act(async () => advance(stageOf("funds", "building")))
    expect(step("Withdrawal 1 of 2: gas")?.classList.contains("ww-fresh__step--done")).toBe(true)
    expect(step("Withdrawal 2 of 2: funds")?.textContent).toContain("Preparing")
    expect(button("Cancel")).toBeUndefined()
    await endSigningAndHandOff()
    expect(onDone).not.toHaveBeenCalled()

    await act(async () => advance(stageOf("funds", "proving")))
    expect(step("Withdrawal 2 of 2: funds")?.textContent).toContain("Proving privately")
    await act(async () => provingProgress.emitSigningStart())
    expect(step("Withdrawal 2 of 2: funds")?.textContent).toContain("Confirm with passkey…")
    await endSigningAndHandOff()
    expect(onDone).toHaveBeenCalledOnce()
    expect(container.textContent).toBe("")

    await act(async () =>
      settle({ groupId: GROUP, gas: { phase: "pending-l1" }, funds: { phase: "pending-l1" } }),
    )
    expect(onDone).toHaveBeenCalledOnce()
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "withdraw_submitted"),
    ).toHaveLength(2)
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })

  it("shows the notice when the gas leg was left to chain and the funds leg not sent", async () => {
    submit.mockResolvedValue({ groupId: GROUP, gas: { phase: "submitting" } })
    await type("20")
    await click("Review")
    await click("Withdraw privately")
    expect(container.textContent).toContain(GAS_LEG_PENDING_COPY)
    expect(onDone).not.toHaveBeenCalled()
    expect(fireEvent).not.toHaveBeenCalledWith("withdraw_submitted", expect.anything())
    await click("Done")
    expect(onDone).toHaveBeenCalledOnce()
  })

  it("returns to confirm on a cancel accepted before the gas burn", async () => {
    let continueWithdrawal!: () => void
    submit.mockImplementation(async (_deps, _input, onStage) => {
      onStage(stageOf("gas", "building"))
      await new Promise<void>((resolve) => {
        continueWithdrawal = resolve
      })
      onStage(stageOf("gas", "proving"))
      return { groupId: GROUP }
    })
    await type("20")
    await click("Review")
    await click("Withdraw privately")
    await click("Cancel")
    await act(async () => continueWithdrawal())
    expect(button("Withdraw privately")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()
  })

  it("ends in the notice, not at confirm, when the funds leg fails after the gas leg mined", async () => {
    let advance!: (s: FreshWithdrawStage) => void
    let fail!: (e: Error) => void
    submit.mockImplementation(
      (_deps, _input, onStage: (s: FreshWithdrawStage) => void) =>
        new Promise((_, reject) => {
          advance = onStage
          fail = reject
        }),
    )
    await type("20")
    await click("Review")
    await click("Withdraw privately")
    for (const s of [
      stageOf("gas", "building"),
      stageOf("gas", "proving"),
      stageOf("gas", "submitting"),
      stageOf("funds", "building"),
    ]) {
      await act(async () => advance(s))
    }
    await act(async () => fail(new Error("Withdrawal failed")))
    expect(container.textContent).toContain(FUNDS_LEG_FAILED_COPY)
    expect(button("Withdraw privately")).toBeUndefined()
    expect(fireEvent).toHaveBeenCalledWith("action_failed", {
      action: "withdraw:submit",
      code: "x",
    })
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "withdraw_submitted"),
    ).toHaveLength(1)
  })

  describe("resume", () => {
    beforeEach(async () => {
      // A fresh mount: the prefill is the amount's initial state.
      await act(async () => root.render(null))
      await render({ resume: { groupId: GROUP, fundsDisplay: "20" } })
      await screened()
    })

    it("tells the user to wait for one withdrawal while it sends", async () => {
      resumeSubmit.mockImplementation(() => new Promise(() => {}))
      await click("Review")
      await click("Send remaining funds")
      expect(container.textContent).toContain("until the withdrawal is sent")
      expect(container.textContent).not.toContain("both withdrawals")
    })

    it("prefills the amount and prices the funds leg alone", async () => {
      expect(input().value).toBe("20")
      expect(container.textContent).not.toContain("Gas for the address")
      expect(container.querySelector(".zkm-amount-chip")).toBeNull()
      expect(row("Withdrawal fee")).toBe("$0.35")
      await click("MAX")
      expect(input().value).toBe("99.65")
    })

    it("opens on the asset the failed leg was to land", async () => {
      await act(async () => root.render(null))
      await render({ resume: { groupId: GROUP, fundsDisplay: "20", fundsAsset: "USDT" } })
      await screened()
      expect(picker().textContent).toBe("USDT")
      expect(row("Withdrawal fee")).toBe("$0.30")
      await click("MAX")
      expect(input().value).toBe("99.7")
    })

    it("sends the funds leg under the group and reviews one withdrawal", async () => {
      await click("Review")
      expect(row("Send")).toBe("$20 ≈ 20 USDC")
      expect(row("Arrives as gas")).toBeUndefined()
      expect(row("Sending total")).toBe("$20.35")
      expect(row("Network")).toBe("Ethereum · 1 withdrawal")
      await click("Send remaining funds")
      expect(submit).not.toHaveBeenCalled()
      expect(resumeSubmit).toHaveBeenCalledTimes(1)
      const [, input] = resumeSubmit.mock.calls[0]
      expect(input).toMatchObject({ groupId: GROUP, fundsDisplay: "20", gasDisplay: "0" })
      expect(input.quotes.funds.floorAtomic).toBe(routes.USDC.floor)
      expect(step("Withdrawal 2 of 2: funds")).toBeDefined()
      expect(step("Withdrawal 1 of 2: gas")).toBeUndefined()
    })
  })
})
