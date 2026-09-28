/**
 * A desktop deposit approved without a reported hash may still be sent. The screen saves a hold before every approval
 * (and refuses the approval when the wallet database cannot keep it), then keeps that address out of use and pauses
 * new funding across reloads until funds reach the address, a hash is known, or the user starts a new deposit. A
 * removal the database refuses keeps the hold; an unreadable marker is never read as "no hold".
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import type { Hex } from "viem"
import { closeWalletStore, openWalletStore } from "../src/platform/storage/walletStorage"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { testWalletDbs } from "./support/fakeWalletDb"

const ROLLUP = sandboxProfile().shared.rollupVersion

const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const FIRST = `0x${"a1".repeat(20)}`
const SECOND = `0x${"b2".repeat(20)}`

// Plenty of shared capacity, read from a fake bucket instead of the network.
const capacity = vi.hoisted(() => ({ availableAtomic: 40_000n * 10n ** 18n }))
vi.mock("../src/features/deposit/capacityStore", async () =>
  (await import("./fakeCapacity")).fakeCapacityStore(capacity),
)
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("../src/features/deposit/l1DepositTokenBalance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/l1DepositTokenBalance")>()),
  readL1TokenBalance: vi.fn(async () => 0n),
}))
const feed = vi.hoisted(() => ({
  records: [] as { sipaAddress: string; phase: string; amount: string; sweepTxHash?: string }[],
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useCachedRecords: () => ({ records: feed.records }),
}))
const pool = vi.hoisted(() => ({ next: [] as string[] }))
const gateway = {
  depositAddress: vi.fn(),
  pooledDepositAddress: vi.fn(async () => {
    const address = pool.next.shift()
    return address ? { address, name: "alice.oxide.eth" } : null
  }),
}
vi.mock("../src/features/deposit/sipaGateway", () => ({ getSipaDepositGateway: () => gateway }))
const loadDepositDisplayFacts = vi.hoisted(() =>
  vi.fn(async () => ({
    fee: "0.35",
    token: "0x00000000000000000000000000000000000000bb",
    sweepFeeAtomic: 250_000_000_000_000_000n,
    fpcFundingCutAtomic: 100_000_000_000_000_000n,
  })),
)
vi.mock("../src/features/deposit/loadDepositFacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/loadDepositFacts")>()),
  loadDepositDisplayFacts,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "b",
}))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => true }))
const approvals = vi.hoisted(() => ({ errors: [] as unknown[], submission: "submission-1" }))
vi.mock("../src/features/deposit/DepositFromWalletModal", () => ({
  DepositFromWalletModal: (props: {
    deposit: { address: string }
    onSendUnresolved: () => void
    onApproving: (submission: string) => void | Promise<void>
    onSent: (sent: { address: string; txHash: string; amount: string; tokenSymbol: string }) => void
    onFeeChanged?: () => void
  }) => (
    <div data-testid="fund-sheet" data-address={props.deposit.address}>
      <button
        type="button"
        onClick={() => {
          // Awaited as the helper's approval is: a rejection refuses the send.
          void Promise.resolve()
            .then(() => props.onApproving(approvals.submission))
            .catch((err: unknown) => approvals.errors.push(err))
        }}
      >
        approve
      </button>
      <button
        type="button"
        onClick={() =>
          props.onSent({
            address: props.deposit.address,
            txHash: `0x${"12".repeat(32)}`,
            amount: "2.5",
            tokenSymbol: "DAI",
          })
        }
      >
        sent
      </button>
      <button type="button" onClick={props.onSendUnresolved}>
        unresolved
      </button>
      <button type="button" onClick={props.onFeeChanged}>
        fee-changed
      </button>
    </div>
  ),
}))
vi.mock("../src/features/deposit/sentDepositRecord", () => ({
  sentDepositRecord: (sent: { address: string }) => ({ sipaAddress: sent.address }),
}))
vi.mock("../src/ui/screens/DepositDetailModal", () => ({
  DepositDetailModal: ({ record }: { record: { sipaAddress: string } }) => (
    <div data-testid="deposit-detail">{record.sipaAddress}</div>
  ),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({
    account: null,
    accounts: [],
    chainId: null,
    connecting: false,
    wrongChain: false,
    pickerOpen: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
}))
vi.mock("uqr", () => ({ renderSVG: (value: string) => `<svg data-uri="${value}"></svg>` }))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {title}
    </button>
  ),
  Spinner: () => null,
  TopNavIconButton: () => null,
}))

const { DepositScreen } = await import("../src/features/deposit/DepositScreen")
const { saveWalletIdentity } = await import("../src/features/identity/walletIdentity")
import { seedBootConfig } from "./seedBootConfig"
import { shortAddr } from "../src/ui/format"

describe("DepositScreen after an unresolved desktop send", () => {
  beforeAll(seedBootConfig)

  let container: HTMLDivElement
  let root: Root
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const buttonContaining = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))
  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screener={passThroughScreener}>
            <DepositScreen />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
    for (let i = 0; i < 3; i++) await act(async () => {})
  }
  const remount = async () => {
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
  }
  const openSheet = async () => {
    await act(async () => buttonContaining("Deposit from your browser")!.click())
    expect(byTestId("fund-sheet")!.dataset.address).toBe(FIRST)
  }
  const click = (label: string) => act(async () => buttonContaining(label)!.click())
  /** Opens the funding sheet on the pooled address, approves a send, and ends it without a hash. */
  const sendUnresolved = async () => {
    await openSheet()
    await click("approve")
    expect(approvals.errors).toEqual([])
    await click("unresolved")
  }
  const markerKey = async () => {
    const { getConfig } = await import("../src/config/env")
    return `webwallet.deposit.unresolved-send.${getConfig().network}.${L2_ADDRESS.toLowerCase()}`
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
    approvals.errors = []
    approvals.submission = "submission-1"
    localStorage.clear()
    // A desktop send is approved only against a database that survives a reload.
    await closeWalletStore()
    await openWalletStore(ROLLUP, { persistent: true })
    // Discovery records every published address before anything is sent to it.
    feed.records = [{ sipaAddress: FIRST, phase: "broadcast", amount: "0" }]
    pool.next = [FIRST, SECOND]
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("waits on the old address with funding paused, and keeps waiting after a reload", async () => {
    await render()
    await sendUnresolved()

    const notice = byTestId("deposit-send-unresolved")!
    expect(notice.textContent).toContain("Waiting for your browser wallet")
    expect(notice.textContent).toContain("may still be sent")
    expect(byTestId("fund-sheet")).toBeNull()
    expect(buttonContaining("Deposit from your browser")).toBeUndefined()
    // The old address is never shown again, and no new one is taken from the pool.
    expect(byTestId("deposit-address")).toBeNull()
    expect(gateway.pooledDepositAddress).toHaveBeenCalledTimes(1)

    await remount()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(buttonContaining("Deposit from your browser")).toBeUndefined()
    expect(gateway.pooledDepositAddress).toHaveBeenCalledTimes(1)
  })

  it("resumes with a fresh address only when the user starts a new deposit", async () => {
    await render()
    await sendUnresolved()
    await act(async () => byTestId("deposit-send-unresolved-restart")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})

    expect(byTestId("deposit-send-unresolved")).toBeNull()
    expect(byTestId("deposit-address")!.title).toBe(SECOND)
    expect(buttonContaining("Deposit from your browser")).toBeDefined()
    await remount()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("keeps waiting on the address's unfunded record, and ends once funds reach it", async () => {
    await render()
    await sendUnresolved()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(byTestId("deposit-detail")).toBeNull()
    await remount()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()

    // The late transfer lands and discovery records it funded.
    feed.records = [
      { sipaAddress: FIRST.toUpperCase().replace("0X", "0x"), phase: "funded", amount: "24" },
    ]
    await render()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
    expect(byTestId("deposit-detail")!.textContent).toBe(FIRST.toUpperCase().replace("0X", "0x"))
    await remount()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("saves the hold before an approval, so a reload while the send is open already waits", async () => {
    await render()
    await openSheet()
    await click("approve")
    await remount()
    expect(byTestId("deposit-send-unresolved")!.textContent).toContain(
      "Waiting for your browser wallet",
    )
    expect(buttonContaining("Deposit from your browser")).toBeUndefined()
  })

  it("refuses the approval when the database cannot keep the hold, so nothing is held", async () => {
    await render()
    await openSheet()
    testWalletDbs().onApply = (_version, ops) => {
      if (ops.some(([key]) => key.includes("unresolved-send"))) {
        throw new DOMException("full", "QuotaExceededError")
      }
    }
    await click("approve")
    for (let i = 0; i < 3; i++) await act(async () => {})
    const { UnresolvedSendStorageError } = await import("../src/features/deposit/unresolvedSend")
    expect(approvals.errors).toHaveLength(1)
    expect(approvals.errors[0]).toBeInstanceOf(UnresolvedSendStorageError)
    testWalletDbs().onApply = undefined
    // Nothing was approved, so nothing is held.
    await remount()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("refuses the approval on a memory-only wallet database, which a reload would lose", async () => {
    await closeWalletStore()
    await openWalletStore(ROLLUP, { persistent: false })
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    await render()
    await openSheet()
    await click("approve")
    for (let i = 0; i < 3; i++) await act(async () => {})
    const { UnresolvedSendStorageError } = await import("../src/features/deposit/unresolvedSend")
    expect(approvals.errors).toHaveLength(1)
    expect(approvals.errors[0]).toBeInstanceOf(UnresolvedSendStorageError)
  })

  it("keeps another tab's hold: its approval is refused, and this screen waits on that send", async () => {
    await render()
    await openSheet()
    // Another tab approved a send to its own address after this screen mounted.
    const { walletStorage } = await import("../src/platform/storage/walletStorage")
    const other = { address: SECOND, at: 1, submission: "other-tab" }
    walletStorage.setItem(await markerKey(), JSON.stringify(other))
    await click("approve")
    const { UnresolvedSendHeldError } = await import("../src/features/deposit/unresolvedSend")
    expect(approvals.errors).toHaveLength(1)
    expect(approvals.errors[0]).toBeInstanceOf(UnresolvedSendHeldError)
    expect(JSON.parse(walletStorage.getItem(await markerKey())!)).toEqual(other)
    expect(byTestId("deposit-send-unresolved")!.textContent).toContain(shortAddr(SECOND))
  })

  it("lets each approval of the same send refresh its hold", async () => {
    await render()
    await openSheet()
    await click("approve")
    await click("approve")
    expect(approvals.errors).toEqual([])
    await remount()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
  })

  it("drops the hold once the send's hash is known", async () => {
    await render()
    await openSheet()
    await click("approve")
    await click("sent")
    expect(byTestId("deposit-detail")!.textContent).toBe(FIRST)
    await remount()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("pauses new deposits when the saved state cannot be read, and Check again reads it again", async () => {
    const { walletStorage } = await import("../src/platform/storage/walletStorage")
    walletStorage.setItem(await markerKey(), "{not json")
    await render()
    const notice = byTestId("deposit-send-unresolved")!
    expect(notice.textContent).toContain("Deposit state unavailable")
    expect(buttonContaining("Deposit from your browser")).toBeUndefined()
    expect(gateway.pooledDepositAddress).not.toHaveBeenCalled()

    walletStorage.removeItem(await markerKey())
    await click("Check again")
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(byTestId("deposit-send-unresolved")).toBeNull()
    expect(byTestId("deposit-address")!.title).toBe(FIRST)
  })

  it("keeps the hold when starting again cannot remove the saved marker", async () => {
    await render()
    await sendUnresolved()
    testWalletDbs().onApply = (_version, ops) => {
      if (ops.some(([key, value]) => key.includes("unresolved-send") && value === null)) {
        throw new DOMException("denied", "SecurityError")
      }
    }
    await act(async () => byTestId("deposit-send-unresolved-restart")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(byTestId("deposit-send-unresolved-error")).not.toBeNull()
    testWalletDbs().onApply = undefined
    await act(async () => byTestId("deposit-send-unresolved-restart")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("reloads the fee when a send stops on a changed fee", async () => {
    await render()
    expect(loadDepositDisplayFacts).toHaveBeenCalledTimes(1)
    await act(async () => buttonContaining("Deposit from your browser")!.click())
    await act(async () => buttonContaining("fee-changed")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(loadDepositDisplayFacts).toHaveBeenCalledTimes(2)
  })
})
