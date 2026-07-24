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
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AppState, type AppStateStatus } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import {
  advanceMigration,
  hasPublishableWork,
  retryMigrationRecord,
  newMigrationRecord,
  MIGRATION_TERMINAL_PHASES,
  type MigrationCtaState,
  type MigrationRecord,
  type MigrationSteps,
} from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { MigrationFlowContext, type MigrationFlowValue } from "./useMigrationFlow"
import { deriveMigrationSurface, isSignatureCancel, redriveAction } from "./migrationSurface"
import { markMigrationCompleted } from "./migrationCompleted"
import { isAddressUpdatePending, runInFlowAddressUpdate } from "./addressUpdatePending"
import { formatMigrationAmount } from "./formatAmount"
import { TOKEN_DECIMALS } from "../wallet/config"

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
   * Re-point the resolver record to the v5 L2 address (gasless, r1-signed, passkey-prompting).
   * Runs FIRST, behind the explainer card, before the fund machine starts — the exit's SIPA
   * recipients bind to the record's l2Address. Absent (deps not ready) → the flow proceeds and
   * the exit's fail-closed recipient gate (+ mid-exit self-heal) still guards.
   */
  updateRegistryAddress?: () => Promise<void>
  /** The v5 account address — keys the pending-address-update marker. */
  account?: string
  /** Detection CTA (from useMigrationDetection) — drives the banner variants. */
  detectionCta?: MigrationCtaState
  /** Detection re-probe — the `unknown-retry` banner's "try again". */
  recheckDetection?: () => void
}

async function loadRecord(): Promise<MigrationRecord | null> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY)
  return raw ? (JSON.parse(raw) as MigrationRecord) : null
}

const persist = async (record: MigrationRecord): Promise<void> => {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(record))
}

const noop = () => {}

export function MigrationFlowProvider({
  children,
  createSteps,
  frozenVersion,
  onCompleted,
  onRunningChange,
  updateRegistryAddress,
  account,
  detectionCta = "none",
  recheckDetection,
}: MigrationFlowProviderProps) {
  const [record, setRecord] = useState<MigrationRecord | null>(null)
  // A resume is parked behind the toast's "Confirm to finish" — continueRun drives it.
  const [pendingContinue, setPendingContinue] = useState(false)
  // A passkey signature is in flight for the active run (provingProgress bracket).
  const [signing, setSigning] = useState(false)
  // Registry address-update sub-state — overlaid on the record's phase. Runs FIRST, before the
  // fund machine: the exit's SIPA recipients bind to the record's l2Address, so the record must
  // name this wallet's v5 account before anything is published. The mid-exit self-heal in
  // `resolveOwnSipaAddress` stays as the fail-closed net and no-ops once healed here.
  const [addressUpdate, setAddressUpdate] = useState<
    null | "addressUpdatePrompt" | "updatingAddress" | "addressUpdatePending"
  >(null)
  const runningRef = useRef(false)
  // Fresh record parked while the upfront address update runs; driven on its success.
  const pendingStartRef = useRef<MigrationRecord | null>(null)

  const drive = useCallback(
    async (rec: MigrationRecord, opts?: { autoResume?: boolean }) => {
      if (runningRef.current) return
      setPendingContinue(false) // an actual drive consumes any parked resume
      setAddressUpdate(null) // a fresh run supersedes any lingering pending affordance
      const built = createSteps(rec.rollupVersion)
      if (!built) {
        // Deferred: the frozen generation, or the v5 account + profile tag needed to resolve the
        // SIPA recipient, aren't ready yet. createSteps re-runs when those load and drive re-fires.
        console.warn(
          "[MigrationFlow] steps not available yet (v5 account/tag or frozen gen not ready) — deferring",
        )
        return
      }
      // An automatic resume must never sign: neuter the publish seam so the machine only
      // reconciles read-only and rests. Reclaim stays live — on mobile it's a row-flip no-op.
      const steps: MigrationSteps = opts?.autoResume
        ? { ...built, submitWithdrawal: async () => ({ kind: "none-remaining" as const }) }
        : built
      runningRef.current = true
      onRunningChange?.(true)
      console.log(`[MigrationFlow] drive: id=${rec.localId} from phase=${rec.phase}`)
      try {
        const final = await advanceMigration(rec, steps, async (r) => {
          console.log(`[MigrationFlow] phase → ${r.phase}${r.error ? ` (error: ${r.error})` : ""}`)
          await persist(r)
          setRecord(r)
        })
        console.log(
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
        } else if (final.phase === "failed" && isSignatureCancel(final.error)) {
          // A declined passkey is not a failure: rewind to the phase that asked and park
          // behind "Confirm to finish" instead of raising the error card (KTD-2).
          const rewound = retryMigrationRecord(final)
          await persist(rewound)
          setRecord(rewound)
          setPendingContinue(true)
        } else if (
          opts?.autoResume &&
          !MIGRATION_TERMINAL_PHASES.has(final.phase) &&
          hasPublishableWork(final)
        ) {
          // The read-only reconcile revealed publishable work — park it behind the toast.
          setPendingContinue(true)
        }
      } finally {
        runningRef.current = false
        onRunningChange?.(false)
      }
    },
    [createSteps, onCompleted, onRunningChange],
  )

  // Run the registry address update, then start the parked fund machine on success. Failure sets
  // the account-keyed pending marker and shows the retry affordance — funds never move against a
  // record that may still point elsewhere, and the update never turns a migration `failed`.
  const runAddressUpdate = useCallback(async () => {
    const proceed = () => {
      const pending = pendingStartRef.current
      pendingStartRef.current = null
      if (pending) {
        setRecord(pending)
        void drive(pending)
      }
    }
    if (!updateRegistryAddress || !account) {
      // No update possible (deps not ready) — the exit's fail-closed recipient gate still guards.
      setAddressUpdate(null)
      proceed()
      return
    }
    await runInFlowAddressUpdate({
      account,
      update: updateRegistryAddress,
      onPhase: setAddressUpdate,
    })
    if (!(await isAddressUpdatePending(account))) proceed()
  }, [updateRegistryAddress, account, drive])

  // `awaitingExecution` rests: everything publishable is published and the next move belongs to
  // a relayer, so advanceMigration yields instead of spinning. Nothing else would ever re-enter
  // the machine, so re-drive on the same triggers the paylink reconciler uses. No timer — a
  // resting migration must not keep the app awake waiting on someone else's transaction.
  const recordRef = useRef(record)
  useEffect(() => {
    recordRef.current = record
  }, [record])

  // Any non-terminal record, not just a resting one: `createSteps` returns null until the
  // wallet, tag, and manifest tuple all resolve, and a start tapped before then leaves a
  // record parked at its opening phase with nothing scheduled to pick it up. `drive` is
  // re-created when those deps land, so this effect re-runs and resumes it. Signature-bearing
  // phases park behind "Confirm to finish" instead of driving — no surprise passkeys.
  const redrive = useCallback(() => {
    const action = redriveAction(recordRef.current, runningRef.current)
    if (action === "drive") void drive(recordRef.current!, { autoResume: true })
    else if (action === "park") setPendingContinue(true)
  }, [drive])

  useEffect(() => {
    const sub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (status === "active") redrive()
    })
    redrive()
    return () => sub.remove()
  }, [redrive])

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
      recordRef.current = existing
      redrive()
    })()
    return () => {
      cancelled = true
    }
  }, [redrive])

  // Re-surface the pending affordance on a fresh launch when a prior in-flow update didn't land.
  // The marker only ever exists post-migration, so its presence alone justifies showing it.
  useEffect(() => {
    if (!account) return
    let cancelled = false
    void (async () => {
      if (!cancelled && (await isAddressUpdatePending(account)))
        setAddressUpdate("addressUpdatePending")
    })()
    return () => {
      cancelled = true
    }
  }, [account])

  // Signing sub-state for the toast. `provingProgress` is a global singleton shared by every
  // WebAuthn flow, so gate on this provider's run actually executing (mirrors useWithdrawFlow).
  useEffect(() => {
    const onStart = () => {
      if (runningRef.current) setSigning(true)
    }
    const onEnd = () => setSigning(false)
    provingProgress.on("signing-start", onStart)
    provingProgress.on("signing-end", onEnd)
    provingProgress.on("reset", onEnd)
    return () => {
      provingProgress.off("signing-start", onStart)
      provingProgress.off("signing-end", onEnd)
      provingProgress.off("reset", onEnd)
    }
  }, [])

  // The "Confirm to finish" tap — the user is now in-flow, so passkeys may present directly.
  const continueRun = useCallback(() => {
    setPendingContinue(false)
    const current = recordRef.current
    if (current && !MIGRATION_TERMINAL_PHASES.has(current.phase)) void drive(current)
  }, [drive])

  const startMigration = useCallback(() => {
    if (frozenVersion == null) return
    if (record && !MIGRATION_TERMINAL_PHASES.has(record.phase)) {
      void drive(record) // already in flight — resume rather than restart
      return
    }
    // Address binding comes first: park the fresh record behind the explainer card — the fund
    // machine starts only after the registry record names this wallet's v5 address.
    pendingStartRef.current = newMigrationRecord(`mig_${Date.now()}`, frozenVersion, Date.now())
    setAddressUpdate("addressUpdatePrompt")
  }, [frozenVersion, record, drive])

  const retry = useCallback(() => {
    // The pre-sign prompt and a pending address-update both run the update; a parked fresh
    // migration starts once it succeeds. A failed record owns retry — its Resume rewinds the
    // migration; the pending marker re-surfaces the address affordance later.
    if (
      addressUpdate === "addressUpdatePrompt" ||
      (addressUpdate === "addressUpdatePending" && (record == null || record.phase === "done"))
    ) {
      void runAddressUpdate()
      return
    }
    // Rewind to the phase that threw — driving a terminal "failed" record is a no-op. Set the
    // rewound record into state so the modal flips back to the in-flight card immediately;
    // advanceMigration's first persist can be minutes away.
    if (record) {
      const rewound = retryMigrationRecord(record)
      setRecord(rewound)
      void drive(rewound)
    }
  }, [addressUpdate, runAddressUpdate, record, drive])

  const dismiss = useCallback(() => {
    // Hides the overlay; the pending marker persists so the self-heal/next launch still retries.
    pendingStartRef.current = null
    setRecord(null)
    setAddressUpdate(null)
    setPendingContinue(false)
  }, [])

  // Memoized so detection's 60s re-poll (a fresh `detectionCta` render with unchanged values)
  // doesn't hand every consumer a new context reference. `pendingStartRef` changes always ride a
  // state update (start/proceed/dismiss), so reading it here stays fresh.
  const surface = useMemo(
    () =>
      deriveMigrationSurface({
        cta: detectionCta,
        recordPhase: record?.phase ?? null,
        addressUpdate,
        parkedStart: pendingStartRef.current != null,
        pendingContinue,
        signing,
      }),
    [detectionCta, record, addressUpdate, pendingContinue, signing],
  )

  const recheck = recheckDetection ?? noop
  const value: MigrationFlowValue = useMemo(
    () => ({
      // The address-update sub-state overlays the record's phase (which is `done` while it runs).
      phase: addressUpdate ?? record?.phase ?? "idle",
      // R13: the record's amount is raw base units; format once, at this UI boundary.
      amount: formatMigrationAmount(record?.amount, TOKEN_DECIMALS),
      residualCount: record?.residuals?.length ?? 0,
      error: record?.error ?? "",
      surface,
      continueRun,
      recheck,
      startMigration,
      retry,
      dismiss,
    }),
    [addressUpdate, record, surface, continueRun, recheck, startMigration, retry, dismiss],
  )

  return <MigrationFlowContext.Provider value={value}>{children}</MigrationFlowContext.Provider>
}
