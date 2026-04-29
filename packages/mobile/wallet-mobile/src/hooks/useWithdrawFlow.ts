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
 *   - Split persist-then-rekey: once exitToL1Private resolves we FIRST patch
 *     the record (still keyed by localId) with l2TxHash/blockNumber/rawAmount
 *     and phase='l2_mined', THEN rekey to l2TxHash. If the rekey write fails
 *     the record is still recoverable — resumeAll detects records with
 *     l2TxHash set but stale localId key and rekeys them.
 *   - Double-tap guard: `inFlightRef` blocks a re-entrant submit() if the OS
 *     or a human double-tap beats the SwiftUI prop-disable window.
 *   - Abort cleanup: errors from exitToL1Private are classified by
 *     isPreSignError — only confirmed pre-sign failures (WebAuthn cancel,
 *     validation throws) remove the seed record. Post-sign failures patch it
 *     to phase='failed' so a potentially-landed burn stays recoverable.
 *   - cancelBeforeSign race: only flips the draft.cancelled flag; it never
 *     removes the seed record. submit()'s post-await branch is the sole owner
 *     of that decision because it's the only site that knows whether the burn
 *     has already landed.
 *   - Stale closures: values that cross the exitToL1Private await (recipient,
 *     amount, alias) are captured into a ref at Confirm tap so the hook can't
 *     read a mutated state mid-flight.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Address, Hex } from "viem"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { useAssetContext } from "@obsidion/front-core"

import { asyncStorageAdapter } from "../platform/adapters"
import {
  WithdrawalStorage,
  WithdrawalTrackingService,
  type WithdrawalProvenance,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { RELAYER_URL } from "../config"

export type WithdrawStep = "idle" | "amount" | "confirm" | "sending" | "success" | "failed"

export interface WithdrawInitiateParams {
  recipient: Address
  recipientAlias?: string
  recipientProvenance: WithdrawalProvenance
  tokenSymbol?: string
}

interface PendingDraft {
  localId: string
  recipient: Address
  recipientAlias: string
  recipientProvenance: WithdrawalProvenance
  tokenSymbol: string
  /**
   * Flipped to true by cancelBeforeSign. Checked by submit() after exitToL1Private,
   *  resolves — if set, patches the record to failed with a cancelled reason so the
   *  burn stays recoverable via Retry. Does not cover the pre-sign path: if the burn
   *  never reaches the node, the catch block's isPreSignError handles cleanup independently.
   */
  cancelled: boolean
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
  /** Cancel a confirmed-but-not-yet-submitted flow (pre-sign only). */
  cancelBeforeSign: () => Promise<void>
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

      // Snapshot everything that crosses the await boundary.
      const draft: PendingDraft = {
        localId: generateLocalId(),
        recipient,
        recipientAlias,
        recipientProvenance,
        tokenSymbol,
        cancelled: false,
      }
      pendingDraftRef.current = draft
      setActiveKey(draft.localId)
      setErrorMessage("")
      setStep("sending")

      const store = WithdrawalStorage.get(asyncStorageAdapter)
      const tracker = WithdrawalTrackingService.get({ store, relayerUrl: RELAYER_URL })

      // 1. Pre-POST persistence — record exists before the sign step so a crash
      //    between sign and first POST is recoverable by resumeAll on next launch.
      const seedRecord: WithdrawalRecord = {
        localId: draft.localId,
        recipient: draft.recipient,
        recipientAlias: draft.recipientAlias || undefined,
        recipientProvenance: draft.recipientProvenance,
        amount,
        tokenSymbol: draft.tokenSymbol,
        phase: "submitting",
        startTime: Date.now(),
      }

      try {
        await store.create(seedRecord)
      } catch (err) {
        console.warn("[useWithdrawFlow] failed to seed WithdrawalStorage:", err)
        setErrorMessage("Couldn't open a withdrawal slot — try again.")
        setStep("failed")
        pendingDraftRef.current = null
        return
      }

      // 2. Sign + mine the L2 burn. The SDK entrypoint signing path triggers
      //    the implicit WebAuthn/passkey prompt.
      let txResult: { txHash: string; blockNumber: number; rawAmount: bigint }
      try {
        const ethRecipient = EthAddress.fromString(draft.recipient)
        const handle = await bridgeService.exitToL1Private(ethRecipient, amount)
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

        // Post-await cancel check: user hit Back on the confirm screen
        // between taps. The L2 burn has landed so we can't "un-send" it —
        // surface it as a failed withdrawal with a clear reason and bail
        // before the tracker hand-off. The record stays recoverable via
        // Retry finalization.
        if (draft.cancelled) {
          try {
            await store.patch(draft.localId, {
              phase: "failed",
              l2TxHash: settled.txHash as `0x${string}`,
              blockNumber,
              rawAmount: settled.amount.toString(),
              error: "Cancelled after the L2 burn had already landed.",
            })
          } catch (patchErr) {
            console.warn("[useWithdrawFlow] post-cancel patch failed:", patchErr)
          }
          setErrorMessage("Withdrawal was cancelled after the L2 burn. Use Retry to finalize.")
          setStep("failed")
          pendingDraftRef.current = null
          provingProgress.emitReset()
          return
        }
      } catch (err) {
        // The seed record is already persisted. Two cases to distinguish:
        //
        // - Pre-sign reject (WebAuthn cancel, validation throw): the L2 tx
        //   never left the client, so it's safe to remove the seed record.
        // - Post-sign failure (proving error, txPromise timeout, node 5xx):
        //   the tx may have landed. Removing the record orphans a potential
        //   burn — funds stranded. Keep the record at phase='failed' with a
        //   clear error so the bubble surfaces and the user can retry from
        //   the Activity feed once the tx either confirms or definitively
        //   doesn't.
        console.warn("[useWithdrawFlow] exitToL1Private failed:", err)
        const message = err instanceof Error ? err.message : "Withdrawal failed to sign."
        if (isPreSignError(err)) {
          try {
            await store.remove(draft.localId)
          } catch (removeErr) {
            console.warn("[useWithdrawFlow] failed to remove orphaned seed record:", removeErr)
          }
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
        provingProgress.emitReset()
        return
      }

      // 3. Persist the L2 outcome BEFORE attempting the rekey. If rekey throws
      //    (disk pressure, transient iOS error), the record still carries
      //    l2TxHash/blockNumber/rawAmount at phase='l2_mined' under the localId
      //    key — resumeAll detects and heals this on next launch.
      try {
        await store.patch(draft.localId, {
          phase: "l2_mined",
          l2TxHash: txResult.txHash as `0x${string}`,
          blockNumber: txResult.blockNumber,
          rawAmount: txResult.rawAmount.toString(),
        })
      } catch (err) {
        console.warn("[useWithdrawFlow] persist-mined patch failed:", err)
        setErrorMessage("Couldn't record the mined transaction — it will resume on next launch.")
        setStep("failed")
        pendingDraftRef.current = null
        return
      }

      // 4. Rekey from localId to l2TxHash. Separate from the data patch above
      //    so a rekey-only failure is recoverable by resumeAll.
      let minedRecord: WithdrawalRecord
      try {
        minedRecord = await store.markMined(
          draft.localId,
          txResult.txHash,
          txResult.blockNumber,
          txResult.rawAmount.toString(),
        )
        setActiveKey(txResult.txHash.toLowerCase())
      } catch (err) {
        console.warn("[useWithdrawFlow] markMined rekey failed:", err)
        // Data is persisted (step 3). resumeAll will rekey + submit on next
        // launch. Keep the record and surface the state so the user sees the
        // in-flight bubble and can trigger Retry finalization.
        setActiveKey(draft.localId)
        setErrorMessage("Couldn't finalize tracking — it will resume on next launch.")
        setStep("failed")
        pendingDraftRef.current = null
        return
      }

      // 5. Hand off to tracker — it POSTs /withdraw with exponential backoff
      //    and starts polling /withdraw/:jobId. Failures here don't block the
      //    success state; the bubble will carry the in-flight status.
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

      pendingDraftRef.current = null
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

  const cancelBeforeSign = useCallback(async () => {
    // Two cases:
    //   1. submit() never ran — pendingDraftRef is null. Nothing to do.
    //   2. submit() is awaiting exitToL1Private — flip the cancelled flag and
    //      let submit()'s post-await branch own cleanup. That branch is the
    //      only place that knows whether the L2 burn has already landed:
    //      - Burn NOT yet landed (pre-sign): submit's catch + isPreSignError
    //        removes the seed record safely.
    //      - Burn landed: submit's draft.cancelled check patches the record to
    //        phase='failed' so the burn stays recoverable via Retry.
    //      We must NOT remove the record here — the burn may be in-flight or
    //      already mined, and store.patch on a removed record fails silently,
    //      orphaning a successful burn with no recovery path.
    const draft = pendingDraftRef.current
    if (draft) {
      draft.cancelled = true
    }
    pendingDraftRef.current = null
    setErrorMessage("")
    setStep("confirm")
  }, [])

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
      cancelBeforeSign,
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
      cancelBeforeSign,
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
