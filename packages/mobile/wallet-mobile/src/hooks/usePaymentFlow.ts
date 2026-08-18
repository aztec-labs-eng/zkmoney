import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, AppState, type AppStateStatus } from "react-native"
import { useFocusEffect } from "expo-router"
import {
  TxLifecycleService,
  TransferBroadcaster,
  RequestBroadcaster,
  TxRaceStorage,
  getEstTime,
  resolveAssetConstants,
  type Token as TokenSDK,
} from "@obsidion/front-core"
import {
  QueueStatus,
  ContractService,
  Network,
  ObsidionWallet,
  nextOperationId,
  SubmittedPendingRecordPersistError,
  isPaylinkPreDispatchAbortError,
  type ParkedProveInputs,
} from "@obsidion/sdk"
import {
  ProvingStage,
  provingProgress,
  type ParkedProveStatus as ParkedProveStatusEvent,
} from "@obsidion/proving-progress"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import { broadcastSendResult } from "../backend/xmtp/broadcastSendResult"
import type { SelectedContact } from "../utils/paymentsChat"
import type { PaymentRequest } from "../utils/requestStorage"
import { useInFlowCancel } from "./useInFlowCancel"
import { peekBroadcastQueue } from "../backend/transactions/sharedBroadcastQueue"
import { type Deferred, fingerprint } from "./lazyStart"
import { routeConfirmDismiss, useLazyPrepare } from "./useLazyPrepare"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"
import { parseUnits } from "viem"
import { NETWORK } from "../config"
import { TOKEN_DECIMALS } from "../wallet/config"
import { logger } from "@/utils/logger"

// "handed-off": the wallet's `result.txHash` has resolved
// (post-submit + post-persist), so the modal can dismiss to home; the activity
// row already exists and tracks mining via the polling loop.
export type FlowStep = "amount" | "confirm" | "sending" | "handed-off" | "success" | "failed"

// ─── Lazy-start simulation (confirmation-modal prepare) ─────────────────────
//
// When the confirmation modal mounts (flowStep === "confirm"), we speculatively
// start the send pipeline (sync + sim + TEE finalize) via wallet.sendTx's
// `confirmGate`, so that work overlaps the user's dwell time on the modal. NO
// passkey / proving / submit runs until the user taps Confirm (which resolves
// the gate). Dismiss/TTL/background reject the gate — a pure off-chain teardown
// (release the anchor pin, discard the speculative sim, cancel the synth row).
// See docs/plans/2026-06-22-001-feat-lazy-start-simulation-plan.md.

// The speculative-prepare orchestration (refs, teardown, confirm-resolve,
// single-flight arm, TTL) lives in the shared `useLazyPrepare` hook; the
// send-specific seams are wired below. Shared primitives (`fingerprint`,
// `Deferred`, TTL, bench logging) come from `./lazyStart`.
export type FlowMode = "send" | "request"

/**
 * Originating step the user was on when they tapped Confirm. Re-used by the
 * cancel/suspend branch to navigate back to the EXACT input screen
 * the user was on without clearing any entered fields. Today only `'amount'`
 * is wired; the full set is enumerated to keep the contract stable for the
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
  amountAtomic?: string
  tokenDecimals?: number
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
  walletAsset: any
  enteredAmount: string
}): ParkedProveInputs | null {
  const { flowContact, walletAsset, enteredAmount } = args
  if (!flowContact || !walletAsset) return null
  const recipient = flowContact.address
  if (!recipient) return null
  const numericAmount = Number(enteredAmount)
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) return null
  // Caller constructs `ParkedSendInputs` with already-resolved `AztecAddress`
  // values; here we have the SDK-friendly string form. The wallet only calls
  // `.toString()` on the address — it never inspects the runtime class —
  // so a type assertion is safe. Tests use the same shape.
  const decimals = walletAsset?.decimals ?? TOKEN_DECIMALS
  const amountUnits = BigInt(Math.round(numericAmount * 10 ** decimals))
  type SendInputs = Extract<ParkedProveInputs, { kind: "send" }>
  return {
    kind: "send",
    recipient: recipient as unknown as SendInputs["recipient"],
    amount: amountUnits,
    assetAddress: walletAsset.address as unknown as SendInputs["assetAddress"],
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
  walletAsset: any
  assetsLoaded: boolean
  tokenService: any
  sendToken: (
    token: TokenSDK,
    recipient: string,
    amount: string,
    opts?: {
      operationId?: string
      isCancelled?: () => boolean
      // Lazy-start: gate the speculative leg + run it status-silent.
      confirmGate?: Promise<unknown>
      silent?: boolean
    },
  ) => Promise<
    | {
        txHash: Promise<string>
        txPromise: Promise<unknown>
        // Resolves at txHash-time with the SDK-parsed atomic `amount` and
        // offchain messages — used to build the pre-mine transfer event.
        // Loosely typed because the runtime carries extras we ignore.
        sentTx: Promise<{ offchainMessages?: unknown[]; amount?: bigint } & Record<string, unknown>>
      }
    | null
    | undefined
  >
  rollupAddress: string | null | undefined
  refreshTransactions: () => void
  loadAssets: (args: any) => unknown
  addOutgoingRequest: (args: AddOutgoingArgs) => Promise<PaymentRequest>
  onSendComplete: () => void
  onRequestComplete: () => void
  /**
   * Optimistic local flip when a send fulfills a request. Called with the join
   * `requestId` + the fulfilling tx hash right after `txHash` resolves; the
   * page wraps `RequestStorage.setStatusWithTxHash` + a request refresh. The
   * authoritative flip on the requester's device comes from the XMTP
   * `request-fulfilled` signal.
   */
  onRequestFulfilledLocal?: (requestId: string, txHash: string) => void
  /**
   * Current user's Aztec tag, used as `senderTag` in the XMTP transfer
   * broadcast. The best-effort broadcast helper skips before constructing
   * XMTP content when the current-wallet identity has not hydrated a tag yet.
   */
  senderTag: string
  /**
   * Wallet handle for the Cancel + Speed Up off-chain surface.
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
    // Other call sites use `node` (e.g., receipt polling); the
    // early-broadcast no longer reads `wallet.node.getBlockNumber()`.
    | "node"
  >
}

/**
 * Owns the contact send/request flow: amount/confirm/sending/success/failed
 * state machine, the verbatim send pipeline (`TxLifecycleService` →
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
 * Immediate-dismiss off-chain Cancel surface. When `wallet` is supplied,
 * `cancel()`
 * calls `wallet.requestLocalCancel(...)` to abort the in-flight prove
 * (cooperative AbortError at JSI await points; BB native drains in
 * background and the resulting proof is discarded). On `'aborted-local'`,
 * the synth row is written CANCELLED via the cross-store router; the
 * hook's `onCleaningUp` synchronously returns the modal to
 * `flowStep = "amount"` so the user sees their input screen immediately.
 * BB-drain refs cleanup runs out-of-band via the hook's auto-drain
 * subscription + `onAbortDrained`.
 * On `'too-late'` (the wallet is inside
 * `aztecNode.sendTx` already), the row is left at MINING and the modal
 * dismisses to home — corrupting the row to CANCELLED would mis-classify
 * a successful submit. Walk-away (focus-blur, AppState background, full
 * unmount) is treated as an abort intent. Replaces the prior
 * `suspendCurrentProve`/parked-fast-path semantics; there is no longer a
 * `parkedSendButtonState` surface.
 */
export function usePaymentFlow({
  obsidionAccount,
  walletAsset,
  assetsLoaded,
  tokenService,
  sendToken,
  rollupAddress,
  refreshTransactions,
  loadAssets,
  addOutgoingRequest,
  onSendComplete,
  onRequestComplete,
  onRequestFulfilledLocal,
  senderTag,
  wallet,
}: UsePaymentFlowArgs) {
  // Keep the latest senderTag in a ref so the async send pipeline never
  // reads a stale closure if the gateway resolves the tag mid-flight.
  const senderTagRef = useRef(senderTag)
  useEffect(() => {
    senderTagRef.current = senderTag
  }, [senderTag])

  // Set when the active send fulfills a payment request (contact accept or a
  // shareable link). Read right after `txHash` resolves to fire the
  // `request-fulfilled` XMTP signal, then cleared. Mirrors `senderTagRef`.
  const flowRequestIdRef = useRef<string | null>(null)

  // v3 request-link requester pin: the tag must still resolve to the address
  // the link was minted for at send time, or the funds go to a re-registered
  // tag. Set/cleared alongside flowRequestIdRef.
  const expectedRecipientRef = useRef<string | null>(null)

  // Latest-callback ref for the optimistic local request flip, so the send
  // pipeline never reads a stale closure.
  const onRequestFulfilledLocalRef = useRef(onRequestFulfilledLocal)
  useEffect(() => {
    onRequestFulfilledLocalRef.current = onRequestFulfilledLocal
  }, [onRequestFulfilledLocal])

  // Latest-callback ref for `onSendComplete` so the empty-deps proving-progress
  // effect (which fires the at-signature hand-off) always invokes the current
  // page callback without re-subscribing — re-subscription would clear the
  // running proving timer mid-prove.
  const onSendCompleteRef = useRef(onSendComplete)
  useEffect(() => {
    onSendCompleteRef.current = onSendComplete
  }, [onSendComplete])

  // Memoize the broadcaster once over the XmtpClientManager singleton.
  // Same access pattern as XmtpInboxReceiverDriverMount and useXmtpInbox.
  const transferBroadcaster = useMemo(
    () => new TransferBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )
  // Same singleton access pattern — used to signal `request-fulfilled` back to
  // the requester after a send that fulfills their request.
  const requestBroadcaster = useMemo(
    () => new RequestBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )
  const [flowMode, setFlowMode] = useState<FlowMode>("send")
  const [flowStep, setFlowStep] = useState<FlowStep>("amount")
  // Live mirror of `flowStep` for timers/intervals whose closures would
  // otherwise capture a stale value (the send 5s-window handoff reads it).
  const flowStepRef = useRef(flowStep)
  useEffect(() => {
    flowStepRef.current = flowStep
  }, [flowStep])
  const [enteredAmount, setEnteredAmount] = useState("")
  const [flowError, setFlowError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  // True while the native passkey/WebAuthn signing modal is up (bracketed by
  // provingProgress `signing-start`/`signing-end`). The send proving sheet
  // freezes its Cancel countdown while this is set — the manual signature is
  // user-paced and shouldn't count against the estimate (mirrors paylink).
  const [signing, setSigning] = useState(false)
  const [flowContact, setFlowContact] = useState<SelectedContact | null>(null)
  // Seconds left in the request "Cancel (Ns)" undo window.
  // ─── Parked-prove state ──────────────────────────────────────────────────
  //
  // `parkedProveStatus` mirrors the wallet's slot status; updated via the
  // `parked-prove-status` event subscription. `originatingStep` records
  // which input screen the user was on when they tapped Confirm so cancel
  // navigation can round-trip without clearing fields.
  const [parkedProveStatus, setParkedProveStatus] = useState<ParkedProveStatusEvent>("none")
  const [originatingStep, setOriginatingStep] = useState<OriginatingStep>("amount")
  /** Wall-clock ms the parked prove was suspended at (for the resume watchdog). */
  const suspendedAtRef = useRef<number | null>(null)
  /** Wall-clock ms the app was last backgrounded (for the elapsed-time discard). */
  const backgroundedAtRef = useRef<number | null>(null)

  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // ─── In-flow Cancel refs ─────────────────────────────────────────────────
  //
  // `confirmInFlightRef`: synchronous double-tap guard at the entry of
  // `handleConfirmSend`. A second tap within the same React tick sees `true`
  // and returns immediately. Reset on every terminal path (txHash resolves,
  // catch fires, cancel succeeds).
  //
  // `confirmContextRef`: captures `{ queueId, operationId }` minted at the
  // top of `handleConfirmSend` so `cancel()` can read them after the modal
  // teardown.
  const confirmInFlightRef = useRef<boolean>(false)
  const confirmContextRef = useRef<{ queueId: string; operationId: string } | null>(null)
  // Per-attempt Symbol token for the pre-context window (between
  // `setFlowStep("sending")` and
  // `confirmContextRef.current = …`, i.e., during the
  // `txLifecycleService.startTrackingTx` + Registry-resolve awaits).
  // During that window `wallet.requestLocalCancel()` returns
  // `'no-active-prove'` because `withProvingScope` hasn't registered an
  // operation context yet — the hook silently no-ops and the user's
  // visible Cancel tap is dropped. The wrapper `cancel` (below) handles
  // pre-context by invalidating this Symbol + transitioning UI; the
  // resume checks inside `handleConfirmSend` then tear down the
  // just-minted synth row before the wallet is dispatched. Mirrors the
  // `inFlightAttemptRef` pattern in `SendFundsLinkNative.handleSendTap`.
  const confirmInFlightAttemptRef = useRef<symbol | null>(null)
  // Set true the moment the send is handed off to the chat — either at the
  // first proving stage (the signature succeeded; signing happens before any
  // stage) or, as a fallback, at txHash resolution. Read in the catch to tell
  // a pre-signature failure (declined passkey → stay in flow) from a post-
  // hand-off background failure (modal already dismissed → write FAILED).
  const signedHandoffRef = useRef(false)

  // ─── Lazy-start prepare ──────────────────────────────────────────────────
  //
  // The speculative send (`startSend`) begins at confirmation-modal mount (sync
  // + sim + TEE finalize running behind the wallet's `confirmGate`).
  // `handleConfirmSend` (Confirm tap) resolves the gate; teardownPrepare
  // (dismiss / TTL / background / blur / unmount / input-change) rejects it while
  // still `phase === "speculative"`. Single-flight: one live gate at a time,
  // keyed by input fingerprint.
  // `prepareAwaitingGateRef` is true only while `startSend` is blocked on
  // `await gate.promise` (post-prep, pre-sign). It partitions row-cancellation
  // ownership: pre-prep teardown is handled by startSend's resume-checks;
  // post-prep teardown is owned by `teardownRow`. Prevents a double synth-row
  // terminal write.
  const {
    registerRunPrepare,
    armPrepare,
    resolveConfirm,
    teardownPrepare,
    settleConfirmed,
    getPhase,
    prepareAwaitingGateRef,
  } = useLazyPrepare({
    beginSending: () => {
      setFlowStep("sending")
      setFlowError("")
    },
    canStartEager: () => !(confirmInFlightRef.current || confirmContextRef.current !== null),
    teardownRow: ({ awaitingGate }) => {
      // Invalidate the in-flight prep attempt so its resume-checks bail.
      confirmInFlightAttemptRef.current = null
      // Post-prep only: own the synth-row cancellation (pre-prep is the
      // resume-checks' job — see startSend).
      if (awaitingGate) {
        const ctx = confirmContextRef.current
        if (ctx) {
          TxLifecycleService.getInstance().completeTransaction(
            ctx.queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
        }
        confirmContextRef.current = null
      }
      confirmInFlightRef.current = false
    },
  })

  // shared cancel state machine + double-tap latch +
  // immediate-dismiss contract. Hook owns synchronous-before-async ordering,
  // the writeback-failure auto-reset of the latch, the auto-drain
  // subscription on `operation-context-change`, and the retry-writeback
  // success/failure paths. `onCleaningUp` synchronously returns the user to
  // the amount step; the hook's `onAbortDrained` cleans up the in-flight
  // refs once BB native drains.
  const inFlowCancel = useInFlowCancel({
    wallet,
    kind: "send",
    getIds: useCallback(() => confirmContextRef.current, []),
    onCleaningUp: useCallback(() => {
      // synchronously return to the amount screen with
      // the user's inputs preserved. flowContact + enteredAmount stay so
      // re-tap works without re-entry; only the failure-state copy clears.
      setFlowStep("amount")
      setFlowError("")
    }, []),
    onAbortDrained: useCallback(() => {
      // BB-drain ref cleanup. Clears the in-flight context + reentrance
      // guard so the next Confirm tap arms cleanly.
      confirmContextRef.current = null
      confirmInFlightRef.current = false
    }, []),
    onTooLate: useCallback(() => {
      Alert.alert("Payment sent", "Payment already sent — view it in Activity")
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setFlowContact(null)
    }, []),
    onWritebackFailed: useCallback((err) => {
      logger.warn(
        "[usePaymentFlow] cancelPreSubmitByQueueId failed; staying in failed-cancel state for user retry:",
        err,
      )
      // "Cancel failed" prefix triggers the `cancel-failed` failureKind
      // discriminator on the SwiftUI side, surfacing the "Retry cancel" CTA.
      setFlowError(`Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`)
      setFlowStep("failed")
    }, []),
    onWritebackSucceeded: useCallback(() => {
      // clear the stale "Cancel failed" message
      // and return to amount step. Do NOT clear the submit guards
      // (`confirmContextRef`, `confirmInFlightRef`) here.
      //
      // Retry can resolve BEFORE BB native finishes draining (storage
      // hiccup recovers fast, drain is slow).
      // Clearing `confirmContextRef` here would release the post-cancel
      // submit guard while the wallet's `withProvingScope` is still
      // single-flighted, letting a re-tap mint a second row that hits
      // `LocalProvingInFlight`. Defer ref cleanup to onAbortDrained,
      // which is the single source of truth for "BB has drained" — that
      // handles both orderings:
      //   - BB drained before retry → onAbortDrained already cleared
      //     refs, retry-success just transitions UI;
      //   - BB drains after retry  → onAbortDrained clears refs when
      //     the drain event arrives; the new guard at handleConfirmSend
      //     blocks re-tap in the interim.
      // confirmInFlightRef was also cleared by the AbortError catch, so
      // it stays false regardless.
      setFlowError("")
      setFlowStep("amount")
    }, []),
    onWalletMissing: useCallback(() => {
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setFlowContact(null)
    }, []),
  })

  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)

      // At-signature hand-off. The passkey signature is captured inside
      // `buildSendRequest`, BEFORE the wallet opens `withProvingScope` and
      // emits the first stage — so the first stage-start means the user just
      // signed. Dismiss the sheet to the chat now; proving/submit/mining run
      // detached and surface on the sent-transfer bubble + Activity row. The
      // `flowStepRef === "sending"` gate fires this exactly once (subsequent
      // stages run while "handed-off") and naturally excludes the request flow
      // (which emits no proving stages). Also covers the IS_TEST_ACCOUNT ECDSA
      // path, which emits no signing events but still proves.
      if (!signedHandoffRef.current && flowStepRef.current === "sending") {
        signedHandoffRef.current = true
        setFlowStep("handed-off")
        onSendCompleteRef.current()
      }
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
      setSigning(false)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    // Freeze / resume the native Cancel countdown around the passkey modal.
    // `provingProgress` is a global singleton shared by every WebAuthn flow,
    // so gate the pause on this flow actually sending. `signing-end` always
    // clears (idempotent). We deliberately do NOT dismiss on `signing-end`: it
    // fires in a `finally` even when the user DECLINES the passkey, so closing
    // the sheet there would dismiss on a cancelled signature. The hand-off is
    // driven by the first proving stage instead, which only fires on a
    // successful signature.
    const handleSigningStart = () => {
      if (flowStepRef.current === "sending") setSigning(true)
    }
    const handleSigningEnd = () => setSigning(false)

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)
    provingProgress.on("signing-start", handleSigningStart)
    provingProgress.on("signing-end", handleSigningEnd)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
      provingProgress.off("signing-start", handleSigningStart)
      provingProgress.off("signing-end", handleSigningEnd)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])

  // ─── Parked-prove subscription ───────────────────────────────────────────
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
    ({
      mode,
      contact,
      fulfillsRequestId,
      expectedRecipientAddress,
    }: {
      mode: FlowMode
      contact: SelectedContact
      /** When set (any-amount request link), the entered send fulfills it. */
      fulfillsRequestId?: string
      /** v3 link pin: abort the send if the tag no longer resolves to this. */
      expectedRecipientAddress?: string
    }) => {
      setFlowMode(mode)
      setFlowContact(contact)
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
      setOriginatingStep("amount")
      flowRequestIdRef.current = fulfillsRequestId ?? null
      expectedRecipientRef.current = expectedRecipientAddress ?? null
    },
    [],
  )

  const startConfirm = useCallback(
    ({
      mode,
      contact,
      amount,
      fulfillsRequestId,
      expectedRecipientAddress,
    }: {
      mode: FlowMode
      contact: SelectedContact
      amount: string
      /** When set, this send fulfills the given request — signalled at txHash. */
      fulfillsRequestId?: string
      /** v3 link pin: abort the send if the tag no longer resolves to this. */
      expectedRecipientAddress?: string
    }) => {
      setFlowMode(mode)
      setFlowContact(contact)
      setEnteredAmount(amount)
      setFlowStep("confirm")
      setFlowError("")
      setOriginatingStep("amount")
      flowRequestIdRef.current = fulfillsRequestId ?? null
      expectedRecipientRef.current = expectedRecipientAddress ?? null
    },
    [],
  )

  // Wrapper `cancel` that closes the pre-wallet-context-registered
  // window. The wallet's
  // `withProvingScope` doesn't register an operation context until
  // `sendToken` is invoked deep inside the consumer (after
  // `startTrackingTx` AND the Registry resolve awaits resolve). During
  // that window `wallet.requestLocalCancel()` returns `'no-active-prove'`
  // — a silent hook no-op that drops the user's visible Cancel tap.
  //
  // Always invalidate the attempt-token Symbol so the resume checks in
  // `handleConfirmSend` tear down the just-minted synth row before the
  // wallet is dispatched. Always synchronously transition to "amount"
  // so the user sees immediate dismiss regardless of which hook branch
  // (`aborted-local`, `no-active-prove`, `suspended-no-op`) the wallet
  // ends up taking — the hook's `onCleaningUp` would also setFlowStep
  // in `aborted-local`, but it's idempotent. For `too-late`, the hook's
  // `onTooLate` does its own reset on top (clears enteredAmount +
  // flowContact too), so the wrapper's transition doesn't conflict.
  //
  // Delegate to the hook AFTER the wrapper transition so the
  // `aborted-local` writeback + emit pipeline runs normally for the
  // post-wallet-context path.
  const cancel = useCallback(() => {
    confirmInFlightAttemptRef.current = null
    flowRequestIdRef.current = null
    expectedRecipientRef.current = null
    setFlowStep("amount")
    setFlowError("")
    confirmInFlightRef.current = false
    inFlowCancel.cancel()
  }, [inFlowCancel])

  // ─── Internal handlers wired into amountFlowProps ────────────────────────

  const onAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    setEnteredAmount(event.nativeEvent.amount)
    setFlowStep("confirm")
  }, [])

  const onCancelConfirm = useCallback(() => {
    // Lazy-start: the confirmation modal has no Cancel button — its X/dismiss is
    // the off-chain-cancel affordance for the speculative phase. If a send is
    // still speculative, tear it down (reject gate → release pin → cancel the
    // synth row). If the user already confirmed (brief window before the UI
    // flips to "sending"), route to the post-confirm cancel path, not a bare
    // navigation that would orphan a real in-flight send.
    routeConfirmDismiss(getPhase(), {
      onConfirmed: cancel,
      onSpeculative: () => {
        teardownPrepare("dismiss")
        setFlowStep("amount")
      },
    })
  }, [cancel, getPhase, teardownPrepare])

  const onRetry = useCallback(() => {
    setFlowStep("confirm")
    setFlowError("")
  }, [])

  // ─── Send pipeline (modal mounted through proving) ──────────────────────
  //
  // Modal stays mounted from Confirm tap through `result.txHash` resolution
  // (post-submit + post-persist). During the `"sending"` step, `cancel()`
  // can fire `wallet.requestLocalCancel()` to abort proving. After `txHash`
  // resolves, the modal transitions to `"handed-off"` and dismisses; the
  // remaining mining-wait + race-aware SUCCESS gate runs detached.
  //
  // Failure shape:
  // - `AbortError` (cancel) → swallowed; `cancel()` already wrote CANCELLED
  //   and the hook's `onCleaningUp` already returned the modal to "amount".
  // - `SubmittedPendingRecordPersistError` (tx submitted but persist failed)
  //   → distinct UX with copy "Submitted; tracking failed — View in Activity".
  // - Generic non-AbortError → flowStep = "failed" with the error message.

  // Latest-value mirrors for startSend's readiness wait — the eager confirm
  // path can run while these props are still hydrating, and the closure
  // would capture stale nulls.
  const sendDepsRef = useRef({ obsidionAccount, tokenService, sendToken })
  useEffect(() => {
    sendDepsRef.current = { obsidionAccount, tokenService, sendToken }
  })

  const startSend = useCallback(
    async (gate: Deferred<void>) => {
      // synchronous double-tap guard. Set BEFORE any state updates or awaits
      // so a second tap within the same React tick sees `true` and bails.
      //
      // Also block on `confirmContextRef.current` because the AbortError
      // catch (below) clears `confirmInFlightRef`
      // synchronously to free the next-attempt slot, but `confirmContextRef`
      // is held until `onAbortDrained` fires (~BB drain completes). Between
      // those two clears, the visible UI is back on "amount" but the wallet's
      // `withProvingScope` is still single-flighted on the old prove. Letting
      // a re-tap through here mints a second queueId + synth row that hits
      // `LocalProvingInFlight` inside `sendToken`, leaving the new row
      // orphaned in PROVING.
      if (confirmInFlightRef.current || confirmContextRef.current !== null) return
      confirmInFlightRef.current = true
      // Fresh attempt — clear the hand-off marker so the catch can tell a
      // pre-signature failure from a post-hand-off background failure.
      signedHandoffRef.current = false

      // Per-attempt Symbol token for the pre-context window. Set BEFORE the
      // readiness wait and the `startTrackingTx` resume so a Cancel tap
      // arriving during either can invalidate this attempt. The wrapper
      // `cancel` (below) nulls this ref; the resume check after
      // `startTrackingTx` then tears down the just-minted synth row.
      const attemptId = Symbol("send-confirm")
      confirmInFlightAttemptRef.current = attemptId

      if (!flowContact) {
        confirmInFlightRef.current = false
        confirmInFlightAttemptRef.current = null
        setFlowStep("amount")
        return
      }

      // Wallet services can still be initializing when the user reaches
      // Confirm (the payments tab has no readiness gate). Wait on the
      // latest-value ref instead of failing. A Cancel tap during the wait
      // invalidates the attempt token — the wrapper cancel already returned
      // the UI to "amount", so bail silently.
      const waitDeadline = Date.now() + 15_000
      while (!sendDepsRef.current.obsidionAccount || !sendDepsRef.current.tokenService) {
        if (confirmInFlightAttemptRef.current !== attemptId) return
        if (Date.now() >= waitDeadline) {
          setFlowError("Your wallet is still getting ready. Please try again in a moment.")
          setFlowStep("failed")
          confirmInFlightRef.current = false
          confirmInFlightAttemptRef.current = null
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      // One consistent post-wait snapshot for the whole pipeline — the
      // closure's captured props can be stale nulls (see sendDepsRef).
      const {
        obsidionAccount: liveAccount,
        tokenService: liveTokenService,
        sendToken: liveSendToken,
      } = sendDepsRef.current

      // Lazy-start: the UI flips to "sending" on Confirm (handleConfirmSend), not
      // here — startSend begins speculatively at confirm-modal mount.
      setFlowError("")

      // Mint op id BEFORE startTrackingTx + tag resolution so a double-tap path
      // can reason about identity by op id alone.
      const operationId = nextOperationId("send")
      const txLifecycleService = TxLifecycleService.getInstance()
      let queueId: string | undefined

      // Pre-signature bail. A failure before the signature completes — almost
      // always a declined Face ID (the passkey assertion rejects inside
      // `buildSendRequest`, before any proving stage) — keeps the user in the
      // flow per product: return to the confirm recap with inputs preserved and
      // mark the synth row CANCELLED (the tx never reached the prover). Shared by
      // the AbortError and generic catch branches below.
      const bailToConfirmAsDeclined = () => {
        if (queueId) {
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled — signature not completed",
          )
        }
        provingProgress.emitReset()
        confirmContextRef.current = null
        confirmInFlightRef.current = false
        confirmInFlightAttemptRef.current = null
        setFlowError("")
        setFlowStep("confirm")
      }

      try {
        queueId = await txLifecycleService.startTrackingTx(
          "send",
          await getEstTime(240000),
          liveTokenService,
        )

        // If Cancel was tapped during the `startTrackingTx` await, the
        // wrapper `cancel` invalidated
        // `confirmInFlightAttemptRef`. Tear down the just-minted synth row
        // and bail before storing context / dispatching the wallet — closes
        // the pre-context-window silent-drop class (mirrors
        // `SendFundsLinkNative.handleSendTap`'s post-mint Symbol gate).
        if (confirmInFlightAttemptRef.current !== attemptId) {
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          // confirmInFlightRef + flowStep already cleared by the wrapper cancel.
          return
        }

        // capture {queueId, operationId} into ref so `cancel()` can read
        // them.
        confirmContextRef.current = { queueId, operationId }

        const resolveResult = await resolveTagViaRegistry(flowContact.tag)

        // Second resume gate. The Registry resolve is also a
        // pre-wallet-context await — the wallet's `withProvingScope`
        // registers the operation context inside `sendToken` (line ~620),
        // not before. A Cancel tap during this resolve would route through
        // the wrapper `cancel`'s post-context branch (confirmContextRef is
        // now set), delegate to the hook → `requestLocalCancel` returns
        // `'no-active-prove'` → silent no-op. Bail here on attempt mismatch.
        if (confirmInFlightAttemptRef.current !== attemptId) {
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          confirmContextRef.current = null
          // confirmInFlightRef + flowStep already cleared by the wrapper cancel.
          return
        }

        if (resolveResult.status !== "resolved") {
          // The Registry has no successor pointer for a freed/renamed name, so a
          // non-resolve is either a `notFound` (unregistered) or a `staleRollup`
          // (record on an old rollup) — distinct copy for each, no redirect.
          const isStale = resolveResult.status === "staleRollup"
          Alert.alert(
            isStale ? "Recipient not upgraded" : "Tag not found",
            isStale
              ? `@${flowContact.tag}.zk.money hasn't upgraded to the current network yet. Ask them to update, then try again.`
              : `@${flowContact.tag}.zk.money is no longer registered.`,
          )
          const failMsg = isStale ? "Recipient hasn't upgraded yet" : "Recipient tag not found"
          setFlowStep("failed")
          setFlowError(failMsg)
          if (queueId) {
            txLifecycleService.completeTransaction(queueId, QueueStatus.FAILED, failMsg)
          }
          confirmInFlightRef.current = false
          confirmContextRef.current = null
          return
        }
        const recipientAddress = resolveResult.l2Address

        const expectedRecipient = expectedRecipientRef.current
        if (
          expectedRecipient &&
          recipientAddress.toLowerCase() !== expectedRecipient.toLowerCase()
        ) {
          Alert.alert(
            "Request no longer valid",
            `@${flowContact.tag}.zk.money no longer matches the account this request was created for.`,
          )
          const failMsg = "Recipient no longer matches the request"
          setFlowStep("failed")
          setFlowError(failMsg)
          if (queueId) {
            txLifecycleService.completeTransaction(queueId, QueueStatus.FAILED, failMsg)
          }
          confirmInFlightRef.current = false
          confirmContextRef.current = null
          return
        }

        logger.log("[Send] tag resolved", {
          recipientL2Address: recipientAddress,
          hasSipaStealthKey: Boolean(resolveResult.sipaStealthPublicKey),
        })

        // Token identity from constants + the token service's address — the
        // loaded `walletAsset` is null for zero-balance accounts and until the
        // first balance fetch lands, and the send must not depend on it.
        const walletAsset = resolveAssetConstants(NETWORK as Network).DAI
        // `tokenAddress` is a throwing getter while the address is unset (a
        // state TokenService.create tolerates) — probe it so the registry
        // fallback still runs.
        let serviceTokenAddress: string | undefined
        try {
          serviceTokenAddress = liveTokenService.tokenAddress?.toString()
        } catch {
          serviceTokenAddress = undefined
        }
        const tokenAddress =
          serviceTokenAddress ??
          (await ContractService.getInstance().getContractAddress("assertedToken"))?.toString()
        if (!tokenAddress) throw new Error("Token address unavailable")

        const tokenInTx = {
          address: tokenAddress,
          name: walletAsset.name,
          symbol: walletAsset.symbol,
          decimals: walletAsset.decimals,
          logo: walletAsset.logo,
          amount: parseFloat(enteredAmount),
          price: walletAsset.price,
        }

        // Synth row MUST exist before sendToken dispatches so the bridge in
        // TxLifecycleService can route the wallet's synchronous stage events
        // (Simulating → … → Mining) back to this queueId. The bridge silently
        // drops events for unknown op ids, so a wrong order = lost stage feed.
        await txLifecycleService.recordPreSubmitSendRow(queueId, operationId, {
          token: tokenInTx,
          recipient: recipientAddress,
        })

        // Third resume gate. `recordPreSubmitSendRow` is the last awaited
        // pre-wallet-dispatch step before `sendToken`. A
        // Cancel during this await would land us back here with the wrapper
        // having already nulled `confirmInFlightAttemptRef` and transitioned
        // the UI to `"amount"` — without this check, the handler would
        // proceed directly into `sendToken(...)`, dispatching a visibly-
        // cancelled send. (`requestLocalCancel` returns `'no-active-prove'`
        // in this window because `withProvingScope` only registers the
        // operation context inside `sendToken`.)
        if (confirmInFlightAttemptRef.current !== attemptId) {
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          confirmContextRef.current = null
          // confirmInFlightRef + flowStep already cleared by the wrapper cancel.
          return
        }

        const tokenSDK: TokenSDK = {
          address: tokenAddress,
          name: walletAsset.name,
          symbol: walletAsset.symbol,
          decimals: walletAsset.decimals,
        }

        // AWAIT sendToken so the modal stays mounted through prove + submit
        // + persist. `result.txHash` resolves AFTER `aztecNode.sendTx` AND
        // `persistPendingRecord` per the wallet's refactor. AbortError /
        // SubmittedPendingRecordPersistError / generic errors all reach our
        // catch via `useTokenAction.sendToken`'s rethrow contract.
        //
        // Immediate-cancel-dismiss: forward `isCancelled` so the SDK's
        // pre-dispatch gate inside `TokenService.sendToken` (after its
        // own prep awaits, before `wallet.sendTx` opens `withProvingScope`)
        // can throw the MARKED AbortError on a fresh Cancel tap. The catch
        // below discriminates via `isPaylinkPreDispatchAbortError` and owns
        // the synth-row terminalize.
        const result = await liveSendToken(tokenSDK, recipientAddress, enteredAmount, {
          operationId,
          isCancelled: () => confirmInFlightAttemptRef.current !== attemptId,
          // Lazy-start: run the speculative leg behind the confirm gate and keep
          // it status-silent until the user confirms (R9).
          confirmGate: gate.promise,
          silent: true,
        })

        if (!result) {
          // useTokenAction now throws on failure rather than returning undefined,
          // so this branch is defensive only. Treat as a generic FAILED.
          throw new Error("Send returned no result")
        }

        // Lazy-start: a pre-confirm sim/finalize failure rejects the handle's
        // promises now; pre-handle the long-lived `txPromise` so it does not
        // surface as an unhandled rejection while we wait for the user to confirm.
        // (`txHash` / `sentTx` are already pre-handled by `createAsyncTransaction`.)
        result.txPromise.catch(() => {})
        // Block until the user confirms (handleConfirmSend resolves the gate) —
        // don't surface any sim/prove outcome before Confirm. On dismiss/TTL
        // the gate rejects (AbortError) → the outer catch's AbortError branch
        // cleans up. For an eager (non-speculative) send the gate is pre-resolved.
        prepareAwaitingGateRef.current = true
        try {
          await gate.promise
        } finally {
          prepareAwaitingGateRef.current = false
        }

        const txHash = await result.txHash

        if (txHash && queueId) {
          await txLifecycleService.patchTxHashForQueue(queueId, txHash)
        }

        // Payment-request fulfillment. Independent of the offchain-message
        // transfer broadcast below: if this send fulfills a request, signal the
        // requester over XMTP (so their outgoing row flips) and optimistically
        // flip the local row. Fire-and-forget — the signal never throws, and the
        // on-chain transfer is the fallback source of truth.
        const fulfillsRequestId = flowRequestIdRef.current
        if (fulfillsRequestId && txHash) {
          flowRequestIdRef.current = null
          onRequestFulfilledLocalRef.current?.(fulfillsRequestId, txHash)
          void requestBroadcaster
            .signalFulfilled({
              recipientXmtpAddress: resolveResult.xmtpAddress,
              requestId: fulfillsRequestId,
              fulfillmentTxHash: txHash,
              networkId: rollupAddress ?? "",
            })
            .catch((err) => logger.warn("[usePaymentFlow] request-fulfilled signal threw:", err))
        }

        // Fire the XMTP broadcast immediately after `result.txHash` resolves
        // (post-`sendTx`, pre-receipt). The 2.0 codec carries `txHash` as a
        // top-level field; the recipient looks up the receipt and runs
        // `TokenService.verifyTransferClaims` once PXE has surfaced the
        // on-chain `TransferEvent` for the recipient's scope.
        //
        // Fire-and-forget on the UI path — `broadcastSendResult` swallows
        // its own errors. The mined on-chain event remains the receiver's
        // source of truth if this skips.
        try {
          // Reading `amount` off `sentTx` (rather than recomputing from the
          // user input) keeps the broadcast amount byte-equal to the
          // on-chain `TransferEvent.amount`. parseFloat * 10**decimals
          // drifts vs the SDK's `parseAmount`.
          const sentTx = (await result.sentTx) as { amount?: bigint }
          const sentAmount = sentTx?.amount
          if (sentAmount !== undefined) {
            // Route through the durable queue when available so failed
            // attempts retry on the next foreground resume. Cold-launch
            // mount race falls back to the fire-and-forget path.
            const accountAddress = (
              liveAccount?.getAddress?.() as { toString?: () => string } | undefined
            )?.toString?.()
            const queue = peekBroadcastQueue() ?? undefined
            broadcastSendResult({
              broadcaster: transferBroadcaster,
              senderTag: senderTagRef.current,
              recipientXmtpAddress: resolveResult.xmtpAddress,
              sendResolved: {
                txHash,
                amount: sentAmount,
              },
              token: {
                address: tokenAddress,
                symbol: walletAsset.symbol,
                decimals: walletAsset.decimals,
              },
              networkId: rollupAddress ?? "",
              queue,
              accountAddress,
            })
          } else {
            logger.warn("[usePaymentFlow] early-broadcast skipped: sentTx.amount missing", {
              txHash,
            })
          }
        } catch (err) {
          // Non-fatal — broadcast failures must never block the send UI.
          logger.warn("[usePaymentFlow] early-broadcast threw:", err)
        }

        // ─── Hand off — SwiftUI dismisses the confirm sheet ─────────────────
        // Only drive the UI hand-off if this flow is still on "sending": the
        // at-signature hand-off in the proving-progress `stage-start` handler
        // usually fires first (proving stages emit before txHash resolves),
        // after which the user may have navigated on — firing
        // onSendComplete()/setFlowStep again here would yank them back to this
        // chat and clobber a freshly-opened amount/confirm step. The ref clears
        // below run regardless so the re-entry guards always reset. (Symmetric
        // with the stage-start side, which guards on flowStepRef === "sending" too.)
        if (flowStepRef.current === "sending") {
          // Fallback hand-off: normally the first proving stage already handed
          // off (at signature); this covers a path where no stage fired before
          // txHash resolved. Idempotent via the `flowStepRef === "sending"` gate.
          signedHandoffRef.current = true
          setFlowStep("handed-off")
          onSendComplete()
        }
        confirmInFlightRef.current = false
        confirmContextRef.current = null
        // Lazy-start: clear prepare state on the success terminal so a later
        // confirm screen doesn't read a stale "confirmed" phase.
        settleConfirmed()

        // ─── Detached: mining wait + race-aware SUCCESS gate ────────────────
        //
        // The modal is dismissed; this continuation runs in the background. A
        // React unmount does not cancel the wallet's `result.txPromise`.
        const submittedTxHash = txHash
        void (async () => {
          try {
            await result.txPromise

            // Lazy-start: SEND runs the service leg `silent`, so ServiceBase's
            // wait-phase Mining-complete emit is suppressed and the wallet
            // (NO_WAIT) only emitted Mining START. Clear the proving UI's Mining
            // stage here so the toast doesn't stay stuck on "Mining".
            provingProgress.emitStageComplete(ProvingStage.Mining, operationId)

            // Race-aware SUCCESS gate: if the user triggered Cancel/Speed-Up
            // while this send was in flight, skip the eager terminal write
            // and let TxLifecycleService own the final classification.
            const raceRecord = submittedTxHash ? safeGetRaceRecord(submittedTxHash) : null
            const raceInPrep = submittedTxHash ? safeIsRaceInPrep(submittedTxHash) : false
            if (raceRecord || raceInPrep) {
              logger.log(
                "[usePaymentFlow] Send pipeline resolved while race active — skipping eager SUCCESS write, leaving terminal to TxLifecycleService",
                { txHash: submittedTxHash, kind: raceRecord?.kind, raceInPrep },
              )
              refreshTransactions()
              return
            }
            if (queueId) {
              txLifecycleService.completeTransaction(queueId, QueueStatus.SUCCESS, submittedTxHash)
            }
            refreshTransactions()
          } catch (error: unknown) {
            // Lazy-start: `silent` suppresses ServiceBase's failure-path
            // emitReset; clear the proving UI here (matches the non-silent path)
            // so a post-confirm mining failure doesn't leave the toast stuck.
            provingProgress.emitReset()
            // Race-driven drop: cancel/speedup race won; original tx dropped.
            // TxLifecycleService owns the terminal write for that race; skip
            // the FAILED writeback so we don't race the lifecycle terminal.
            const raceRecord = submittedTxHash ? safeGetRaceRecord(submittedTxHash) : null
            if (raceRecord) {
              logger.log(
                "[usePaymentFlow] Send pipeline rejected for tx with active race — leaving terminal write to TxLifecycleService",
                { txHash: submittedTxHash, kind: raceRecord.kind },
              )
              return
            }
            logger.error(
              "Detached mining-wait error:",
              error instanceof Error ? error.message : error,
            )
            if (queueId) {
              txLifecycleService.completeTransaction(
                queueId,
                QueueStatus.FAILED,
                error instanceof Error ? error.message : "Unknown error",
              )
            }
          }
        })()
      } catch (error) {
        // Immediate-cancel-dismiss: MARKED pre-dispatch AbortError. The
        // SDK gate inside `TokenService.sendToken` fires when our
        // `isCancelled` predicate returns true — i.e. cancel happened during
        // SDK prep awaits, BEFORE `withProvingScope` opened. The wallet did
        // NOT enter the scope, so no `cancelled-local` writeback ran; we own
        // the synth-row terminalize here. (Discriminated via the
        // `__paylinkPreDispatch` marker on the Error.)
        if (isPaylinkPreDispatchAbortError(error)) {
          if (queueId) {
            txLifecycleService.completeTransaction(
              queueId,
              QueueStatus.CANCELLED,
              undefined,
              "Cancelled by user before submit",
            )
          }
          confirmContextRef.current = null
          confirmInFlightRef.current = false
          return
        }
        // AbortError early-return BEFORE the generic-failure path. The
        // cancel callback already moved the UI to "amount" synchronously
        // (via onCleaningUp); setting `flowStep = "failed"` here would clobber
        // the immediate-dismiss return-to-amount transition.
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort) {
          // Reset reentrance guard immediately for idempotency with
          // onAbortDrained (which also clears it once BB drains).
          confirmInFlightRef.current = false
          // Distinguish a *declined passkey* (surfaces as AbortError but did NOT
          // run our wrapper `cancel()`) from our Cancel-button path (which did).
          // Gate on `confirmInFlightAttemptRef`, NOT `flowStepRef`: `cancel()`
          // synchronously nulls the attempt token *before* triggering the abort,
          // whereas `flowStepRef` is a passive-`useEffect` mirror whose sync to
          // "amount" can lose the race to the abort's rejection microtask — which
          // would misclassify our-cancel as a decline (double CANCELLED write +
          // premature confirmContextRef clear, re-opening the LocalProvingInFlight
          // orphan-row window). If the token still matches this attempt, no
          // cancel ran ⇒ it's a decline ⇒ stay in flow.
          if (!signedHandoffRef.current && confirmInFlightAttemptRef.current === attemptId) {
            bailToConfirmAsDeclined()
            return
          }
          // Our-cancel path: onCleaningUp already moved the UI to "amount" and
          // the hook owns the CANCELLED writeback. confirmContextRef stays
          // non-null until onAbortDrained fires — the entry guard above blocks
          // re-tap on that ref, so a tap on "amount" between AbortError and
          // onAbortDrained is silently no-op'd rather than hitting
          // `LocalProvingInFlight`. It must also stay set so a same-tick
          // double-cancel still has the ids to write CANCELLED against the right
          // row.
          return
        }

        // discriminate `SubmittedPendingRecordPersistError` from generic
        // failures. The tx is on-chain even though local tracking didn't land.
        const isPersistError = error instanceof SubmittedPendingRecordPersistError
        if (isPersistError) {
          logger.error("Send: tx submitted but pending-record persist failed:", error.message)
          // Do NOT write FAILED — the tx is on-chain. The "Submitted; tracking
          // failed" prefix triggers the `submitted-tracking-failed` failureKind
          // on the SwiftUI side, surfacing the "View in Activity" CTA.
          setFlowError(`Submitted; tracking failed: ${error.cause.message}`)
          setFlowStep("failed")
          confirmInFlightRef.current = false
          confirmContextRef.current = null
          return
        }

        // Pre-signature failure (no proving stage fired ⇒ signedHandoffRef
        // false): overwhelmingly a declined Face ID. Stay in the flow — return
        // to the confirm recap with inputs preserved (see bailToConfirmAsDeclined).
        if (!signedHandoffRef.current) {
          logger.warn(
            "[usePaymentFlow] send aborted before signature (likely declined passkey):",
            error instanceof Error ? error.stack ?? error.message : error,
          )
          bailToConfirmAsDeclined()
          return
        }

        // Post-hand-off background failure — the modal already dismissed to the
        // chat on signature. Write FAILED so the Activity row reflects it; the
        // setFlowStep("failed") is benign because the page has hidden the sheet.
        logger.error(
          "Send transaction setup/submit error:",
          error instanceof Error ? error.message : error,
        )
        provingProgress.emitReset()
        if (queueId) {
          txLifecycleService.completeTransaction(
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
    },
    [
      flowContact,
      enteredAmount,
      rollupAddress,
      onSendComplete,
      refreshTransactions,
      transferBroadcaster,
      requestBroadcaster,
      settleConfirmed,
    ],
  )

  // Register the speculative runner. `startSend` closes over the hook's returned
  // `prepareAwaitingGateRef` and `settleConfirmed`, so it is defined after
  // `useLazyPrepare` and wired here (render-phase) rather than passed as a
  // constructor arg. The hook reads the latest runner via its own ref, so the
  // prepare effect never depends on `startSend`'s churning identity (its deps
  // include `flowContact`, whose object identity churns on refreshes).
  registerRunPrepare(startSend)

  // ─── Confirm tap ─────────────────────────────────────────────────────────
  //
  // If a speculative prepare is live, just open its gate (the send is already
  // mid-flight from modal mount — sim/finalize overlapped the user's dwell).
  // Otherwise (TTL expired, never started) run a fresh eager send with a
  // pre-resolved gate. Delegated to the shared hook.
  const handleConfirmSend = useCallback(() => {
    resolveConfirm()
  }, [resolveConfirm])

  // ─── Speculative prepare on confirm-modal mount ──────────────────────────
  //
  // Kicks off the send pipeline (sync + sim + TEE finalize) behind the confirm
  // gate the moment the confirmation screen mounts, overlapping it with the
  // user's dwell time. Single-flight by input fingerprint. Cleanup tears down
  // the speculative prepare on leaving "confirm" (dismiss → "amount"; or
  // confirm → "sending", where teardown no-ops because phase is "confirmed")
  // and on unmount.
  // Stable primitive the prepare effect keys on. `flowContact` churns identity
  // on refreshes, but only its tag is load-bearing here — depending on the
  // stable string keeps the single-flight fingerprint from being re-armed by
  // incidental re-renders. The asset component of the fingerprint is the
  // constant WALLET_TOKEN_SYMBOL (single-asset wallet), so a slow balance fetch never
  // blocks or re-arms speculation.
  const contactTag = flowContact?.tag

  useEffect(() => {
    if (flowMode !== "send" || flowStep !== "confirm") return
    if (!obsidionAccount || !tokenService || !contactTag) return
    // Don't speculate while a prior send is still in flight / draining — mirrors
    // startSend's own double-tap/drain guard. Without this, the effect could set
    // a "speculative" gate that startSend then refuses to start, hanging the
    // Confirm tap that later resolves that dead gate.
    if (confirmInFlightRef.current || confirmContextRef.current !== null) return
    armPrepare(fingerprint(contactTag, enteredAmount, WALLET_TOKEN_SYMBOL))
    return () => {
      teardownPrepare("left-confirm")
    }
  }, [
    flowMode,
    flowStep,
    obsidionAccount,
    tokenService,
    contactTag,
    enteredAmount,
    armPrepare,
    teardownPrepare,
  ])

  // Confirm & request → persist the request and return to the chat with the
  // "Requested" bubble immediately (no success screen — frame 11 is the chat).
  // Delivery to the contact runs in the background inside `addOutgoingRequest`,
  // so there's no wait. `requestFinalizing` guards the async gap against a
  // double-tap; guarded on `flowContact` so a torn-down flow no-ops.
  const requestFinalizingRef = useRef(false)
  const handleConfirmRequest = useCallback(async () => {
    if (!flowContact || requestFinalizingRef.current) return
    const amount = parseFloat(enteredAmount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setFlowStep("failed")
      setFlowError("Invalid amount")
      return
    }
    setFlowError("")
    requestFinalizingRef.current = true
    try {
      // Exact base units from the entered value — the contact numpad caps at
      // 2 dp, so String(amount) round-trips exactly and parseUnits avoids the
      // float error of Math.round(amount * 10 ** decimals) at 18 dp.
      const amountAtomic = parseUnits(String(amount), TOKEN_DECIMALS).toString()
      await addOutgoingRequest({
        contactTag: flowContact.tag,
        amount,
        asset: WALLET_TOKEN_SYMBOL,
        amountAtomic,
        tokenDecimals: TOKEN_DECIMALS,
      })
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowContact(null)
      onRequestComplete()
    } catch (err) {
      setFlowError(err instanceof Error ? err.message : "Could not save request")
      setFlowStep("failed")
    } finally {
      requestFinalizingRef.current = false
    }
  }, [flowContact, enteredAmount, addOutgoingRequest, onRequestComplete])

  // The confirmation sheet's `.sending` Cancel (send flow only): aborts the
  // in-flight prove off-chain. A request no longer enters `.sending`.
  const onSendingCancel = useCallback(() => {
    cancel()
  }, [cancel])

  const onConfirmTap = useCallback(() => {
    if (flowMode === "send") {
      // Track the originating input step on first Confirm tap so cancel can
      // navigate back to the same screen with the user's values intact.
      setOriginatingStep("amount")
      // No undo timer for send: the sheet stays mounted with the paylink-style
      // Cancel button and dismisses to the chat the moment the signature
      // succeeds (the first proving stage hand-off). Proving/submit/mining run
      // detached, surfacing on the chat bubble + Activity row.
      void handleConfirmSend()
    } else {
      void handleConfirmRequest()
    }
  }, [flowMode, handleConfirmSend, handleConfirmRequest])

  // ─── onDone — runs the post-success cleanup, then fires the page callback

  const onDone = useCallback(async () => {
    if (flowMode === "send") {
      // Refresh balance + transactions before firing the page callback so the
      // page returns to a fresh state.
      refreshTransactions()
      const walletAsset = resolveAssetConstants(NETWORK as Network).DAI
      const tokenAddr = await ContractService.getInstance().getContractAddress("assertedToken")
      if (tokenAddr) {
        loadAssets({
          bypassLoadingCheck: true,
          tokensToUpdateBalance: [
            {
              address: tokenAddr.toString(),
              symbol: walletAsset.symbol,
              decimals: walletAsset.decimals,
              name: walletAsset.name,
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

  // ─── Equivalence pre-check ───────────────────────────────────────────────
  //
  // Pure, allocation-free. Recomputed on every input-relevant change but
  // delegates the actual fingerprint comparison to the wallet, which keeps
  // the hash logic in one place AND avoids re-allocating any fee method.
  // When inputs cannot be canonicalized into a
  // `ParkedProveInputs` (e.g. recipient unresolved), `isParkedMatch` is
  // false — the wallet's parked-fast-path uses its own canonical key at
  // submission time so a UI false-negative here is harmless.
  //
  // The actual derivation is hoisted into `buildParkedProveInputsCandidate`
  // (module-level pure helper) so `cancel` (declared earlier) can reuse the
  // same logic without TDZ-referencing this memo.
  const candidateInputs = useMemo<ParkedProveInputs | null>(() => {
    if (!wallet) return null
    return buildParkedProveInputsCandidate({ flowContact, walletAsset, enteredAmount })
  }, [wallet, flowContact, walletAsset, enteredAmount])

  const isParkedMatch = useMemo<boolean>(() => {
    if (!wallet || !candidateInputs) return false
    if (parkedProveStatus === "none") return false
    return wallet.matchesParkedProve(candidateInputs)
  }, [wallet, candidateInputs, parkedProveStatus])

  // ─── Walk-away discard ───────────────────────────────────────────────────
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
        // Lazy-start: release the anchor pin held by a speculative prepare when
        // the app backgrounds (iOS suspends JS — don't hold the pin + a stalled
        // sim across a long background). No-op once the send is confirmed.
        teardownPrepare("background")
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
  }, [wallet, teardownPrepare])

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
    const bal = (walletAsset as any)?.balance
    if (typeof bal === "number") return bal
    if (typeof bal === "string") {
      const n = parseFloat(bal)
      return Number.isFinite(n) ? n : 0
    }
    return 0
  }, [walletAsset])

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
   * Send-button derivation.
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

  // failureKind discriminator for the in-modal `.failed`
  // SheetState. Derived from the prefix of `flowError` set by `handleConfirmSend`
  // (or `cancel()` for the cancel-failed branch). Default "generic" → "Try again".
  const failureKind: "generic" | "submitted-tracking-failed" | "cancel-failed" =
    flowError.startsWith("Submitted; tracking failed")
      ? "submitted-tracking-failed"
      : flowError.startsWith("Cancel failed") || flowError.startsWith("[cancel-failed]")
      ? "cancel-failed"
      : "generic"

  // "View in Activity" handler for the
  // submitted-tracking-failed failure UI. Dismisses the modal and routes
  // the user to the activity tab via the existing `onSendComplete` callback
  // (the page wrapper handles the navigation side).
  const onViewActivity = useCallback(() => {
    setFlowStep("amount")
    setFlowError("")
    setFlowContact(null)
    onSendComplete()
  }, [onSendComplete])

  // "Retry cancel" handler — delegates to the shared
  // hook's `retryWriteback`. The hook fires the phased emit on success and
  // invokes `onWritebackSucceeded` (now drives synchronous refs cleanup +
  // setFlowStep("amount")); on failure it calls `onWritebackFailed` (already
  // wired to setFlowError + stay-in-failed). The previous `!confirmContextRef
  // .current` early-bail was a bug: `onAbortDrained` may have
  // already nulled the ref between the initial-cancel failure and the user's
  // Retry tap, which would route Retry to the silent fall-through and skip
  // the actual writeback. Now unconditional — the hook's internal
  // `writebackFailedIdsRef` no-op gate handles "nothing to retry."
  const onRetryCancel = useCallback(() => {
    inFlowCancel.retryWriteback()
  }, [inFlowCancel])

  const amountFlowProps = {
    mode: flowMode,
    step: flowStep,
    balance,
    // Assets-fetch completion, not `!!walletAsset`: a genuine $0 account never
    // has a walletAsset (zero balances are filtered out) but must still see the
    // insufficient-funds message instead of a silently disabled CTA.
    balanceLoaded: assetsLoaded,
    errorMessage: flowError,
    provingStage,
    provingElapsed,
    signing,
    failureKind,
    successTitle: successCopy.title,
    successSubtitle: successCopy.subtitle,
    onAmountEntered,
    onConfirmTap,
    onCancelConfirm,
    onRetry,
    onDone,
    onRequestLocalCancel: onSendingCancel,
    onViewActivity,
    onRetryCancel,
  }

  return {
    amountFlowProps,
    startAmount,
    startConfirm,
    cancel,
    // Parked-prove surface — SwiftUI binds directly to these.
    parkedProveStatus,
    parkedSendButtonState,
    isParkedMatch,
    originatingStep,
  }
}
