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
 *   - U7 cancel: replaces legacy cancelBeforeSign. Calls
 *     `wallet.suspendCurrentProve` to park the in-flight prove BEFORE submit;
 *     on parked, returns to confirm with inputs preserved so a re-tap engages
 *     the parked-prove fast path. On 'too-late', surfaces an alert and resets.
 *   - Stale closures: values that cross the exitToL1Private await (recipient,
 *     amount, alias) are captured into a ref at Confirm tap so the hook can't
 *     read a mutated state mid-flight.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert } from "react-native"
import type { Address, Hex } from "viem"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { nextOperationId, ObsidionWallet, QueueStatus } from "@obsidion/sdk"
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

export type WithdrawStep = "idle" | "amount" | "confirm" | "sending" | "success" | "failed"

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
}

export interface WithdrawFlowState {
  step: WithdrawStep
  recipient: Address | null
  recipientAlias: string
  recipientProvenance: WithdrawalProvenance
  amount: string
  tokenSymbol: string
  errorMessage: string
  provingStage: string
  provingElapsed: number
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
   * U7: cancel an in-progress withdraw during the `sending` step. Computes a
   * withdraw-shaped `ParkedProveInputs` fingerprint and calls
   * `wallet.suspendCurrentProve({ inputFingerprint })`. On `'parked'`, the
   * UI returns to the confirm step with all input fields preserved so a
   * re-tap engages the parked-prove fast path. On `'too-late'`, surfaces
   * an alert and resets. On `'no-active-prove'`, defensive no-op.
   *
   * Replaces the legacy `cancelBeforeSign` which only flipped a flag and
   * deferred decisions to `submit()`'s post-await branch — that pattern
   * couldn't actually abort the in-flight prove.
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
  const [provingStage, setProvingStage] = useState<string>("")
  const [provingElapsed, setProvingElapsed] = useState<number>(0)
  const [l1TxHash, setL1TxHash] = useState<string>("")
  const [activeKey, setActiveKey] = useState<string | null>(null)

  // Captured snapshot for the in-flight submit — resolves stale-closure bugs
  // between Confirm tap and exitToL1Private resolving.
  const pendingDraftRef = useRef<PendingDraft | null>(null)

  // Reentrance guard: covers rapid double-tap on Confirm where the SwiftUI
  // prop-disable has not yet propagated via DispatchQueue.main.async. Set
  // synchronously on entry, released in finally so a throw can't strand it.
  const inFlightRef = useRef<boolean>(false)

  // Proving-progress bookkeeping mirrors app/(tabs)/index.tsx.
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Shadow of `step` accessible from the proving-progress listeners.
  // `provingProgress` is a module-global EventEmitter shared with Send and
  // Paylink flows — a reset from one flow would otherwise clear another
  // flow's overlay. Gating listener side-effects on step === "sending"
  // means a cross-flow emitReset can't stomp our UI when we're idle.
  const stepRef = useRef<WithdrawStep>("idle")

  // Keep stepRef in sync for use inside the proving-progress listeners.
  useEffect(() => {
    stepRef.current = step
  }, [step])

  // ── Proving progress subscription ─────────────────────────────────────────
  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      if (stepRef.current !== "sending") return
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
    }

    const handleStageComplete = ({ stage }: { stage: string }) => {
      if (stepRef.current !== "sending") return
      if (stage === ProvingStage.Mining) {
        setProvingStage("")
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      }
    }

    const handleReset = () => {
      if (stepRef.current !== "sending") return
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
      const detailedStatusOff = (() => {
        const handler = (e: { stage: ProvingStage; operationId?: string }) => {
          if (e.operationId !== operationId) return
          const mapped = mapProvingStageToWithdrawStatus(e.stage)
          if (mapped === undefined) return
          // Mining is post-submit (the wallet emits it BEFORE node.sendTx).
          // Patching at Mining is fine — the row is still phase: "submitting"
          // until markMined runs.
          void store.patch(draft.localId, { phase: "submitting", detailedStatus: mapped }).catch(
            (err) => {
              console.warn("[useWithdrawFlow] detailedStatus patch failed:", err)
            },
          )
        }
        provingProgress.on("stage-start", handler)
        return () => provingProgress.off("stage-start", handler)
      })()

      // 2. Sign + mine the L2 burn. The SDK entrypoint signing path triggers
      //    the implicit WebAuthn/passkey prompt.
      let txResult: { txHash: string; blockNumber: number; rawAmount: bigint }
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
        const settled = await handle.txPromise
        const blockNumber =
          settled?.blockNumber !== undefined && settled.blockNumber !== null
            ? Number(settled.blockNumber)
            : NaN
        if (!settled?.txHash || Number.isNaN(blockNumber) || settled?.amount === undefined) {
          throw new Error(
            "SDK did not return txHash, blockNumber, or amount — upgrade the sdk patch",
          )
        }
        txResult = { txHash: settled.txHash, blockNumber, rawAmount: settled.amount }
        // U7: removed the post-await `draft.cancelled` branch. The new
        // `cancel()` callback uses `wallet.suspendCurrentProve` to park
        // the prove BEFORE submit, so a "Back during sending" tap either
        // results in a parked prove (no submit happened) or `'too-late'`
        // (the burn already landed and the user dismissed). The post-burn
        // recoverability case the legacy flag-flip protected is now
        // handled either by the wallet's parked-prove flow (returns
        // 'too-late' if the user is past the abort seam) or by the
        // existing race-terminal subscriber when an on-chain race fires.
      } catch (err) {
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
        const liveTxHash = pendingDraftRef.current
          ? (pendingDraftRef.current as PendingDraft & { l2TxHash?: string }).l2TxHash
          : undefined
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

      // 3. Persist the L2 outcome while keeping localId as the stable key.
      let minedRecord: WithdrawalRecord
      try {
        minedRecord = await store.markMined(
          draft.localId,
          txResult.txHash,
          txResult.blockNumber,
          txResult.rawAmount.toString(),
        )
        setActiveKey(draft.localId)
      } catch (err) {
        console.warn("[useWithdrawFlow] markMined failed:", err)
        setActiveKey(draft.localId)
        setErrorMessage("Couldn't record the mined transaction — try again.")
        setStep("failed")
        pendingDraftRef.current = null
        // Codex round-1 SHOULD-FIX: free the row-source registry entry +
        // detach the stage-event subscriber on this terminal-failure exit
        // path too. Otherwise registry entries leak across long sessions.
        detailedStatusOff()
        lifecycle.unregisterRowSource(draft.localId)
        return
      }

      // 4. Hand off to tracker — it POSTs /withdraw with exponential backoff
      //    and starts polling /withdraw/:jobId. Failures here don't block the
      //    success state; the bubble will carry the in-flight status.
      // U5: race-in-prep gating. If a Cancel/Speed-Up race is being prepared
      // for this L2 tx hash, skip `tracker.submit` — the race-terminal
      // subscriber owns both the `mined-as-original` (calls `tracker.submit`)
      // and `mined-as-replacement` (writes phase=failed via cancelByLocalId)
      // outcomes. Calling submit here would race the subscriber's writeback
      // and double-fire the L1 redeem on `mined-as-original`.
      const raceInPrep = lifecycle.isRaceInPrep(txResult.txHash)
      if (!raceInPrep) {
        try {
          await tracker.submit(minedRecord)
        } catch (err) {
          console.warn("[useWithdrawFlow] tracker.submit failed:", err)
          // Record is in the store with l2_mined; `resumeAll` will retry the
          // submission on next app launch. The success state is still valid
          // because the burn was successful — only finalization is uncertain.
          // Schedule an in-session retry so a user who stays in-app without
          // relaunch still makes forward progress within ~30s.
          setTimeout(() => {
            void tracker.submit(minedRecord).catch((retryErr) => {
              console.warn("[useWithdrawFlow] in-session tracker retry failed:", retryErr)
            })
          }, 30_000)
        }
      }

      pendingDraftRef.current = null
      detailedStatusOff()
      // Codex round-1 SHOULD-FIX: free the row-source registry entry on the
      // success path too — long sessions creating many successful withdraws
      // would otherwise leak registry entries indefinitely.
      lifecycle.unregisterRowSource(draft.localId)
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
   * U7: cancel during the sending step. Computes a withdraw-shaped
   * `ParkedWithdrawInputs` fingerprint and calls
   * `wallet.suspendCurrentProve` to park the in-flight prove. On `'parked'`,
   * the UI returns to the confirm step with all input fields preserved so
   * a re-tap engages the parked-prove fast path. Replaces the legacy
   * `cancelBeforeSign` flag-flip which couldn't actually abort the prove.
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
    if (!recipient || !amount) {
      // Without recipient + amount we can't shape the parked-prove
      // fingerprint. Bail to the confirm step without parking; user can
      // re-tap normally.
      setStep("confirm")
      return
    }
    const inputFingerprint = ObsidionWallet.computeInputFingerprint({
      kind: "withdraw",
      recipient: recipient.toLowerCase(),
      amount: BigInt(Math.round(parseFloat(amount) * 1_000_000)),
      tokenSymbol,
      ...(recipientAlias ? { recipientAlias } : {}),
      feeMethodKind: "sponsored",
    })
    const result = obsidionWallet.suspendCurrentProve({ inputFingerprint })
    if (result.phase === "parked") {
      // Pill-dwell delay matches the send path's U9 overlay auto-dismiss.
      // Hold the sending screen for 600ms then return to the confirm step
      // without clearing input fields — the user re-confirms with the
      // same values and the parked-prove fast path engages.
      setTimeout(() => {
        setStep("confirm")
      }, 600)
    } else if (result.phase === "too-late") {
      Alert.alert("Withdrawal sent", "Withdrawal already sent — view it in Activity")
      reset()
    }
    // 'no-active-prove' → defensive no-op (nothing to suspend).
  }, [obsidionWallet, step, recipient, amount, tokenSymbol, recipientAlias, reset])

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
      provingStage,
      provingElapsed,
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
      provingStage,
      provingElapsed,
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
