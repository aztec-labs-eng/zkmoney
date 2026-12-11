/**
 * The swap exit sheet a stuck or unswappable swap withdrawal opens: which exits it offers on which
 * grounds, what each promises, and what it says when one lands.
 */
import { testErrors } from "../../support/errors"
import { createPace } from "@obsidion/core/cadence"
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Root } from "react-dom/client"
import type { Address, Hex } from "viem"
import {
  passThroughScreener,
  type MoveQuote,
  type MoveRecord,
  type WithdrawalRecord,
  type Session,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import {
  l1ExitChannel,
  type MoveSendWatch,
} from "@obsidion/wallet-features/flows/withdraw/swapRecovery"
import exitCopy from "@obsidion/wallet-features/withdraw/SwapExitModal/SwapExitModal.copy"
import { useWalletPrompt } from "../../../src/session/walletPrompt"
import { escrowMoveRecord, moveRecord } from "../../support/moves"
import { testScreenings, closeTestSession, pageRoot } from "../../support/page"
const pace = createPace()

const h = vi.hoisted(() => ({
  executeSwapWithdrawal: vi.fn(),
  recoverSwapWithdrawal: vi.fn(),
  recoverMove: vi.fn(),
  runMove: vi.fn(),
  executorReleaseRuns: vi.fn(),
}))

vi.mock("../../../src/session/useL1Wallet", () => ({
  isWalletRejection: (e: { code?: number }) => e?.code === 4001,
  useL1Wallet: () => ({
    account: "0x00000000000000000000000000000000000000aa",
    connecting: false,
    wrongChain: false,
    connect: vi.fn(),
    switchNetwork: vi.fn(),
  }),
}))
vi.mock("../../../../wallet-features/src/flows/withdraw/swapRecovery", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@obsidion/wallet-features/flows/withdraw/swapRecovery")
  >()),
  executeSwapWithdrawal: h.executeSwapWithdrawal,
  recoverSwapWithdrawal: h.recoverSwapWithdrawal,
  executorReleaseRuns: h.executorReleaseRuns,
}))
// The DS drags in liquid-glass optics jsdom can't render; this test is about the sheet's content.
vi.mock("@obsidion/web-ds", () => ({
  TextLink: ({
    children,
    href,
    onClick,
    disabled,
    testId,
  }: {
    children?: React.ReactNode
    href?: string
    onClick?: () => void
    disabled?: boolean
    testId?: string
  }) =>
    href ? (
      <a href={href} data-testid={testId} onClick={onClick}>
        {children}
      </a>
    ) : (
      <button type="button" data-testid={testId} disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      {label}
      <span>{value}</span>
    </div>
  ),
  DoubleCheckIcon: () => null,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button onClick={onClick} disabled={isDisabled}>
      {title}
    </button>
  ),
  RowChevron: () => null,
  Spinner: () => null,
  TextField: ({
    label,
    value,
    onChange,
  }: {
    label: string
    value: string
    onChange: (v: string) => void
  }) => (
    <label>
      {label}
      <input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  ),
  TopNavIconButton: () => null,
  SheetHead: ({ title }: { title?: React.ReactNode }) => <h2>{title}</h2>,
}))

const { SwapExitModal } = await import("../../../src/ui/withdraw/SwapExitModal")
const { openTestSession } = await import("../../support/session")

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const L1_TX = `0x${"ab".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
/** The account the mocked L1 wallet is connected as. */
const CONNECTED = "0x00000000000000000000000000000000000000aa"

const record = {
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "swapping",
  startTime: Date.now() - 6 * 60_000,
  phaseEnteredAt: Date.now() - 6 * 60_000,
  l2TxHash: `0x${"0a".repeat(32)}`,
  swapOutput: "USDC",
  swapEscrow: `0x${"e5".repeat(20)}`,
  swapEscrowFactory: `0x${"fa".repeat(20)}`,
  swapNonce: `0x${"77".repeat(32)}`,
  swapRecoveryCommitment: `0x${"5a".repeat(32)}`,
  swapRelayerTip: "5000000000000000000",
} as WithdrawalRecord

/** The escrow's log of the recovery that moved what it held. */
const RECOVERED = {
  txHash: L1_TX,
  blockNumber: 210n,
  logIndex: 0,
  target: RECIPIENT,
  token: `0x${"da".repeat(20)}`,
  amount: 210n * 10n ** 18n,
}

/** An ETH withdrawal on the multi-step executor whose release no relayer sent. */
const executorRecord = {
  localId: "wdraw_2",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  phase: "finalizing_l1",
  startTime: Date.now() - 6 * 60_000,
  phaseEnteredAt: Date.now() - 6 * 60_000,
  l2TxHash: `0x${"0b".repeat(32)}`,
  relayerTip: "0",
  swapOutput: "ETH",
  swapRelayerTip: "5000000000000000000",
  executorSwap: {
    executor: `0x${"ec".repeat(20)}`,
    nonce: `0x${"78".repeat(32)}`,
    minOut: "1",
    wethAdapter: `0x${"4e".repeat(20)}`,
  },
} as WithdrawalRecord

/** The page-wide wallet slot, read as the sheets read it. */
function SlotProbe() {
  return <span data-testid="wallet-slot" data-open={String(useWalletPrompt().open)} />
}

describe("SwapExitModal", () => {
  let container: HTMLDivElement
  let root: Root
  let session: Session

  const button = (title: RegExp) =>
    Array.from(container.querySelectorAll("button")).find((b) => title.test(b.textContent ?? ""))
  const slotOpen = () =>
    container.querySelector<HTMLElement>('[data-testid="wallet-slot"]')!.dataset.open

  const render = async (
    reason: "stuck" | "unswappable",
    rec: WithdrawalRecord | undefined = record,
    move?: { record: MoveRecord; run: boolean },
  ) => {
    const props = move ? { record: rec, move } : { record: rec ?? record }
    await act(async () => {
      root.render(
        <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
          <SwapExitModal {...props} reason={reason} pace={pace} onClose={vi.fn()} />
          <SlotProbe />
        </ScreeningProvider>,
      )
    })
    // Let the pass-through screening settle so the recover button enables.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }

  /** Types the recovery's destination, and lets its screening settle. */
  const typeDestination = async (typed: string) => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Recover DAI to"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, typed)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    h.executeSwapWithdrawal.mockResolvedValue(L1_TX)
    h.recoverSwapWithdrawal.mockResolvedValue(RECOVERED)
    h.recoverMove.mockResolvedValue(L1_TX)
    h.runMove.mockResolvedValue(L1_TX)
    session = openTestSession({ moveCommands: { recover: h.recoverMove, run: h.runMove } })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeTestSession()
    vi.clearAllMocks()
  })

  describe("a stuck swap", () => {
    beforeEach(() => render("stuck"))

    it("runs the swap from the button and says the recipient was paid", async () => {
      await act(async () => button(/^Run swap now$/)!.click())
      expect(h.executeSwapWithdrawal).toHaveBeenCalledWith(record, expect.anything())
      expect(container.textContent).toContain("Swap complete")
      expect(container.textContent).toMatch(/Swapped to USDC and sent to/)
    })

    it("withdraws the swap once the tracker parks the escrow as unfillable", async () => {
      expect(button(/^Run swap now$/)).toBeTruthy()
      await render("stuck", { ...record, phase: "recoverable" })
      expect(button(/^Run swap now$/)).toBeUndefined()
      expect(container.textContent).toContain("Recover withdrawal")
      expect(button(/^Recover DAI to/)).toBeTruthy()
    })

    it("offers a way back after 30 seconds at the wallet prompt, and swallows a late rejection", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
      try {
        const held = {} as { reject: (e: unknown) => void }
        h.executeSwapWithdrawal.mockImplementationOnce(
          (_record: unknown, opts: { onStage: (stage: string) => void }) => {
            opts.onStage("signing")
            return new Promise<never>((_, reject) => Object.assign(held, { reject }))
          },
        )
        await act(async () => button(/^Run swap now$/)!.click())
        expect(container.textContent).toContain("Approve the swap in your wallet")
        // The page's clock ticks whole seconds, so the note shows 30 to 31 s into the wait.
        await act(async () => vi.advanceTimersByTime(31_000))
        const note = container.querySelector<HTMLElement>('[data-testid="wallet-prompt-stall"]')!
        expect(note.textContent).toContain("Still waiting for your wallet.")
        await act(async () => note.querySelector("button")!.click())
        expect(button(/^Run swap now$/)!.disabled).toBe(false)
        await act(async () => button(/^Run swap now$/)!.click())
        expect(h.executeSwapWithdrawal).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[data-testid="swap-exit-refused"]')?.textContent).toBe(
          "Your wallet still has the previous request open. Approve or reject it there first.",
        )
        await act(async () => held.reject(new Error("wallet closed")))
        expect(testErrors().report).not.toHaveBeenCalled()
        expect(button(/^Run swap now$/)!.disabled).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it("frees the slot once the swap is confirming, before the receipt lands", async () => {
      let stage!: (stage: string) => void
      h.executeSwapWithdrawal.mockImplementationOnce(
        (_record: unknown, opts: { onStage: (stage: string) => void }) => {
          stage = opts.onStage
          opts.onStage("signing")
          return new Promise<never>(() => {})
        },
      )
      await act(async () => button(/^Run swap now$/)!.click())
      expect(slotOpen()).toBe("true")
      await act(async () => stage("confirming"))
      expect(slotOpen()).toBe("false")
      expect(button(/^Run swap now$/)).toBeUndefined()
    })

    it("starts the recovery destination at the withdrawal's recipient and lets it be changed", async () => {
      const input = container.querySelector<HTMLInputElement>('input[aria-label="Recover DAI to"]')!
      expect(input.value).toBe(RECIPIENT)
      const typed = `0x${"55".repeat(20)}`
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        setter.call(input, typed)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
      await act(async () => button(/^Recover DAI to/)!.click())
      expect(h.recoverSwapWithdrawal).toHaveBeenCalledWith(
        record,
        expect.objectContaining({ destination: typed }),
      )
      expect(container.textContent).toContain("Withdrawal recovered")
    })
  })

  it("offers a late executor move's release, which runs its route, and recovery beside it", async () => {
    const late = moveRecord({ direction: "out", amount: 10n })
    await render("stuck", undefined, { record: late, run: true })
    expect(container.textContent).toContain(exitCopy.moveRelease.replace("{to}", "Main Account"))
    expect(button(/^Recover /)).toBeTruthy()
    await act(async () => button(new RegExp(`^${exitCopy.releaseMove}$`))!.click())
    expect(h.runMove).toHaveBeenCalledWith(late.id, expect.anything())
  })

  it("says a late swap's release lands in Savings", async () => {
    const swap = moveRecord({ direction: "out", amount: 10n, intoHoldingId: "fea-vault" })
    await render("stuck", undefined, { record: swap, run: true })
    expect(container.textContent).toContain(exitCopy.moveRelease.replace("{to}", "Savings"))
  })

  describe("a Savings move whose escrow nobody ran", () => {
    const move = escrowMoveRecord({
      direction: "out",
      amount: 10n,
      quote: { expectedOut: 105n * 10n ** 18n } as MoveQuote,
    })
    const escrow = move.rail === "skyEscrow" ? move.escrow.address : undefined
    const burn = { ...record, phase: "done", recipient: escrow } as WithdrawalRecord
    beforeEach(() => render("stuck", burn, { record: move, run: true }))

    it("offers the run first, and recovery to an address the user types", () => {
      expect(container.textContent).toContain("Move taking too long")
      expect(container.textContent).toMatch(/the money goes on to Main Account/)
      expect(container.textContent).toContain("$105.00")
      expect(button(/^Run move now$/)).toBeTruthy()
      expect(
        container.querySelector<HTMLInputElement>('input[aria-label="Recover DAI to"]')!.value,
      ).toBe("")
    })

    it("runs the escrow from the button and says where the funds went", async () => {
      await act(async () => button(/^Run move now$/)!.click())
      expect(h.runMove).toHaveBeenCalledWith(move.id, expect.anything())
      expect(h.executeSwapWithdrawal).not.toHaveBeenCalled()
      expect(container.textContent).toContain("Move sent on")
      expect(container.textContent).toMatch(/Sent on to Main Account/)
    })

    it("offers only recovery once the relayer dropped a move this device did not burn", async () => {
      await render("stuck", undefined, { record: move, run: false })
      expect(button(/^Run move now$/)).toBeUndefined()
      expect(button(/^Recover DAI/)).toBeTruthy()
    })

    it("recovers the escrow's DAI to the typed address", async () => {
      const input = container.querySelector<HTMLInputElement>('input[aria-label="Recover DAI to"]')!
      const typed = `0x${"55".repeat(20)}`
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        setter.call(input, typed)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
      await act(async () => button(/^Recover DAI to/)!.click())
      expect(h.recoverMove).toHaveBeenCalledWith(move.id, typed, expect.anything())
      expect(h.executeSwapWithdrawal).not.toHaveBeenCalled()
      expect(container.textContent).toContain("Move recovered")
    })

    it("shows where the browser's page opened while the move's run waits on it", async () => {
      const page = "http://127.0.0.1:4173/l1-submit#run"
      h.runMove.mockImplementationOnce((_id: string, watch?: MoveSendWatch) => {
        watch?.onStage?.("awaiting-browser")
        watch?.onHelperOpened?.(page)
        return new Promise<never>(() => {})
      })
      await act(async () => button(/^Run move now$/)!.click())
      expect(container.textContent).toContain(page)
    })

    it("shows the burned amount on the desktop helper page the move's run opens", async () => {
      const shown: string[][] = []
      vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit" })
      // The launcher takes the request and never answers: the run stays open.
      vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
        const { display } = JSON.parse(String(init?.body)) as { display: { lines: string[][] } }
        shown.push(display.lines.map(([, value]) => value!))
        return new Promise<Response>(() => {})
      })
      h.runMove.mockImplementationOnce(async (_id: string, watch?: MoveSendWatch) => {
        const paid = { label: "Escrow", address: escrow! }
        const channel = await l1ExitChannel(session, "Run", paid, watch)
        return channel.sendTransaction(escrow!, "0x")
      })
      await act(async () => button(/^Run move now$/)!.click())
      vi.unstubAllGlobals()
      expect(shown[0]).toContain([burn.amount, burn.tokenSymbol].join(" "))
    })

    it("frees the slot once the move's recovery is confirming, before the receipt lands", async () => {
      let stage: MoveSendWatch["onStage"]
      h.recoverMove.mockImplementationOnce((_id: string, _to: Address, watch?: MoveSendWatch) => {
        stage = watch?.onStage
        stage?.("signing")
        return new Promise<never>(() => {})
      })
      await render("stuck", undefined, { record: move, run: false })
      await typeDestination(`0x${"55".repeat(20)}`)
      await act(async () => button(/^Recover DAI to/)!.click())
      expect(slotOpen()).toBe("true")
      await act(async () => stage?.("confirming"))
      expect(slotOpen()).toBe("false")
    })
  })

  it("starts a bridge-out's recovery destination at the connected wallet, not the recipient", async () => {
    const bridgeOut = { provider: "across", chainId: 8453, chainName: "Base", minReceived: "1" }
    await render("unswappable", { ...record, phase: "recoverable", bridgeOut } as WithdrawalRecord)
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Recover DAI to"]')!
    expect(input.value).toBe(CONNECTED)
  })

  describe("an unswappable swap", () => {
    beforeEach(() => render("unswappable", { ...record, phase: "recoverable" }))

    it("surfaces a failed recovery and returns to the form", async () => {
      h.recoverSwapWithdrawal.mockRejectedValueOnce(new Error("reverted"))
      await act(async () => button(/^Recover DAI to/)!.click())
      expect(testErrors().report).toHaveBeenCalledWith(
        expect.any(Error),
        "withdrawal:recovery",
        expect.objectContaining({ title: "Recovery failed" }),
      )
      expect(button(/^Recover DAI to/)).toBeTruthy()
    })

    it("returns to the form quietly on a closed passkey prompt", async () => {
      h.recoverSwapWithdrawal.mockRejectedValueOnce(
        Object.assign(new Error("closed"), { name: "NotAllowedError" }),
      )
      await act(async () => button(/^Recover DAI to/)!.click())
      expect(testErrors().report).not.toHaveBeenCalled()
      expect(button(/^Recover DAI to/)).toBeTruthy()
    })
  })

  describe("a late withdrawal on the multi-step executor", () => {
    // The release check reads the stored burn once the wallet and the account are built.
    beforeEach(async () => {
      closeTestSession()
      session = openTestSession({ wallet: {}, account: {} })
      await session.withdrawals.create({ ...executorRecord, networkId: "0xnet" })
    })

    it.each([
      ["fails", true],
      ["runs", false],
    ] as const)("when the release check %s, warns it is unchecked: %s", async (check, warns) => {
      if (check === "fails") h.executorReleaseRuns.mockRejectedValueOnce(new Error("rpc down"))
      else h.executorReleaseRuns.mockResolvedValueOnce(true)
      await render("stuck", executorRecord)
      expect(container.textContent?.includes(exitCopy.releaseUnchecked)).toBe(warns)
      expect(button(/^Release it now$/)?.disabled).toBe(false)
    })

    it("says the tip goes to the recipient in the desktop launcher", async () => {
      h.executorReleaseRuns.mockResolvedValueOnce(true)
      vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit" })
      await render("stuck", executorRecord)
      vi.unstubAllGlobals()
      expect(container.textContent).toContain(exitCopy.desktopReleaseRun.swap)
      expect(container.textContent).not.toContain(exitCopy.releaseRun.swap)
    })
  })
})
