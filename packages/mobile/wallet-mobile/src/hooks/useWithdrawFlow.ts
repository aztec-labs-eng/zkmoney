/**
 * useWithdrawFlow — Orchestrates the L2→L1 withdraw flow end to end.
 *
 * Owns the UI state machine (amount → confirm → sending → success | failed),
 * wires the proving-progress emitter for the overlay, and stitches together
 * `TokenBridgeService.exitToL1Private`, `WithdrawalStore`, and
 * `WithdrawalTrackingService` so the view layer only sees getters + actions.
 *
 * Timing critical to remember:
 *   - Pre-POST persistence: the record is written to WithdrawalStore at phase
 *     "submitting" BEFORE `exitToL1Private` is awaited. This covers an app
 *     kill between signing and the first relayer POST (resumeAll picks it up).
 *   - Abort cleanup: if the SDK throws (user cancel, node reject, proving
 *     error) the pre-POST record is removed so the activity feed doesn't
 *     carry an orphan.
 *   - Stale closures: values that cross the exitToL1Private await (recipient,
 *     amount, alias) are captured into a ref at Confirm tap so the hook can't
 *     read a mutated state mid-flight. Lesson from
 *     docs/sandbox-deposit-flow-bugs.md Bug 7.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Address, Hex } from "viem"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { provingProgress } from "@aztec/pxe/proving-progress"
import { useAssetContext } from "@obsidion/front-core"

import { asyncStorageAdapter } from "../backend/adapters"
import {
  WithdrawalStore,
  WithdrawalTrackingService,
  type WithdrawalProvenance,
  type WithdrawalRecord,
} from "../backend/bridge"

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

export interface WithdrawFlowHandle extends WithdrawFlowState {
  initiate: (params: WithdrawInitiateParams) => void
  setAmount: (amount: string) => void
  goToConfirm: (amount: string) => void
  submit: () => Promise<void>
  retry: () => Promise<void>
  reset: () => void
  /** Cancel a confirmed-but-not-yet-submitted flow (pre-sign only). */
  cancelBeforeSign: () => Promise<void>
}

function generateLocalId(): string {
  // Small stable unique id — avoids a uuid dep. Prefixed so there's no chance
  // of colliding with an l2TxHash (0x + 64 hex).
  const rand = Math.random().toString(36).slice(2, 10)
  return `wdraw_${Date.now().toString(36)}_${rand}`
}

export function useWithdrawFlow(): WithdrawFlowHandle {
  const { bridgeService } = useAssetContext()

  // ── State ──────────────────────────────────────────────────────────────────
  const [step, setStep] = useState<WithdrawStep>("idle")
  const [recipient, setRecipient] = useState<Address | null>(null)
  const [recipientAlias, setRecipientAlias] = useState<string>("")
  const [recipientProvenance, setRecipientProvenance] = useState<WithdrawalProvenance>(
    "saved-recipient",
  )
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

  // Proving-progress bookkeeping mirrors app/(tabs)/index.tsx.
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // ── Proving progress subscription ─────────────────────────────────────────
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
      if (stage === "mining") {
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
    }
    pendingDraftRef.current = draft
    setActiveKey(draft.localId)
    setErrorMessage("")
    setStep("sending")

    const store = WithdrawalStore.get(asyncStorageAdapter)
    const tracker = WithdrawalTrackingService.get(store)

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
      console.warn("[useWithdrawFlow] failed to seed WithdrawalStore:", err)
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
        throw new Error("SDK did not return txHash, blockNumber, or amount — upgrade the sdk patch")
      }
      txResult = { txHash: settled.txHash, blockNumber, rawAmount: settled.amount }
      provingProgress.emitStageComplete("mining")
    } catch (err) {
      // R20: abort cleanly with no record written. The seed record IS written
      // at this point, so remove it rather than leave an orphan.
      console.warn("[useWithdrawFlow] exitToL1Private failed:", err)
      try {
        await store.remove(draft.localId)
      } catch (removeErr) {
        console.warn("[useWithdrawFlow] failed to remove orphaned seed record:", removeErr)
      }
      setErrorMessage(err instanceof Error ? err.message : "Withdrawal failed to sign.")
      setStep("failed")
      pendingDraftRef.current = null
      provingProgress.emitReset()
      return
    }

    // 3. Transition the record to `l2_mined` and rekey by l2TxHash. From here
    //    on the tracker owns the poll lifecycle.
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
      console.warn("[useWithdrawFlow] markMined failed:", err)
      // The L2 burn already happened — don't remove the record. Surface the
      // error so the user can retry via the tracker.
      setErrorMessage("Couldn't track the mined transaction — try Retry finalization.")
      setStep("failed")
      pendingDraftRef.current = null
      return
    }

    // 4. Hand off to tracker — it POSTs /withdraw with exponential backoff
    //    and starts polling /withdraw/:jobId. Failures here don't block the
    //    success state; the bubble will carry the in-flight status.
    try {
      await tracker.submit(minedRecord)
    } catch (err) {
      console.warn("[useWithdrawFlow] tracker.submit failed:", err)
      // Record is in the store with l2_mined; `resumeAll` will retry the
      // submission on next app launch. The success state is still valid
      // because the burn was successful — only finalization is uncertain.
    }

    pendingDraftRef.current = null
    setL1TxHash("")
    setStep("success")
  }, [
    amount,
    bridgeService,
    recipient,
    recipientAlias,
    recipientProvenance,
    tokenSymbol,
  ])

  const retry = useCallback(async () => {
    if (!activeKey) {
      setErrorMessage("No in-flight withdrawal to retry.")
      return
    }
    const store = WithdrawalStore.get(asyncStorageAdapter)
    const tracker = WithdrawalTrackingService.get(store)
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
    provingProgress.emitReset()
  }, [])

  const cancelBeforeSign = useCallback(async () => {
    // Only safe to call before `submit` awaits exitToL1Private. The hook
    // clears the draft — the seed record (if any) is cleaned up by submit's
    // own error branch. This is a UI-only abort for the confirm screen.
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
