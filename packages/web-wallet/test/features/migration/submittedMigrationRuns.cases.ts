import type { MigrationMountFixture } from "./migrationDetectionMount.test"
import type { setupSavedRuns, RunOptions, Controller } from "./savedMigrationRuns"
import { act } from "react"
import { expect, it, vi } from "vitest"
import {
  acquireUpgradeLock,
  upgradeLock,
} from "@obsidion/wallet-features/flows/migration/upgradeLock"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"

export function submittedMigrationRunCases(
  {
    continueStopped,
    figuresCard,
    frozenSession,
    h,
    incomplete,
    lockPage,
    lockSession,
    render,
    screen,
    startUpgrade,
    upgradeStatus,
    withTokenService,
  }: MigrationMountFixture,
  {
    saved,
    untilAborted,
    both,
    needsMigration,
    publish,
    current,
    registration,
    old,
    oldRun,
    residual,
    runs,
    portals,
    sendingRuns,
  }: ReturnType<typeof setupSavedRuns>,
) {
  it("checks a halted setup submission on reopen and keeps Upgrading until the wallet is ready", async () => {
    const snapshot = registration({
      phase: "needsAttention",
      halt: "account",
      allowance: "unknown",
    })
    saved(snapshot)
    await acquireUpgradeLock(lockPage(), "0xabc")
    let landed!: () => void
    h.runMetadata.mockImplementationOnce(async (_c, opts: RunOptions) => {
      expect(opts.promptless).toBe(true)
      await new Promise<void>((resolve) => (landed = resolve))
      Object.assign(snapshot, { phase: "done", halt: undefined })
      publish()
      return snapshot
    })
    needsMigration.mockResolvedValue(false)
    await render({ request: false })
    expect(screen("cutover-upgrading")).not.toBeNull()
    await act(async () => landed())
    expect(screen("cutover-upgrading")).not.toBeNull()
    expect(screen("cutover-go-to-wallet")).toBeNull()
    expect(upgradeLock(lockSession(), "0xabc").state).toBe("held")

    h.railPending = false
    await render({ request: false })
    expect(screen("cutover-upgrade-done")).not.toBeNull()
    expect(upgradeStatus().state).toBe("none")
    expect(upgradeLock(lockSession(), "0xabc").state).toBe("released")
  })

  it("keeps an ambiguous submission locked and reportable after checking it on reopen", async () => {
    const snapshot = registration({
      phase: "needsAttention",
      halt: "account",
      allowance: "unknown",
    })
    saved(snapshot)
    h.runMetadata.mockImplementationOnce(async () => {
      Object.assign(snapshot, { phase: "needsAttention", halt: "submission" })
      publish()
      return snapshot
    })
    await render({ request: false })
    expect(upgradeStatus().state).toBe("stopped")
    expect(screen("cutover-report")).not.toBeNull()
    expect(screen("cutover-retry")).toBeNull()
    withTokenService()
    await render({ request: false })
    expect(runs()).toHaveLength(1)
    expect(upgradeStatus().state).toBe("stopped")
  })

  it("lets the user update the account a submitted funds leg is waiting for", async () => {
    const submitted = { ...oldRun, phase: "waiting", fundsSent: true }
    both(registration({ phase: "done" }), submitted)
    const { send } = await sendingRuns()
    h.runMetadata.mockImplementation(async (c: Controller, opts: RunOptions) => {
      if (opts.promptless) send(c.historic.portal, "waiting")
      return untilAborted(opts.signal)
    })
    await render({ request: false })
    expect(portals((opts) => !!opts.promptless)).toEqual([old.portal])
    expect(upgradeStatus().state).toBe("stopped")
    expect(screen("cutover-withdraw")).toBeNull()
    expect(screen("cutover-move-funds")).not.toBeNull()
    expect(figuresCard("cutover-move-funds")).toBe(false)
    await startUpgrade()
    expect(portals((opts) => !opts.promptless && !opts.observeOnly)).toEqual([current.portal])
    expect(screen("cutover-upgrading")).not.toBeNull()
  })

  it("keeps the account's stop when a different source finishes in the background", async () => {
    const setup = registration({ phase: "needsApproval", bootstrapTx: undefined })
    const moving = { ...oldRun, phase: "arriving", fundsSent: true }
    both(setup, moving)
    let land!: () => void
    h.runMetadata.mockImplementationOnce(async (_controller, opts) => {
      expect(opts.observeOnly).toBe(true)
      await new Promise<void>((resolve) => (land = resolve))
      moving.phase = "done"
      return moving
    })
    await render({ request: false })
    expect(upgradeStatus()).toMatchObject({ state: "stopped", phase: "needsApproval" })
    const inventory = await h.probe.mock.results[0]!.value
    let finishScan!: (result: typeof inventory) => void
    h.probe.mockImplementationOnce(() => new Promise((resolve) => (finishScan = resolve)))
    await act(async () => land())
    expect(upgradeStatus()).toMatchObject({ state: "stopped", phase: "needsApproval" })
    expect(screen("cutover-start-again")).not.toBeNull()
    await act(async () => finishScan(inventory))
  })

  it("keeps a live waiting leg with its queue when another leg settles and rescans", async () => {
    const setup = registration({ phase: "needsApproval", bootstrapTx: undefined })
    const moving = { ...oldRun }
    both(setup, moving)
    const { send } = await sendingRuns()
    const service = (await h.metadataSession.getMockImplementation()!({ historic: old } as never))
      .service
    service.needsMigration = async () => setup.phase !== "done"
    let land!: () => void
    let release!: () => void
    h.runMetadata.mockImplementation(
      async (c: Controller, opts: RunOptions & { prepareOnly?: boolean }) => {
        const portal = c.historic.portal
        if (opts.prepareOnly) return { phase: "broadcasting" }
        if (opts.observeOnly || opts.promptless) {
          if (portal === old.portal) return untilAborted(opts.signal)
          await new Promise<void>((resolve) => (land = resolve))
          Object.assign(setup, { phase: "done" })
          return setup
        }
        if (portal === current.portal) {
          Object.assign(setup, { phase: "arriving" })
          send(portal, "arriving")
          return setup
        }
        moving.phase = "waiting"
        send(portal, "waiting")
        await new Promise<void>((resolve) => (release = resolve))
        moving.phase = "arriving"
        send(portal, "arriving")
        return moving
      },
    )
    await render()
    await continueStopped()
    h.probe.mockResolvedValue({
      current,
      historic: [old],
      residuals: [residual],
      pendingWithdrawals: 0,
    })
    await act(async () => land())
    expect(portals((opts) => !!opts.promptless || !!opts.observeOnly)).toEqual([current.portal])
    await act(async () => release())
    expect(portals((opts) => !!opts.observeOnly)).toContain(old.portal)
    expect(screen("cutover-upgrading")).not.toBeNull()
  })

  it("waits for an empty source's route to follow its submitted refund, without another approval", async () => {
    withTokenService()
    frozenSession({})
    const source = incomplete.tuple
    const submitted = { phase: "arriving", fundsSent: true }
    await webStorage.setItem("migration-test", JSON.stringify(submitted))
    const inventory = { current, historic: [source], residuals: [], pendingWithdrawals: 0 }
    h.probe.mockResolvedValue({
      ...inventory,
      destinations: new Map([
        [source.portal.toLowerCase(), { tuple: current, awaitingFeature: true }],
      ]),
    })
    h.railPending = false
    h.runMetadata.mockImplementation(async (_controller, opts) => {
      expect(opts.observeOnly).toBe(true)
      const done = { ...submitted, phase: "done" }
      await webStorage.setItem("migration-test", JSON.stringify(done))
      return done
    })
    try {
      await render({ request: false })
      expect(upgradeStatus().state).toBe("running")
      expect(h.runMetadata).not.toHaveBeenCalled()
      h.featureListed.mockResolvedValueOnce(true)
      h.probe.mockResolvedValue(inventory)
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      expect(h.featureListed).toHaveBeenCalledWith(expect.anything(), [
        { source, destination: current },
      ])
      expect(screen("cutover-upgrade-done")).not.toBeNull()
    } finally {
      await webStorage.removeItem("migration-test")
      h.runMetadata.mockReset()
    }
  })
}
