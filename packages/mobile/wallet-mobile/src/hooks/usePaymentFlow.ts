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

// "handed-off" (U1 async-send): tap-Confirm has done the synchronous setup
// (synth row written, sendToken dispatched without await) and the loading
// overlay should dismiss right now. The SwiftUI confirm screen treats this
// identically to "success" for dismissal purposes — no confetti, just close —
// because the row is now visible in the activity tab and the user navigates
// there to watch the live stage feed.
export type FlowStep = "amount" | "confirm" | "sending" | "handed-off" | "success" | "failed"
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
  // Caller constructs `ParkedProveInputs` with already-resolved `AztecAddress`
  // values; here we have the SDK-friendly string form. We type-assert via
  // `as unknown as ParkedProveInputs['recipient']` because the wallet only
  // calls `.toString()` on the address — it never inspects the runtime
  // class. Tests use the same shape.
  const decimals = usdcAsset?.decimals ?? 6
  const amountUnits = BigInt(Math.round(numericAmount * 10 ** decimals))
  return {
    recipient: recipient as unknown as ParkedProveInputs["recipient"],
    amount: amountUnits,
    assetAddress: usdcAsset.address as unknown as ParkedProveInputs["assetAddress"],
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
 * U8 additions: the off-chain Cancel surface (R26/R27). When `wallet` is
 * supplied, `cancel()` calls `wallet.suspendCurrentProve(...)` to park the
 * in-flight prove and routes the user back to the originating input step.
 * Re-tap Confirm with identical inputs reuses the parked prove (instant
 * submit through the wallet's parked-fast-path); re-tap with any input
 * change discards parked + starts fresh. Walk-away (focus-blur, AppState
 * background ≥60s, full unmount) discards. The hook also exposes a
 * `parkedSendButtonState` derived from the parked-prove status and the
 * input-equivalence pre-check for the SwiftUI Send button.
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
   * User-facing Cancel tap during proving (R26/R27).
   *
   * - With `wallet` injected: tries `wallet.suspendCurrentProve(...)`. On
   *   `'parked'`, the hook navigates back to the originating step after a
   *   pill-dwell delay (~600ms, matching U9 overlay auto-dismiss) and
   *   leaves all input fields intact. On `'too-late'`, surfaces a toast
   *   ("Payment already sent — view it in Activity") and dismisses to home.
   *   On `'no-active-prove'`, defensive no-op.
   * - Without `wallet`: falls back to the pre-U8 cancel semantics (clears
   *   all fields, drops to `'amount'`).
   */
  const cancel = useCallback(() => {
    if (!wallet) {
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setFlowContact(null)
      return
    }

    // H2 (cancel-tx review): compute the suspend-stored fingerprint via the
    // wallet's canonical encoding (`ObsidionWallet.computeInputFingerprint`)
    // so a later `matchesParkedProve` pre-check can actually find a match
    // when the user re-confirms with the same inputs. Prior code used a
    // free-form `usePaymentFlow:${tag}:${amount}` string here while the
    // matcher hashed structured `ParkedProveInputs` — guaranteed mismatch.
    //
    // The candidate inputs are derived inline here (rather than depending
    // on the `candidateInputs` memo declared later in the function body)
    // so the closure has no TDZ reference. If the structured inputs aren't
    // computable (e.g. missing recipient), fall back to the legacy free-form
    // fingerprint — `matchesParkedProve` returns `false` for that case
    // anyway because the equivalent memo also returns null.
    const candidate = buildParkedProveInputsCandidate({
      flowContact,
      usdcAsset,
      enteredAmount,
    })
    const inputFingerprint =
      candidate !== null
        ? ObsidionWallet.computeInputFingerprint(candidate)
        : `usePaymentFlow:${flowContact?.tag ?? ""}:${enteredAmount}`
    const result = wallet.suspendCurrentProve({
      // U8 owns only the regular send path (amount step). Paylink + withdraw
      // wiring lands in follow-ups; their `originatingStep` values are
      // already enumerated above so call sites can extend without changing
      // the hook surface.
      inputFingerprint,
    })

    if (result.phase === "parked") {
      suspendedAtRef.current = Date.now()
      // Pill-dwell delay matches U9 overlay auto-dismiss animation timing.
      // Hold the sending screen for 600ms then return to the originating
      // input step WITHOUT clearing input fields — the user re-confirms
      // with the same values and the parked prove fast-path engages.
      setTimeout(() => {
        setFlowStep(originatingStep === "amount" ? "amount" : "amount")
      }, 600)
    } else if (result.phase === "too-late") {
      Alert.alert("Payment sent", "Payment already sent — view it in Activity")
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setFlowContact(null)
    }
    // 'no-active-prove' → defensive no-op.
  }, [wallet, flowContact, enteredAmount, originatingStep, usdcAsset])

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

  // ─── Send pipeline (U1 async-send) ──────────────────────────────────────
  //
  // Synchronous-ish setup at Confirm tap: mint op id, write a synth Pending
  // row to TransactionStorage, dispatch sendToken WITHOUT await, hand off the
  // UI by transitioning to "handed-off" so SwiftUI dismisses the confirm
  // screen immediately. The .then/.catch chain runs in the background and
  // patches the row through its terminal state — the user watches the live
  // stage feed in the activity-tab detail sheet.

  const handleConfirmSend = useCallback(async () => {
    if (!usdcAsset || !obsidionAccount || !tokenService || !flowContact) {
      Alert.alert("Error", "Account, token, or token service not available")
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

      // Hand off — SwiftUI dismisses the confirm screen.
      setFlowStep("handed-off")
      onSendComplete()

      const tokenSDK: TokenSDK = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
      }

      // Detached pipeline. Note: NO `await` on the outer sendToken call. The
      // returned promise is consumed by `.then`/`.catch`; React unmount of
      // this hook does not cancel the in-flight wallet work.
      // `submittedTxHash` is captured in the .then closure so the .catch can
      // consult TxRaceStorage when txPromise rejects with a dropped-original
      // — that drop is the EXPECTED outcome of a successful cancel/speedup
      // race and must not surface as a LogBox error or FAILED writeback.
      let submittedTxHash: string | undefined
      void sendToken(tokenSDK, recipientAddress, enteredAmount, { operationId })
        .then(async (result) => {
          if (!result) {
            // sendToken returned null — front-core swallowed the error already.
            // The wallet's outer catch will have emitted `cancelled-local` (if
            // AbortError) or the row stays Pending until the lifecycle loop
            // sees a terminal status. Defensively mark FAILED here so a row
            // with no stage progress doesn't linger forever.
            if (queueId) {
              transactionService.completeTransaction(
                queueId,
                QueueStatus.FAILED,
                "Send returned no result",
              )
            }
            return
          }

          const txHash = await result.txHash
          submittedTxHash = txHash
          if (txHash && queueId) {
            await transactionService.patchTxHashForQueue(queueId, txHash)
          }

          await result.txPromise

          if (SENDER_DISCOVERY_URL && resolveResult.taggingPublicKey) {
            const myAddress = obsidionAccount.getAddress()!.toString()
            announceTransfer(
              myAddress,
              recipientAddress,
              resolveResult.taggingPublicKey,
              SENDER_DISCOVERY_URL,
            ).catch((err) => console.warn("[SenderDiscovery] Announcement failed:", err))
          }

          // Race-aware SUCCESS gate: if the user triggered Cancel/Speed-Up
          // while this send was in flight, skip the eager terminal write
          // and let TxLifecycleService own the final classification.
          // Without this gate the row briefly flips to "successful" before
          // the race classifier writes "cancelled" / "replaced" — visible
          // as a misleading SUCCESS flash. Mirror the `.catch` race-aware
          // suppression but cover BOTH the persisted-race and the
          // in-prep claim (the prove takes ~12-15s before `startRace`
          // persists the TxRaceRecord; the claim covers that gap).
          const raceRecord = txHash ? safeGetRaceRecord(txHash) : null
          const raceInPrep = txHash ? safeIsRaceInPrep(txHash) : false
          if (raceRecord || raceInPrep) {
            console.log(
              "[usePaymentFlow] Send pipeline resolved while race active — skipping eager SUCCESS write, leaving terminal to TxLifecycleService",
              { txHash, kind: raceRecord?.kind, raceInPrep },
            )
            // Still refresh background state — balance / transaction list
            // should reflect whatever the race classifier eventually writes.
            refreshTransactions()
            return
          }
          if (queueId) {
            transactionService.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
          }
          // Background refresh — balance / transaction list pick up the new state.
          refreshTransactions()
        })
        .catch((error: unknown) => {
          // AbortError is the expected outcome of `wallet.requestLocalCancel()`
          // — the user tapped Cancel and the prover's `checkAbort` rejected
          // the prove. The cancel router already wrote CANCELLED to the
          // synth row via `cancelPreSubmitByQueueId`, so there's nothing
          // for this catch to do. Log at debug level so the console isn't
          // polluted with a fake "error" on every cancel.
          const isAbort =
            error instanceof Error &&
            (error.name === "AbortError" || error.message === "AbortError")
          if (isAbort) {
            console.log("[usePaymentFlow] Send aborted by user cancel")
            return
          }
          // Race-driven drop: when the user fired a cancel/speedup, the
          // cancel/speedup leg can win, the original gets dropped from the
          // mempool, and `result.txPromise` rejects. TxLifecycleService owns
          // the terminal write for that race (mined-as-replacement or
          // cancelled-local) and the row will flip to "Cancelled" / "Replaced"
          // through the normal lifecycle. From the user's perspective this is
          // a successful outcome — log at debug level and skip the FAILED
          // writeback so we don't race the lifecycle terminal.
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
            "Async send pipeline error:",
            error instanceof Error ? error.message : error,
            error instanceof Error ? error.stack : "",
          )
          // The wallet's outer catch already emits `cancelled-local` for
          // AbortError + `emitReset` for other errors and the cancel router
          // owns the CANCELLED writeback for pre-submit cancels. For any
          // remaining error path, fall through to FAILED — the monotonicity
          // guard in TransactionStorage prevents this from clobbering an
          // explicit CANCELLED that landed first.
          if (queueId) {
            transactionService.completeTransaction(
              queueId,
              QueueStatus.FAILED,
              error instanceof Error ? error.message : "Unknown error",
            )
          }
        })
    } catch (error) {
      // Pre-handoff failure (startTrackingTx, tag resolve, recordPreSubmitSendRow).
      // Confirm screen is still mounted, so failed-state UI applies.
      console.error(
        "Send transaction setup error:",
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

  const amountFlowProps = {
    mode: flowMode,
    step: flowStep,
    balance,
    errorMessage: flowError,
    provingStage,
    provingElapsed,
    successTitle: successCopy.title,
    successSubtitle: successCopy.subtitle,
    onAmountEntered,
    onConfirmTap,
    onCancelConfirm,
    onRetry,
    onDone,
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
