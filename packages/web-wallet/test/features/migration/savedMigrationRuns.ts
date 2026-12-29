import { afterEach, beforeEach, vi } from "vitest"
import type { HistoricResidualSummary } from "@obsidion/wallet-features/flows/migration/historicResiduals"
import type { MigrationMountFixture } from "./migrationDetectionMount.test"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"

export type RunOptions = {
  signal: AbortSignal
  promptless?: boolean
  observeOnly?: boolean
  exclusive?: <T>(step: (operationId?: string) => Promise<T>) => Promise<T>
}
export type Controller = { historic: { portal: string } }

export function setupSavedRuns({ h, incomplete, notes, withTokenService }: MigrationMountFixture) {
  const current = {
    ...incomplete.tuple,
    portal: "0x" + "02".repeat(20),
    accountMetadataRegistry: "0x" + "56".repeat(20),
  }
  const registration = (over: Record<string, unknown> = {}) => ({
    phase: "awaitingMessages",
    plan: JSON.stringify({ sourceState: "empty" }),
    bootstrapTx: "0x" + "b0".repeat(32),
    ...over,
  })
  const old = { ...incomplete.tuple, portal: "0x" + "0a".repeat(20) }
  const oldRun = {
    plan: JSON.stringify({ sourceState: "frozen", recoveryOnly: true }),
    phase: "broadcasting",
  }
  const residual: HistoricResidualSummary = {
    ...incomplete,
    tuple: old as never,
    frozen: true,
    incomplete: false,
    sweptDeposits: 1,
  }
  const runs = () => h.runMetadata.mock.calls.map(([, opts]) => opts as RunOptions)
  const portals = (filter: (opts: RunOptions) => boolean) =>
    h.runMetadata.mock.calls
      .filter(([, opts]) => filter(opts as RunOptions))
      .map(([controller]) => (controller as Controller).historic.portal)

  // Each run's controller shows the phase the test sends it.
  const sendingRuns = async () => {
    const sending: Record<string, Record<string, unknown>> = {}
    const listeners: (() => void)[] = []
    const service = (await h.metadataSession.getMockImplementation()!({ historic: old } as never))
      .service
    h.metadataSession.mockImplementation(async ({ historic }) => ({
      controller: {
        historic,
        load: async () => {},
        getSnapshot: () => sending[historic.portal] ?? null,
        subscribe: (listener: () => void) => {
          listeners.push(listener)
          return () => {}
        },
      },
      service,
    }))
    const send = (portal: string, phase: string) => {
      sending[portal] = { phase, plan: "signed" }
      for (const listener of listeners) listener()
    }
    return { sending, send }
  }

  let snapshot: Record<string, unknown> | null
  let publish: () => void
  let restore = () => {}
  const saved = (record: Record<string, unknown> | null, key = "migration-registration") => {
    snapshot = record
    const read = webStorage.getItem.bind(webStorage)
    const spy = vi
      .spyOn(webStorage, "getItem")
      .mockImplementation(async (k) =>
        k === key ? (record ? JSON.stringify(record) : null) : read(k),
      )
    restore = () => spy.mockRestore()
  }
  const needsMigration = vi.fn(async () => true)
  const untilAborted = (signal: AbortSignal) =>
    new Promise((resolve) => signal.addEventListener("abort", () => resolve(snapshot)))
  beforeEach(async () => {
    withTokenService()
    needsMigration.mockResolvedValue(true)
    snapshot = null
    publish = () => {}
    await notes.store.remove("migration:run")
    h.metadataSession.mockResolvedValue({
      controller: {
        load: async () => publish(),
        getSnapshot: () => snapshot,
        subscribe: (listener: () => void) => {
          publish = listener
          return () => {}
        },
      },
      service: { needsMigration, consentApprovals: async () => 1 },
    })
    h.probe.mockResolvedValue({ current, historic: [], residuals: [], pendingWithdrawals: 0 })
  })
  afterEach(() => {
    restore()
    h.keyFor = undefined
  })
  const both = (registrationRun: Record<string, unknown>, oldVersionRun = oldRun) => {
    h.keyFor = (portal) => `migration-test/${portal.toLowerCase()}`
    const records: Record<string, unknown> = {
      [`migration-test/${current.portal.toLowerCase()}`]: registrationRun,
      [`migration-test/${old.portal.toLowerCase()}`]: oldVersionRun,
    }
    const read = webStorage.getItem.bind(webStorage)
    const spy = vi
      .spyOn(webStorage, "getItem")
      .mockImplementation(async (k) => (k in records ? JSON.stringify(records[k]) : read(k)))
    restore = () => spy.mockRestore()
    h.metadataSession.mockImplementation(async ({ historic }) => ({
      controller: {
        historic,
        load: async () => {},
        getSnapshot: () => null,
        subscribe: () => () => {},
      },
      service: {
        needsMigration: async () => true,
        consentApprovals: async () => 1,
        quote: async () => ({
          movable: 10n ** 18n,
          stranded: 0n,
          waiting: 0n,
          approvals: 1,
          fees: 0n,
        }),
      },
    }))
    h.probe.mockResolvedValue({
      current,
      historic: [old],
      residuals: [residual],
      pendingWithdrawals: 0,
    })
  }
  return {
    saved,
    untilAborted,
    both,
    publish: () => publish(),
    needsMigration,
    current,
    registration,
    old,
    oldRun,
    residual,
    runs,
    portals,
    sendingRuns,
  }
}
