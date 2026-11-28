import { act, createElement } from "react"
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import { closeTestSession, pageRoot } from "../support/page"
import { setIdentity } from "../support/identity"
import type { WalletAction as Action } from "@obsidion/wallet-features/actionGate"
import { loadRecords, memoryStore } from "@obsidion/front-core"

vi.mock(
  "../../../wallet-features/src/flows/registration/useOpenRegistration",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../wallet-features/src/flows/registration/useOpenRegistration")
    >()),
    useNameClaimPending: () => false,
    useRegistrationDepositOwed: () => false,
  }),
)
vi.mock("../../../wallet-features/src/flows/registration/useSponsoredRailPending", () => ({
  useSponsoredRailPending: () => false,
}))

const { useActionGuard } = await import("@obsidion/wallet-features/flows/useActionGate")
const { claimVerdictNow } = await import("@obsidion/wallet-features/flows/claimVerdict")
const { setUpgradeStatus } = await import("@obsidion/wallet-features/flows/migration/upgradeStatus")
const { migrationDialogReason } = await import(
  "@obsidion/wallet-features/flows/migration/useMigrationDialog"
)
const { openTestSession } = await import("../support/session")
const { defaultConfig } = await import("../support/page")
const { platformStorage } = await import("../../src/platform/storage/platformStorage")
const lockPage = { config: defaultConfig, platform: { storage: platformStorage } }
const { useSession } = await import("../../src/session/session")
let session: ReturnType<typeof openTestSession>
beforeEach(async () => {
  session = openTestSession()
  await setIdentity({ address: "0xabc", handle: "taga" })
  await loadRecords(session.rotationMarks.view)
})
afterEach(closeTestSession)

describe("starting an action from a press", () => {
  // The wallet's mount reads the account's upgrade runs once a page; until then every press waits.
  beforeEach(async () => {
    const { checkUpgradeLock } = await import(
      "@obsidion/wallet-features/flows/migration/upgradeLock"
    )
    await checkUpgradeLock(lockPage, "0xabc")
  })
  function press(action: Action, options?: { hold?: boolean }) {
    let guard!: ReturnType<typeof useActionGuard>
    function Probe() {
      guard = useActionGuard(useSession(), false)
      return null
    }
    const root = pageRoot(document.createElement("div"))
    act(() => root.render(createElement(Probe)))
    const run = vi.fn()
    act(() => guard(action, run, options))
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

  it("still asks a navigation press to upgrade first once an upgrade is known", () => {
    setUpgradeStatus({ state: "offered", registration: false })
    const run = press("requests", { hold: false })
    expect(run).not.toHaveBeenCalled()
    expect(migrationDialogReason()).toEqual({ action: "requests" })
    run.leave()
  })

  /** The account's L1 metadata record, as read; `undefined` while it is unread. */
  function recordNames(state: "current" | "other" | "none" | undefined) {
    const read = state
      ? { status: "ready" as const, value: state, refreshing: false }
      : { status: "pending" as const, refreshing: false }
    Object.defineProperty(session, "metadataRecordState", {
      configurable: true,
      value: () => memoryStore(read).readonly,
    })
  }

  it.each([
    ["checking", "current", true],
    ["checking", undefined, false],
  ] as const)(
    "while the upgrade check is %s, a record that reads %s lets the press through: %s",
    (state, record, runs) => {
      recordNames(record)
      setUpgradeStatus({ state, registration: false })
      const run = press("send")
      expect(run.mock.calls.length > 0).toBe(runs)
      run.leave()
    },
  )

  it.each([
    ["current", "open"],
    [undefined, "upgrade"],
  ] as const)(
    "a claim after a failed check, with a record that reads %s, is %s",
    async (record, verdict) => {
      setUpgradeStatus({ state: "failed", registration: false })
      const lock = { page: lockPage, rotationMarks: session.rotationMarks }
      expect(await claimVerdictNow(lock, "0xabc", null, false, record)).toBe(verdict)
    },
  )

  it("holds a press while an upgrade here holds the lock, whatever the record reads", async () => {
    const { acquireUpgradeLock } = await import(
      "@obsidion/wallet-features/flows/migration/upgradeLock"
    )
    await acquireUpgradeLock(lockPage, "0xabc")
    recordNames("current")
    setUpgradeStatus({ state: "checking", registration: false })
    const run = press("send")
    expect(run).not.toHaveBeenCalled()
    run.leave()
  })
})
