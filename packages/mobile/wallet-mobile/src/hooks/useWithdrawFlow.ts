/**
 * useWithdrawFlow — Orchestrates the L2→L1 withdraw flow end to end.
 *
 * Owns the UI state machine (amount → confirm → sending → success | failed),
 * wires the proving-progress emitter for the overlay, and stitches together
 * `TokenService.exitToL1Private`, `WithdrawalStorage`, and
 * `WithdrawalTrackingService` so the view layer only sees getters + actions.
 *
 * Finalization is chain-watched, not relayer-polled: oxide's relayer finalizes
 * the L2→L1 exit headlessly, so once the burn is mined the hook only ARMS the
 * `WithdrawalTrackingService` watcher (`watch`, not an HTTP POST) and the
 * tracker observes chain to `done`.
 *
 * Timing critical to remember:
 *   - Pre-arm persistence: the record is written to WithdrawalStorage at phase
 *     "submitting" BEFORE `exitToL1Private` is awaited. This covers an app
 *     kill between signing and the first watcher tick (resumeAll picks it up).
 *   - Mined persistence: once exitToL1Private resolves, the localId-keyed
 *     record is patched with l2TxHash/blockNumber/rawAmount via `markMined`
 *     (phase='l2_mined'), then `tracker.watch(record)` arms the chain watcher.
 *     l2TxHash is a secondary lookup, not the store key.
 *   - Double-tap guard: `inFlightRef` blocks a re-entrant submit() if the OS
 *     or a human double-tap beats the SwiftUI prop-disable window.
 *   - Abort cleanup: errors from exitToL1Private are classified by
 *     isPreSignError — only confirmed pre-sign failures (WebAuthn cancel,
 *     validation throws) remove the seed record. Post-sign failures patch it
 *     to phase='failed' so a potentially-landed burn stays recoverable.
 *   - Immediate-dismiss cancel: replaces
 *     park-for-re-tap with abort-and-discard. `cancel()` calls
 *     `wallet.requestLocalCancel`; on `'aborted-local'`, writes CANCELLED
 *     via the cross-store router and the hook's `onCleaningUp` synchronously
 *     returns the modal to the confirm step (recipient + amount preserved).
 *     BB-drain ref cleanup runs out-of-band via the hook's auto-drain
 *     subscription + `onAbortDrained`. On `'too-late'`, the L2 burn already
 *     submitted — alert + dismiss to home; do NOT corrupt the row.
 *   - Stale closures: values that cross the exitToL1Private await (recipient,
 *     amount, alias) are captured into a ref at Confirm tap so the hook can't
 *     read a mutated state mid-flight.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert } from "react-native"
import { isHash, type Address, type Hex } from "viem"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  nextOperationId,
  QueueStatus,
  SubmittedPendingRecordPersistError,
  isPaylinkPreDispatchAbortError,
} from "@obsidion/sdk"
import { type Deferred, fingerprint } from "./lazyStart"
import { useLazyPrepare } from "./useLazyPrepare"
import {
  useAccountContext,
  useAssetContext,
  TxLifecycleService,
  useAztecContext,
} from "@obsidion/front-core"

import { asyncStorageAdapter } from "../platform/adapters"
import {
  WithdrawalStorage,
  WithdrawalTrackingService,
  type WithdrawalProvenance,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useInFlowCancel } from "./useInFlowCancel"
import { logger } from "@/utils/logger"

/**
 * stage → QueueStatus mapping for the withdraw row's `detailedStatus`
 * mirror. Drives the activity-row in-flight bubble copy on the
 * cancel-eligible window. Mining handled separately because the wallet emits
 * Mining BEFORE `aztecNode.sendTx` — the post-mine status is owned by the
 * tracker, not this mapping.
 */
function mapProvingStageToWithdrawStatus(stage: ProvingStage): QueueStatus | undefined {
  switch (stage) {
    case ProvingStage.Simulating:
      return QueueStatus.SIMULATING
    case ProvingStage.Witgen:
    case ProvingStage.Proving:
      return QueueStatus.PROVING
    case ProvingStage.Mining:
      return QueueStatus.MINING
    default:
      return undefined
  }
}

export type WithdrawStep =
  | "idle"
  | "amount"
  | "confirm"
  | "sending"
  | "detail"
  | "success"
  | "failed"

export interface WithdrawInitiateParams {
  recipient: Address
  recipientAlias?: string
  recipientProvenance: WithdrawalProvenance
  tokenSymbol?: string
}

interface PendingDraft {
  localId: string
  /** Op-id minted at submit() so proving-progress events route to this row. */
  operationId: string
  recipient: Address
  recipientAlias: string
  recipientProvenance: WithdrawalProvenance
  tokenSymbol: string
  /**
   * Live L2 tx hash captured the moment the wallet emits `Mining`. Drives
   * the `lifecycle.isRaceInPrep(liveTxHash)`
   * gate in the `exitToL1Private` catch path so a generic post-Mining
   * failure doesn't clobber the race-terminal subscriber's authoritative
   * cancel-related writeback. Mirrors the storage patch in `detailedStatusOff`.
   */
  l2TxHash?: Hex
}

export interface WithdrawFlowState {
  step: WithdrawStep
  recipient: Address | null
  recipientAlias: string
  recipientProvenance: WithdrawalProvenance
  amount: string
  tokenSymbol: string
  errorMessage: string
  l1TxHash: string
  /** Authoritative key for the in-flight record. Drives the retry path. */
  activeKey: string | null
  /**
   * True while a native passkey/WebAuthn modal is up during `sending`. Pushed
   * to the SwiftUI view to freeze its fixed 40s "Cancel (Ns)" countdown — the
   * manual signature is user-paced and shouldn't count against the estimate.
   * Mirrors `SendFundsLinkNative`'s `signing`. Bracketed by the
   * proving-progress `signing-start`/`signing-end` events.
   */
  signing: boolean
}

/**
 * Return shape of `useWithdrawFlow`. Named `UseWithdrawFlowResult` to avoid
 * colliding with `components/WithdrawFlow/types.ts#WithdrawFlowHandle`, which
 * describes the imperative ref surface exposed by the `<WithdrawFlowNative>`
 * component (a superset of the hook's result). The two were previously both
 * called `WithdrawFlowHandle` and had to be aliased at each import site.
 */
export interface UseWithdrawFlowResult extends WithdrawFlowState {
  initiate: (params: WithdrawInitiateParams) => void
  setAmount: (amount: string) => void
  goToConfirm: (amount: string) => void
  /** Return from the confirm sheet to the amount step. */
  goToAmount: () => void
  submit: () => Promise<void>
  /**
   * Confirm → kick off the L2 burn (`submit()` synchronously flips step →
   * `sending`, showing the gradient "Cancel (Ns)" CTA). The cancel CTA runs a
   * SwiftUI-local 40s proving-estimate countdown that pauses during passkey
   * signing and keeps spinning past 0; the modal flips to the in-flow `detail`
   * step only once the L2 burn is actually submitted (the txHash hand-off in
   * `submit()`), never on a countdown timer. Cancelling aborts the prove
   * off-chain via `cancel()`. Mirrors the paylink create/claim cancel model.
   */
  startWithdraw: () => void
  retry: () => Promise<void>
  reset: () => void
  /**
   * cancel an in-progress withdraw during `sending`.
   * Calls `wallet.requestLocalCancel` (abort-and-discard, replacing the
   * earlier park-for-re-tap semantics).
   *
   * Phase branches:
   * - `'aborted-local'` → abort fired during sim/witgen/proving. Write
   *   CANCELLED to `WithdrawalStorage` via the cross-store router (the
   *   row source registered by `recordPreSubmitWithdrawRow` routes the
   *   localId to `WithdrawalStorage.cancelByLocalId`); emit the
   *   cancelled-local terminal-state event; the hook's `onCleaningUp`
   *   synchronously returns the modal to `confirm` with state preserved.
   *   BB-drain ref cleanup runs out-of-band via the hook's auto-drain
   *   subscription + `onAbortDrained`.
   * - `'too-late'` → ctx.submitStarted=true (we're inside `aztecNode.sendTx`
   *   or persist). The L2 burn already submitted; corrupting the row to
   *   CANCELLED would mis-classify a successful withdrawal. Surface alert
   *   + dismiss to home.
   * - `'no-active-prove'` / `'suspended-no-op'` → defensive no-op.
   */
  cancel: () => void
}

/**
 * @deprecated Use `UseWithdrawFlowResult`. Kept as a type alias for back-
 * compat while call sites migrate off.
 */
export type WithdrawFlowHandle = UseWithdrawFlowResult

function generateLocalId(): string {
  // Small stable unique id — avoids a uuid dep. Prefixed so there's no chance
  // of colliding with an l2TxHash (0x + 64 hex).
  const rand = Math.random().toString(36).slice(2, 10)
  return `wdraw_${Date.now().toString(36)}_${rand}`
}

/**
 * Classify an exitToL1Private failure as pre-sign (safe to remove the seed
 * record) or post-sign (keep it — the tx may have landed). Conservative:
 * only known pre-sign patterns return true. Anything else is treated as
 * post-sign to prevent orphaning a possibly-successful burn.
 */
function isPreSignError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const m = err.message.toLowerCase()
  return (
    m.includes("user cancelled") ||
    m.includes("user canceled") ||
    m.includes("webauthn") ||
    m.includes("passkey") ||
    m.includes("attestation") ||
    m.includes("invalid amount") ||
    m.includes("invalid recipient")
  )
}

export function useWithdrawFlow(): UseWithdrawFlowResult {
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()

  // ── State ──────────────────────────────────────────────────────────────────
  const [step, setStep] = useState<WithdrawStep>("idle")
  const [recipient, setRecipient] = useState<Address | null>(null)
  const [recipientAlias, setRecipientAlias] = useState<string>("")
  const [recipientProvenance, setRecipientProvenance] =
    useState<WithdrawalProvenance>("saved-recipient")
  const [amount, setAmountState] = useState<string>("")
  const [tokenSymbol, setTokenSymbol] = useState<string>(WALLET_TOKEN_SYMBOL)
  const [errorMessage, setErrorMessage] = useState<string>("")
  const [l1TxHash, setL1TxHash] = useState<string>("")
  const [activeKey, setActiveKey] = useState<string | null>(null)

  // Live mirror of `step` so async callbacks (the post-submit txHash hand-off,
  // the proving-progress signing listeners) read the current step without stale
  // closures. Mirrors `usePaymentFlow.flowStepRef`.
  const stepRef = useRef(step)
  useEffect(() => {
    stepRef.current = step
  }, [step])

  // True while a native passkey/WebAuthn modal is up during `sending`. Pushed
  // to the SwiftUI view to freeze its fixed 40s "Cancel (Ns)" countdown so the
  // user-paced manual signature isn't counted against the estimate. The
  // countdown itself lives in SwiftUI (a `@State` timer in WithdrawCancelButton,
  // mirroring the paylink `PaylinkProvingSheet`) — there is no TS-side window
  // timer, and the `sending → detail` transition is driven solely by the
  // txHash hand-off in `submit()`, never by a countdown.
  const [signing, setSigning] = useState(false)

  // Captured snapshot for the in-flight submit — resolves stale-closure bugs
  // between Confirm tap and exitToL1Private resolving.
  const pendingDraftRef = useRef<PendingDraft | null>(null)

  // Reentrance guard: covers rapid double-tap on Confirm where the SwiftUI
  // prop-disable has not yet propagated via DispatchQueue.main.async. Set
  // synchronously on entry, released in finally so a throw can't strand it.
  const inFlightRef = useRef<boolean>(false)
  // Per-attempt Symbol token for the pre-wallet-context window.
  // `pendingDraftRef` is set synchronously
  // BEFORE the first await, but the wallet's `withProvingScope` doesn't
  // register an operation context until inside `tokenService.exitToL1Private`
  // (after `recordPreSubmitWithdrawRow`). During that window
  // `wallet.requestLocalCancel()` returns `'no-active-prove'` — silent
  // no-op that drops the user's visible Cancel tap. The wrapper `cancel`
  // invalidates this Symbol; the resume check inside `submit` tears down
  // the seed record before the wallet is dispatched. Mirrors the
  // `inFlightAttemptRef` pattern in `SendFundsLinkNative.handleSendTap`
  // and `usePaymentFlow.handleConfirmSend`.
  const inFlightAttemptRef = useRef<symbol | null>(null)

  // Pre-mine `failed` retry: `retry` writes the failed row's localId here
  // before re-running the burn, and `runWithdraw` consumes it exactly once so
  // the row transitions (failed → submitting) instead of minting a ghost row.
  // Undefined for a fresh (non-retry) run.
  const pendingReuseLocalIdRef = useRef<string | undefined>(undefined)

  // ─── Lazy-start prepare ──────────────────────────────────────────────────
  //
  // The speculative withdraw (`startWithdraw`) begins at confirm-screen mount
  // (sync + sim + TEE finalize running behind the wallet's `confirmGate`).
  // `submit` (Confirm tap) resolves the gate; `teardownPrepare` (dismiss / TTL /
  // input-change / unmount) rejects it while still `phase === "speculative"`.
  // The orchestration lives in the shared `useLazyPrepare` hook; the
  // withdraw-specific seams are wired here.
  //
  // `prepareAwaitingGateRef` is true only while `startWithdraw` is parked on the
  // gate (post-prep, pre-sign). It partitions seed-row removal: the pre-gate
  // window is owned by the existing `isCancelled` gate → marked-abort catch
  // (`store.remove`); the parked-on-gate window is owned by `teardownRow` (the
  // plain-`AbortError` catch defers to `onAbortDrained` and does NOT remove).
  // `store.remove` is idempotent, so a benign double in the overlap is harmless.
  const {
    registerRunPrepare,
    armPrepare,
    resolveConfirm,
    teardownPrepare,
    getPhase,
    prepareAwaitingGateRef,
  } = useLazyPrepare({
    beginSending: () => {
      setStep("sending")
      setErrorMessage("")
    },
    canStartEager: () => !(inFlightRef.current || pendingDraftRef.current),
    teardownRow: ({ awaitingGate }) => {
      // Pre-gate window: invalidate the attempt so the SDK `isCancelled` gate
      // throws the marked abort, whose catch does `store.remove`.
      inFlightAttemptRef.current = null
      // Parked-on-gate window: own the seed-row removal (idempotent).
      if (awaitingGate) {
        const d = pendingDraftRef.current
        if (d) {
          const store = WithdrawalStorage.get(asyncStorageAdapter)
          void store.remove(d.localId).catch((err) => {
            logger.warn("[useWithdrawFlow] teardownPrepare remove failed:", err)
          })
          TxLifecycleService.getInstance().unregisterRowSource(d.localId)
        }
        pendingDraftRef.current = null
      }
      inFlightRef.current = false
    },
    logLabel: "withdraw",
  })

  // shared cancel state machine + double-tap latch +
  // immediate-dismiss contract. `onCleaningUp` synchronously returns the
  // user to the confirm screen (the originating step they tapped Confirm
  // from); the hook's `onAbortDrained` cleans up the in-flight refs once
  // BB native drains.
  const inFlowCancel = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "withdraw",
    getIds: useCallback(() => {
      const d = pendingDraftRef.current
      return d ? { queueId: d.localId, operationId: d.operationId } : null
    }, []),
    onCleaningUp: useCallback(() => {
      // return to confirm with recipient + amount
      // preserved (the user came FROM confirm when they tapped Confirm —
      // the "back here" target is confirm, not amount).
      setStep("confirm")
      setErrorMessage("")
    }, []),
    onAbortDrained: useCallback(() => {
      // BB-drain ref cleanup. pendingDraftRef carries the localId /
      // operationId / l2TxHash captured at Confirm tap; cleared once BB
      // finishes draining the aborted prove. inFlightRef is the
      // reentrance guard for submit().
      pendingDraftRef.current = null
      inFlightRef.current = false
    }, []),
    onTooLate: useCallback(() => {
      Alert.alert("Withdrawal sent", "Withdrawal already sent — view it in Activity")
      // Inline reset (the bound `reset` callback is declared later; using it
      // here would require a forward reference).
      setSigning(false)
      setStep("idle")
      setRecipient(null)
      setRecipientAlias("")
      setRecipientProvenance("saved-recipient")
      setAmountState("")
      setErrorMessage("")
      setL1TxHash("")
      setActiveKey(null)
      pendingDraftRef.current = null
      inFlightRef.current = false
      provingProgress.emitReset()
    }, []),
    onWritebackFailed: useCallback((err) => {
      // Surface the failure inline on the confirm screen. The next user
      // gesture (re-tap Confirm) clears the message via setErrorMessage("")
      // at the top of submit(). The hook's auto-drain subscription
      // independently fires onAbortDrained when BB drains to clean refs.
      logger.warn("[useWithdrawFlow] cancelPreSubmitByQueueId failed; surfacing inline error:", err)
      setErrorMessage(`Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`)
    }, []),
  })

  // Removed the per-stage proving UI subscription
  // (handleStageStart/Complete/Reset + provingStage/provingElapsed state).
  // The detailedStatusOff listener inside `startWithdraw()` still patches the
  // `WithdrawalRecord`'s `detailedStatus` + `l2TxHash` on Mining; that's
  // independent of the React state used by the modal.

  // Immediate-dismiss: `useInFlowCancel`'s internal
  // auto-drain subscription owns latch reset + ref cleanup via the
  // `onAbortDrained` callback wired above.

  // Freeze / resume the SwiftUI "Cancel (Ns)" countdown around the passkey
  // signing modal. `provingProgress` is a global singleton and `createSignFn`
  // is shared by every WebAuthn flow, so gate the *pause* on this flow actually
  // sending (single-flight already prevents concurrent proves, but this keeps
  // an unrelated flow's signing from touching our state). End always clears
  // (idempotent). A prove emits start→end sequentially (never nested), so a
  // boolean suffices. Mirrors `SendFundsLinkNative`'s signing wiring.
  useEffect(() => {
    const handleSigningStart = () => {
      if (stepRef.current === "sending") setSigning(true)
    }
    const handleSigningEnd = () => setSigning(false)
    const handleReset = () => setSigning(false)
    provingProgress.on("signing-start", handleSigningStart)
    provingProgress.on("signing-end", handleSigningEnd)
    provingProgress.on("reset", handleReset)
    return () => {
      provingProgress.off("signing-start", handleSigningStart)
      provingProgress.off("signing-end", handleSigningEnd)
      provingProgress.off("reset", handleReset)
    }
  }, [])

  // ── Actions ────────────────────────────────────────────────────────────────

  const initiate = useCallback((params: WithdrawInitiateParams) => {
    setRecipient(params.recipient)
    setRecipientAlias(params.recipientAlias ?? "")
    setRecipientProvenance(params.recipientProvenance)
    setTokenSymbol(params.tokenSymbol ?? WALLET_TOKEN_SYMBOL)
    setAmountState("")
    setErrorMessage("")
    setL1TxHash("")
    setActiveKey(null)
    pendingDraftRef.current = null
    // Defensive reset of the in-flight
    // guard. The submit() finally always clears it on the happy path, but
    // re-entering via `initiate` after a previous run guarantees fresh
    // state regardless of any earlier abnormal termination.
    inFlightRef.current = false
    setSigning(false)
    setStep("amount")
  }, [])

  const setAmount = useCallback((value: string) => {
    setAmountState(value)
  }, [])

  const goToConfirm = useCallback((value: string) => {
    setAmountState(value)
    setStep("confirm")
  }, [])

  const goToAmount = useCallback(() => {
    setSigning(false)
    setStep("amount")
  }, [])

  // Speculative withdraw pipeline (sync + sim + TEE finalize behind the
  // wallet's `confirmGate`). Started at confirm-screen mount by the prepare
  // effect (speculative) or by `submit`'s eager fallback. The UI flips to
  // "sending" on Confirm (in `submit`), not here.
  const runWithdraw = useCallback(
    async (gate: Deferred<void>) => {
      // Double-tap / reentrance guard. Release in finally so a throw anywhere
      // below can't strand the flow in a locked state.
      if (inFlightRef.current || pendingDraftRef.current) {
        return
      }
      inFlightRef.current = true

      // Per-attempt Symbol token for the pre-wallet-context window. Set
      // BEFORE any state changes so a
      // Cancel tap during the `recordPreSubmitWithdrawRow` await can
      // invalidate this attempt and the resume check below tears down the
      // seed record before the wallet is dispatched.
      const attemptId = Symbol("withdraw-submit")
      inFlightAttemptRef.current = attemptId

      try {
        if (!tokenService) {
          setErrorMessage("Wallet not ready — try again in a moment.")
          setStep("failed")
          return
        }
        if (!recipient) {
          setErrorMessage("No recipient selected.")
          setStep("failed")
          return
        }
        if (!amount || Number(amount) <= 0) {
          setErrorMessage("Enter a valid amount.")
          setStep("failed")
          return
        }

        // mint op-id at the top of submit so proving-progress events,
        // persisted record, and the cancelled-local catch emission all share
        // the same correlation key (mirrors `usePaymentFlow.handleConfirmSend`).
        const operationId = nextOperationId("withdraw")

        // Snapshot everything that crosses the await boundary. A pre-mine
        // `failed` retry reuses the failed row's localId (set by `retry` in
        // `pendingReuseLocalIdRef`, consumed exactly once here) so the row
        // transitions (failed → submitting) rather than orphaning a ghost row.
        const reuseLocalId = pendingReuseLocalIdRef.current
        pendingReuseLocalIdRef.current = undefined
        const draft: PendingDraft = {
          localId: reuseLocalId ?? generateLocalId(),
          operationId,
          recipient,
          recipientAlias,
          recipientProvenance,
          tokenSymbol,
        }
        pendingDraftRef.current = draft
        setActiveKey(draft.localId)
        setErrorMessage("")
        // Lazy-start: the UI flips to "sending" on Confirm (`submit`), not here —
        // `startWithdraw` runs speculatively while the confirm screen is shown.

        const store = WithdrawalStorage.get(asyncStorageAdapter)
        // Boot-wired singleton (app/_layout). Finalization is chain-watched:
        // once the burn is mined, `tracker.watch(record)` arms the on-chain
        // watcher (no HTTP POST) and oxide's relayer finalizes the L2→L1 exit
        // headlessly.
        const tracker = WithdrawalTrackingService.get()
        const lifecycle = TxLifecycleService.getInstance()

        // 1. Pre-POST persistence — record exists before the sign step so a crash
        //    between sign and first POST is recoverable by resumeAll on next launch.
        //    `recordPreSubmitWithdrawRow` registers the row source and writes the
        //    seed record atomically (well — sequentially with no rollback on
        //    create failure, matching the send/paylink writers' shape; the catch
        //    below handles cleanup).
        const seedRecord: WithdrawalRecord = {
          localId: draft.localId,
          operationId,
          recipient: draft.recipient,
          recipientAlias: draft.recipientAlias || undefined,
          recipientProvenance: draft.recipientProvenance,
          amount,
          tokenSymbol: draft.tokenSymbol,
          phase: "submitting",
          detailedStatus: QueueStatus.SIMULATING,
          startTime: Date.now(),
        }

        try {
          await lifecycle.recordPreSubmitWithdrawRow(seedRecord)
        } catch (err) {
          logger.warn("[useWithdrawFlow] failed to seed WithdrawalStorage:", err)
          setErrorMessage("Couldn't open a withdrawal slot — try again.")
          setStep("failed")
          pendingDraftRef.current = null
          lifecycle.unregisterRowSource(draft.localId)
          return
        }

        // If Cancel was tapped during the `recordPreSubmitWithdrawRow`
        // await, the wrapper `cancel`
        // invalidated `inFlightAttemptRef`. Tear down the seed record and
        // bail before dispatching the wallet — closes the
        // pre-wallet-context silent-drop class (mirrors the post-mint
        // Symbol gates in `usePaymentFlow.handleConfirmSend` and
        // `SendFundsLinkNative.handleSendTap`).
        if (inFlightAttemptRef.current !== attemptId) {
          try {
            await store.remove(draft.localId)
          } catch (removeErr) {
            logger.warn(
              "[useWithdrawFlow] failed to remove seed record after pre-context cancel:",
              removeErr,
            )
          }
          lifecycle.unregisterRowSource(draft.localId)
          pendingDraftRef.current = null
          // inFlightRef + step already cleared by the wrapper cancel.
          return
        }

        // op-id-scoped subscriber that mirrors proving-progress stages onto
        // the WithdrawalRecord's `detailedStatus`. `TxLifecycleService.subscribeToProvingProgress`
        // writes to TransactionStorage only — withdraw rows live in WithdrawalStorage,
        // so this hook owns the bridge for them. Detached after the sending phase
        // resolves (success / failed / cancel-after-burn).
        //
        // On Mining, ALSO patch `l2TxHash`. The wallet emits Mining BEFORE
        // `aztecNode.sendTx` with the proven tx hash already computed (see
        // ProvingProgressEvent.txHash docstring). Without this, the
        // detail-sheet bridge-DTO `remediation` extension cannot
        // resolve a usable L2 hash for `wallet.proveCancel` — `markMined`
        // doesn't write `l2TxHash` until AFTER the L2 mine, which is too late
        // for the early-cancel window.
        const detailedStatusOff = (() => {
          const handler = (e: { stage: ProvingStage; operationId?: string; txHash?: string }) => {
            if (e.operationId !== operationId) return
            const mapped = mapProvingStageToWithdrawStatus(e.stage)
            if (mapped === undefined) return
            const patch: Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "phase"> = {
              phase: "submitting",
              detailedStatus: mapped,
            }
            if (e.stage === ProvingStage.Mining && e.txHash && isHash(e.txHash)) {
              patch.l2TxHash = e.txHash
              // Also update the live draft so the catch path's
              // `lifecycle.isRaceInPrep(liveTxHash)` gate
              // can see the L2 tx hash for the active in-flight withdrawal.
              // Without this, a cancel race that fires after Mining but
              // before `markMined` resolves would slip through the gate
              // and the generic catch would patch the row to phase=failed,
              // racing the race-terminal subscriber's authoritative writeback.
              if (pendingDraftRef.current) {
                pendingDraftRef.current = {
                  ...pendingDraftRef.current,
                  l2TxHash: e.txHash,
                }
              }
            }
            // Mining is post-submit (the wallet emits it BEFORE node.sendTx).
            // Patching at Mining is fine — the row is still phase: "submitting"
            // until markMined runs.
            void store.patch(draft.localId, patch).catch((err) => {
              logger.warn("[useWithdrawFlow] detailedStatus patch failed:", err)
            })
          }
          provingProgress.on("stage-start", handler)
          return () => provingProgress.off("stage-start", handler)
        })()

        // 2. Sign + submit the L2 burn. The SDK entrypoint signing path triggers
        //    the implicit WebAuthn/passkey prompt.
        //
        // HAND-OFF after submit (post-persist), not
        // after mining. `handle.txHash` resolves once the wallet has finished
        // `aztecNode.sendTx` + `persistPendingRecord`. The mining wait runs
        // detached so the modal can dismiss as soon as the L2 burn is on-
        // chain — mirrors `usePaymentFlow.handleConfirmSend`'s handed-off
        // pattern. Without this, the user stares at a "Submitting…" CTA
        // for the entire L2 mine window (~minutes on testnet).
        let submittedTxHash: string
        try {
          if (!obsidionAccount) {
            throw new Error(
              "ObsidionAccount not available — required for exit-to-L1 spend-metadata resolution.",
            )
          }
          // `exitToL1Private` nullifies the burned note for the L1 exit message;
          // TokenService.exitToL1Private hard-requires a spend-metadata resolver.
          const resolveSpendMetadata = await obsidionAccount.makeSpendMetadataResolver()
          const ethRecipient = EthAddress.fromString(draft.recipient)
          // Lazy-start: from here the run parks on `confirmGate` inside
          // `wallet.sendTx` (after simulation, before sign/prove/submit). Mark
          // the parked-on-gate window so `teardownPrepare` owns the seed-row
          // removal for a dismiss that lands while parked (the plain-AbortError
          // catch below defers to `onAbortDrained` and does NOT remove).
          prepareAwaitingGateRef.current = true
          const handle = await tokenService.exitToL1Private(ethRecipient, amount, {
            // thread op-id and kind so wallet.sendTx (via interaction.send)
            // emits proving-progress events with operationId set, registers a
            // matching ProvingOperationContext, and tags persisted records with
            // `kind: "withdraw"` so the cancelled-local dedupe key composes
            // correctly.
            //
            // Immediate-cancel-dismiss: forward `isCancelled` so the
            // SDK's pre-dispatch gate inside `TokenService.exitToL1Private`
            // can throw the MARKED AbortError on a fresh Cancel tap. The catch
            // below discriminates via `isPaylinkPreDispatchAbortError`.
            operationId,
            kind: "withdraw",
            isCancelled: () => inFlightAttemptRef.current !== attemptId,
            resolveSpendMetadata,
            // Lazy-start: block sign/prove/submit until the user confirms; run
            // `silent` so the speculative pre-confirm phase emits no premature
            // ServiceBase `PROVING_AND_SENDING` status. The `detailedStatus`
            // listener (stage-start) is unaffected (those emits are
            // unconditional); the detached continuation re-drives the terminal.
            confirmGate: gate.promise,
            silent: true,
          })
          // `cancel()` uses `wallet.requestLocalCancel`
          // (abort, not park). Cancel during sim/witgen/proving raises
          // `AbortError` from this await — caught below and short-circuits
          // before any storage writeback. The post-submit `'too-late'` race
          // is guarded by the `submitStarted` flag: cancels fired post-
          // sendTx short-circuit in `cancel()` before reaching the wallet,
          // so this await returns normally.
          submittedTxHash = await handle.txHash
          // Lazy-start + silent: the gate resolved and the L2 burn is submitted,
          // so we're past the parked-on-gate window. Re-emit the Mining-complete
          // that `silent` suppressed in ServiceBase so any global proving
          // listener reaches a terminal state (the withdraw row itself is
          // finalized by the detached `markMined` below). Mirrors the SEND slice.
          prepareAwaitingGateRef.current = false
          provingProgress.emitStageComplete(ProvingStage.Mining, operationId)

          // ─── Detached: mining wait + post-mine bookkeeping ───────────────
          //
          // The modal dismisses (step="success" below); this continuation
          // runs in the background. A React unmount of the hook does not
          // cancel `handle.txPromise`. Errors here are logged, not surfaced
          // — the row stays at phase: "submitting" so the activity feed
          // shows it as in-flight; the next app launch's resumeAll picks
          // it up via the persisted seed record.
          const detachedDraft = draft
          const detachedDetailedStatusOff = detailedStatusOff
          const detachedHandle = handle
          void (async () => {
            try {
              const settled = await detachedHandle.txPromise
              const blockNumber =
                settled?.blockNumber !== undefined && settled.blockNumber !== null
                  ? Number(settled.blockNumber)
                  : NaN
              if (!settled?.txHash || Number.isNaN(blockNumber) || settled?.amount === undefined) {
                logger.warn("[useWithdrawFlow] detached: SDK returned incomplete settled payload", {
                  settled,
                })
                detachedDetailedStatusOff()
                lifecycle.unregisterRowSource(detachedDraft.localId)
                return
              }
              try {
                const minedRecord = await store.markMined(
                  detachedDraft.localId,
                  settled.txHash,
                  blockNumber,
                  settled.amount.toString(),
                )
                // race-in-prep gating. If a Cancel/Speed-Up race is
                // being prepared for this L2 tx hash, skip `tracker.watch`
                // — the race-terminal subscriber owns both the mined-as-
                // original (calls tracker.watch) and mined-as-replacement
                // (writes phase=failed via cancelByLocalId) outcomes.
                const raceInPrep = lifecycle.isRaceInPrep(settled.txHash)
                if (!raceInPrep) {
                  try {
                    await tracker.watch(minedRecord)
                  } catch (trackerErr) {
                    logger.warn("[useWithdrawFlow] detached: tracker.watch failed:", trackerErr)
                    setTimeout(() => {
                      void tracker.watch(minedRecord).catch((retryErr) => {
                        logger.warn(
                          "[useWithdrawFlow] detached: in-session tracker retry failed:",
                          retryErr,
                        )
                      })
                    }, 30_000)
                  }
                }
              } catch (markErr) {
                logger.warn("[useWithdrawFlow] detached: markMined failed:", markErr)
              }
            } catch (txPromiseErr) {
              // Mining-wait error (waitForTx timeout, node 5xx). The seed
              // record stays at phase: "submitting"; resumeAll picks up
              // on next app launch. Don't surface to UI — modal already
              // dismissed.
              logger.warn("[useWithdrawFlow] detached: mining wait failed:", txPromiseErr)
            } finally {
              detachedDetailedStatusOff()
              lifecycle.unregisterRowSource(detachedDraft.localId)
            }
          })()
        } catch (err) {
          // Immediate-cancel-dismiss: MARKED pre-dispatch AbortError.
          // The SDK gate inside `TokenService.exitToL1Private` fires
          // when our `isCancelled` predicate returns true — i.e. cancel
          // happened during SDK prep, BEFORE `withProvingScope` opened. No
          // L2 burn was submitted; remove the seed record so a refresh
          // doesn't think the withdrawal is still in flight.
          if (isPaylinkPreDispatchAbortError(err)) {
            detailedStatusOff()
            try {
              await store.remove(draft.localId)
            } catch (removeErr) {
              logger.warn(
                "[useWithdrawFlow] failed to remove seed record after pre-dispatch abort:",
                removeErr,
              )
            }
            lifecycle.unregisterRowSource(draft.localId)
            pendingDraftRef.current = null
            // inFlightRef + step already cleared by the wrapper cancel.
            return
          }
          // Immediate-dismiss: AbortError early-return.
          // `cancel()` already wrote CANCELLED via the cross-store router and
          // the hook's `onCleaningUp` already returned the modal to `confirm`
          // synchronously; falling through to the generic-failure writeback
          // would clobber the row's `cancelReason` with a generic error
          // message and flip the modal to `failed`.
          const isAbort =
            err instanceof Error && (err.name === "AbortError" || err.message === "AbortError")
          if (isAbort) {
            detailedStatusOff()
            // pendingDraftRef + inFlightRef are cleared by the hook's
            // `onAbortDrained` once BB native drains. Don't emitReset() —
            // the wallet's scope finally owns the operation-context-change
            // emission that releases the drain subscription.
            return
          }

          // The L2 burn IS
          // on-chain even though local persist failed. Do NOT patch the row
          // to phase=failed — the user would think the burn never happened
          // and see funds stranded. Surface the typed error so the activity-
          // tab tracker can pick up the tx by hash and the user can monitor
          // it. Mirrors the `SubmittedPendingRecordPersistError` handling
          // in usePaymentFlow.handleConfirmSend.
          if (err instanceof SubmittedPendingRecordPersistError) {
            logger.error(
              "[useWithdrawFlow] L2 burn submitted but pending-record persist failed:",
              err.message,
            )
            // The L2 burn IS on-chain — the error carries its hash. Persist that
            // hash onto the seed row (awaited, here in the runner's own catch) so
            // a later retry sees `record.l2TxHash` and RE-CHECKS via the tracker
            // instead of re-burning (double-spend). Keep phase "submitting" (NOT
            // "failed") in storage — the tx landed; the watcher / resumeAll
            // finalizes it. Prefer the error's hash; fall back to the Mining
            // hash captured synchronously into `pendingDraftRef`.
            const observedTxHash = isHash(err.txHash)
              ? err.txHash
              : pendingDraftRef.current?.l2TxHash
            if (observedTxHash) {
              try {
                await store.patch(draft.localId, {
                  phase: "submitting",
                  l2TxHash: observedTxHash,
                })
              } catch (patchErr) {
                logger.warn(
                  "[useWithdrawFlow] failed to persist l2TxHash after persist error:",
                  patchErr,
                )
              }
            }
            // Surface the failure to the modal so the user can navigate to
            // Activity to monitor the tx.
            setErrorMessage(`Submitted; tracking failed: ${err.cause.message}`)
            setStep("failed")
            pendingDraftRef.current = null
            detailedStatusOff()
            provingProgress.emitReset()
            return
          }

          // The seed record is already persisted. Three cases to distinguish:
          //
          // - Pre-sign reject (WebAuthn cancel, validation throw): the L2 tx
          //   never left the client, so it's safe to remove the seed record.
          // - Post-sign failure (proving error, txPromise timeout, node 5xx):
          //   the tx may have landed. Removing the record orphans a potential
          //   burn — funds stranded. Keep the record at phase='failed' with a
          //   clear error so the bubble surfaces and the user can retry from
          //   the Activity feed once the tx either confirms or definitively
          //   doesn't.
          // - Race in flight against this withdraw's L2 burn. Skip the
          //   generic phase=failed writeback — the race-terminal subscriber is
          //   the authoritative writer for cancel-related failure metadata
          //   (cancelReason). Letting both writers run would clobber the
          //   subscriber's `cancelReason` with a generic error message.
          logger.warn("[useWithdrawFlow] exitToL1Private failed:", err)
          const message = err instanceof Error ? err.message : "Withdrawal failed to sign."
          const liveTxHash = pendingDraftRef.current?.l2TxHash
          const raceClaimed = liveTxHash !== undefined && lifecycle.isRaceInPrep(liveTxHash)
          if (raceClaimed) {
            // The race-terminal subscriber owns the writeback for this row.
            // Surface the failure to the local UI but do NOT touch storage.
            setErrorMessage(message)
            setStep("failed")
            pendingDraftRef.current = null
            detailedStatusOff()
            provingProgress.emitReset()
            return
          }
          if (isPreSignError(err)) {
            try {
              await store.remove(draft.localId)
            } catch (removeErr) {
              logger.warn("[useWithdrawFlow] failed to remove orphaned seed record:", removeErr)
            }
            // Pre-sign error never landed an L2 burn → this row terminates
            // immediately and the cross-store cancel router has nothing to
            // route to. Free the registry entry.
            lifecycle.unregisterRowSource(draft.localId)
          } else {
            // Post-sign failure: the burn MAY have dispatched. If the wallet
            // reached `Mining` it emitted the L2 hash, captured synchronously
            // into `pendingDraftRef.current.l2TxHash` (the async detailedStatus
            // patch is NOT guaranteed to have landed yet). Persist it onto the
            // failed row — awaited, in the runner's own catch — so the failed row
            // carries the hash whenever the burn was ever broadcast. `retry` then
            // RE-CHECKS (never re-burns) for any row with an `l2TxHash`; a
            // hash-less failed row reliably means "never dispatched" (failure
            // before Mining) — the only case safe to re-burn.
            const observedTxHash = pendingDraftRef.current?.l2TxHash
            try {
              await store.patch(draft.localId, {
                phase: "failed",
                error: message,
                ...(observedTxHash ? { l2TxHash: observedTxHash } : {}),
              })
            } catch (patchErr) {
              logger.warn("[useWithdrawFlow] failed to mark failed seed record:", patchErr)
            }
          }
          setErrorMessage(message)
          setStep("failed")
          pendingDraftRef.current = null
          detailedStatusOff()
          provingProgress.emitReset()
          return
        }

        // ─── Hand off — flip to the in-flow `detail` step; mining runs detached ──
        //
        // The L2 burn is submitted — THIS is the sole `sending → detail`
        // trigger (the SwiftUI cancel countdown is purely cosmetic and never
        // transitions). Guard on `stepRef === "sending"` (mirrors usePaymentFlow's
        // txHash hand-off): if the user cancelled (step → confirm) this await
        // would have thrown AbortError before reaching here anyway.
        pendingDraftRef.current = null
        setActiveKey(draft.localId)
        setL1TxHash("")
        if (stepRef.current === "sending") {
          setStep("detail")
        }
      } finally {
        inFlightRef.current = false
      }
    },
    [amount, tokenService, recipient, recipientAlias, recipientProvenance, tokenSymbol],
  )

  // Register the speculative runner. `startWithdraw` closes over the hook's
  // returned `prepareAwaitingGateRef`, so it is defined after `useLazyPrepare`
  // and wired here (render-phase) rather than passed as a constructor arg.
  registerRunPrepare(runWithdraw)

  // Confirm tap: resolve a live speculative gate, or run the eager fallback via
  // the shared hook. Keeps the `submit` name + async signature so
  // `useWithdrawIntegration.handleWithdrawConfirm` is unchanged.
  const submit = useCallback(async () => {
    resolveConfirm()
  }, [resolveConfirm])

  // Speculative prepare on confirm-screen mount: kick off `startWithdraw`
  // behind the confirm gate the moment `step === "confirm"`, overlapping the
  // user's dwell. Single-flight by input fingerprint; cleanup tears down on
  // leaving confirm or unmount. (The withdraw amount is fixed at `goToConfirm`,
  // so the fingerprint is stable across the dwell.)
  useEffect(() => {
    if (step !== "confirm") return
    if (!tokenService || !obsidionAccount || !recipient) return
    if (!amount || Number(amount) <= 0) return
    if (inFlightRef.current || pendingDraftRef.current) return
    armPrepare(fingerprint(recipient, amount, tokenSymbol))
    return () => {
      teardownPrepare("left-confirm")
    }
  }, [
    step,
    tokenService,
    obsidionAccount,
    recipient,
    amount,
    tokenSymbol,
    armPrepare,
    teardownPrepare,
  ])

  // Confirm → kick off the real burn pipeline. `submit()` synchronously flips
  // step → "sending" before its first await, so the sheet shows the gradient
  // "Cancel (Ns)" CTA at once while proving runs in the background. The cancel
  // CTA's countdown is a SwiftUI-local 40s proving estimate (pauses during
  // passkey signing, keeps spinning past 0); it is purely cosmetic and never
  // transitions the flow. The modal flips to the in-flow `detail` step only
  // when the L2 burn is actually submitted (the txHash hand-off in `submit()`).
  // Cancelling aborts the prove off-chain via `cancel()`. Mirrors the paylink
  // create/claim cancel model.
  const startWithdraw = useCallback(() => {
    void submit()
  }, [submit])

  /**
   * Retry from a `failed` row. Splits on whether the burn was ever broadcast:
   *
   * - Post-mine ("Check again"): the row carries an `l2TxHash` — the burn is
   *   mined + published and irreversibly finalizable (by our relayer or any
   *   third party), so the ONLY lever is to re-poll chain via the tracker. A
   *   re-burn would double-spend. The runner's catch persists the L2 hash onto
   *   the row whenever `Mining` was reached, so "has l2TxHash" reliably means
   *   "was broadcast" — not merely "the store happened to save it".
   * - Pre-mine ("Try again"): no `l2TxHash` means the failure landed BEFORE
   *   `Mining` ever emitted (never dispatched), so re-run the burn here, reusing
   *   the failed row's localId (via `pendingReuseLocalIdRef`) so the row
   *   transitions (failed → submitting) rather than orphaning a ghost row. Runs
   *   through the eager confirm path (`startWithdraw`) — no speculative dwell.
   */
  const retry = useCallback(async () => {
    if (!activeKey) {
      setErrorMessage("No in-flight withdrawal to retry.")
      return
    }
    const store = WithdrawalStorage.get(asyncStorageAdapter)
    const record = store.get(activeKey)
    // A dropped burn carries an l2TxHash but the pool definitively evicted it — its effect is
    // not on chain and cannot return, so it takes the re-burn path below, not "check again".
    if (record?.l2TxHash && !record.droppedBurn) {
      try {
        await WithdrawalTrackingService.get().retry(record.l2TxHash)
        setStep("sending")
        setErrorMessage("")
      } catch (err) {
        logger.warn("[useWithdrawFlow] check-again failed:", err)
        setErrorMessage(err instanceof Error ? err.message : "Couldn't re-check the withdrawal.")
      }
      return
    }
    // Pre-mine retry: the burn was never dispatched when either the row was
    // removed (a pre-sign failure) OR it is a definitively-recorded pre-Mining
    // `failed` row (phase "failed", no `l2TxHash`). Re-run it, reusing the
    // failed row's localId so the row transitions rather than orphaning a ghost.
    // A row still at `submitting` with no hash is AMBIGUOUS — a persist race
    // could hide a broadcast burn — so it is NEVER re-burned (the plan's
    // explicit "never broadcast" gate, not a bare `!l2TxHash`); it is left as
    // in-flight for the watcher / resumeAll to finalize.
    if (!record || record.phase === "failed") {
      pendingReuseLocalIdRef.current = activeKey
      startWithdraw()
      return
    }
    setErrorMessage("This withdrawal is still finalizing — check Activity.")
  }, [activeKey, startWithdraw])

  const reset = useCallback(() => {
    setSigning(false)
    // Lazy-start: if a speculative prepare is still in flight, tear it down
    // (reject the gate + remove the seed row) BEFORE nulling `pendingDraftRef`
    // below — otherwise the just-persisted speculative row would orphan (the
    // gate-reject's plain-AbortError catch defers removal to teardown). No-op
    // once the run is confirmed (preparePhase !== "speculative"). This is the
    // confirm-screen dismiss/back path (handleWithdrawBack → reset).
    if (getPhase() === "speculative") {
      teardownPrepare("reset")
    }
    setStep("idle")
    setRecipient(null)
    setRecipientAlias("")
    setRecipientProvenance("saved-recipient")
    setAmountState("")
    setErrorMessage("")
    setL1TxHash("")
    setActiveKey(null)
    pendingDraftRef.current = null
    inFlightRef.current = false
    provingProgress.emitReset()
  }, [getPhase, teardownPrepare])

  /**
   * Immediate-dismiss cancel during the sending step (abort, not park).
   *
   * Calls `wallet.requestLocalCancel`. On `'aborted-local'`, writes
   * CANCELLED to `WithdrawalStorage` via the cross-store router (the
   * row source registered by `recordPreSubmitWithdrawRow` routes the
   * localId to `WithdrawalStorage.cancelByLocalId`), emits the
   * cancelled-local terminal-state event, and the hook's `onCleaningUp`
   * synchronously returns the modal to `confirm` with recipient + amount
   * preserved. BB-drain ref cleanup runs out-of-band via `onAbortDrained`.
   * On `'too-late'`, the L2 burn already submitted — alert + reset to
   * home (the row tracker continues normally and the activity-tab bubble
   * surfaces the tx).
   */
  const cancel = useCallback(() => {
    // Clear the pause flag — Cancel can fire mid-signing; the SwiftUI countdown
    // unmounts with the `sending` step on the resulting transition anyway.
    setSigning(false)
    if (!obsidionWallet) {
      // Defensive: with no wallet the legacy reset semantics are the only
      // available behavior. Call reset() directly so the UI flips back.
      // (The hook would also no-op via onWalletMissing, but reset() does
      // a wider state cleanup specific to this flow.)
      reset()
      return
    }
    // Cancel is meaningful during the 5s window (`sending`) and on the in-flow
    // `detail` step. Outside those the integration-layer reset()/back behavior applies.
    if (step !== "sending" && step !== "detail") {
      return
    }
    // Capture the draft synchronously BEFORE any state changes — `reset()`
    // / failure paths null `pendingDraftRef.current`, so a transient race
    // where Cancel fires concurrently with `submit()`'s failure cleanup
    // would otherwise see a null draft mid-call.
    if (!pendingDraftRef.current) {
      // No abortable draft. From `detail` the L2 burn already handed off (the
      // txHash hand-off nulls the draft), so the off-chain abort window has
      // closed — surface the on-chain-cancel pointer and dismiss. On-chain
      // replacement-cancel lives in the Activity tx-detail per the in-flow /
      // Activity cancel split (see useActivityRowRemediation). During `sending`
      // (defensive) fall back to a recoverable step.
      if (step === "detail") {
        Alert.alert("Withdrawal sent", "Withdrawal already sent — cancel it from Activity")
        reset()
      } else {
        setStep("confirm")
      }
      return
    }
    // Synchronously invalidate the attempt token. The submit() resume check
    // (after `recordPreSubmitWithdrawRow`) tears down the seed record
    // if invalidated mid-pre-context-window. For the post-context
    // (proving) window, the hook's `onCleaningUp` also setStep("confirm")
    // (idempotent) and writes CANCELLED via the cross-store router. On
    // `too-late`, onTooLate alerts + resets to home.
    inFlightAttemptRef.current = null
    // Only pre-emptively bounce to confirm from the `sending` window — from
    // `detail` we let onCleaningUp (abort succeeded) or onTooLate (already
    // submitted) drive the transition, avoiding a confirm-sheet flash.
    if (step === "sending") {
      setStep("confirm")
      setErrorMessage("")
    }
    inFlowCancel.cancel()
  }, [obsidionWallet, step, reset, inFlowCancel])

  // ── Handle ─────────────────────────────────────────────────────────────────

  return useMemo(
    () => ({
      step,
      recipient,
      recipientAlias,
      recipientProvenance,
      amount,
      tokenSymbol,
      errorMessage,
      l1TxHash,
      activeKey,
      signing,
      initiate,
      setAmount,
      goToConfirm,
      goToAmount,
      submit,
      startWithdraw,
      retry,
      reset,
      cancel,
    }),
    [
      step,
      recipient,
      recipientAlias,
      recipientProvenance,
      amount,
      tokenSymbol,
      errorMessage,
      l1TxHash,
      activeKey,
      signing,
      initiate,
      setAmount,
      goToConfirm,
      goToAmount,
      submit,
      startWithdraw,
      retry,
      reset,
      cancel,
    ],
  )
}

/**
 * Shape of the `exitToL1Private` resolved result AFTER the SDK patch (Unit 1).
 * Exported for consumers that want to type the return value they hand to
 * their own helpers. The in-hook definition is inlined for clarity.
 */
export interface ExitToL1Result {
  txHash: string
  blockNumber: number
  amount: bigint
  humanReadableAmount: string
  l1Recipient: string
}

/** Re-export commonly-needed types for the view layer. */
export type { Address, Hex }
