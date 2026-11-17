import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import {
  actionVerdicts,
  memoryStore,
  type ActionState,
  type WalletAction as Action,
} from "@obsidion/front-core"
import { setIdentity } from "../support/identity"
import { L2_ADDRESS, pendingRecord, seedRegistration } from "../support/registrationFixtures"
import type { RailQuery } from "../../src/features/registration/sponsoredRailReadiness"

const { useActionGuard, useActionState } = await import("../../src/features/actionGate")
const { migrationDialogReason, setUpgradeStatus } = await import(
  "../../src/features/migration/migrationDialog"
)

const { openTestSession } = await import("../support/session")
const { defaultConfig } = await import("../support/page")
const { closeSession } = await import("../../src/session/session")
const { checkUpgradeLock } = await import("../../src/features/migration/upgradeLock")
const { setWithdrawableSources } = await import("../../src/features/migration/oldVersionWithdraw")
beforeEach(async () => {
  await openTestSession().registrations.ready
  await setIdentity({ address: "0xabc", handle: "taga" })
})
afterEach(closeSession)

describe("starting an action from a press", () => {
  // The wallet's mount reads the account's upgrade runs once a page; until then every press waits.
  beforeEach(() => checkUpgradeLock(defaultConfig, "0xabc"))
  function press(action: Action) {
    let guard!: ReturnType<typeof useActionGuard>
    function Probe() {
      guard = useActionGuard()
      return null
    }
    const root = createRoot(document.createElement("div"))
    act(() => root.render(createElement(Probe)))
    const run = vi.fn()
    act(() => guard(action, run))
    return Object.assign(run, { leave: () => act(() => root.unmount()) })
  }

  it("holds it in the upgrade sheet while that is not known, ready to start it", () => {
    setUpgradeStatus({ state: "checking", registration: false })
    const run = press("savings")
    expect(run).not.toHaveBeenCalled()
    const reason = migrationDialogReason() as { action: Action; then?: () => void }
    expect(reason.action).toBe("savings")
    reason.then!()
    expect(run).toHaveBeenCalledOnce()
    run.leave()
  })

  it("drops a held action once the screen that started it is gone", () => {
    setUpgradeStatus({ state: "checking", registration: false })
    const run = press("claim")
    const reason = migrationDialogReason() as { action: Action; then?: () => void }
    run.leave()
    reason.then!()
    expect(run).not.toHaveBeenCalled()
  })
})

describe("the verdict over the wallet's own stores", () => {
  type RailState = ReturnType<RailQuery["get"]>
  const RAIL_READY: RailState = { status: "ready", value: false, refreshing: false }
  const rail = memoryStore<RailState>(RAIL_READY)
  let leave = () => {}
  let own: ReturnType<typeof openTestSession>
  beforeEach(async () => {
    await checkUpgradeLock(defaultConfig, "0xabc")
    await checkUpgradeLock(defaultConfig, L2_ADDRESS)
    setUpgradeStatus({ state: "none", registration: false })
    rail.set(RAIL_READY)
    own = openTestSession({ railPending: rail.readonly })
  })
  afterEach(() => {
    leave()
    setWithdrawableSources([])
  })

  /** Every action's verdict as the wallet reads it, kept current while mounted. */
  function mount() {
    let state!: ActionState
    function Probe() {
      state = useActionState()
      return null
    }
    const root = createRoot(document.createElement("div"))
    act(() => root.render(createElement(Probe)))
    leave = () => act(() => root.unmount())
    return () => actionVerdicts(state)
  }

  it("waits on the registration the sponsored rail reads, until it lands", () => {
    rail.set({ status: "ready", value: { pending: "message" }, refreshing: false })
    const verdicts = mount()
    expect(verdicts()).toMatchObject({
      send: "registering",
      withdraw: "registering",
      deposit: "open",
    })
    act(() => rail.set(RAIL_READY))
    expect(verdicts()).toMatchObject({ send: "open", withdraw: "open" })
  })

  it("sends a pending tag claim home, and keeps open the deposit it owes until it is in", async () => {
    const owed = pendingRecord({ l1ChainId: defaultConfig.l1ChainId })
    await setIdentity({ address: L2_ADDRESS, handle: "taga" })
    const verdicts = mount()
    expect(verdicts()).toMatchObject({ send: "open", deposit: "open" })
    await act(async () => {
      await seedRegistration(owed)
      await own.withdrawals.all()
    })
    expect(verdicts()).toMatchObject({ send: "home", receive: "home", deposit: "open" })
    await act(() => seedRegistration({ ...owed, fundedAt: 1 }))
    expect(verdicts()).toMatchObject({ send: "home", deposit: "home" })
  })

  it("refunds an old version's funds on withdraw", () => {
    const verdicts = mount()
    expect(verdicts().withdraw).toBe("open")
    act(() => setWithdrawableSources([{ source: { portal: "0xa" } } as never]))
    expect(verdicts()).toMatchObject({ withdraw: "refund", send: "open" })
  })
})
