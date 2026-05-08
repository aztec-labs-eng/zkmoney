/**
 * useWithdrawFlow — Orchestrates the L2→L1 withdraw flow end to end.
 *
 * Owns the UI state machine (amount → confirm → sending → success | failed),
 * wires the proving-progress emitter for the overlay, and stitches together
 * `TokenBridgeService.exitToL1Private`, `WithdrawalStorage`, and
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
 *   - U2 cancel-refactor: replaces park-for-re-tap with abort-and-discard.
 *     `cancel()` calls `wallet.requestLocalCancel`; on `'aborted-local'`,
 *     writes CANCELLED via the cross-store router (`wdraw_*` prefix →
 *     `WithdrawalStorage.cancelByLocalId`) and parks the modal in
 *     `cleaning-up` until BB drains (operation-context-change releases back
 *     to the confirm step with state intact). On `'too-late'`, the L2 burn
 *     already submitted — alert + dismiss to home; do NOT corrupt the row.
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
} from "@obsidion/sdk"
import {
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
import { RELAYER_URL } from "../config"

/**
 * U5: stage → QueueStatus mapping for the withdraw row's `detailedStatus`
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

/**
 * U2 cancel-refactor: `"cleaning-up"` is a transient state entered after a
 * successful `cancelPreSubmitByQueueId` writeback. The modal sits with Cancel
 * disabled while BB native finishes the discarded prove in the background;
 * once `withProvingScope`'s finally clears the operation context, the
 * `operation-context-change` listener releases us back to `"confirm"` with
 * input fields preserved.
 */
export type WithdrawStep =
  | "idle"
  | "amount"
  | "confirm"
  | "sending"
  | "cleaning-up"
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
  /** U5: op-id minted at submit() so proving-progress events route to this row. */
  operationId: string
  recipient: Address
  recipientAlias: string
  recipientProvenance: WithdrawalProvenance
  tokenSymbol: string
  /**
   * U2 round-1 MUST-FIX (Codex): live L2 tx hash captured the moment the
   * wallet emits `Mining`. Drives the `lifecycle.isRaceInPrep(liveTxHash)`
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
   * U2 cancel-refactor: cancel an in-progress withdraw during `sending`.
   * Calls `wallet.requestLocalCancel` (abort-and-discard, replacing the
   * earlier park-for-re-tap semantics).
   *
   * Phase branches:
   * - `'aborted-local'` → abort fired during sim/witgen/proving. Write
   *   CANCELLED to `WithdrawalStorage` via the cross-store router (the
   *   `wdraw_*` queueId routes to `WithdrawalStorage.cancelByLocalId`); emit
   *   the cancelled-local terminal-state event; transition to
   *   `cleaning-up` and wait for BB drain (operation-context-change releases
   *   us back to `confirm` with state preserved).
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
  const { bridgeService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()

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

  // Smoke-feedback round-1: removed the per-stage proving UI subscription
  // (handleStageStart/Complete/Reset + provingStage/provingElapsed state).
  // The U2 detailedStatusOff listener inside `submit()` still patches the
  // `WithdrawalRecord`'s `detailedStatus` + `l2TxHash` on Mining; that's
  // independent of the React state used by the modal.

  // ─── Cleaning-up state release (U2 cancel-refactor) ───────────────────────
  //
  // After a successful CANCELLED writeback, the modal sits in
  // `step = "cleaning-up"`. BB native finishes the discarded prove in the
  // background; when `withProvingScope`'s finally fires, the operation
  // context clears and we navigate back to `step = "confirm"` with input
  // fields preserved. Mirrors `usePaymentFlow`'s U1 pattern.
  useEffect(() => {
    if (step !== "cleaning-up") return
    const releaseToConfirm = () => {
      // Reset reentrance guard so a subsequent Confirm tap can re-arm.
      inFlightRef.current = false
      pendingDraftRef.current = null
      setStep("confirm")
    }
    // Immediate-clear race: the context may have cleared between when
    // `cancel()` set the step and when this effect ran. Check synchronously
    // before subscribing to avoid hanging in cleaning-up forever.
    if (provingProgress.getCurrentOperationContext() === undefined) {
      releaseToConfirm()
      return
    }
    const handleContextChange = (ev: { context: unknown }) => {
      if (ev.context === undefined) {
        releaseToConfirm()
      }
    }
    provingProgress.on("operation-context-change", handleContextChange)
    return () => {
      provingProgress.off("operation-context-change", handleContextChange)
    }
  }, [step])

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

  const submit = useCallback(async () => {
    // Double-tap / reentrance guard. Release in finally so a throw anywhere
    // below can't strand the flow in a locked state.
    if (inFlightRef.current || step === "sending" || pendingDraftRef.current) {
      return
    }
    inFlightRef.current = true

    try {
      if (!bridgeService) {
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

      // U5: mint op-id at the top of submit so proving-progress events,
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
      setStep("sending")

      const store = WithdrawalStorage.get(asyncStorageAdapter)
      const tracker = WithdrawalTrackingService.get({ store, relayerUrl: RELAYER_URL })
      const lifecycle = TxLifecycleService.getInstance()

      // U5: register the row source so `cancelPreSubmitByQueueId(localId)`
      // routes to `WithdrawalStorage.cancelByLocalId`. The prefix-based
      // fallback (`wdraw_*` → withdrawal) covers cold launches where the
      // registry is empty; this registration provides the warm-cache fast path.
      lifecycle.registerRowSource(draft.localId, "withdrawal")

      // 1. Pre-POST persistence — record exists before the sign step so a crash
      //    between sign and first POST is recoverable by resumeAll on next launch.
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
        await store.create(seedRecord)
      } catch (err) {
        console.warn("[useWithdrawFlow] failed to seed WithdrawalStorage:", err)
        setErrorMessage("Couldn't open a withdrawal slot — try again.")
        setStep("failed")
        pendingDraftRef.current = null
        lifecycle.unregisterRowSource(draft.localId)
        return
      }

      // U5: op-id-scoped subscriber that mirrors proving-progress stages onto
      // the WithdrawalRecord's `detailedStatus`. `TxLifecycleService.subscribeToProvingProgress`
      // writes to TransactionStorage only — withdraw rows live in WithdrawalStorage,
      // so this hook owns the bridge for them. Detached after the sending phase
      // resolves (success / failed / cancel-after-burn).
      //
      // U2 R7.1: on Mining, ALSO patch `l2TxHash`. The wallet emits Mining
      // BEFORE `aztecNode.sendTx` with the proven tx hash already computed
      // (see ProvingProgressEvent.txHash docstring). Without this, the
      // detail-sheet bridge-DTO `remediation` extension (R7 / U4) cannot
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
            // U2 round-1 MUST-FIX (Codex): also update the live draft so
            // the catch path's `lifecycle.isRaceInPrep(liveTxHash)` gate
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
        const ethRecipient = EthAddress.fromString(draft.recipient)
        const handle = await bridgeService.exitToL1Private(ethRecipient, amount, {
          // U5: thread op-id and kind so wallet.sendTx (via interaction.send)
          // emits proving-progress events with operationId set, registers a
          // matching ProvingOperationContext, and tags persisted records with
          // `kind: "withdraw"` so the cancelled-local dedupe key composes
          // correctly.
          operationId,
          kind: "withdraw",
        })
        // U2 cancel-refactor: `cancel()` uses `wallet.requestLocalCancel`
        // (abort, not park). Cancel during sim/witgen/proving raises
        // `AbortError` from this await — caught below and short-circuits
        // before any storage writeback. The post-submit `'too-late'` race
        // is guarded by U8's `submitStarted` flag: cancels fired post-
        // sendTx short-circuit in `cancel()` before reaching the wallet,
        // so this await returns normally.
        submittedTxHash = await handle.txHash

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
              // U5: race-in-prep gating. If a Cancel/Speed-Up race is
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
        // U2 cancel-refactor: AbortError early-return. `cancel()` already
        // wrote CANCELLED via the cross-store router and put the modal in
        // `cleaning-up`; falling through to the generic-failure writeback
        // would clobber the row's `cancelReason` with a generic error
        // message and flip the modal to `failed`.
        const isAbort =
          err instanceof Error && (err.name === "AbortError" || err.message === "AbortError")
        if (isAbort) {
          detailedStatusOff()
          // Leave pendingDraftRef intact — the cleaning-up→confirm transition
          // nulls it. Don't emitReset() either; the wallet's scope finally
          // owns the operation-context-change emission that releases the
          // modal back to `confirm`.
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
        // - U5: race in flight against this withdraw's L2 burn. Skip the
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
  }, [amount, bridgeService, recipient, recipientAlias, recipientProvenance, step, tokenSymbol])

  const retry = useCallback(async () => {
    if (!activeKey) {
      setErrorMessage("No in-flight withdrawal to retry.")
      return
    }
    const store = WithdrawalStorage.get(asyncStorageAdapter)
    const tracker = WithdrawalTrackingService.get({ store, relayerUrl: RELAYER_URL })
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
  }, [])

  /**
   * U2 cancel-refactor: cancel during the sending step (abort, not park).
   *
   * Calls `wallet.requestLocalCancel`. On `'aborted-local'`, writes
   * CANCELLED to `WithdrawalStorage` via the cross-store router (the
   * `wdraw_*` queueId routes to `WithdrawalStorage.cancelByLocalId`),
   * emits the cancelled-local terminal-state event, and parks the modal
   * in `cleaning-up` until BB native drains. On `'too-late'`, the L2
   * burn already submitted — alert + reset to home (the row tracker
   * continues normally and the activity-tab bubble surfaces the tx).
   */
  const cancel = useCallback(() => {
    if (!obsidionWallet) {
      // Defensive: with no wallet the legacy reset semantics are the only
      // available behavior. Call reset() directly so the UI flips back.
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
    const draft = pendingDraftRef.current
    if (!draft) {
      // No active draft — defensive no-op + step transition to keep UI
      // recoverable. Don't call any wallet primitive.
      setStep("confirm")
      return
    }

    const result = obsidionWallet.requestLocalCancel()

    if (result.phase === "aborted-local") {
      // Frontend-races round-1 SHOULD-FIX: synchronous step flip BEFORE
      // the async writeback so a re-tap of the Cancel button during the
      // AsyncStorage write window is gated by `step !== "sending"` in the
      // SwiftUI Cancel button render path.
      setStep("cleaning-up")
      // Smoke-feedback round-3 SHOULD-FIX (Codex): emit the phased
      // terminal-state event SYNCHRONOUSLY, BEFORE the async writeback
      // schedules its `.then`. The wallet's outer-catch fires
      // `emitTerminalState({state: "cancelled-local"})` (no phase) when
      // AbortError propagates from `withProvingScope` — and the dedupe
      // in `provingProgress.emitTerminalState` keeps the FIRST event per
      // `(kind, operationId)`. If we wait for the storage write to
      // resolve before emitting (especially during sim/witgen where the
      // wallet's catch fires fast), the wallet's no-phase emit wins the
      // dedupe and subscribers that key on `phase: "pre-submit"` see the
      // less-specific event. Emitting synchronously here registers the
      // dedupe with the phased shape first.
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "withdraw",
        operationId: draft.operationId,
        phase: "pre-submit",
      })
      const lifecycle = TxLifecycleService.getInstance()
      void lifecycle
        .cancelPreSubmitByQueueId(draft.localId)
        .then(() => {
          // Already in `cleaning-up`; the operation-context-change effect
          // releases back to `confirm` when BB drains. Phased terminal
          // event already emitted synchronously above.
        })
        .catch((err) => {
          console.warn(
            "[useWithdrawFlow] cancelPreSubmitByQueueId failed; staying in cleaning-up for BB drain:",
            err,
          )
          // Stay in `cleaning-up` so BB native gets to drain before a
          // re-tap of Confirm tries to start a new prove (which would
          // throw `LocalProvingInFlight`). The error surfaces inline via
          // setErrorMessage; the cleaning-up release effect navigates
          // back when the operation context clears.
          setErrorMessage(
            `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
          )
        })
      return
    }

    if (result.phase === "too-late") {
      Alert.alert("Withdrawal sent", "Withdrawal already sent — view it in Activity")
      reset()
      return
    }

    // 'no-active-prove' / 'suspended-no-op' → defensive no-op. The modal
    // will dismiss naturally once the in-flight `submit()` resolves (or
    // its failure path fires).
  }, [obsidionWallet, step, reset])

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
