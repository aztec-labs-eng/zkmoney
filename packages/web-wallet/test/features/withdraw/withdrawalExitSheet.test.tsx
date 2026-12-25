/**
 * The withdrawal exit sheet's confirm copy. The three claims it makes are the ones a user acts on,
 * and each is a property of the portal route rather than of the wording: the submitter pays gas,
 * the burn's relayer tip settles to the submitting wallet, and a relayer that wins the race makes
 * the portal revert this transaction without moving anything.
 */
import { testErrors } from "../../support/errors"
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Root } from "react-dom/client"
import type { Hex } from "viem"
import { sepolia } from "viem/chains"
import {
  releaseTarget,
  withMessageFacts,
  withdrawKind,
  withdrawalRecord,
  type WithdrawalBurnFields,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useWalletPrompt } from "../../../src/session/walletPrompt"
import { testAnalytics } from "../../support/analytics"
import { openTestSession } from "../../support/session"
import { defaultConfig, closeTestSession, pageRoot } from "../../support/page"
import { displayTokenSymbol } from "@obsidion/core/constants"
import sheetCopy from "@obsidion/wallet-features/withdraw/ManualExitSheet.copy"
import recoveryCopy from "@obsidion/wallet-features/withdraw/withdrawalRecovery.copy"
import { fmt } from "../../../src/lib/fmt"

const h = vi.hoisted(() => ({ selfFinalize: vi.fn() }))
const CONNECTED = `0x${"cc".repeat(20)}`
const l1 = vi.hoisted(() => ({
  account: null as string | null,
  walletName: "MetaMask",
  connecting: false,
  wrongChain: false,
  connect: vi.fn(),
  switchNetwork: vi.fn(),
}))

vi.mock("../../../../wallet-features/src/flows/withdraw/selfFinalize", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@obsidion/wallet-features/flows/withdraw/selfFinalize")
  >()),
  selfFinalize: h.selfFinalize,
}))
vi.mock("../../../src/session/useL1Wallet", () => ({
  isWalletRejection: (e: { code?: number }) => e?.code === 4001,
  useL1Wallet: () => l1,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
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
  TopNavIconButton: () => null,
  SheetHead: ({ title }: { title?: React.ReactNode }) => <h2>{title}</h2>,
}))

const { WithdrawalExitModal } = await import("../../../src/ui/withdraw/WithdrawalExitModal")
const { ManualExitSheet } = await import("../../../src/ui/withdraw/ManualExitSheet")

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const L1_TX = `0x${"ab".repeat(32)}` as Hex

const record = withdrawalRecord({
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}`,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  phase: "finalizing_l1",
  startTime: Date.now() - 60_000,
  l2TxHash: `0x${"0a".repeat(32)}`,
} as WithdrawalBurnFields)

/** The record's amount as two messages, in a token of no decimals. */
const PARTS = [
  { withdrawalId: `0x${"1d".repeat(32)}`, amount: "125", released: false },
  { withdrawalId: `0x${"2d".repeat(32)}`, amount: "85", released: false },
] as const

/** The page-wide wallet slot, read as the sheets read it. */
function SlotProbe() {
  return <span data-testid="wallet-slot" data-open={String(useWalletPrompt().open)} />
}

beforeEach(() => {
  openTestSession({
    config: { ...defaultConfig, l1ChainId: sepolia.id, l1Chain: sepolia },
    wallet: { node: {} },
    account: { getAddress: () => ({}) },
    teeSigner: {},
  })
})
afterEach(closeTestSession)

describe("ManualExitSheet", () => {
  type Run = React.ComponentProps<typeof ManualExitSheet>["run"]
  const SECOND_TX = `0x${"cd".repeat(32)}` as Hex
  const onError = vi.fn()
  let container: HTMLDivElement
  let root: Root

  const send = () =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === "Send")!
        .click(),
    )
  const slotOpen = () =>
    container.querySelector<HTMLElement>('[data-testid="wallet-slot"]')!.dataset.open
  const render = (props: { run: Run; blocked?: boolean; refusal?: () => string | undefined }) =>
    act(async () =>
      root.render(
        <>
          <ManualExitSheet
            label="Exit"
            title="Exit"
            doneTitle="Sent"
            explainer=""
            facts={null}
            buttonTitle="Send"
            preparing="Proving"
            onError={onError}
            done="All sent"
            onClose={vi.fn()}
            {...props}
          />
          <SlotProbe />
        </>,
      ),
    )

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    l1.account = CONNECTED
    l1.wrongChain = false
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it("holds the wallet slot for each batch's request, and lists each hash", async () => {
    let next = () => {}
    let stage = (_: "signing" | "confirming") => {}
    let finish = (_: Hex[]) => {}
    await render({
      run: (opts) => {
        next = opts.nextRequest
        stage = opts.onStage
        return new Promise<Hex[]>((resolve) => (finish = resolve))
      },
    })
    await send()
    await act(async () => stage("confirming"))
    expect(slotOpen()).toBe("false")
    await act(async () => next())
    expect(slotOpen()).toBe("true")
    expect(container.textContent).toContain("Proving")
    await act(async () => finish([L1_TX, SECOND_TX]))
    expect(slotOpen()).toBe("false")
    expect(container.textContent).toContain("All sent")
    expect(container.querySelectorAll(`a[href*="0x"]`).length).toBe(2)
  })

  it("shows a refusal on the form without reporting it", async () => {
    await render({
      run: async () => {
        throw new Error("busy")
      },
      refusal: () => "Try again later",
    })
    await send()
    expect(container.querySelector('[data-testid="withdrawal-exit-refused"]')?.textContent).toBe(
      "Try again later",
    )
    expect(onError).not.toHaveBeenCalled()
  })

  it("holds the button while blocked", async () => {
    const run = vi.fn<Run>(async () => L1_TX)
    await render({ run, blocked: true })
    await send()
    expect(run).not.toHaveBeenCalled()
  })
})

describe("WithdrawalExitModal", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)
  const walletRow = () =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.className.includes("ww-deposit__connect"),
    )!

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    h.selfFinalize.mockResolvedValue(L1_TX)
    l1.account = CONNECTED
    l1.wrongChain = false
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
    await act(async () => {
      root.render(<WithdrawalExitModal record={record} onClose={vi.fn()} />)
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it("asks for a wallet before it can finalize", async () => {
    l1.account = null
    await act(async () => root.render(<WithdrawalExitModal record={record} onClose={vi.fn()} />))
    expect(container.textContent).toContain("Connect your wallet")
    expect(button("Finalize this withdrawal")!.disabled).toBe(true)
  })

  it("offers a network switch on the wrong chain, and finalizes only once it lands", async () => {
    l1.wrongChain = true
    await act(async () => root.render(<WithdrawalExitModal record={record} onClose={vi.fn()} />))
    expect(walletRow().textContent).toContain("Switch to Sepolia")
    expect(button("Finalize this withdrawal")!.disabled).toBe(true)
    await act(async () => walletRow().click())
    expect(l1.switchNetwork).toHaveBeenCalledOnce()
    l1.wrongChain = false
    await act(async () => root.render(<WithdrawalExitModal record={record} onClose={vi.fn()} />))
    expect(button("Finalize this withdrawal")!.disabled).toBe(false)
  })

  describe("waiting on the wallet", () => {
    const note = () => container.querySelector<HTMLElement>('[data-testid="wallet-prompt-stall"]')
    const finalize = () => act(async () => button("Finalize this withdrawal")!.click())
    const cancel = () => act(async () => note()!.querySelector("button")!.click())
    /** A release the wallet holds at its prompt until the test answers for it. */
    const atPrompt = () => {
      const held = {} as {
        resolve: (hash: Hex) => void
        reject: (e: unknown) => void
      }
      h.selfFinalize.mockImplementationOnce(
        (
          _record: unknown,
          _target: unknown,
          _wallet: unknown,
          opts: { onStage: (stage: string) => void },
        ) => {
          opts.onStage("signing")
          return new Promise<Hex>((resolve, reject) => Object.assign(held, { resolve, reject }))
        },
      )
      return held
    }

    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }))
    afterEach(() => vi.useRealTimers())

    it("offers a way back after 30 seconds, and a late rejection reports nothing", async () => {
      const held = atPrompt()
      await finalize()
      expect(container.textContent).toContain(sheetCopy.stages.signing)
      // The page's clock ticks whole seconds, so the note shows 30 to 31 s into the wait.
      await act(async () => vi.advanceTimersByTime(30_000))
      expect(note()).toBeNull()
      await act(async () => vi.advanceTimersByTime(1_000))
      expect(note()!.textContent).toContain("Still waiting for MetaMask.")
      await cancel()
      expect(note()).toBeNull()
      expect(button("Finalize this withdrawal")!.disabled).toBe(false)
      await act(async () => held.reject(new Error("wallet closed")))
      expect(testErrors().report).not.toHaveBeenCalled()
      expect(button("Finalize this withdrawal")!.disabled).toBe(false)
    })

    it("refuses a second release while the wallet holds the first, then lands its late hash", async () => {
      const held = atPrompt()
      await finalize()
      await act(async () => vi.advanceTimersByTime(31_000))
      await cancel()
      await finalize()
      expect(h.selfFinalize).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-testid="withdrawal-exit-refused"]')?.textContent).toBe(
        "Your wallet still has the previous request open. Approve or reject it there first.",
      )
      await act(async () => held.resolve(L1_TX))
      expect(container.textContent).toContain("Withdrawal released")
    })
  })

  // A swap burn paid a counterfactual escrow, so this transaction releases DAI there and the
  // recipient is paid in their chosen asset only after a relayer runs the swap. The direct copy
  // claimed the funds reached the named recipient, which is false in both amount and asset — and
  // most misleading exactly here, where the user is self-finalizing because no relayer ran.
  describe("a swap withdrawal", () => {
    const swapRecord = {
      ...record,
      swapOutput: "USDC",
      swapEscrow: `0x${"ee".repeat(20)}`,
    } as WithdrawalRecord

    beforeEach(async () => {
      await act(async () => {
        root.render(<WithdrawalExitModal record={swapRecord} onClose={vi.fn()} />)
      })
    })

    it("does not claim the recipient received the funds on success", async () => {
      await act(async () => button("Finalize this withdrawal")!.click())
      const text = container.textContent!
      expect(text).toContain("released to the swap escrow")
      expect(text).toMatch(/paid in USDC once a relayer runs the swap/)
      expect(text).not.toMatch(/210 DAI released to 0x/)
    })
  })

  it("shows and releases the message it opened on, whatever becomes of the record", async () => {
    const [first, second] = PARTS
    const burn = { ...record, tokenDecimals: 0, recipientAlias: "Ana", messages: [first, second] }
    const [opened, next] = PARTS.map((part) => releaseTarget(burn, [part.withdrawalId]))
    const show = (shown: WithdrawalRecord, target = opened) =>
      act(async () =>
        root.render(<WithdrawalExitModal record={shown} target={target} onClose={vi.fn()} />),
      )
    await act(async () => root.unmount())
    root = pageRoot(container)
    await show(burn)
    await show({ ...burn, messages: [{ ...first, released: true }, second] }, next)

    const amount = `${first.amount} ${displayTokenSymbol(burn.tokenSymbol)}`
    const amountShown = Array.from(container.querySelectorAll("span")).find(
      (value) => value.previousSibling?.textContent === recoveryCopy.amount,
    )!
    expect(amountShown.textContent).toBe(amount)
    await act(async () => button("Finalize this withdrawal")!.click())
    expect(h.selfFinalize.mock.calls[0]![1]).toEqual(opened)
    expect(container.textContent).toContain(
      fmt(recoveryCopy.released, { amount, recipient: burn.recipientAlias }),
    )
  })

  it.each<[string, unknown, boolean]>([
    ["that failed", new Error("timed out"), true],
    ["the user cancelled in their wallet", { code: 4001 }, false],
  ])("tells its host of a release %s only where it was tried", async (_, failure, tried) => {
    const burn = { ...record, tokenDecimals: 0, messages: PARTS }
    const target = releaseTarget(burn, [PARTS[1].withdrawalId])!
    const onFailed = vi.fn()
    h.selfFinalize.mockRejectedValue(failure)
    await act(async () => root.unmount())
    root = pageRoot(container)
    await act(async () =>
      root.render(
        <WithdrawalExitModal record={burn} target={target} onFailed={onFailed} onClose={vi.fn()} />,
      ),
    )
    await act(async () => button("Finalize this withdrawal")!.click())
    expect(onFailed.mock.calls).toEqual(tried ? [[target]] : [])
  })

  it("closes without a word when a relayer released its message and others are left", async () => {
    const fireEvent = vi.spyOn(testAnalytics(), "fireEvent")
    fireEvent.mockClear()
    h.selfFinalize.mockResolvedValue(undefined)
    const onClose = vi.fn()
    await act(async () => root.render(<WithdrawalExitModal record={record} onClose={onClose} />))
    await act(async () => button("Finalize this withdrawal")!.click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(testErrors().report).not.toHaveBeenCalled()
    expect(fireEvent).not.toHaveBeenCalled()
  })

  it.each([
    ["one message", record.messages],
    ["several messages", PARTS],
  ])("counts a withdrawal of %s as self-finalized once", async (_, messages) => {
    const fireEvent = vi.spyOn(testAnalytics(), "fireEvent")
    fireEvent.mockClear()
    for (const at of messages.keys()) {
      await act(async () => root.unmount())
      root = pageRoot(container)
      const sent = messages.map((message, i) => ({
        ...message,
        manualRelease: i < at ? ({ hash: L1_TX, state: "succeeded" } as const) : undefined,
      }))
      await act(async () =>
        root.render(
          <WithdrawalExitModal record={{ ...record, messages: sent }} onClose={vi.fn()} />,
        ),
      )
      await act(async () => button("Finalize this withdrawal")!.click())
    }
    expect(h.selfFinalize).toHaveBeenCalledTimes(messages.length)
    const counted = fireEvent.mock.calls.filter(([event]) => event === "withdrawal_self_finalized")
    expect(counted).toEqual([
      [
        "withdrawal_self_finalized",
        { duration_ms: expect.any(Number), kind: withdrawKind(record) },
      ],
    ])
  })

  it("finalizes a Savings move out's burn on the Savings deployment, with its co-signer", async () => {
    const tuple = { portal: `0x${"71".repeat(20)}` }
    const signer = { id: "sky" }
    await act(async () => root.unmount())
    root = pageRoot(container)
    await act(async () => {
      root.render(
        <WithdrawalExitModal
          record={record}
          deployment={async () => ({ tuple, signer } as never)}
          onClose={vi.fn()}
        />,
      )
    })
    await act(async () => button("Finalize this withdrawal")!.click())
    expect(h.selfFinalize).toHaveBeenCalledWith(
      record,
      releaseTarget(record),
      expect.objectContaining({ node: {}, signer }),
      expect.objectContaining({ tuple }),
    )
  })

  it("finalizes a link's burn from the request its record kept, with no account, as a visitor does", async () => {
    closeTestSession()
    openTestSession({
      config: { ...defaultConfig, l1ChainId: sepolia.id, l1Chain: sepolia },
      wallet: { node: {} },
      teeSigner: {},
    })
    const link = withMessageFacts(
      { ...record, source: "paylink" },
      { finalizationRequest: `0x${"ab".repeat(80)}` },
    )
    await act(async () => root.unmount())
    root = pageRoot(container)
    await act(async () => {
      root.render(<WithdrawalExitModal record={link} onClose={vi.fn()} />)
    })
    await act(async () => button("Finalize this withdrawal")!.click())
    expect(h.selfFinalize).toHaveBeenCalledWith(
      link,
      releaseTarget(link),
      { node: {}, signer: {} },
      expect.anything(),
    )
  })
})
