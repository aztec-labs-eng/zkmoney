import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PaymentLink } from "../src/features/paylink/types"

import { fireEvent } from "../src/lib/analytics"
import { provingProgress } from "@obsidion/proving-progress"

vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: vi.fn() }))

const m = vi.hoisted(() => ({
  verify: vi.fn(),
  confirm: vi.fn(),
  close: vi.fn(),
  handOff: vi.fn(),
  error: vi.fn(),
  config: { network: "sandbox" },
  screening: { cleared: true, screener: {} },
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientSpinner: () => null,
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled: boolean
    onClick: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: () => ({ email: "a@example.com" }),
}))
vi.mock("../src/features/paylink/emailClaim", () => ({ obtainEmailL1Proof: m.verify }))
vi.mock("../src/config/env", () => ({ getConfig: () => m.config }))
vi.mock("../src/ui/screening", () => ({
  useScreenedAddress: () => m.screening,
  ScreeningNotice: () => <p>Screening</p>,
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({ useL1Wallet: () => ({}) }))
vi.mock("../src/features/withdraw/WithdrawScreen", () => ({ useSavedL1Wallets: () => [] }))
vi.mock("../src/features/withdraw/withdrawQuote", () => ({
  WITHDRAW_TIP_DISPLAY: "0.1",
  withdrawalFeeDisplay: () => "0.1",
  useSwapSimulation: () => ({ status: "idle" }),
  swapFloorAtomic: () => 0n,
  WithdrawalEstimate: () => null,
}))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => true }))
vi.mock("../src/ui/format", () => ({ shortAddr: (v: string) => v, usdFigure: (v: string) => v }))
vi.mock("../src/ui/NotificationsPanel", () => ({ openNotificationsPanel: () => {} }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: m.error }))
const { ClaimToL1Modal } = await import("../src/features/paylink/ClaimToL1Modal")
const proof = { vkey: ["key"], proof: ["proof"], public_inputs: ["caller"] }
const address = "0x2222222222222222222222222222222222222222"
let container: HTMLDivElement
let root: Root
let link: PaymentLink
function render() {
  act(() =>
    root.render(
      <ClaimToL1Modal
        link={link}
        ready
        onClose={m.close}
        onHandOff={m.handOff}
        onConfirm={m.confirm}
        planSwap={async () => undefined}
      />,
    ),
  )
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  )!
  expect(button).toBeTruthy()
  await act(async () => button.click())
}
function button(label: string) {
  return Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
}
async function review() {
  render()
  const input = container.querySelector('input[placeholder="Paste an address"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, address)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await click(link.amount ? `Claim ${link.amount}` : "Claim")
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  m.close.mockReset()
  m.handOff.mockReset()
  m.screening.cleared = true
  m.config.network = "sandbox"
  m.verify.mockResolvedValue(proof)
  m.confirm.mockReturnValue(new Promise(() => {}))
  link = { fragment: "fragment", url: "", amount: "25", status: "unclaimed", flavor: "email" }
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("email external-wallet claim modal", () => {
  it("verifies before confirmation and submits only once with the proof", async () => {
    await review()
    expect(button("Confirm and claim 25")).toBeUndefined()
    await click("Verify email with Google")
    expect(m.confirm).not.toHaveBeenCalled()
    const confirm = button("Confirm and claim 25")
    await act(async () => {
      confirm.click()
      confirm.click()
    })
    expect(m.confirm).toHaveBeenCalledTimes(1)
    expect(m.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: address, zkProof: proof }),
      expect.any(Function),
    )
  })

  it("discards verification when returning to edit the address", async () => {
    await review()
    await click("Verify email with Google")
    await click("Cancel")
    expect((m.verify.mock.calls[0]![4] as AbortSignal).aborted).toBe(true)
    await click("Claim 25")
    expect(button("Verify email with Google")).toBeTruthy()
    expect(button("Confirm and claim 25")).toBeUndefined()
  })

  it("ignores a late proof after close and prevents duplicate verification", async () => {
    let finish!: (value: typeof proof) => void
    m.verify.mockReturnValue(
      new Promise((r) => {
        finish = r
      }),
    )
    await review()
    await click("Verify email with Google")
    await click("Verify email with Google")
    expect(m.verify).toHaveBeenCalledTimes(1)
    await click("Close")
    const isActive = m.verify.mock.calls[0]![3] as () => boolean
    expect(isActive()).toBe(false)
    expect((m.verify.mock.calls[0]![4] as AbortSignal).aborted).toBe(true)
    await act(async () => finish(proof))
    expect(m.confirm).not.toHaveBeenCalled()
    expect(button("Confirm and claim 25")).toBeUndefined()
  })

  it("invalidates a proof on network change and permits retry after a popup error", async () => {
    await review()
    m.verify.mockRejectedValueOnce(new Error("Popup closed"))
    await click("Verify email with Google")
    expect(container.textContent).toContain("Popup closed")
    await click("Verify email with Google")
    m.config.network = "testnet"
    render()
    expect(button("Confirm and claim 25")).toBeUndefined()
  })

  it("does not submit when screening changes after review", async () => {
    await review()
    await click("Verify email with Google")
    m.screening.cleared = false
    render()
    expect(button("Confirm and claim 25").disabled).toBe(true)
    expect(m.confirm).not.toHaveBeenCalled()
  })

  it.each(["email", "direct"] as const)(
    "waits for the escrow amount before a %s withdrawal",
    async (flavor) => {
      link.flavor = flavor
      link.amount = undefined
      await review()
      expect(button("Connecting…").disabled).toBe(true)
      expect(container.textContent).not.toContain("too little")
      await click("Connecting…")
      expect(m.verify).not.toHaveBeenCalled()
      expect(m.confirm).not.toHaveBeenCalled()

      link.amount = "25"
      render()
      const title = flavor === "email" ? "Verify email with Google" : "Confirm and claim 25"
      expect(button(title).disabled).toBe(false)
      await click(title)
      if (flavor === "email") await click("Confirm and claim 25")
      expect(m.confirm).toHaveBeenCalledTimes(1)
    },
  )

  it("keeps direct links free of email verification", async () => {
    link.flavor = "direct"
    await review()
    await click("Confirm and claim 25")
    expect(m.verify).not.toHaveBeenCalled()
    expect(m.confirm).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    "does not report cancellation on a normal claim exit (signing: %s)",
    async (signing) => {
      let settle!: () => void
      m.confirm.mockImplementation((_choice, onStage) => {
        onStage("proving")
        return new Promise<void>((resolve) => {
          settle = resolve
        })
      })
      m.close.mockImplementation(() => root.render(null))
      m.handOff.mockImplementation(() => root.render(null))
      link.flavor = "direct"
      await review()
      await click("Confirm and claim 25")
      if (signing) await act(async () => provingProgress.emitSigningEnd())
      await act(async () => settle())
      expect(container.textContent).toBe("")
      expect(signing ? m.handOff : m.close).toHaveBeenCalledTimes(1)
      expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
    },
  )
  it("reports an accepted pre-prove cancellation exactly once", async () => {
    let continueClaim!: () => void
    m.confirm.mockImplementation(async (_choice, onStage) => {
      await new Promise<void>((resolve) => {
        continueClaim = resolve
      })
      onStage("proving")
    })
    link.flavor = "direct"
    await review()
    await click("Confirm and claim 25")
    await click("Cancel")
    await act(async () => continueClaim())
    expect(button("Confirm and claim 25")).toBeDefined()
    expect(m.error).not.toHaveBeenCalled()
    expect(m.close).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(
      vi.mocked(fireEvent).mock.calls.filter(([name]) => name === "proving_cancelled"),
    ).toEqual([["proving_cancelled", { flow: "paylink-claim-l1", stage: "building" }]])
  })

  it("preserves a failure after a Cancel click that was too late to abort", async () => {
    let advance!: (stage: string) => void
    let rejectClaim!: (error: Error) => void
    m.confirm.mockImplementation((_choice, onStage) => {
      advance = onStage
      return new Promise((_, reject) => {
        rejectClaim = reject
      })
    })
    link.flavor = "direct"
    await review()
    await click("Confirm and claim 25")
    const cancel = button("Cancel")
    expect(cancel.disabled).toBe(false)
    const error = new Error("Claim failed")
    await act(async () => {
      advance("proving")
      // React has not yet removed the Cancel handler for the new stage.
      cancel.click()
      rejectClaim(error)
    })
    expect(m.error).toHaveBeenCalledWith(error, "paylink:claim-l1")
    await act(async () => root.render(null))
    expect(fireEvent).not.toHaveBeenCalledWith("proving_cancelled", expect.anything())
  })
})
