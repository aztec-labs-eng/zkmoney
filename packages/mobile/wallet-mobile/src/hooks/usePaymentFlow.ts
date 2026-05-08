import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, AppState, type AppStateStatus } from "react-native"
import { useFocusEffect } from "expo-router"
import {
  TransactionService,
  TxRaceStorage,
  TxLifecycleService,
  getEstTime,
  ASSET_CONSTANTS,
  type TagService,
  type Token as TokenSDK,
} from "@obsidion/front-core"
import {
  QueueStatus,
  ContractService,
  ObsidionWallet,
  nextOperationId,
  SubmittedPendingRecordPersistError,
  type ParkedProveInputs,
} from "@obsidion/sdk"
import {
  ProvingStage,
  provingProgress,
  type ParkedProveStatus as ParkedProveStatusEvent,
} from "@obsidion/proving-progress"

import { SENDER_DISCOVERY_URL } from "../config"
import { announceTransfer } from "../utils/senderDiscovery"
import type { SelectedContact } from "../utils/paymentsChat"
import type { PaymentRequest } from "../utils/requestStorage"

// "handed-off" (U1 cancel-refactor): the wallet's `result.txHash` has resolved
// (post-submit + post-persist), so the modal can dismiss to home; the activity
// row already exists and tracks mining via the polling loop.
//
// "cleaning-up" (U1 cancel-refactor): the user tapped Cancel during proving;
// the abort signal fired and the storage CANCELLED writeback succeeded, but
// BB native is still finishing the discarded prove. The modal stays mounted
// with Confirm disabled + "Cancelling…" copy until the wallet's
// `withProvingScope` finally clears the operation context — at that point we
// can navigate back to the originating step without `LocalProvingInFlight`.
export type FlowStep =
  | "amount"
  | "confirm"
  | "sending"
  | "cleaning-up"
  | "handed-off"
  | "success"
  | "failed"
export type FlowMode = "send" | "request"

/**
 * Originating step the user was on when they tapped Confirm. Re-used by the
 * cancel/suspend branch (R26/R27) to navigate back to the EXACT input screen
 * the user was on without clearing any entered fields. Today only `'amount'`
 * is wired; the full set is enumerated to keep U8's contract stable for the
 * paylink/withdraw integrations that follow.
 */
export type OriginatingStep = "amount" | "paylink-recipient" | "withdraw-amount"

/**
 * Send-button derived state surfaced to the SwiftUI input screen. Computed
 * from the wallet's parked-prove status + the hook's `isParkedMatch`
 * pre-check. SwiftUI binds directly to this object — no extra logic in the
 * native side.
 */
export interface ParkedSendButtonState {
  label: string
  disabled: boolean
  spinner: boolean
  /** Inline error copy for `parkedProveStatus === 'failed'`. */
  failedReason?: string
}

interface AddOutgoingArgs {
  contactTag: string
  amount: number
  asset: string
}

/**
 * H2 (cancel-tx review): pure helper used by both `cancel` and the
 * `candidateInputs` memo to derive the canonical `ParkedProveInputs`
 * shape from the current input-screen state. Kept at module scope so
 * the `cancel` callback can call it without referencing the later memo
 * (avoiding a TDZ on the `const candidateInputs`).
 */
function buildParkedProveInputsCandidate(args: {
  flowContact: SelectedContact | null
  usdcAsset: any
  enteredAmount: string
}): ParkedProveInputs | null {
  const { flowContact, usdcAsset, enteredAmount } = args
  if (!flowContact || !usdcAsset) return null
  const recipient = flowContact.address
  if (!recipient) return null
  const numericAmount = Number(enteredAmount)
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) return null
  // Caller constructs `ParkedSendInputs` with already-resolved `AztecAddress`
  // values; here we have the SDK-friendly string form. The wallet only calls
  // `.toString()` on the address — it never inspects the runtime class —
  // so a type assertion is safe. Tests use the same shape.
  const decimals = usdcAsset?.decimals ?? 6
  const amountUnits = BigInt(Math.round(numericAmount * 10 ** decimals))
  type SendInputs = Extract<ParkedProveInputs, { kind: "send" }>
  return {
    kind: "send",
    recipient: recipient as unknown as SendInputs["recipient"],
    amount: amountUnits,
    assetAddress: usdcAsset.address as unknown as SendInputs["assetAddress"],
    feeMethodKind: "zkapp-attest",
  }
}

// Defensive read of the TxRaceStorage singleton — `.get()` throws if the
// store hasn't been bootstrapped yet, and any read-time error must not turn
// into a duplicate LogBox toast on top of the original send failure.
function safeGetRaceRecord(txHash: string) {
  try {
    return TxRaceStorage.get().get(txHash)
  } catch {
    return null
  }
}

// Defensive read of the TxLifecycleService race-in-prep claim. Returns
// `false` when the singleton hasn't been bootstrapped yet (boot races,
// tests). Used by the `.then` SUCCESS write to skip the eager terminal
// when a Cancel/Speed-Up prove is in flight for this hash but hasn't yet
// persisted a TxRaceRecord — closes the SUCCESS-flicker window
// described on `TxLifecycleService.racesInPrep`.
function safeIsRaceInPrep(txHash: string): boolean {
  try {
    return TxLifecycleService.getInstance().isRaceInPrep(txHash)
  } catch {
    return false
  }
}

// Loose-typed inputs that come from front-core hooks. We do not retype the
// full surface here — that's front-core's job — and the implementation only
// reads a few fields. Keep `any` so this hook tracks upstream changes without
// drift.
interface UsePaymentFlowArgs {
  obsidionAccount: { getAddress: () => unknown } | null | undefined
  usdcAsset: any
  tokenService: any
  sendToken: (
    token: TokenSDK,
    recipient: string,
    amount: string,
    opts?: { operationId?: string },
  ) => Promise<{ txHash: Promise<string>; txPromise: Promise<unknown> } | null | undefined>
  rollupAddress: string | null | undefined
  tagService: TagService
  refreshTransactions: () => void
  loadAssets: (args: any) => unknown
  addOutgoingRequest: (args: AddOutgoingArgs) => Promise<PaymentRequest>
  onSendComplete: () => void
  onRequestComplete: () => void
  /**
   * Wallet handle for the Cancel + Speed Up off-chain surface (R26/R27).
   * Optional so call sites that haven't yet wired the wallet through can
   * still construct the hook — the off-chain cancel surface is then a no-op
   * (parkedProveStatus stays `'none'`, send button is always enabled).
   */
  wallet?: Pick<
    ObsidionWallet,
    | "suspendCurrentProve"
    | "discardParkedProve"
    | "parkedProveStatus"
    | "matchesParkedProve"
    | "markParkedProveFailed"
    | "requestLocalCancel"
  >
}

/**
 * Owns the contact send/request flow: amount/confirm/sending/success/failed
 * state machine, the verbatim send pipeline (`TransactionService` →
 * `sendToken` → `recordTransaction` → `txPromise` →
 * `provingProgress.emitStageComplete("mining")` → `announceTransfer` →
 * `completeTransaction`), the proving-progress subscription, and the
 * `addOutgoing` request pipeline.
 *
 * Overlay visibility (whether the amount-flow native view is visible or
 * hidden) stays page-owned via `useOverlayVisibility`. The page is
 * responsible for flipping `setAmountFlowVisible(true)` immediately after
 * calling `startAmount` / `startConfirm`, and for wiring its own `onBack`
 * handler that calls `cancel()` plus the overlay flip.
 *
 * U2 cancel-refactor: the off-chain Cancel surface (R26/R27). When `wallet`
 * is supplied, `cancel()` calls `wallet.requestLocalCancel(...)` to abort
 * the in-flight prove (cooperative AbortError at JSI await points; BB
 * native drains in background and the resulting proof is discarded). On
 * `'aborted-local'`, the synth row is written CANCELLED via the cross-
 * store router, the modal transitions through `cleaning-up` (gated on
 * `operation-context-change`), and the cleaning-up release effect
 * unconditionally sets `flowStep = "amount"` so the user can re-enter
 * inputs and retry. On `'too-late'` (the wallet is inside
 * `aztecNode.sendTx` already), the row is left at MINING and the modal
 * dismisses to home — corrupting the row to CANCELLED would mis-classify
 * a successful submit. Walk-away (focus-blur, AppState background, full
 * unmount) is treated as an abort intent. Replaces the prior
 * `suspendCurrentProve`/parked-fast-path semantics; there is no longer a
 * `parkedSendButtonState` surface.
 */
export function usePaymentFlow({
  obsidionAccount,
  usdcAsset,
  tokenService,
  sendToken,
  rollupAddress,
  tagService,
  refreshTransactions,
  loadAssets,
  addOutgoingRequest,
  onSendComplete,
  onRequestComplete,
  wallet,
}: UsePaymentFlowArgs) {
  const [flowMode, setFlowMode] = useState<FlowMode>("send")
  const [flowStep, setFlowStep] = useState<FlowStep>("amount")
  const [enteredAmount, setEnteredAmount] = useState("")
  const [flowError, setFlowError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const [flowContact, setFlowContact] = useState<SelectedContact | null>(null)

  // ─── Parked-prove state (U8) ─────────────────────────────────────────────
  //
  // `parkedProveStatus` mirrors the wallet's slot status; updated via the
  // `parked-prove-status` event subscription. `originatingStep` records
  // which input screen the user was on when they tapped Confirm so cancel
  // navigation can round-trip without clearing fields.
  const [parkedProveStatus, setParkedProveStatus] =
    useState<ParkedProveStatusEvent>("none")
  const [originatingStep, setOriginatingStep] = useState<OriginatingStep>("amount")
  /** Wall-clock ms the parked prove was suspended at (for the resume watchdog). */
  const suspendedAtRef = useRef<number | null>(null)
  /** Wall-clock ms the app was last backgrounded (for the elapsed-time discard). */
  const backgroundedAtRef = useRef<number | null>(null)

  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // ─── In-flow Cancel refs (U1 cancel-refactor) ────────────────────────────
  //
  // `confirmInFlightRef`: synchronous double-tap guard at the entry of
  // `handleConfirmSend`. A second tap within the same React tick sees `true`
  // and returns immediately. Reset on every terminal path (txHash resolves,
  // catch fires, cancel succeeds).
  //
  // `confirmContextRef`: captures `{ queueId, operationId }` minted at the
  // top of `handleConfirmSend` so `cancel()` can read them after the modal
  // teardown. Mirrors the `pendingDraftRef` shape in `useWithdrawFlow`.
  const confirmInFlightRef = useRef<boolean>(false)
  const confirmContextRef = useRef<{ queueId: string; operationId: string } | null>(null)

  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
    }

    const handleStageComplete = ({ stage }: { stage: string }) => {
      if (stage === ProvingStage.Mining) {
        setProvingStage("")
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      }
    }

    const handleReset = () => {
      setProvingStage("")
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])

  // ─── Parked-prove subscription (U8) ───────────────────────────────────────
  useEffect(() => {
    const handleParkedStatus = ({ status }: { status: ParkedProveStatusEvent }) => {
      setParkedProveStatus(status)
      if (status === "none") {
        suspendedAtRef.current = null
      }
    }
    provingProgress.on("parked-prove-status", handleParkedStatus)
    return () => {
      provingProgress.off("parked-prove-status", handleParkedStatus)
    }
  }, [])

  // ─── Cleaning-up state release (U1 cancel-refactor) ───────────────────────
  //
  // After a successful cancel writeback, the modal sits in `flowStep =
  // "cleaning-up"` with Confirm disabled. BB native finishes the discarded
  // prove in the background; when `withProvingScope`'s finally fires, the
  // operation context clears and we navigate back to `flowStep = "amount"`
  // with input fields preserved. Without this gate, a re-tap of Confirm
  // during the BB-still-running window would throw `LocalProvingInFlight`.
  useEffect(() => {
    if (flowStep !== "cleaning-up") return
    const releaseToAmount = () => {
      // Reset inflight refs so a subsequent Confirm tap can re-arm.
      confirmInFlightRef.current = false
      confirmContextRef.current = null
      setFlowStep("amount")
    }
    // Immediate-clear race: the context may have cleared between when
    // `cancel()` set the step and when this effect ran. Check synchronously
    // before subscribing to avoid hanging in cleaning-up forever.
    if (provingProgress.getCurrentOperationContext() === undefined) {
      releaseToAmount()
      return
    }
    const handleContextChange = (ev: { context: unknown }) => {
      if (ev.context === undefined) {
        releaseToAmount()
      }
    }
    provingProgress.on("operation-context-change", handleContextChange)
    return () => {
      provingProgress.off("operation-context-change", handleContextChange)
    }
  }, [flowStep])

  // ─── Imperative API ──────────────────────────────────────────────────────

  const startAmount = useCallback(
    ({ mode, contact }: { mode: FlowMode; contact: SelectedContact }) => {
      setFlowMode(mode)
      setFlowContact(contact)
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setOriginatingStep("amount")
    },
    [],
  )

  const startConfirm = useCallback(
    ({
      mode,
      contact,
      amount,
    }: {
      mode: FlowMode
      contact: SelectedContact
      amount: string
    }) => {
      setFlowMode(mode)
      setFlowContact(contact)
      setEnteredAmount(amount)
      setFlowStep("confirm")
      setFlowError("")
      setOriginatingStep("amount")
    },
    [],
  )

  /**
   * User-facing Cancel tap during proving (U1 cancel-refactor — abort, not park).
   *
   * Switched from `wallet.suspendCurrentProve` (park-for-re-tap) to
   * `wallet.requestLocalCancel` (abort-and-discard). The wallet's BB native
   * prove keeps running until completion — abort is cooperative at JSI await
   * points in simulator + witgen, plus `withProvingScope`'s `throwIfCancelled`
   * seams. The result is discarded by the wallet's scope finally.
   *
   * Phase branches:
   * - `'aborted-local'` → abort fired during sim/witgen/proving. Write
   *   CANCELLED to the synth row via the cross-store router; emit terminal
   *   state; transition to `cleaning-up` and wait for BB drain (operation-
   *   context-change subscription releases us back to `amount`). On router
   *   write failure: `flowStep = "failed"` with `failureKind = "cancel-failed"`
   *   so the user can retry from the failed-state modal.
   * - `'too-late'` → ctx.submitStarted=true (we're inside `aztecNode.sendTx`
   *   or `persistPendingRecord`). Tx is on-chain or about to be; corrupting
   *   the row to CANCELLED would mis-classify a successful tx. Surface alert
   *   + dismiss to home.
   * - `'no-active-prove'` → context already cleared (post-finally microsecond
   *   window). Defensive no-op; modal will dismiss naturally as `txHash`
   *   resolves OR the failure path fires.
   * - `'suspended-no-op'` → not reachable (we no longer call
   *   `suspendCurrentProve`). Defensive no-op.
   *
   * Without `wallet`: falls back to the pre-U8 cancel semantics (clears
   * all fields, drops to `'amount'`).
   */
  const cancel = useCallback(() => {
    if (!wallet) {
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setFlowContact(null)
      return
    }

    const ctx = confirmContextRef.current
    const result = wallet.requestLocalCancel()

    if (result.phase === "aborted-local") {
      if (!ctx) {
        // Defensive: abort fired but we have no captured context. Clear UI;
        // wallet's outer catch will eventually emit `cancelled-local` and
        // the polling loop will catch up. Skip the storage writeback.
        setFlowStep("cleaning-up")
        return
      }
      // Storage CANCELLED writeback. The wallet's outer catch only emits
      // the terminal-state event — it does NOT write storage. So this call
      // is the authoritative writer.
      //
      // Frontend-races round-1 SHOULD-FIX: flip to `cleaning-up`
      // synchronously BEFORE awaiting the writeback. The Cancel button in
      // ContactConfirmationSheet is rendered only by SheetState `.sending`
      // (and disabled by `interactiveDismissDisabled` during cleaning-up),
      // so the synchronous transition closes the re-tap window where a
      // second Cancel tap could fire `requestLocalCancel` again during the
      // ~tens of ms of AsyncStorage write latency.
      setFlowStep("cleaning-up")
      // Smoke-feedback round-3 SHOULD-FIX (Codex): emit the phased
      // terminal-state event SYNCHRONOUSLY so the dedupe in
      // `provingProgress.emitTerminalState` registers our `phase:
      // "pre-submit"` shape before the wallet's outer-catch fires its own
      // `cancelled-local` emit (without `phase`). Without this, during
      // fast aborts (sim/witgen), the wallet's emit wins the dedupe and
      // subscribers keying on `phase: "pre-submit"` see the
      // less-specific event.
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "send",
        operationId: ctx.operationId,
        phase: "pre-submit",
      })
      const lifecycle = TxLifecycleService.getInstance()
      void lifecycle
        .cancelPreSubmitByQueueId(ctx.queueId)
        .then(() => {
          // Already in `cleaning-up`; the operation-context-change effect
          // releases back to `amount` when BB drains. Phased terminal
          // event already emitted synchronously above.
        })
        .catch((err) => {
          console.warn(
            "[usePaymentFlow] cancelPreSubmitByQueueId failed; staying in failed-cancel state for user retry:",
            err,
          )
          // "Cancel failed" prefix triggers the `cancel-failed` failureKind
          // discriminator on the SwiftUI side, surfacing the "Retry cancel" CTA.
          setFlowError(
            `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
          )
          setFlowStep("failed")
        })
      return
    }

    if (result.phase === "too-late") {
      Alert.alert("Payment sent", "Payment already sent — view it in Activity")
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setFlowContact(null)
      return
    }

    // 'no-active-prove' / 'suspended-no-op' → defensive no-op.
  }, [wallet])

  // ─── Internal handlers wired into amountFlowProps ────────────────────────

  const onAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    setEnteredAmount(event.nativeEvent.amount)
    setFlowStep("confirm")
  }, [])

  const onCancelConfirm = useCallback(() => {
    setFlowStep("amount")
  }, [])

  const onRetry = useCallback(() => {
    setFlowStep("confirm")
    setFlowError("")
  }, [])

  // ─── Send pipeline (U1 cancel-refactor — modal mounted through proving) ──
  //
  // Modal stays mounted from Confirm tap through `result.txHash` resolution
  // (post-submit + post-persist). During the `"sending"` step, `cancel()`
  // can fire `wallet.requestLocalCancel()` to abort proving. After `txHash`
  // resolves, the modal transitions to `"handed-off"` and dismisses; the
  // remaining mining-wait + race-aware SUCCESS gate runs detached.
  //
  // Failure shape:
  // - `AbortError` (cancel) → swallowed; `cancel()` already wrote CANCELLED
  //   and put the modal in `cleaning-up`.
  // - `SubmittedPendingRecordPersistError` (tx submitted but persist failed)
  //   → distinct UX with copy "Submitted; tracking failed — View in Activity".
  // - Generic non-AbortError → flowStep = "failed" with the error message.

  const handleConfirmSend = useCallback(async () => {
    // U1: synchronous double-tap guard. Set BEFORE any state updates or awaits
    // so a second tap within the same React tick sees `true` and bails.
    if (confirmInFlightRef.current) return
    confirmInFlightRef.current = true

    if (!usdcAsset || !obsidionAccount || !tokenService || !flowContact) {
      Alert.alert("Error", "Account, token, or token service not available")
      confirmInFlightRef.current = false
      return
    }

    setFlowStep("sending")
    setFlowError("")

    // Mint op id BEFORE startTrackingTx + tag resolution so a double-tap path
    // can reason about identity by op id alone (round-3 NICE-TO-HAVE 1).
    const operationId = nextOperationId("send")
    const transactionService = TransactionService.getInstance()
    let queueId: string | undefined

    try {
      queueId = await transactionService.startTrackingTx(
        "send",
        await getEstTime(240000),
        tokenService,
      )

      // U1: capture {queueId, operationId} into ref so `cancel()` can read
      // them. Mirror of `pendingDraftRef` in `useWithdrawFlow`.
      confirmContextRef.current = { queueId, operationId }

      const resolveResult = await tagService.resolveL2(flowContact.tag, rollupAddress ?? "")
      if ("retired" in resolveResult) {
        Alert.alert(
          "Tag Changed",
          `@${flowContact.tag}.zk.money has been changed to @${resolveResult.successor}.zk.money. Please update your contact.`,
        )
        setFlowStep("failed")
        setFlowError("Recipient tag is no longer active")
        if (queueId) {
          transactionService.completeTransaction(
            queueId,
            QueueStatus.FAILED,
            "Recipient tag is no longer active",
          )
        }
        confirmInFlightRef.current = false
        confirmContextRef.current = null
        return
      }
      const recipientAddress = resolveResult.l2Address

      const tokenInTx = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
        logo: usdcAsset.logo,
        amount: parseFloat(enteredAmount),
        price: usdcAsset.price,
      }

      // Synth row MUST exist before sendToken dispatches so the bridge in
      // TxLifecycleService can route the wallet's synchronous stage events
      // (Simulating → … → Mining) back to this queueId. The bridge silently
      // drops events for unknown op ids, so a wrong order = lost stage feed.
      await transactionService.recordPreSubmitSendRow(queueId, operationId, {
        token: tokenInTx,
        recipient: recipientAddress,
      })

      const tokenSDK: TokenSDK = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
      }

      // U1: AWAIT sendToken so the modal stays mounted through prove + submit
      // + persist. `result.txHash` resolves AFTER `aztecNode.sendTx` AND
      // `persistPendingRecord` per the wallet's U8 refactor. AbortError /
      // SubmittedPendingRecordPersistError / generic errors all reach our
      // catch via `useTokenAction.sendToken`'s rethrow contract.
      const result = await sendToken(tokenSDK, recipientAddress, enteredAmount, {
        operationId,
      })

      if (!result) {
        // useTokenAction now throws on failure rather than returning undefined,
        // so this branch is defensive only. Treat as a generic FAILED.
        throw new Error("Send returned no result")
      }

      const txHash = await result.txHash

      if (txHash && queueId) {
        await transactionService.patchTxHashForQueue(queueId, txHash)
      }

      // ─── Hand off — SwiftUI dismisses the confirm sheet ─────────────────
      setFlowStep("handed-off")
      onSendComplete()
      confirmInFlightRef.current = false
      confirmContextRef.current = null

      // ─── Detached: mining wait + race-aware SUCCESS gate ────────────────
      //
      // The modal is dismissed; this continuation runs in the background. A
      // React unmount does not cancel the wallet's `result.txPromise`.
      const submittedTxHash = txHash
      void (async () => {
        try {
          await result.txPromise

          if (SENDER_DISCOVERY_URL && resolveResult.taggingPublicKey) {
            const myAddress = obsidionAccount.getAddress()!.toString()
            announceTransfer(
              myAddress,
              recipientAddress,
              resolveResult.taggingPublicKey,
              SENDER_DISCOVERY_URL,
            ).catch((err) =>
              console.warn("[SenderDiscovery] Announcement failed:", err),
            )
          }

          // Race-aware SUCCESS gate: if the user triggered Cancel/Speed-Up
          // while this send was in flight, skip the eager terminal write
          // and let TxLifecycleService own the final classification.
          const raceRecord = submittedTxHash
            ? safeGetRaceRecord(submittedTxHash)
            : null
          const raceInPrep = submittedTxHash
            ? safeIsRaceInPrep(submittedTxHash)
            : false
          if (raceRecord || raceInPrep) {
            console.log(
              "[usePaymentFlow] Send pipeline resolved while race active — skipping eager SUCCESS write, leaving terminal to TxLifecycleService",
              { txHash: submittedTxHash, kind: raceRecord?.kind, raceInPrep },
            )
            refreshTransactions()
            return
          }
          if (queueId) {
            transactionService.completeTransaction(
              queueId,
              QueueStatus.SUCCESS,
              submittedTxHash,
            )
          }
          refreshTransactions()
        } catch (error: unknown) {
          // Race-driven drop: cancel/speedup race won; original tx dropped.
          // TxLifecycleService owns the terminal write for that race; skip
          // the FAILED writeback so we don't race the lifecycle terminal.
          const raceRecord = submittedTxHash
            ? safeGetRaceRecord(submittedTxHash)
            : null
          if (raceRecord) {
            console.log(
              "[usePaymentFlow] Send pipeline rejected for tx with active race — leaving terminal write to TxLifecycleService",
              { txHash: submittedTxHash, kind: raceRecord.kind },
            )
            return
          }
          console.error(
            "Detached mining-wait error:",
            error instanceof Error ? error.message : error,
          )
          if (queueId) {
            transactionService.completeTransaction(
              queueId,
              QueueStatus.FAILED,
              error instanceof Error ? error.message : "Unknown error",
            )
          }
        }
      })()
    } catch (error) {
      // U1: AbortError early-return BEFORE the generic-failure path. The
      // cancel callback already moved the UI into `cleaning-up`; setting
      // `flowStep = "failed"` here would override it.
      const isAbort =
        error instanceof Error &&
        (error.name === "AbortError" || error.message === "AbortError")
      if (isAbort) {
        confirmInFlightRef.current = false
        // confirmContextRef is cleared by the cleaning-up→amount transition
        return
      }

      // U1: discriminate `SubmittedPendingRecordPersistError` from generic
      // failures. The tx is on-chain even though local tracking didn't land.
      const isPersistError = error instanceof SubmittedPendingRecordPersistError
      if (isPersistError) {
        console.error(
          "Send: tx submitted but pending-record persist failed:",
          error.message,
        )
        // Do NOT write FAILED — the tx is on-chain. The "Submitted; tracking
        // failed" prefix triggers the `submitted-tracking-failed` failureKind
        // on the SwiftUI side, surfacing the "View in Activity" CTA.
        setFlowError(`Submitted; tracking failed: ${error.cause.message}`)
        setFlowStep("failed")
        confirmInFlightRef.current = false
        confirmContextRef.current = null
        return
      }

      console.error(
        "Send transaction setup/submit error:",
        error instanceof Error ? error.message : error,
      )
      provingProgress.emitReset()
      if (queueId) {
        transactionService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
      }
      setFlowError(error instanceof Error ? error.message : "Unknown error")
      setFlowStep("failed")
      confirmInFlightRef.current = false
      confirmContextRef.current = null
    }
  }, [
    usdcAsset,
    obsidionAccount,
    tokenService,
    flowContact,
    enteredAmount,
    rollupAddress,
    sendToken,
    tagService,
    onSendComplete,
    refreshTransactions,
  ])

  const handleConfirmRequest = useCallback(async () => {
    if (!flowContact) return
    const amount = parseFloat(enteredAmount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setFlowStep("failed")
      setFlowError("Invalid amount")
      return
    }

    try {
      await addOutgoingRequest({
        contactTag: flowContact.tag,
        amount,
        asset: "USDC",
      })
      setFlowStep("success")
    } catch (err) {
      setFlowError(err instanceof Error ? err.message : "Could not save request")
      setFlowStep("failed")
    }
  }, [flowContact, enteredAmount, addOutgoingRequest])

  const onConfirmTap = useCallback(() => {
    if (flowMode === "send") {
      // Track the originating input step on first Confirm tap so cancel can
      // navigate back to the same screen with the user's values intact.
      setOriginatingStep("amount")
      handleConfirmSend()
    } else {
      handleConfirmRequest()
    }
  }, [flowMode, handleConfirmSend, handleConfirmRequest])

  // ─── onDone — runs the post-success cleanup, then fires the page callback

  const onDone = useCallback(async () => {
    if (flowMode === "send") {
      // Refresh balance + transactions before firing the page callback so the
      // page returns to a fresh state.
      refreshTransactions()
      const usdc = ASSET_CONSTANTS.USDC
      const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
      if (usdcAddr) {
        loadAssets({
          bypassLoadingCheck: true,
          tokensToUpdateBalance: [
            {
              address: usdcAddr.toString(),
              symbol: usdc.symbol,
              decimals: usdc.decimals,
              name: usdc.name,
            },
          ],
        })
      }
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowContact(null)
      onSendComplete()
    } else {
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowContact(null)
      onRequestComplete()
    }
  }, [flowMode, refreshTransactions, loadAssets, onSendComplete, onRequestComplete])

  // ─── Equivalence pre-check (U8 / R27) ────────────────────────────────────
  //
  // Pure, allocation-free. Recomputed on every input-relevant change but
  // delegates the actual fingerprint comparison to the wallet, which keeps
  // the hash logic in one place AND avoids re-allocating any fee method
  // (round-13 MUST-FIX #4). When inputs cannot be canonicalized into a
  // `ParkedProveInputs` (e.g. recipient unresolved), `isParkedMatch` is
  // false — the wallet's parked-fast-path uses its own canonical key at
  // submission time so a UI false-negative here is harmless.
  //
  // The actual derivation is hoisted into `buildParkedProveInputsCandidate`
  // (module-level pure helper) so `cancel` (declared earlier) can reuse the
  // same logic without TDZ-referencing this memo.
  const candidateInputs = useMemo<ParkedProveInputs | null>(() => {
    if (!wallet) return null
    return buildParkedProveInputsCandidate({ flowContact, usdcAsset, enteredAmount })
  }, [wallet, flowContact, usdcAsset, enteredAmount])

  const isParkedMatch = useMemo<boolean>(() => {
    if (!wallet || !candidateInputs) return false
    if (parkedProveStatus === "none") return false
    return wallet.matchesParkedProve(candidateInputs)
  }, [wallet, candidateInputs, parkedProveStatus])

  // ─── Walk-away discard (R26) ─────────────────────────────────────────────
  //
  // Three triggers:
  //   1. `useFocusEffect` cleanup — fires on screen blur (tab switch, parent
  //      route pop, etc). Catches the common "user moved off the user-input
  //      screen" case even when Expo Router keeps the screen mounted.
  //   2. AppState background → foreground with elapsed-time check ≥60s.
  //   3. Resume watchdog — pending state older than 90s on AppState 'active'
  //      → `markParkedProveFailed('resume-watchdog-timeout')`.
  //
  // Belt-and-suspenders `useEffect` cleanup on full unmount is provided by
  // the hook's lifetime (the wallet is captured in the closure; cleanup
  // fires the same discard path).
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (!wallet) return
        if (wallet.parkedProveStatus() !== "none") {
          wallet.discardParkedProve()
        }
      }
    }, [wallet]),
  )

  useEffect(() => {
    if (!wallet) return
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "background") {
        if (wallet.parkedProveStatus() !== "none") {
          backgroundedAtRef.current = Date.now()
        }
      } else if (next === "active") {
        const bgAt = backgroundedAtRef.current
        backgroundedAtRef.current = null

        if (wallet.parkedProveStatus() !== "none") {
          // (a) Discard if elapsed background time ≥60s. The elapsed-time
          //     check runs on foreground transition — does not depend on a
          //     suspended setTimeout firing (iOS suspends the JS thread).
          if (bgAt !== null && Date.now() - bgAt >= 60_000) {
            wallet.discardParkedProve()
            return
          }

          // (b) Resume watchdog: if still pending and the parked slot was
          //     suspended ≥90s ago, force-fail it. This recovers the UI
          //     from the pathological case where iOS killed the JS thread
          //     and the parked promise will never settle.
          const suspendedAt = suspendedAtRef.current
          if (
            wallet.parkedProveStatus() === "pending" &&
            suspendedAt !== null &&
            Date.now() - suspendedAt >= 90_000
          ) {
            wallet.markParkedProveFailed("resume-watchdog-timeout")
          }
        }
      }
    })
    return () => {
      subscription.remove()
    }
  }, [wallet])

  // Belt-and-suspenders: full unmount discards (covers genuine pop-to-home).
  useEffect(() => {
    return () => {
      if (!wallet) return
      if (wallet.parkedProveStatus() !== "none") {
        wallet.discardParkedProve()
      }
    }
  }, [wallet])

  // ─── Derived ─────────────────────────────────────────────────────────────

  const balance = useMemo(() => {
    const bal = (usdcAsset as any)?.balance
    if (typeof bal === "number") return bal
    if (typeof bal === "string") {
      const n = parseFloat(bal)
      return Number.isFinite(n) ? n : 0
    }
    return 0
  }, [usdcAsset])

  const successCopy = useMemo(() => {
    if (flowMode === "request") {
      return {
        title: "Request sent!",
        subtitle: `${flowContact?.name ?? "Your contact"} will see this in their chat.`,
      }
    }
    return {
      title: "Funds sent!",
      subtitle: "Transaction complete, the funds should arrive in seconds",
    }
  }, [flowMode, flowContact])

  /**
   * Send-button derivation (U8 / R27).
   *
   * Mapping (parkedProveStatus, isParkedMatch) → button state:
   *   none    , *      → Send / enabled
   *   pending , true   → "Holding your transaction…" / disabled / spinner
   *   pending , false  → Send / enabled (tap discards parked + starts fresh)
   *   ready   , true   → Send / enabled (tap reuses parked, instant submit)
   *   ready   , false  → Send / enabled (tap discards + starts fresh)
   *   failed  , *      → Send / enabled, failedReason populated
   */
  const parkedSendButtonState = useMemo<ParkedSendButtonState>(() => {
    if (parkedProveStatus === "none") {
      return { label: "Send", disabled: false, spinner: false }
    }
    if (parkedProveStatus === "pending" && isParkedMatch) {
      return {
        label: "Holding your transaction…",
        disabled: true,
        spinner: true,
      }
    }
    if (parkedProveStatus === "failed") {
      return {
        label: "Send",
        disabled: false,
        spinner: false,
        failedReason: "Last attempt failed",
      }
    }
    return { label: "Send", disabled: false, spinner: false }
  }, [parkedProveStatus, isParkedMatch])

  // U1 cancel-refactor: failureKind discriminator for the in-modal `.failed`
  // SheetState. Derived from the prefix of `flowError` set by `handleConfirmSend`
  // (or `cancel()` for the cancel-failed branch). Default "generic" → "Try again".
  const failureKind: "generic" | "submitted-tracking-failed" | "cancel-failed" =
    flowError.startsWith("Submitted; tracking failed")
      ? "submitted-tracking-failed"
      : flowError.startsWith("Cancel failed") || flowError.startsWith("[cancel-failed]")
        ? "cancel-failed"
        : "generic"

  // U1 cancel-refactor: "View in Activity" handler for the
  // submitted-tracking-failed failure UI. Dismisses the modal and routes
  // the user to the activity tab via the existing `onSendComplete` callback
  // (the page wrapper handles the navigation side).
  const onViewActivity = useCallback(() => {
    setFlowStep("amount")
    setFlowError("")
    setFlowContact(null)
    onSendComplete()
  }, [onSendComplete])

  // U1 cancel-refactor: "Retry cancel" handler for the cancel-failed failure
  // UI. Re-runs `cancelPreSubmitByQueueId` for the captured queueId.
  const onRetryCancel = useCallback(() => {
    const ctx = confirmContextRef.current
    if (!ctx) {
      // No captured context — fall through to amount step (the user can
      // re-tap Confirm to start a fresh flow).
      setFlowStep("amount")
      setFlowError("")
      return
    }
    const lifecycle = TxLifecycleService.getInstance()
    void lifecycle
      .cancelPreSubmitByQueueId(ctx.queueId)
      .then(() => {
        provingProgress.emitTerminalState({
          state: "cancelled-local",
          kind: "send",
          operationId: ctx.operationId,
          phase: "pre-submit",
        })
        setFlowStep("cleaning-up")
      })
      .catch((err) => {
        console.warn(
          "[usePaymentFlow] retry cancelPreSubmitByQueueId failed:",
          err,
        )
        setFlowError(err instanceof Error ? err.message : "Cancel failed")
        // Stay in failed state so the user can retry again.
      })
  }, [])

  const amountFlowProps = {
    mode: flowMode,
    step: flowStep,
    balance,
    errorMessage: flowError,
    provingStage,
    provingElapsed,
    failureKind,
    successTitle: successCopy.title,
    successSubtitle: successCopy.subtitle,
    onAmountEntered,
    onConfirmTap,
    onCancelConfirm,
    onRetry,
    onDone,
    onRequestLocalCancel: cancel,
    onViewActivity,
    onRetryCancel,
  }

  return {
    amountFlowProps,
    startAmount,
    startConfirm,
    cancel,
    // U8 surface — SwiftUI binds directly to these.
    parkedProveStatus,
    parkedSendButtonState,
    isParkedMatch,
    originatingStep,
  }
}
