/** Guards: a hold is saved before approval, or refused; no reused address; no repeat payment. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryStore, passThroughScreener } from "@obsidion/front-core"
import { ScreeningProvider, useStore } from "@obsidion/front-core/react"
import type { Hex } from "viem"
import { COPIED_MS } from "@obsidion/wallet-features/flows/deposit/depositScreenFlow"
import { defaultConfig, testScreenings, closeTestSession, pageRoot } from "../../support/page"
import { TX_AMOUNT_CAP } from "../../../../sdk/test/utils/constants"

const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const FIRST = `0x${"a1".repeat(20)}`
const SECOND = `0x${"b2".repeat(20)}`
const THIRD = `0x${"c3".repeat(20)}`

// Plenty of shared capacity, read from a fake bucket instead of the network.
const capacity = vi.hoisted(() => ({ availableAtomic: 40_000n * 10n ** 18n }))
const capacityFake = (await import("../../support/fakeCapacity")).fakeCapacityStore(capacity)
const pool = vi.hoisted(() => ({ next: [] as string[] }))
const gateway = {
  // An open with nothing queued stays resolving.
  depositAddress: vi.fn(() => {
    const address = pool.next.shift()
    return address
      ? Promise.resolve({ address, name: "alice.oxide.eth" })
      : new Promise<never>(() => {})
  }),
}
const loadDepositDisplayFacts = vi.hoisted(() =>
  vi.fn(async () => ({
    fee: "0.25",
    token: "0x00000000000000000000000000000000000000bb" as Hex,
    sweepFeeAtomic: 250_000_000_000_000_000n,
    txAmountCap: TX_AMOUNT_CAP,
  })),
)
vi.mock("../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => {
  const { mockLoadDepositFacts, singleToken } = await import("../../support/depositTokens")
  const tokens = singleToken("0x00000000000000000000000000000000000000bb", "TEST")
  return mockLoadDepositFacts(importOriginal, () => tokens, loadDepositDisplayFacts)
})
vi.mock("../../../src/platform/desktopBridge", () => ({
  isDesktopL1SubmitActive: () => true,
  getDesktopL1Bridge: () => ({ l1SubmitPath: "/desktop/l1-submit" }),
}))
const approvals = vi.hoisted(() => ({
  errors: [] as unknown[],
  submission: "submission-1",
  pending: Promise.resolve(),
}))
vi.mock("../../../src/ui/deposit/DepositFromWalletModal/DepositFromWalletModal", () => ({
  DepositFromWalletModal: (props: {
    deposit: { address: string }
    onSendUnresolved: () => void
    onApproving: (submission: string) => Promise<void>
    onNotApproved: (submission: string) => void
    onSent: (sent: {
      address: string
      txHash: string
      amountAtomic: bigint
      tokenSymbol: string
      tokenAddress: string
      tokenDecimals: number
    }) => void
    onFeeChanged?: () => void
  }) => (
    <div data-testid="fund-sheet" data-address={props.deposit.address}>
      <button
        type="button"
        onClick={() => {
          approvals.pending = props.onApproving(approvals.submission).catch((err: unknown) => {
            approvals.errors.push(err)
          })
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
            amountAtomic: 2_500_000_000_000_000_000n,
            tokenSymbol: "TEST",
            tokenAddress: "0x00000000000000000000000000000000000000bb",
            tokenDecimals: 18,
          })
        }
      >
        sent
      </button>
      <button type="button" onClick={props.onSendUnresolved}>
        unresolved
      </button>
      <button type="button" onClick={() => props.onNotApproved(approvals.submission)}>
        not-approved
      </button>
      <button type="button" onClick={props.onFeeChanged}>
        fee-changed
      </button>
    </div>
  ),
}))

const { DepositScreen } = await import("../../../src/ui/deposit/DepositScreen/DepositScreen")
/** Whether Deposit's modal is open, as Add money's router state holds it in the app. */
const depositing = memoryStore(false)
function DepositOver() {
  const open = useStore(depositing)
  return open ? <DepositScreen over={{ onClose: () => depositing.set(false) }} /> : null
}
const { backToMethod, closeFlow, openDepositSheet, depositAddressSheet, pickL1Coin } = await import(
  "../../support/depositFlow"
)

const { setIdentity } = await import("../../support/identity")
const { pendingRecord, seedRegistration } = await import("../../support/registrationFixtures")
import { shortL1Addr } from "../../../src/ui/parts/format"
import { whenLabel } from "../../../src/ui/parts/detailRows"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { sandboxProfile } from "../../fixtures/sandboxProfile"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { closeWalletStore, openWalletStore } from "../../../src/platform/storage/walletStorage"

const dbs = testWalletDbs()
const ROLLUP = sandboxProfile().shared.rollupVersion
const openSaved = () => openWalletStore(ROLLUP, { persistent: true })

const { activeNamespace } = await import("../../../src/session/session")
const { testCore } = await import("../../support/page")
const { openTestSession } = await import("../../support/session")
const { patchSipaDeposit, seedSipaDeposit } = await import("../../support/sipaDeposits")
beforeEach(
  () =>
    openTestSession({
      capacity: capacityFake,
      wallet: {},
      contractService: {},
      sipaAddresses: gateway,
    }).registrations.ready,
)
/** The address as discovery recorded it: its own casing, not the pool's. */
const FIRST_RECORDED = FIRST.toUpperCase().replace("0X", "0x")
afterEach(closeTestSession)

describe("DepositScreen after an unresolved desktop send", () => {
  let container: HTMLDivElement
  let root: Root
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  /** The sheets open over the screen, the address sheet included. */
  const openSheets = () => [...document.querySelectorAll<HTMLElement>("dialog[aria-modal='true']")]
  /** Closes the sheet on top, as Escape does. */
  const closeTop = () =>
    act(async () => {
      openSheets()
        .at(-1)!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
  const buttonContaining = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))
  /** The deposit modal, opened as Deposit opens it. */
  const render = async () => {
    depositing.set(true)
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
            <DepositOver />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
    for (let i = 0; i < 3; i++) await act(async () => {})
  }
  /** Deposit pressed: the modal opens on its first step, whose picks lead to the method step. */
  const startDeposit = () => act(async () => depositing.set(true))
  /** The method step's wallet row: back from the open sheet, else from the first step again. */
  const toWalletMethod = async () => {
    const row = await backToMethod()
    if (row) return row
    await closeFlow()
    await startDeposit()
    await pickL1Coin("TEST")
    return backToMethod()
  }
  /** Unmounts, reopens the wallet database from what it saved, and mounts again, as a page reload does. */
  const reload = async () => {
    await act(async () => root.unmount())
    await closeWalletStore()
    await openSaved()
    root = pageRoot(container)
    await render()
  }
  const openSheet = async (address = FIRST) => {
    if (!document.querySelector(".ww-deposit-sheet")) await startDeposit()
    await openAddress()
    const connect = await toWalletMethod()
    await act(async () => connect!.click())
    expect(byTestId("fund-sheet")!.dataset.address).toBe(address)
  }
  const addressSheet = depositAddressSheet
  /** Opens the address sheet for the one coin the sandbox lists. */
  const openAddress = () => openDepositSheet("TEST")
  /**
   * Fakes the timers before the screen renders: its capacity starts the Page clock, which then keeps the timer it
   * started with. Time still passes as it does for real, so every other wait goes on.
   */
  const fakeTimers = () =>
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true })
  /** Copies in the address sheet and waits out the copied feedback, so the sheet waits for funds. */
  const copyAndWait = async () => {
    await act(async () => byTestId("deposit-copy")!.click())
    // The copied note ends on the first Page clock second past its two.
    await act(async () => void (await vi.advanceTimersByTimeAsync(COPIED_MS + 1_000)))
    expect(addressSheet()!.textContent).toContain("Waiting for your TEST")
  }
  /** Presses one of the funding sheet's buttons by its exact label. */
  const click = (label: string) =>
    act(async () => {
      ;[...container.querySelectorAll("button")].find((b) => b.textContent === label)!.click()
      await approvals.pending
    })
  /** Opens the funding sheet on the pooled address, approves a send, and ends it without a hash. */
  const sendUnresolved = async () => {
    await openSheet()
    await click("approve")
    expect(approvals.errors).toEqual([])
    await click("unresolved")
  }
  const markerKey = async () =>
    `${activeNamespace(testCore().device).prefix}acct/unresolved-send/send`
  /** Another send's hold, saved after this screen mounted. */
  const holdOther = (send: { address: string; at: number; submission: string }) =>
    act(() =>
      openTestSession({ capacity: capacityFake }).unresolvedSends.apply({ type: "held", send }),
    )

  beforeEach(async () => {
    // Copy hands the sheet to the waiting state only when the clipboard took the address.
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    vi.clearAllMocks()
    vi.restoreAllMocks()
    approvals.errors = []
    approvals.submission = "submission-1"
    approvals.pending = Promise.resolve()
    await closeWalletStore()
    await openSaved()
    // The session reads the database just opened.
    closeTestSession()
    await openTestSession({
      capacity: capacityFake,
      wallet: {},
      contractService: {},
      sipaAddresses: gateway,
    }).registrations.ready
    // Discovery records every published address before anything is sent to it.
    await seedSipaDeposit({
      sipaAddress: FIRST_RECORDED as `0x${string}`,
      phase: "broadcast",
      amountAtomic: "0",
      networkId: "0xnet",
      recipientL2Address: L2_ADDRESS,
      messageSecret: "0x01",
      recipientHash: "0x02",
      recoveryAddress: "",
      l1ChainId: 1,
      tokenSymbol: "DAI",
      startTime: 1,
    })
    pool.next = [FIRST, SECOND]
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })
  afterEach(async () => {
    dbs.onApply = undefined
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it("waits on the old address with funding paused, and keeps waiting after a reload", async () => {
    await render()
    await sendUnresolved()

    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(byTestId("fund-sheet")).toBeNull()
    // The old address is never shown again, and no new one is taken from the pool.
    expect(byTestId("deposit-address")).toBeNull()
    expect(gateway.depositAddress).toHaveBeenCalledTimes(1)

    await reload()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(gateway.depositAddress).toHaveBeenCalledTimes(1)
  })

  it("holds from the waiting sheet, and a new deposit's sheet opens ready", async () => {
    fakeTimers()
    await render()
    await openAddress()
    await copyAndWait()
    await backToMethod()
    await sendUnresolved()

    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(addressSheet()).toBeNull()

    await act(async () => byTestId("deposit-send-unresolved-restart")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    await openAddress()
    expect(addressSheet()!.textContent).toContain("Send TEST to this address")
    expect(byTestId("deposit-address")!.title).toBe(SECOND)
  })

  it("opens the next sheet ready once a send made while waiting is reported", async () => {
    fakeTimers()
    await render()
    await openAddress()
    await copyAndWait()
    await backToMethod()
    await openSheet()
    await click("sent")
    for (let i = 0; i < 3; i++) await act(async () => {})

    expect(addressSheet()).toBeNull()
    expect(openSheets()).toHaveLength(1)
    // Closing the detail closes the modal; Deposit opens it again on a fresh address.
    pool.next.push(THIRD)
    await closeTop()
    await startDeposit()
    await openAddress()
    expect(addressSheet()!.textContent).toContain("Send TEST to this address")
    expect(byTestId("deposit-address")!.title).not.toBe(FIRST)
  })

  it("keeps waiting on the address's unfunded record, and ends once funds reach it", async () => {
    await render()
    await sendUnresolved()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    await reload()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()

    // The late transfer lands and discovery records it funded.
    await patchSipaDeposit(FIRST, { phase: "funded", amountAtomic: "24000000000000000000" })
    await render()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
    await reload()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("resolves an approval only once its hold is in the database", async () => {
    await render()
    await openSheet()
    let save = () => {}
    dbs.onApply = () => new Promise<void>((resolve) => (save = resolve))
    let approved = false
    await act(async () => buttonContaining("approve")!.click())
    const approval = approvals.pending.then(() => (approved = true))
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(approved).toBe(false)
    expect(dbs.db(ROLLUP).state.has(await markerKey())).toBe(false)
    save()
    await act(async () => approval)
    expect(approvals.errors).toEqual([])
    expect(JSON.parse(dbs.db(ROLLUP).state.get(await markerKey())!)).toMatchObject({
      address: FIRST,
      submission: "submission-1",
    })
  })

  it("refuses the approval when the database cannot save the hold", async () => {
    await render()
    await openSheet()
    dbs.onApply = () => {
      throw Object.assign(new Error("disk full"), { name: "SQLiteError" })
    }
    await click("approve")
    expect(approvals.errors).toHaveLength(1)
    expect(approvals.errors[0]).toMatchObject({ code: "deposit.holdUnsaved" })
    dbs.onApply = undefined
    // Nothing was approved, so nothing is held.
    await reload()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("keeps a hold saved after this screen mounted: its approval is refused, and it waits on that send", async () => {
    await render()
    await openSheet()
    const other = { address: SECOND, at: 1, submission: "other-send" }
    await holdOther(other)
    await click("approve")
    expect(approvals.errors).toHaveLength(1)
    expect(approvals.errors[0]).toMatchObject({ code: "deposit.sendHeld" })
    expect(JSON.parse(dbs.db(ROLLUP).state.get(await markerKey())!)).toEqual({
      ...other,
      id: "send",
    })
    // Deposit, closed and opened again, waits on that send.
    await act(async () => depositing.set(false))
    await startDeposit()
    expect(byTestId("deposit-send-unresolved")!.textContent).toContain(shortL1Addr(SECOND))
  })

  it("drops a hold saved after its send was refused, so the next send is not held", async () => {
    await render()
    await openSheet()
    let save = () => {}
    dbs.onApply = () => new Promise<void>((resolve) => (save = resolve))
    await act(async () => buttonContaining("approve")!.click())
    const late = approvals.pending
    await act(async () => buttonContaining("not-approved")!.click())
    dbs.onApply = undefined
    save()
    await act(async () => late)
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(dbs.db(ROLLUP).state.has(await markerKey())).toBe(false)

    approvals.submission = "submission-2"
    await click("approve")
    expect(approvals.errors).toEqual([])
    expect(JSON.parse(dbs.db(ROLLUP).state.get(await markerKey())!).submission).toBe("submission-2")
  })

  it("keeps another send's hold when a send it refused ends", async () => {
    await render()
    await openSheet()
    const other = { address: SECOND, at: 1, submission: "other-send" }
    await holdOther(other)
    await click("approve")
    await click("not-approved")
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(JSON.parse(dbs.db(ROLLUP).state.get(await markerKey())!)).toEqual({
      ...other,
      id: "send",
    })
  })

  it("resolves the next address only once the sent deposit's detail is closed", async () => {
    await render()
    await openSheet()
    await click("approve")
    await click("sent")
    expect(openSheets()).toHaveLength(1)
    expect(gateway.depositAddress).toHaveBeenCalledTimes(1)
    await closeTop()
    expect(gateway.depositAddress).toHaveBeenCalledTimes(2)
    // Closing the detail closes the modal; Deposit opens it again on a fresh address.
    pool.next.push(THIRD)
    await startDeposit()
    await openAddress()
    expect(byTestId("deposit-address")?.title).toBe(THIRD)
  })

  it("keeps the hold when starting again cannot remove the saved marker", async () => {
    await render()
    await sendUnresolved()
    dbs.onApply = () => {
      throw Object.assign(new Error("disk full"), { name: "SQLiteError" })
    }
    await act(async () => byTestId("deposit-send-unresolved-restart")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()
    expect(byTestId("deposit-send-unresolved-error")).not.toBeNull()
    await reload()
    expect(byTestId("deposit-send-unresolved")).not.toBeNull()

    dbs.onApply = undefined
    await act(async () => byTestId("deposit-send-unresolved-restart")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(byTestId("deposit-send-unresolved")).toBeNull()
    await reload()
    expect(byTestId("deposit-send-unresolved")).toBeNull()
  })

  it("keeps a registration's sent detail at the time it opened while the Page clock moves on", async () => {
    fakeTimers()
    await seedRegistration(
      pendingRecord({
        tag: "alice",
        l2Address: L2_ADDRESS,
        l1ChainId: defaultConfig.l1ChainId,
        sipaAddress: SECOND,
      }),
    )
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    // Home's deposit sheet, where an owed registration's deposit is asked for.
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
            <DepositScreen onClose={() => {}} />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
    for (let i = 0; i < 3; i++) await act(async () => {})
    await vi.waitFor(() =>
      expect(byTestId("deposit-coin-continue")?.hasAttribute("disabled")).toBe(false),
    )
    await act(async () => byTestId("deposit-coin-continue")!.click())
    // The registration's landing sends from a wallet straight to its own address.
    await act(async () => byTestId("deposit-pay-with-wallet")!.click())
    expect(byTestId("fund-sheet")!.dataset.address).toBe(SECOND)
    const opening = Date.now()
    await click("sent")
    const opened = Date.now()
    const started = () => openSheets().at(-1)!.querySelector(".ww-sheet__title small")!.textContent
    const shown = started()
    expect([opening, opened].map((at) => whenLabel(at, localDay(at)))).toContain(shown)

    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))

    expect(started()).toBe(shown)
  })

  it("reloads the fee when a send stops on a changed fee", async () => {
    await render()
    expect(loadDepositDisplayFacts).toHaveBeenCalledTimes(1)
    await openSheet()
    await act(async () => buttonContaining("fee-changed")!.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(loadDepositDisplayFacts).toHaveBeenCalledTimes(2)
  })
})
