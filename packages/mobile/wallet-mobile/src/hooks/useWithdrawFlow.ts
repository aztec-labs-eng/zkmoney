/**
 * useWithdrawFlow — Orchestrates the L2→L1 withdraw flow end to end.
 *
 * Owns the UI state machine (amount → confirm → sending → success | failed),
 * wires the proving-progress emitter for the overlay, and stitches together
 * `TokenService.exitToL1Private`, `WithdrawalStorage`, and
 * `WithdrawalTrackingService` so the view layer only sees getters + actions.
 *
 * Timing critical to remember:
 *   - Pre-POST persistence: the record is written to WithdrawalStorage at phase
 *     "submitting" BEFORE `exitToL1Private` is awaited. This covers an app
 *     kill between signing and the first relayer POST (resumeAll picks it up).
 *   - Mined persistence: once exitToL1Private resolves, the localId-keyed
 *     record is patched with l2TxHash/blockNumber/rawAmount and
 *     phase='l2_mined'. l2TxHash is a secondary lookup, not the store key.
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
  makeAbortError,
} from "@obsidion/sdk"
import {
  type Deferred,
  type LazyPreparePhase,
  LAZY_PREPARE_TTL_MS,
  makeDeferred,
  fingerprint,
  lazyLog,
} from "./lazyStart"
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
import { RELAYER_URL, RELAYER_HEADERS } from "../config"
import { useInFlowCancel } from "./useInFlowCancel"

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
  l2TxHash?: string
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
  submit: () => Promise<void>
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
  const [tokenSymbol, setTokenSymbol] = useState<string>("USDC")
  const [errorMessage, setErrorMessage] = useState<string>("")
  const [l1TxHash, setL1TxHash] = useState<string>("")
  const [activeKey, setActiveKey] = useState<string | null>(null)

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

  // ─── Lazy-start prepare ──────────────────────────────────────────────────
  //
  // The speculative withdraw (`startWithdraw`) begins at confirm-screen mount
  // (sync + sim + TEE finalize running behind the wallet's `confirmGate`).
  // `submit` (Confirm tap) resolves the gate; `teardownPrepare` (dismiss / TTL /
  // input-change / unmount) rejects it while still `phase === "speculative"`.
  // Mirrors `usePaymentFlow`'s SEND lazy-start. Single-flight: one live gate at
  // a time, keyed by input fingerprint.
  const prepareGateRef = useRef<Deferred<void> | null>(null)
  const preparePhaseRef = useRef<LazyPreparePhase | null>(null)
  const prepareFingerprintRef = useRef<string | null>(null)
  const prepareTtlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // True only while `startWithdraw` is parked on the gate (post-prep, pre-sign).
  // Partitions seed-row removal: the pre-gate window is owned by the existing
  // `isCancelled` gate → marked-abort catch (`store.remove`); the parked-on-gate
  // window is owned by `teardownPrepare` (the plain-`AbortError` catch defers to
  // `onAbortDrained` and does NOT remove). `store.remove` is idempotent, so a
  // benign double in the overlap is harmless.
  const prepareAwaitingGateRef = useRef<boolean>(false)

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
      console.warn(
        "[useWithdrawFlow] cancelPreSubmitByQueueId failed; surfacing inline error:",
        err,
      )
      setErrorMessage(
        `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
      )
    }, []),
  })

  // Off-chain teardown of a speculative prepare (the confirm screen's
  // dismiss/back, TTL, input-change, unmount). Gated to `phase ===
  // "speculative"` so it NEVER cancels a withdraw the user already confirmed.
  // Invalidates the attempt Symbol so the pre-gate-park window is removed by
  // the existing `isCancelled` gate → marked-abort catch; for the parked-on-
  // gate window (`prepareAwaitingGateRef`), removes the seed row here because
  // the plain-`AbortError` catch defers to `onAbortDrained` and does NOT
  // remove. Rejects the gate → `exitToL1Private`'s pre-sign abort throws →
  // releases the anchor pin.
  const teardownPrepare = useCallback((reason: string) => {
    if (preparePhaseRef.current !== "speculative") return
    preparePhaseRef.current = null
    prepareFingerprintRef.current = null
    if (prepareTtlTimerRef.current) {
      clearTimeout(prepareTtlTimerRef.current)
      prepareTtlTimerRef.current = null
    }
    // Pre-gate window: invalidate the attempt so the SDK `isCancelled` gate
    // throws the marked abort, whose catch does `store.remove`.
    inFlightAttemptRef.current = null
    // Parked-on-gate window: own the seed-row removal (idempotent).
    if (prepareAwaitingGateRef.current) {
      const d = pendingDraftRef.current
      if (d) {
        const store = WithdrawalStorage.get(asyncStorageAdapter)
        void store.remove(d.localId).catch((err) => {
          console.warn("[useWithdrawFlow] teardownPrepare remove failed:", err)
        })
        TxLifecycleService.getInstance().unregisterRowSource(d.localId)
      }
      pendingDraftRef.current = null
    }
    prepareGateRef.current?.reject(makeAbortError())
    prepareGateRef.current = null
    prepareAwaitingGateRef.current = false
    inFlightRef.current = false
    lazyLog("teardownPrepare withdraw reason=" + reason)
  }, [])

  // Smoke-feedback round-1: removed the per-stage proving UI subscription
  // (handleStageStart/Complete/Reset + provingStage/provingElapsed state).
  // The detailedStatusOff listener inside `startWithdraw()` still patches the
  // `WithdrawalRecord`'s `detailedStatus` + `l2TxHash` on Mining; that's
  // independent of the React state used by the modal.

  // Immediate-dismiss: `useInFlowCancel`'s internal
  // auto-drain subscription owns latch reset + ref cleanup via the
  // `onAbortDrained` callback wired above.

  // ── Actions ────────────────────────────────────────────────────────────────

  const initiate = useCallback((params: WithdrawInitiateParams) => {
    setRecipient(params.recipient)
    setRecipientAlias(params.recipientAlias ?? "")
    setRecipientProvenance(params.recipientProvenance)
    setTokenSymbol(params.tokenSymbol ?? "USDC")
    setAmountState("")
    setErrorMessage("")
    setL1TxHash("")
    setActiveKey(null)
    pendingDraftRef.current = null
    // Smoke-feedback round-2 issue B: defensive reset of the in-flight
    // guard. The submit() finally always clears it on the happy path, but
    // re-entering via `initiate` after a previous run guarantees fresh
    // state regardless of any earlier abnormal termination.
    inFlightRef.current = false
    setStep("amount")
  }, [])

  const setAmount = useCallback((value: string) => {
    setAmountState(value)
  }, [])

  const goToConfirm = useCallback((value: string) => {
    setAmountState(value)
    setStep("confirm")
  }, [])

  // Speculative withdraw pipeline (sync + sim + TEE finalize behind the
  // wallet's `confirmGate`). Started at confirm-screen mount by the prepare
  // effect (speculative) or by `submit`'s eager fallback. The UI flips to
  // "sending" on Confirm (in `submit`), not here.
  const startWithdraw = useCallback(async (gate: Deferred<void>) => {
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

      // Snapshot everything that crosses the await boundary.
      const draft: PendingDraft = {
        localId: generateLocalId(),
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
      const tracker = WithdrawalTrackingService.get({
        store,
        relayerUrl: RELAYER_URL,
        relayerHeaders: RELAYER_HEADERS,
      })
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
        console.warn("[useWithdrawFlow] failed to seed WithdrawalStorage:", err)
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
          console.warn(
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
        const handler = (e: {
          stage: ProvingStage
          operationId?: string
          txHash?: string
        }) => {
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
            console.warn("[useWithdrawFlow] detailedStatus patch failed:", err)
          })
        }
        provingProgress.on("stage-start", handler)
        return () => provingProgress.off("stage-start", handler)
      })()

      // 2. Sign + submit the L2 burn. The SDK entrypoint signing path triggers
      //    the implicit WebAuthn/passkey prompt.
      //
      // Smoke-feedback round-1: HAND-OFF after submit (post-persist), not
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
          // Round-6 (immediate-cancel-dismiss): forward `isCancelled` so the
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
            if (
              !settled?.txHash ||
              Number.isNaN(blockNumber) ||
              settled?.amount === undefined
            ) {
              console.warn(
                "[useWithdrawFlow] detached: SDK returned incomplete settled payload",
                { settled },
              )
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
              // being prepared for this L2 tx hash, skip `tracker.submit`
              // — the race-terminal subscriber owns both the mined-as-
              // original (calls tracker.submit) and mined-as-replacement
              // (writes phase=failed via cancelByLocalId) outcomes.
              const raceInPrep = lifecycle.isRaceInPrep(settled.txHash)
              if (!raceInPrep) {
                try {
                  await tracker.submit(minedRecord)
                } catch (trackerErr) {
                  console.warn(
                    "[useWithdrawFlow] detached: tracker.submit failed:",
                    trackerErr,
                  )
                  setTimeout(() => {
                    void tracker.submit(minedRecord).catch((retryErr) => {
                      console.warn(
                        "[useWithdrawFlow] detached: in-session tracker retry failed:",
                        retryErr,
                      )
                    })
                  }, 30_000)
                }
              }
            } catch (markErr) {
              console.warn("[useWithdrawFlow] detached: markMined failed:", markErr)
            }
          } catch (txPromiseErr) {
            // Mining-wait error (waitForTx timeout, node 5xx). The seed
            // record stays at phase: "submitting"; resumeAll picks up
            // on next app launch. Don't surface to UI — modal already
            // dismissed.
            console.warn(
              "[useWithdrawFlow] detached: mining wait failed:",
              txPromiseErr,
            )
          } finally {
            detachedDetailedStatusOff()
            lifecycle.unregisterRowSource(detachedDraft.localId)
          }
        })()
      } catch (err) {
        // Round-6 (immediate-cancel-dismiss): MARKED pre-dispatch AbortError.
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
            console.warn(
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

        // Adversarial round-1 HIGH (Codex/adversarial): the L2 burn IS
        // on-chain even though local persist failed. Do NOT patch the row
        // to phase=failed — the user would think the burn never happened
        // and see funds stranded. Surface the typed error so the activity-
        // tab tracker can pick up the tx by hash and the user can monitor
        // it. Mirrors the `SubmittedPendingRecordPersistError` handling
        // in usePaymentFlow.handleConfirmSend.
        if (err instanceof SubmittedPendingRecordPersistError) {
          console.error(
            "[useWithdrawFlow] L2 burn submitted but pending-record persist failed:",
            err.message,
          )
          // The row stays at phase: "submitting" so the activity feed shows
          // it as in-flight; tracker.submit will run on the next mount.
          // Do NOT call store.patch with phase: "failed" — the tx is on-
          // chain. Surface the failure to the modal so the user can navigate
          // to Activity to monitor the tx.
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
        console.warn("[useWithdrawFlow] exitToL1Private failed:", err)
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
            console.warn("[useWithdrawFlow] failed to remove orphaned seed record:", removeErr)
          }
          // Pre-sign error never landed an L2 burn → this row terminates
          // immediately and the cross-store cancel router has nothing to
          // route to. Free the registry entry.
          lifecycle.unregisterRowSource(draft.localId)
        } else {
          try {
            await store.patch(draft.localId, {
              phase: "failed",
              error: message,
            })
          } catch (patchErr) {
            console.warn("[useWithdrawFlow] failed to mark failed seed record:", patchErr)
          }
        }
        setErrorMessage(message)
        setStep("failed")
        pendingDraftRef.current = null
        detailedStatusOff()
        provingProgress.emitReset()
        return
      }

      // ─── Hand off — modal dismisses, mining wait runs detached above ────
      //
      // Smoke-feedback round-1: transition to "success" the moment the
      // L2 burn is submitted (post-persist), not after waitForTx
      // resolves. The detached IIFE inside the try block above continues
      // markMined + tracker.submit in the background. The user is
      // returned to the home screen immediately while the bridge
      // pipeline finalizes.
      pendingDraftRef.current = null
      setActiveKey(draft.localId)
      setL1TxHash("")
      setStep("success")
    } finally {
      inFlightRef.current = false
    }
  }, [amount, tokenService, recipient, recipientAlias, recipientProvenance, tokenSymbol])

  // Confirm tap: resolve a live speculative gate, or run the eager fallback.
  // Keeps the `submit` name so `useWithdrawIntegration.handleWithdrawConfirm`
  // is unchanged.
  const submit = useCallback(async () => {
    const gate = prepareGateRef.current
    if (gate && preparePhaseRef.current === "speculative") {
      // Disarm teardown BEFORE opening the gate so no dismiss in the same tick
      // can cancel the now-confirmed withdraw.
      preparePhaseRef.current = "confirmed"
      if (prepareTtlTimerRef.current) {
        clearTimeout(prepareTtlTimerRef.current)
        prepareTtlTimerRef.current = null
      }
      setStep("sending")
      setErrorMessage("")
      lazyLog("confirm withdraw (gate opened)")
      gate.resolve()
      return
    }
    // Eager fallback: no live speculative prepare (e.g. Confirm tapped before
    // the effect armed). Matches the prior non-lazy behavior.
    if (inFlightRef.current || pendingDraftRef.current) return
    const eager = makeDeferred<void>()
    eager.resolve()
    preparePhaseRef.current = "confirmed"
    prepareGateRef.current = eager
    setStep("sending")
    setErrorMessage("")
    lazyLog("confirm withdraw (eager — no speculative prepare)")
    void startWithdraw(eager)
  }, [startWithdraw])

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
    const fp = fingerprint(recipient, amount, tokenSymbol)
    if (preparePhaseRef.current === "speculative" && prepareFingerprintRef.current === fp) {
      return
    }
    if (preparePhaseRef.current === "speculative") teardownPrepare("input-change")
    const gate = makeDeferred<void>()
    // Mark the gate's rejection handled now — teardownPrepare may reject it
    // before `startWithdraw` threads `gate.promise` into `exitToL1Private`
    // (across the recordPreSubmitWithdrawRow / resolveSpendMetadata awaits),
    // which would otherwise be an unhandled rejection. The consumer still
    // re-awaits and sees the rejection (Codex impl-review must-fix).
    gate.promise.catch(() => {})
    prepareGateRef.current = gate
    preparePhaseRef.current = "speculative"
    prepareFingerprintRef.current = fp
    if (prepareTtlTimerRef.current) clearTimeout(prepareTtlTimerRef.current)
    prepareTtlTimerRef.current = setTimeout(() => teardownPrepare("ttl"), LAZY_PREPARE_TTL_MS)
    lazyLog("prepare start withdraw fp=" + fp)
    void startWithdraw(gate)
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
    startWithdraw,
    teardownPrepare,
  ])

  const retry = useCallback(async () => {
    if (!activeKey) {
      setErrorMessage("No in-flight withdrawal to retry.")
      return
    }
    const store = WithdrawalStorage.get(asyncStorageAdapter)
    const tracker = WithdrawalTrackingService.get({
      store,
      relayerUrl: RELAYER_URL,
      relayerHeaders: RELAYER_HEADERS,
    })
    const record = store.get(activeKey)
    if (!record?.l2TxHash) {
      // Pre-mine record — can't retry from the tracker's perspective.
      // Caller should re-initiate the full flow instead.
      setErrorMessage("Retry requires a mined transaction. Start a new withdrawal.")
      setStep("failed")
      return
    }
    try {
      await tracker.retry(record.l2TxHash)
      setStep("sending")
      setErrorMessage("")
    } catch (err) {
      console.warn("[useWithdrawFlow] retry failed:", err)
      setErrorMessage(err instanceof Error ? err.message : "Retry failed.")
    }
  }, [activeKey])

  const reset = useCallback(() => {
    // Lazy-start: if a speculative prepare is still in flight, tear it down
    // (reject the gate + remove the seed row) BEFORE nulling `pendingDraftRef`
    // below — otherwise the just-persisted speculative row would orphan (the
    // gate-reject's plain-AbortError catch defers removal to teardown). No-op
    // once the run is confirmed (preparePhase !== "speculative"). This is the
    // confirm-screen dismiss/back path (handleWithdrawBack → reset).
    if (preparePhaseRef.current === "speculative") {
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
  }, [teardownPrepare])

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
    if (!obsidionWallet) {
      // Defensive: with no wallet the legacy reset semantics are the only
      // available behavior. Call reset() directly so the UI flips back.
      // (The hook would also no-op via onWalletMissing, but reset() does
      // a wider state cleanup specific to this flow.)
      reset()
      return
    }
    if (step !== "sending") {
      // Cancel only meaningful during the sending step. Outside it, the
      // existing reset()/back behavior at the integration layer applies.
      return
    }
    // Capture the draft synchronously BEFORE any state changes — `reset()`
    // / failure paths null `pendingDraftRef.current`, so a transient race
    // where Cancel fires concurrently with `submit()`'s failure cleanup
    // would otherwise see a null draft mid-call.
    if (!pendingDraftRef.current) {
      // No active draft — defensive no-op + step transition to keep UI
      // recoverable. Don't call any wallet primitive.
      setStep("confirm")
      return
    }
    // Synchronously invalidate the attempt token + transition UI back to
    // confirm. The submit() resume check
    // (after `recordPreSubmitWithdrawRow`) tears down the seed record
    // if invalidated mid-pre-context-window. For the post-context
    // (proving) window, the hook's `onCleaningUp` also setStep("confirm")
    // (idempotent) and writes CANCELLED via the cross-store router.
    // For the no-active-prove / suspended-no-op paths (hook silently
    // no-ops), the wrapper's transition is the only thing that moves
    // the UI — closing the silent-drop class.
    inFlightAttemptRef.current = null
    setStep("confirm")
    setErrorMessage("")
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
      initiate,
      setAmount,
      goToConfirm,
      submit,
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
      initiate,
      setAmount,
      goToConfirm,
      submit,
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
