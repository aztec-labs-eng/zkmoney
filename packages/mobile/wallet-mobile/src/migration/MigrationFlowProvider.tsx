/**
 * MigrationFlowProvider — STAGED, UNVERIFIED (needs a simulator/device build).
 *
 * Single wallet-mobile host for the resumable v4→v5 migration, mounted once in
 * `app/_layout.tsx` alongside `RefundFlowProvider`. It drives the tested
 * front-core `advanceMigration` state machine, persists the record so a
 * killed/backgrounded app resumes where it left off, and exposes the
 * phase to the native overlay.
 *
 * Persistence: a single-key JSON blob (at most one active migration). Promote
 * to a RecordStorage-backed store if the migration needs to appear in the
 * activity feed, mirroring WithdrawalStorage.
 *
 * The one U5-gated seam is `createSteps` — the `MigrationSteps` impl that wraps
 * `MigrationService` + `getGenerationStack(frozenVersion)`. Its v4 exit context
 * (portal / teeSigner / owner) is built from `sdk-mobile-v4`, which lands with
 * the snapshot-into-app-bundle wiring. Inject it once available; until then the
 * provider renders `idle` and startMigration is a no-op with a warning.
 */
import React, { useCallback, useEffect, useRef, useState } from "react"
import { AppState, type AppStateStatus } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import {
  advanceMigration,
  retryMigrationRecord,
  newMigrationRecord,
  MIGRATION_TERMINAL_PHASES,
  type MigrationRecord,
  type MigrationSteps,
} from "@obsidion/front-core"
import { MigrationFlowContext, type MigrationFlowValue } from "./useMigrationFlow"
import { markMigrationCompleted } from "./migrationCompleted"
import { isAddressUpdatePending, runInFlowAddressUpdate } from "./addressUpdatePending"
import { formatMigrationAmount } from "./formatAmount"
import { TOKEN_DECIMALS } from "../wallet/config"
import { logger } from "@/utils/logger"

const STORAGE_KEY = "@obsidion/migration/active"

export interface MigrationFlowProviderProps {
  children: React.ReactNode
  /**
   * Build the chain-driven steps for a frozen generation. Returns null until
   * the v4 stack (sdk-mobile-v4) is wired into the app bundle. All
   * fund-routing values live inside the steps, never in the record.
   */
  createSteps: (frozenVersion: number) => MigrationSteps | null
  /** The frozen generation to migrate (from useMigrationDetection). */
  frozenVersion: number | null
  /** Fired when a migration settles at `done` — lets detection re-probe so the prompt clears. */
  onCompleted?: () => void
  /** True while advanceMigration is in flight — pause store probes that share the frozen DB. */
  onRunningChange?: (running: boolean) => void
  /**
   * Re-point the resolver record to the v5 L2 address (gasless, r1-signed). Runs after the fund
   * machine settles at `done`, prompting the passkey in-context. Absent (deps not ready) → the
   * address-update is skipped and migration still completes.
   */
  updateRegistryAddress?: () => Promise<void>
  /** The v5 account address — keys the pending-address-update marker. */
  account?: string
}

async function loadRecord(): Promise<MigrationRecord | null> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY)
  return raw ? (JSON.parse(raw) as MigrationRecord) : null
}

const persist = async (record: MigrationRecord): Promise<void> => {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(record))
}

export function MigrationFlowProvider({
  children,
  createSteps,
  frozenVersion,
  onCompleted,
  onRunningChange,
  updateRegistryAddress,
  account,
}: MigrationFlowProviderProps) {
  const [record, setRecord] = useState<MigrationRecord | null>(null)
  // Post-`done` registry address-update sub-state — overlaid on the record's phase.
  const [addressUpdate, setAddressUpdate] = useState<
    null | "updatingAddress" | "addressUpdatePending"
  >(null)
  const runningRef = useRef(false)
  const updatingAddressRef = useRef(false)

  // Run the in-flow address-update after the fund machine completes. Non-fatal: a failure sets the
  // account-keyed pending marker and shows the affordance — it never turns the migration `failed`.
  // Single-flight on its own ref, not `runningRef`: `drive` awaits this while holding that one.
  const runAddressUpdate = useCallback(async () => {
    if (!updateRegistryAddress || !account) return
    if (updatingAddressRef.current) return
    updatingAddressRef.current = true
    try {
      await runInFlowAddressUpdate({
        account,
        update: updateRegistryAddress,
        onPhase: setAddressUpdate,
      })
    } finally {
      updatingAddressRef.current = false
    }
  }, [updateRegistryAddress, account])

  const drive = useCallback(
    async (rec: MigrationRecord) => {
      if (runningRef.current) return
      setAddressUpdate(null) // a fresh run supersedes any lingering pending affordance
      const steps = createSteps(rec.rollupVersion)
      if (!steps) {
        // Deferred: the frozen generation, or the v5 account + profile tag needed to resolve the
        // SIPA recipient, aren't ready yet. createSteps re-runs when those load and drive re-fires.
        logger.warn(
          "[MigrationFlow] steps not available yet (v5 account/tag or frozen gen not ready) — deferring",
        )
        return
      }
      runningRef.current = true
      onRunningChange?.(true)
      logger.log(`[MigrationFlow] drive: id=${rec.localId} from phase=${rec.phase}`)
      try {
        const final = await advanceMigration(rec, steps, async (r) => {
          logger.log(`[MigrationFlow] phase → ${r.phase}${r.error ? ` (error: ${r.error})` : ""}`)
          await persist(r)
          setRecord(r)
        })
        logger.log(
          `[MigrationFlow] settled: phase=${final.phase}${
            final.error ? ` error=${final.error}` : ""
          }`,
        )
        setRecord(final)
        if (final.phase === "done") {
          // Persist completion so detection stops prompting, and re-probe now so the modal
          // clears immediately instead of flashing back until the next detection poll.
          await markMigrationCompleted(final.rollupVersion)
          onCompleted?.()
          // Funds are migrated; re-point the resolver record in-context (best-effort).
          await runAddressUpdate()
        }
      } finally {
        runningRef.current = false
        onRunningChange?.(false)
      }
    },
    [createSteps, onCompleted, onRunningChange, runAddressUpdate],
  )

  // `awaitingExecution` rests: everything publishable is published and the next move belongs to
  // a relayer, so advanceMigration yields instead of spinning. Nothing else would ever re-enter
  // the machine, so re-drive on the same triggers the paylink reconciler uses. No timer — a
  // resting migration must not keep the app awake waiting on someone else's transaction.
  const recordRef = useRef(record)
  useEffect(() => {
    recordRef.current = record
  }, [record])

  useEffect(() => {
    const redrive = () => {
      const current = recordRef.current
      // Any non-terminal record, not just a resting one: `createSteps` returns null until the
      // wallet, tag, and manifest tuple all resolve, and a start tapped before then leaves a
      // record parked at its opening phase with nothing scheduled to pick it up. `drive` is
      // re-created when those deps land, so this effect re-runs and resumes it.
      if (!current || MIGRATION_TERMINAL_PHASES.has(current.phase)) return
      void drive(current)
    }
    const sub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (status === "active") redrive()
    })
    redrive()
    return () => sub.remove()
  }, [drive])

  // Resume on mount: a persisted, non-terminal record means a prior migration
  // was interrupted — pick it up where it left off.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const existing = await loadRecord()
      if (cancelled || !existing) return
      // A completed migration is tracked by the completion flag; don't re-surface the "done"
      // modal on every boot. A `failed` record still shows so the user can retry.
      if (existing.phase === "done") return
      setRecord(existing)
      if (!MIGRATION_TERMINAL_PHASES.has(existing.phase)) void drive(existing)
    })()
    return () => {
      cancelled = true
    }
  }, [drive])

  // Re-surface the pending affordance on a fresh launch when a prior in-flow update didn't land.
  // The marker only ever exists post-migration, so its presence alone justifies showing it.
  useEffect(() => {
    if (!account) return
    let cancelled = false
    void (async () => {
      if (!cancelled && (await isAddressUpdatePending(account))) setAddressUpdate("addressUpdatePending")
    })()
    return () => {
      cancelled = true
    }
  }, [account])

  const startMigration = useCallback(() => {
    if (frozenVersion == null) return
    if (record && !MIGRATION_TERMINAL_PHASES.has(record.phase)) {
      void drive(record) // already in flight — resume rather than restart
      return
    }
    const fresh = newMigrationRecord(`mig_${Date.now()}`, frozenVersion, Date.now())
    setRecord(fresh)
    void drive(fresh)
  }, [frozenVersion, record, drive])

  const retry = useCallback(() => {
    // A pending address-update retries the update itself, not the (already-done) fund machine.
    if (addressUpdate === "addressUpdatePending") {
      void runAddressUpdate()
      return
    }
    // Rewind to the phase that threw — driving a terminal "failed" record is a no-op.
    if (record) void drive(retryMigrationRecord(record))
  }, [addressUpdate, runAddressUpdate, record, drive])

  const dismiss = useCallback(() => {
    // Hides the overlay; the pending marker persists so the self-heal/next launch still retries.
    setRecord(null)
    setAddressUpdate(null)
  }, [])

  const value: MigrationFlowValue = {
    // The address-update sub-state overlays the record's phase (which is `done` while it runs).
    phase: addressUpdate ?? record?.phase ?? "idle",
    // R13: the record's amount is raw base units; format once, at this UI boundary.
    amount: formatMigrationAmount(record?.amount, TOKEN_DECIMALS),
    error: record?.error ?? "",
    startMigration,
    retry,
    dismiss,
  }

  return <MigrationFlowContext.Provider value={value}>{children}</MigrationFlowContext.Provider>
}
