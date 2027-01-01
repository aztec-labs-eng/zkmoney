/**
 * The exit sheet of a late withdrawal or Savings move on the `MultiStepExecutor`: which exits it
 * offers on which grounds, where a recovery starts, and what it says when one lands.
 */
import { testErrors } from "../../support/errors"
import { createPace } from "@obsidion/core/cadence"
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Root } from "react-dom/client"
import type { Address, Hex } from "viem"
import {
  memoryStore,
  passThroughScreener,
  type MoveRecord,
  type QueryState,
  type WithdrawalRecord,
  type Session,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import {
  l1ExitChannel,
  type MoveSendWatch,
} from "@obsidion/wallet-features/flows/withdraw/swapRecovery"
import { bridgeRefundEscrowAddress } from "@obsidion/sdk"
import { fmt } from "@obsidion/wallet-features/fmt"
import exitCopy from "@obsidion/wallet-features/withdraw/SwapExitModal/SwapExitModal.copy"
import { useWalletPrompt } from "../../../src/session/walletPrompt"
import { moveRecord } from "../../support/moves"
import { testScreenings, closeTestSession, pageRoot } from "../../support/page"
const pace = createPace()

const h = vi.hoisted(() => ({
  recoverExecutorWithdrawal: vi.fn(),
  recoverRefund: vi.fn(),
  recoverMove: vi.fn(),
  runMove: vi.fn(),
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
  recoverExecutorWithdrawal: h.recoverExecutorWithdrawal,
  recoverRefund: h.recoverRefund,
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
const TYPED = `0x${"55".repeat(20)}` as Address
const EXECUTOR = `0x${"e5".repeat(20)}` as Address
const NONCE = `0x${"77".repeat(32)}` as Hex
/** The account the mocked L1 wallet is connected as. */
const CONNECTED = "0x00000000000000000000000000000000000000aa"

/** A late withdrawal as ETH, waiting on its release. */
const record = {
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "finalizing_l1",
  startTime: Date.now() - 24 * 60 * 60_000,
  phaseEnteredAt: Date.now() - 24 * 60 * 60_000,
  l2TxHash: `0x${"0a".repeat(32)}`,
  swapOutput: "ETH",
  executorSwap: { executor: EXECUTOR, nonce: NONCE, minOut: "1", wethAdapter: EXECUTOR },
} as WithdrawalRecord

const answered = (runs: boolean): QueryState<boolean> => ({
  status: "ready",
  value: runs,
  refreshing: false,
})
const FAILED: QueryState<boolean> = {
  status: "failed",
  error: new Error("enclave down"),
  refreshing: false,
}

/** The page-wide wallet slot, read as the sheets read it. */
function SlotProbe() {
  return <span data-testid="wallet-slot" data-open={String(useWalletPrompt().open)} />
}

describe("SwapExitModal", () => {
  let container: HTMLDivElement
  let root: Root
  let session: Session
  const release = memoryStore<QueryState<boolean>>(answered(true))

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)
  const recoverButton = (symbol = "DAI") =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.startsWith(fmt(exitCopy.recover, { symbol })),
    )
  const destination = (symbol = "DAI") =>
    container.querySelector<HTMLInputElement>(
      `input[aria-label="${fmt(exitCopy.recoverLabel, { symbol })}"]`,
    )!
  const shows = (text: string) => container.textContent!.includes(text)
  const slotOpen = () =>
    container.querySelector<HTMLElement>('[data-testid="wallet-slot"]')!.dataset.open
  const click = (target: HTMLButtonElement | undefined) => act(async () => target!.click())

  const render = async (props: {
    record?: WithdrawalRecord
    linkFragment?: string
    move?: { record: MoveRecord }
  }) => {
    const exit = props.move
      ? { record: props.record, move: props.move }
      : { record: props.record ?? record, linkFragment: props.linkFragment }
    await act(async () => {
      root.render(
        <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
          <SwapExitModal {...exit} pace={pace} onClose={vi.fn()} />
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
  const typeDestination = async (typed: string, symbol?: string) => {
    const input = destination(symbol)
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
    h.recoverExecutorWithdrawal.mockResolvedValue(L1_TX)
    h.recoverMove.mockResolvedValue(L1_TX)
    h.runMove.mockResolvedValue(L1_TX)
    release.set(answered(true))
    session = openTestSession({
      wallet: { node: {} },
      account: { getAddress: () => ({}) },
      teeSigner: {},
      executorRelease: () => release.readonly,
      moveCommands: { recover: h.recoverMove, run: h.runMove },
    })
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

  describe("a late withdrawal", () => {
    beforeEach(() => render({}))

    it.each<[string, QueryState<boolean>, Partial<WithdrawalRecord>, boolean, boolean]>([
      ["both while the release runs", answered(true), {}, true, true],
      ["both where the check failed", FAILED, {}, true, true],
      ["recovery alone once the release reverts", answered(false), {}, false, true],
      ["neither once the withdrawal ended", answered(true), { phase: "done" }, false, false],
    ])("offers the release and the recovery: %s", async (_, check, fields, runs, recovers) => {
      await act(async () => release.set(check))
      await render({ record: { ...record, ...fields } })
      expect(!!button(exitCopy.runRelease)).toBe(runs)
      expect(!!recoverButton()).toBe(recovers)
      expect(!!container.querySelector('[data-testid="swap-exit-release-unchecked"]')).toBe(
        check === FAILED,
      )
    })

    it("holds the release while its check runs", async () => {
      await act(async () => release.set({ status: "pending", refreshing: true }))
      expect(button(exitCopy.runRelease)!.disabled).toBe(true)
    })

    it("says a tip comes back to the wallet only for a burn that set one aside", async () => {
      expect(shows(exitCopy.untippedReleaseRun.swap)).toBe(true)

      await render({ record: { ...record, swapRelayerTip: "5" } })
      expect(shows(exitCopy.releaseRun.swap)).toBe(true)
    })

    it("starts the recovery destination at the withdrawal's recipient and lets it be changed", async () => {
      expect(destination().value).toBe(RECIPIENT)
      await typeDestination(TYPED)
      await click(recoverButton())
      expect(h.recoverExecutorWithdrawal).toHaveBeenCalledWith(
        record,
        expect.objectContaining({ destination: TYPED }),
      )
      expect(shows(exitCopy.title.withdrawalRecovered)).toBe(true)
    })

    it("surfaces a failed recovery and returns to the form", async () => {
      h.recoverExecutorWithdrawal.mockRejectedValueOnce(new Error("reverted"))
      await click(recoverButton())
      expect(testErrors().report).toHaveBeenCalledWith(
        expect.any(Error),
        "withdrawal:recovery",
        expect.objectContaining({ title: exitCopy.failed.recovery }),
      )
      expect(recoverButton()).toBeTruthy()
    })

    it("returns to the form quietly on a closed passkey prompt", async () => {
      h.recoverExecutorWithdrawal.mockRejectedValueOnce(
        Object.assign(new Error("closed"), { name: "NotAllowedError" }),
      )
      await click(recoverButton())
      expect(testErrors().report).not.toHaveBeenCalled()
      expect(recoverButton()).toBeTruthy()
    })
  })

  describe("a bridge-out", () => {
    const { executorSwap: _, ...burn } = record
    const refundEscrow = {
      factory: `0x${"fa".repeat(20)}`,
      recoveryCommitment: `0x${"5a".repeat(32)}`,
    } as const
    const bridgeOut = {
      provider: "across",
      chainId: 8453,
      chainName: "Base",
      minReceived: "1",
      acrossFee: "0",
      nonce: NONCE,
      relayerTip: "0",
      executor: EXECUTOR,
      refundTo: bridgeRefundEscrowAddress(refundEscrow),
      refundEscrow,
    } as const

    it("starts its recovery destination at the connected wallet, not the recipient", async () => {
      await render({ record: { ...burn, swapOutput: "USDC", bridgeOut } })
      expect(destination().value).toBe(CONNECTED)
    })

    it("offers its refund's recovery alone, in the token the bridge returned", async () => {
      const recovered = { txHash: L1_TX, target: CONNECTED, token: EXECUTOR, amount: 209_500_000n }
      h.recoverRefund.mockResolvedValueOnce(recovered)
      const refunded = {
        ...burn,
        phase: "recoverable" as const,
        swapOutput: "USDC" as const,
        bridgeOut: { ...bridgeOut, refunded: true as const },
      }
      await render({ record: refunded })
      expect(button(exitCopy.runRelease)).toBeUndefined()
      await click(recoverButton("USDC"))
      expect(h.recoverRefund).toHaveBeenCalledWith(
        refunded,
        expect.objectContaining({ destination: CONNECTED }),
      )
      expect(shows(exitCopy.title.withdrawalRecovered)).toBe(true)
      expect(shows("209.50 USDC")).toBe(true)
    })
  })

  it("starts a link cash-out's recovery destination at the connected wallet, not the recipient", async () => {
    await render({ linkFragment: "fragment" })
    expect(destination().value).toBe(CONNECTED)
  })

  describe("a late Savings move", () => {
    const move = moveRecord({ direction: "in", amount: 10n })
    /** The move's burn, where this device made it. */
    const { executorSwap: _, swapOutput: __, ...burned } = record
    const burn = { ...burned, recipient: EXECUTOR } as WithdrawalRecord
    beforeEach(() => render({ record: burn, move: { record: move } }))

    it.each<[string, Partial<MoveRecord>, string]>([
      ["a move in lands in Savings", { direction: "in" }, exitCopy.savings],
      ["a move out in Main", { direction: "out" }, exitCopy.mainAccount],
      [
        "a vault swap in Savings",
        { direction: "out", intoHoldingId: "fea-vault" },
        exitCopy.savings,
      ],
    ])("sends the move's release, and says where it lands: %s", async (_, fields, to) => {
      const late = moveRecord({ amount: 10n, ...fields })
      await render({ move: { record: late } })
      expect(shows(fmt(exitCopy.untippedMoveRelease, { to }))).toBe(true)
      await click(button(exitCopy.releaseMove))
      expect(h.runMove).toHaveBeenCalledWith(late.id, expect.anything())
      expect(shows(fmt(exitCopy.moveSentTo, { to }))).toBe(true)
    })

    it("names the tip a move set aside for whoever releases it, where its quote did", async () => {
      const quote = { relayerTip: 5n } as NonNullable<MoveRecord["quote"]>
      await render({ move: { record: moveRecord({ amount: 10n, quote }) } })
      expect(shows(fmt(exitCopy.moveRelease, { to: exitCopy.savings }))).toBe(true)
    })

    it("offers a way back after 30 seconds at the wallet prompt, and swallows a late rejection", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
      try {
        const held = {} as { reject: (e: unknown) => void }
        h.runMove.mockImplementationOnce((_id: string, watch?: MoveSendWatch) => {
          watch?.onStage?.("signing")
          return new Promise<never>((_, reject) => Object.assign(held, { reject }))
        })
        await click(button(exitCopy.releaseMove))
        expect(shows(fmt(exitCopy.stages.execute.signing, { run: exitCopy.run.move }))).toBe(true)
        // The page's clock ticks whole seconds, so the note shows 30 to 31 s into the wait.
        await act(async () => vi.advanceTimersByTime(31_000))
        const note = container.querySelector<HTMLElement>('[data-testid="wallet-prompt-stall"]')!
        await click(note.querySelector("button")!)
        expect(button(exitCopy.releaseMove)!.disabled).toBe(false)
        await click(button(exitCopy.releaseMove))
        expect(h.runMove).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[data-testid="swap-exit-refused"]')).not.toBeNull()
        await act(async () => held.reject(new Error("wallet closed")))
        expect(testErrors().report).not.toHaveBeenCalled()
        expect(button(exitCopy.releaseMove)!.disabled).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it("recovers the move to an address the user types", async () => {
      expect(destination().value).toBe("")
      await typeDestination(TYPED)
      await click(recoverButton())
      expect(h.recoverMove).toHaveBeenCalledWith(move.id, TYPED, expect.anything())
      expect(shows(exitCopy.title.moveRecovered)).toBe(true)
    })

    it("shows where the browser's page opened while the move's release waits on it", async () => {
      const page = "http://127.0.0.1:4173/l1-submit#run"
      h.runMove.mockImplementationOnce((_id: string, watch?: MoveSendWatch) => {
        watch?.onStage?.("awaiting-browser")
        watch?.onHelperOpened?.(page)
        return new Promise<never>(() => {})
      })
      await click(button(exitCopy.releaseMove))
      expect(shows(page)).toBe(true)
    })

    it("shows the burned amount on the desktop helper page the move's release opens", async () => {
      const shown: string[][] = []
      vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit" })
      // The launcher takes the request and never answers: the release stays open.
      vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
        const { display } = JSON.parse(String(init?.body)) as { display: { lines: string[][] } }
        shown.push(display.lines.map(([, value]) => value!))
        return new Promise<Response>(() => {})
      })
      h.runMove.mockImplementationOnce(async (_id: string, watch?: MoveSendWatch) => {
        const paid = { label: "Tip to", address: EXECUTOR }
        const channel = await l1ExitChannel(session, "Release", paid, watch)
        return channel.sendTransaction(EXECUTOR, "0x")
      })
      await click(button(exitCopy.releaseMove))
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
      await typeDestination(TYPED)
      await click(recoverButton())
      expect(slotOpen()).toBe("true")
      await act(async () => stage?.("confirming"))
      expect(slotOpen()).toBe("false")
    })
  })
})
