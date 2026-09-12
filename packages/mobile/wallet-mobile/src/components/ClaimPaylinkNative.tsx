import React, { useState, useCallback, useEffect, useRef, useMemo } from "react"
import { StyleSheet, Alert } from "react-native"
import * as AppleAuthentication from "expo-apple-authentication"
import { authorize } from "react-native-app-auth"
import { NativeClaimPaylinkView } from "../../modules/native-ui"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  TxLifecycleService,
  usePaylinkEmail,
  usePaylink,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useOidcKeyRegistryContext,
  selectWalletAsset,
} from "@obsidion/front-core"
import {
  assertJwtEmailMatchesCommitment,
  nextOperationId,
  PaylinkActionEnum,
  PaylinkService,
  QueueStatus,
} from "@obsidion/sdk"
import type { PaylinkParams, ResolvedPaylink } from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import { GOOGLE_IOS_CLIENT_ID } from "@/config"
import { TOKEN_DECIMALS } from "@/wallet/config"
import { createZkJwtService, ZkJwtProgress, type CachedZkProof } from "@/platform"
import { useInFlowCancel } from "../hooks/useInFlowCancel"
import { logger } from "@/utils/logger"

type ClaimStep = "input" | "confirm" | "claiming" | "cleaning-up" | "success" | "error"

interface ClaimPaylinkNativeProps {
  visible: boolean
  /**
   * Deeplink entry: a canonical paylink URL to auto-parse + present in the
   * confirm sheet on open. When unset (manual "Claim a link" entry), the flow
   * starts on the URL-paste `input` step.
   */
  initialUrl?: string
  /** Best-effort sender label for the confirm sheet's "Sent from" card. */
  counterparty?: string
  onBack: () => void
  onDone: () => void
}

const PAYLINK_TYPE_LABELS: Record<string, string> = {
  paylinkEmail: "Email",
  paylinkDirect: "Direct",
}

export function ClaimPaylinkNative({
  visible,
  initialUrl,
  counterparty,
  onBack,
  onDone,
}: ClaimPaylinkNativeProps) {
  const [step, setStep] = useState<ClaimStep>("input")
  const [parsedAmount, setParsedAmount] = useState("")
  const [parsedType, setParsedType] = useState("")
  const [parsedEmail, setParsedEmail] = useState("")
  const [parsedMemo, setParsedMemo] = useState("")
  const [errorMessage, setErrorMessage] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  // True while a native passkey/WebAuthn signing modal is up during the claim
  // prove (bracketed by `provingProgress.signing-start`/`signing-end`). The
  // native confirm sheet's inline "Accept" countdown freezes while this is set,
  // since the manual signature is user-paced. Mirrors SendFundsLinkNative.tsx.
  const [signing, setSigning] = useState(false)
  const [cachedEmail, setCachedEmail] = useState("")
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const parsedParamsRef = useRef<PaylinkParams | null>(null)
  // What chain says about the parsed link: the email lock and commitment the zk claim proves against.
  const resolvedRef = useRef<ResolvedPaylink | null>(null)
  const nonceRef = useRef<{ preimage: bigint; nonce: string } | null>(null)
  const cachedZkProofRef = useRef<CachedZkProof | null>(null)
  // the {queueId, operationId} for the in-flight claim
  // attempt. Stored AFTER `startTrackingTx` mints queueId AND the post-await
  // Symbol guard passes. handleBack's ids-first ordering keys off
  // `claimIdsRef.current !== null` to choose the post-dispatch cancel path
  // (delegate to `useInFlowCancel.cancel()`) vs. the pre-dispatch path
  // (invalidate Symbol + reset to "input").
  const claimIdsRef = useRef<{ queueId: string; operationId: string } | null>(null)
  // per-attempt ownership token minted synchronously at the top of every
  // claim handler. Captured via closure; checked after each await before any
  // side effect that touches refs or dispatches. A Back tap during a pre-
  // dispatch await (`startTrackingTx`, OAuth, proof-cache load) invalidates
  // this ref so the resuming closure bails before the SDK is touched.
  const inFlightAttemptRef = useRef<symbol | null>(null)
  // synchronous predicate read by the hooks' `isCancelled` callback. A
  // Back tap during the post-`startTrackingTx` / pre-`reconstructPaylinkContract` window
  // flips this to true so the hook's pre-dispatch gate AND the SDK-layer
  // `isCancelled` gate both fire.
  const cancelRequestedRef = useRef<boolean>(false)
  // guards the operation-context-change release effect against firing
  // during the SDK pre-dispatch abort window. `withProvingScope` never
  // opened in that window so the context is already `undefined`; without
  // this guard, the release effect would clear refs before the hook's
  // catch terminalizes the row.
  const awaitingPreDispatchAbortRef = useRef<boolean>(false)
  // Flips true when the UI flipped to the success step at Mining-stage
  // start (see `handleStageStart`). Used to suppress any late SDK
  // resolution from flipping success → error after the user has already
  // been told "Claimed!" — the activity feed is the source of truth for
  // post-mine state, this modal is just an in-flight indicator.
  const transitionedToSuccessRef = useRef<boolean>(false)

  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const { assets, activeTokenAddress } = useAssetContext()
  const { claimPayment, claimZkPayment, paylinkService } = usePaylinkEmail()
  const { claimDirectPaylink } = usePaylink()
  const { oidcKeyRegistryService } = useOidcKeyRegistryContext()

  const zkJwtService = useMemo(() => {
    if (!oidcKeyRegistryService || !obsidionAccount) {
      return createZkJwtService()
    }
    const account = obsidionAccount
    return createZkJwtService({
      registry: {
        isValidJwk: (jwkId, issHash) => oidcKeyRegistryService.isValidJwk(jwkId, account, issHash),
        isAudAllowed: (audHash) => oidcKeyRegistryService.isAudAllowed(audHash, account),
      },
    })
  }, [oidcKeyRegistryService, obsidionAccount])

  // Tracks current step for the visibility-reset effect — reads the latest
  // value without needing to subscribe step as a dep.
  const stepRef = useRef<ClaimStep>("input")
  useEffect(() => {
    stepRef.current = step
  }, [step])

  const resetAll = useCallback(() => {
    setStep("input")
    setParsedAmount("")
    setParsedType("")
    setParsedEmail("")
    setParsedMemo("")
    setErrorMessage("")
    setProvingStage("")
    setProvingElapsed(0)
    setSigning(false)
    setCachedEmail("")
    parsedParamsRef.current = null
    nonceRef.current = null
    cachedZkProofRef.current = null
    transitionedToSuccessRef.current = false
  }, [])

  // Reset state when hidden. Preserve the four cancel-routing refs
  // (`claimIdsRef`, `inFlightAttemptRef`, `cancelRequestedRef`,
  // `awaitingPreDispatchAbortRef`) while proving, cancelling, or awaiting a
  // pre-dispatch abort so a transient hide / backgrounding during any of
  // those windows doesn't drop the state the cancel orchestrator and the
  // SDK-layer `isCancelled` gate need. Mirror SendFundsLinkNative.tsx:110-127.
  useEffect(() => {
    if (!visible) {
      setStep("input")
      setParsedAmount("")
      setParsedType("")
      setParsedEmail("")
      setParsedMemo("")
      setErrorMessage("")
      setProvingStage("")
      setProvingElapsed(0)
      setSigning(false)
      setCachedEmail("")
      parsedParamsRef.current = null
      nonceRef.current = null
      cachedZkProofRef.current = null
      if (stepRef.current !== "claiming" && stepRef.current !== "cleaning-up") {
        claimIdsRef.current = null
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        awaitingPreDispatchAbortRef.current = false
        transitionedToSuccessRef.current = false
      }
      return
    }
    // Defensive reopen reset: an SDK promise that resolves AFTER the
    // user closed the modal will have called `setStep("success")` /
    // `setStep("error")` while hidden, leaving `step` stale. The
    // hide-side reset above already cleared things, but late resolutions
    // can re-dirty state between hide and reopen. Force a clean
    // `"input"` on every reopen unless we're resuming an actually in-
    // flight claim (claiming / cleaning-up).
    if (stepRef.current === "claiming" || stepRef.current === "cleaning-up") return
    setStep("input")
    setParsedAmount("")
    setParsedType("")
    setParsedEmail("")
    setParsedMemo("")
    setErrorMessage("")
    setProvingStage("")
    setProvingElapsed(0)
    setCachedEmail("")
    parsedParamsRef.current = null
    nonceRef.current = null
    cachedZkProofRef.current = null
    transitionedToSuccessRef.current = false
  }, [visible])

  // Check for interrupted zkJWT proving on mount. Fire-and-forget: swallow
  // errors (e.g. a decrypt failure reading cached state) so this recovery
  // probe can't surface as an unhandled promise rejection.
  useEffect(() => {
    zkJwtService.checkAndRecoverProving().catch(() => {})
  }, [zkJwtService])

  // Listen to proving progress events. Gate updates by our in-flight
  // operationId — once `claimIdsRef` is set, drop events from prior or
  // unrelated operations so the cancel windows aren't poisoned by stage
  // updates that belong to a stale prove.
  useEffect(() => {
    // Strict gate: only accept stage events that explicitly target this
    // component's in-flight operation. A null `claimIdsRef.current` means
    // "no claim in flight here", and a late event from a previous (now-
    // cancelled or already-handed-off) claim must NOT be allowed to pollute
    // local state — without this strictness, a Mining event from a prior
    // attempt's still-unwinding wallet scope would set `provingStage =
    // "mining"` while the modal is hidden, then surface to the user when
    // they re-open for a fresh claim (Bug B observed on real device).
    const matchesOurOp = (eventOpId?: string): boolean => {
      const ourOp = claimIdsRef.current?.operationId
      if (ourOp === undefined || eventOpId === undefined) return false
      return eventOpId === ourOp
    }

    const handleStageStart = ({
      stage,
      startTime,
      operationId,
    }: {
      stage: string
      startTime: number
      operationId?: string
    }) => {
      if (!matchesOurOp(operationId)) return
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
      // Surface the success step the moment the wallet starts mining
      // (which fires BEFORE `aztecNode.sendTx`). The tx is in flight,
      // the modal's job is done — the activity feed owns the rest of the
      // lifecycle. Show "Claimed!" + Done so the user has a clean exit
      // instead of staring at the proving spinner through the mine.
      // The user dismisses on their own via Done; we don't auto-close.
      // Skip if the user is mid-cancel — the cancel orchestrator's
      // `onTooLate` callback owns dismissal in that path.
      if (
        stage === ProvingStage.Mining &&
        claimIdsRef.current?.operationId === operationId &&
        !cancelRequestedRef.current
      ) {
        transitionedToSuccessRef.current = true
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
        setProvingStage("")
        setProvingElapsed(0)
        setStep("success")
      }
    }

    const handleStageComplete = ({
      stage,
      operationId,
    }: {
      stage: string
      operationId?: string
    }) => {
      if (!matchesOurOp(operationId)) return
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

    // Freeze / resume the inline "Accept" countdown around the passkey signing
    // modal. `provingProgress` is a global singleton and the WebAuthn sign fn is
    // shared by every flow, so gate the *pause* on this flow actually claiming;
    // `signing-end` always clears (idempotent). Mirror SendFundsLinkNative.tsx.
    const handleSigningStart = () => {
      if (stepRef.current === "claiming") setSigning(true)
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
      // Intentionally NOT clearing `provingTimerRef.current` here. This
      // effect re-runs whenever `onDone` identity changes — which the
      // parent (`payments.tsx`) does on every render because it passes
      // an inline arrow. Clearing the interval here meant the elapsed
      // counter was killed on every parent re-render and only restored
      // on the NEXT stage transition (so the counter visibly stuck at
      // 0s while stages still advanced). The handler clears + replaces
      // the interval on each `stage-start`; final cleanup lives in the
      // separate unmount-only effect below.
    }
  }, [onDone])

  // Unmount-only interval cleanup. Decoupled from the listener-
  // subscription effect above so a re-subscription on parent re-render
  // doesn't kill the running proving timer.
  useEffect(() => {
    return () => {
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])

  // shared cancel state machine + double-tap latch.
  // The hook owns synchronous-before-async ordering, the writeback-failure
  // auto-reset of the latch, and the 4-branch state machine. Wrapper-layer
  // concerns (ids-presence ordering in `handleBack`, the
  // `inFlightAttemptRef` Symbol guard for the pre-mint / OAuth windows,
  // the `cancelRequestedRef` predicate threaded into the hook's
  // `isCancelled`) stay at the call site.
  const inFlowCancel = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "paylink-claim",
    getIds: useCallback(() => claimIdsRef.current, []),
    onCleaningUp: useCallback(() => {
      // Bug A: `handleCancelClaim` / `handleBack` already moved the UI back
      // to `"input"` synchronously. We intentionally DO NOT transition to a
      // visible `"cleaning-up"` state — the user wants the modal to dismiss
      // their loading view immediately on Cancel, even though the wallet's
      // discarded prove keeps running in the background until bb-rn.js
      // checks the abort signal. Just clear the pre-dispatch flag so any
      // downstream effects don't think we're still awaiting a marked
      // AbortError from the SDK pre-dispatch path.
      awaitingPreDispatchAbortRef.current = false
    }, []),
    onTooLate: useCallback(() => {
      Alert.alert("Claim submitted", "Claim already submitted — view it in Activity")
      onDone()
    }, [onDone]),
    onWritebackFailed: useCallback((err) => {
      // Reliability: writeback failed but BB native is still draining the
      // aborted prove. Stay in cleaning-up; surface the failure inline as
      // an "error" step with a `"Cancel failed:"` prefix so `handleRetry`
      // can route into `retryWriteback` instead of the normal reset path.
      logger.warn("[ClaimPaylink] cancelPreSubmitByQueueId failed; showing retry surface:", err)
      setErrorMessage(`Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`)
      setStep("error")
    }, []),
    onWalletMissing: useCallback(() => {
      setStep("input")
      Alert.alert("Wallet not initialized", "Please try again")
    }, []),
  })

  // release effect #1 — drop the hook's double-tap latch whenever the
  // step is not `"cleaning-up"`. Without this, the latch persists across
  // returns to "input" and the next cancel attempt is suppressed.
  useEffect(() => {
    if (step !== "cleaning-up") {
      inFlowCancel.resetCancelLatch()
    }
  }, [step, inFlowCancel])

  // release effect #2 — operation-context-change subscription that
  // releases `"cleaning-up"` back to `"input"` once BB native finishes
  // draining the aborted prove. Mirrors SendFundsLinkNative.tsx:201-224.
  //
  // Critical edge case: when the cancel happened during the SDK pre-
  // dispatch window (reconstructPaylinkContract phase), `withProvingScope` never opened,
  // so `getCurrentOperationContext()` is already `undefined` — releasing
  // here would clear refs before the hook's catch terminalizes the row.
  // The `awaitingPreDispatchAbortRef` flag (set by `handleBack`'s ids-
  // first branch, cleared by the hooks' `onPreDispatchAbortTerminalized`
  // callback) suppresses the release in that window.
  useEffect(() => {
    if (step !== "cleaning-up") return
    const releaseToInput = () => {
      claimIdsRef.current = null
      inFlightAttemptRef.current = null
      cancelRequestedRef.current = false
      setStep("input")
    }
    const tryRelease = () => {
      if (awaitingPreDispatchAbortRef.current) return
      releaseToInput()
    }
    if (provingProgress.getCurrentOperationContext() === undefined) {
      tryRelease()
      if (stepRef.current !== "cleaning-up") return
    }
    const handleContextChange = (ev: { context: unknown }) => {
      if (ev.context === undefined) tryRelease()
    }
    provingProgress.on("operation-context-change", handleContextChange)
    return () => {
      provingProgress.off("operation-context-change", handleContextChange)
    }
  }, [step])

  // synchronous predicate threaded into the hooks' `isCancelled` opts.
  // A Back tap during the pre-`reconstructPaylinkContract` await flips this to true so
  // both the hook's pre-dispatch gate AND the SDK-layer `isCancelled`
  // gate observe the cancellation request.
  const isCancelled = useCallback(() => cancelRequestedRef.current, [])

  // hook callback fired after the SDK pre-dispatch abort path
  // terminalizes the synth row. Synchronously releases the React state
  // (the operation-context-change release effect won't fire here because
  // `withProvingScope` never opened in the reconstructPaylinkContract window).
  const onPreDispatchAbortTerminalized = useCallback(() => {
    awaitingPreDispatchAbortRef.current = false
    claimIdsRef.current = null
    inFlightAttemptRef.current = null
    cancelRequestedRef.current = false
    transitionedToSuccessRef.current = false
    setStep("input")
  }, [])

  const computeNonce = useCallback(() => {
    if (!obsidionAccount) return null
    const preimage = Fr.random().toBigInt()
    const nonce = PaylinkService.computeNonce(preimage, obsidionAccount.getAddress().toBigInt())
    const result = { preimage, nonce }
    nonceRef.current = result
    return result
  }, [obsidionAccount])

  const formatAmount = useCallback(
    (amount: bigint): string => {
      const walletAsset = selectWalletAsset(assets, activeTokenAddress)
      const decimals = walletAsset?.decimals ?? TOKEN_DECIMALS
      const divisor = BigInt(10 ** decimals)
      const whole = amount / divisor
      const frac = amount % divisor
      const fracStr = frac.toString().padStart(decimals, "0").slice(0, 2)
      return `${whole}.${fracStr}`
    },
    [assets],
  )

  // Parse a paylink URL → populate the confirm sheet. `deeplink` controls the
  // error fallback: a deeplink stays on the `confirm` step and surfaces the
  // error inline (the user never saw the URL field), whereas a manual paste
  // stays on `input` so the error renders under the paste field.
  const parsePaylink = useCallback(
    async (url: string, deeplink: boolean) => {
      setErrorMessage("")
      setParsedAmount("")
      setParsedType("")
      setParsedEmail("")
      setParsedMemo("")
      setCachedEmail("")
      cachedZkProofRef.current = null

      try {
        const params = await PaylinkService.parsePaylinkUrl(url)
        parsedParamsRef.current = params
        resolvedRef.current = null
        setParsedType(PAYLINK_TYPE_LABELS[params.paylinkType] ?? params.paylinkType)
        // The link names the escrow and nothing else: amount and commitment come from the escrow
        // note, the lock email and memo from the funding transfer's meta. The sheet stays on its
        // loading body until the read lands; a read that misses surfaces as a parse error. Only the
        // parse still on screen may land.
        if (!paylinkService) throw new Error("Payment service not initialized")
        void paylinkService.resolveLink(params).then(
          async (resolved) => {
            if (parsedParamsRef.current !== params) return
            resolvedRef.current = resolved
            setParsedAmount(formatAmount(resolved.note.amount))
            setParsedMemo(resolved.memo ?? "")
            setParsedEmail(resolved.email ?? "")
            if (obsidionAccount) {
              const callerAddress = obsidionAccount.getAddress().toString()
              const cached = await zkJwtService.matchProofForPaylink(
                callerAddress,
                params.paylinkType,
                resolved.commitment.toString(),
              )
              if (cached && parsedParamsRef.current === params) {
                cachedZkProofRef.current = cached
                setCachedEmail(cached.email || "")
                logger.log(
                  "[ClaimPaylink] Found valid cached zkJWT proof for target email:",
                  cached.email,
                )
              }
            }
          },
          () => {
            if (parsedParamsRef.current === params) {
              setErrorMessage("Couldn't read this link's balance — try again")
            }
          },
        )

        setStep("confirm")
      } catch (error) {
        logger.error("[ClaimPaylink] Failed to parse URL:", error)
        setErrorMessage(error instanceof Error ? error.message : "Invalid payment link")
        parsedParamsRef.current = null
        if (deeplink) setStep("confirm")
      }
    },
    [formatAmount, obsidionAccount, zkJwtService, paylinkService],
  )

  // Manual paste from the input step's URL field.
  const handleUrlPasted = useCallback(
    (event: { nativeEvent: { url: string } }) => {
      void parsePaylink(event.nativeEvent.url, false)
    },
    [parsePaylink],
  )

  // Deeplink entry: when opened with an `initialUrl`, present the confirm sheet
  // immediately (shell → loading) and parse the link. Skipped while a claim is
  // actually in flight so a transient hide/reopen can't restart it.
  useEffect(() => {
    if (!visible || !initialUrl) return
    if (stepRef.current === "claiming" || stepRef.current === "cleaning-up") return
    setStep("confirm")
    void parsePaylink(initialUrl, true)
  }, [visible, initialUrl, parsePaylink])

  // small helper used by every handler post-Symbol-mismatch — close the
  // pre-minted queue entry (started by `startTrackingTx`) as CANCELLED so
  // no orphan PROVING row is left behind. Mirror SendFundsLinkNative.tsx:346-352.
  const closeQueueEntryAsCancelled = useCallback((queueId: string) => {
    const txLifecycleService = TxLifecycleService.getInstance()
    txLifecycleService.completeTransaction(
      queueId,
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
  }, [])

  // mint ids (queueId + operationId) and store them into `claimIdsRef`
  // AFTER the post-await Symbol check. Returns null on mint failure or
  // Symbol mismatch (the latter case closes the orphan queue entry first).
  const mintAndStoreClaimIds = useCallback(
    async (capturedSymbol: symbol): Promise<{ queueId: string; operationId: string } | null> => {
      if (!paylinkService) {
        setErrorMessage("Payment service not initialized")
        setStep("input")
        inFlightAttemptRef.current = null
        return null
      }
      const txLifecycleService = TxLifecycleService.getInstance()
      let queueId: string
      try {
        queueId = await txLifecycleService.startTrackingTx(
          PaylinkActionEnum.CLAIM,
          240000,
          paylinkService,
        )
      } catch (mintErr) {
        logger.log("[ClaimPaylink] startTrackingTx failed:", mintErr)
        setErrorMessage(mintErr instanceof Error ? mintErr.message : "Failed to start claim")
        setStep("input")
        inFlightAttemptRef.current = null
        return null
      }
      // Post-await Symbol guard. If Back was tapped during the
      // `startTrackingTx` await, the captured token is no longer current.
      // Close the orphan queue entry and bail before storing into
      // claimIdsRef + before dispatching the SDK.
      if (inFlightAttemptRef.current !== capturedSymbol) {
        closeQueueEntryAsCancelled(queueId)
        return null
      }
      const operationId = nextOperationId("paylink-claim")
      const ids = { queueId, operationId }
      claimIdsRef.current = ids
      return ids
    },
    [paylinkService, closeQueueEntryAsCancelled],
  )

  // Claim via the existing JWT-in-circuit path (paylinkEmail). Signature:
  // accepts the caller-pre-minted ids + the captured Symbol. The Symbol is
  // re-checked here AFTER all internal awaits, immediately before the SDK
  // dispatch, so a Back tap during the proof-cache load (none on this path)
  // or any future internal await bails before `claimPayment` is invoked.
  const executeClaim = useCallback(
    async (
      claimIds: { queueId: string; operationId: string },
      capturedSymbol: symbol,
      jwt: string,
      provider: "google" | "apple",
      authorizationCode?: string,
    ) => {
      const params = parsedParamsRef.current
      const nonce = nonceRef.current
      if (!params || !nonce) {
        setErrorMessage("Missing claim data")
        setStep("error")
        return
      }

      // Proving starts: release refs so stale data can't leak into a later session
      parsedParamsRef.current = null
      nonceRef.current = null
      cachedZkProofRef.current = null

      try {
        // Final pre-dispatch Symbol check. There are no extra awaits between
        // here and `claimPayment` for the JWT path, but the symbol is the
        // last guard before any externally-observable side effect.
        if (inFlightAttemptRef.current !== capturedSymbol) return

        const result = await claimPayment(
          claimIds,
          params,
          jwt,
          provider,
          nonce.preimage,
          {
            isCancelled,
            onPreDispatchAbortTerminalized,
          },
          authorizationCode,
        )

        if (result.success) {
          claimIdsRef.current = null
          inFlightAttemptRef.current = null
          cancelRequestedRef.current = false
          // `transitionedToSuccessRef` may already be true (UI flipped
          // to success at Mining start) — `setStep("success")` is a
          // no-op then.
          setStep("success")
        } else if (result.error === "AbortError") {
          // handleBack already wrote CANCELLED (or `onPreDispatchAbort-
          // Terminalized` did); don't override the cleaning-up / input
          // state from here.
          return
        } else {
          claimIdsRef.current = null
          inFlightAttemptRef.current = null
          cancelRequestedRef.current = false
          // Suppress success → error flips when the UI already flipped
          // to success at Mining stage start. The activity feed is the
          // source of truth for post-mine outcomes; flashing the user
          // from "Claimed!" to a generic error here would just confuse.
          if (transitionedToSuccessRef.current) return
          setErrorMessage(result.error ?? "Claim failed")
          setStep("error")
        }
      } catch (error) {
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort) return
        logger.error("[ClaimPaylink] Claim failed:", error)
        claimIdsRef.current = null
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        if (transitionedToSuccessRef.current) return
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setStep("error")
      }
    },
    [claimPayment, isCancelled, onPreDispatchAbortTerminalized],
  )

  // Claim via the ZK proof path (paylinkEmail). Signature: accepts the
  // caller-pre-minted ids + the captured Symbol. The Symbol is re-checked
  // AFTER the zkJWT proof-generation await and AFTER `getCachedZkProof`
  // — the proof-gen async chain is multi-tick, so a Back tap mid-prove
  // must bail before the SDK is dispatched.
  const executeZkClaim = useCallback(
    async (
      claimIds: { queueId: string; operationId: string },
      capturedSymbol: symbol,
      jwt: string,
      provider: "google" | "apple",
    ) => {
      const params = parsedParamsRef.current
      const resolved = resolvedRef.current
      const nonce = nonceRef.current
      let zkProof = cachedZkProofRef.current
      if (!params || !resolved || !obsidionAccount) {
        setErrorMessage("Missing claim data")
        setStep("error")
        return
      }
      const commitmentHex = resolved.commitment.toString()

      // Proving starts: release refs so stale data can't leak into a later session
      parsedParamsRef.current = null
      nonceRef.current = null
      cachedZkProofRef.current = null

      try {
        const callerAddress = obsidionAccount.getAddress().toString()
        logger.log("[ClaimPaylink] executeZkClaim — provider:", provider, "jwt length:", jwt.length)

        if (!zkProof) {
          if (!nonce) {
            throw new Error("Nonce not computed — OAuth required for fresh proof")
          }
          // Wrong-account guard: catches a commitment mismatch before the expensive prove.
          assertJwtEmailMatchesCommitment(jwt, provider, commitmentHex, resolved.email)

          logger.log("[ClaimPaylink] No cached proof, generating fresh zkJWT proof...")
          // Generate proof on-device and cache it
          await new Promise<void>((resolve, reject) => {
            zkJwtService.proveInBackground(jwt, provider, nonce.preimage, callerAddress, {
              onProgress: (p: ZkJwtProgress) => {
                logger.log(`[ClaimPaylink] zkJWT ${p.stage}`)
              },
              onComplete: () => {
                logger.log("[ClaimPaylink] zkJWT proof generation complete")
                resolve()
              },
              onError: (err: Error) => {
                logger.error("[ClaimPaylink] zkJWT proof generation failed:", err.message)
                reject(err)
              },
            })
          })

          // Post-proof-gen Symbol check. Back during zkJWT proving
          // invalidates the captured token; bail before loading the
          // cached proof + dispatching the SDK.
          if (inFlightAttemptRef.current !== capturedSymbol) return

          logger.log("[ClaimPaylink] Loading cached proof after generation...")
          zkProof = await zkJwtService.getCachedZkProof(callerAddress, commitmentHex)
          if (!zkProof) {
            throw new Error("Failed to generate zkJWT proof")
          }
          logger.log("[ClaimPaylink] Proof cached, proceeding to claim")
        } else {
          logger.log("[ClaimPaylink] Using cached proof")
        }

        // Final pre-dispatch Symbol check before the SDK call.
        if (inFlightAttemptRef.current !== capturedSymbol) return

        logger.log("[ClaimPaylink] Calling claimZkPayment...")
        const result = await claimZkPayment(claimIds, params, zkProof, {
          isCancelled,
          onPreDispatchAbortTerminalized,
        })

        if (result.success) {
          claimIdsRef.current = null
          inFlightAttemptRef.current = null
          cancelRequestedRef.current = false
          setStep("success")
        } else if (result.error === "AbortError") {
          return
        } else {
          claimIdsRef.current = null
          inFlightAttemptRef.current = null
          cancelRequestedRef.current = false
          // See executeClaim's mirror: suppress success → error flips
          // when the UI already flipped to success at Mining start.
          if (transitionedToSuccessRef.current) return
          setErrorMessage(result.error ?? "Claim failed")
          setStep("error")
        }
      } catch (error) {
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort) return
        logger.error("[ClaimPaylink] ZK claim failed:", error)
        claimIdsRef.current = null
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        if (transitionedToSuccessRef.current) return
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setStep("error")
      }
    },
    [claimZkPayment, obsidionAccount, zkJwtService, isCancelled, onPreDispatchAbortTerminalized],
  )

  // Direct claim — no authentication needed
  const handleClaimDirect = useCallback(async () => {
    // synchronous double-tap guard (mirror SendFundsLinkNative:291-293).
    if (inFlightAttemptRef.current !== null) return
    const params = parsedParamsRef.current
    if (!params) return

    // mint Symbol synchronously at function entry. Reset ALL four
    // cancel-routing refs immediately so a prior aborted-attempt that
    // left `cancelRequestedRef = true` (e.g. via a hung SDK call) can't
    // poison this fresh attempt.
    const attemptId = Symbol("paylink-claim-direct")
    inFlightAttemptRef.current = attemptId
    claimIdsRef.current = null
    cancelRequestedRef.current = false
    awaitingPreDispatchAbortRef.current = false
    transitionedToSuccessRef.current = false
    setStep("claiming")

    const claimIds = await mintAndStoreClaimIds(attemptId)
    if (claimIds === null) return

    // Proving starts: release refs so stale data can't leak into a later session
    parsedParamsRef.current = null
    nonceRef.current = null
    cachedZkProofRef.current = null

    try {
      // Final pre-dispatch Symbol check.
      if (inFlightAttemptRef.current !== attemptId) return

      const result = await claimDirectPaylink(claimIds, params, {
        isCancelled,
        onPreDispatchAbortTerminalized,
      })

      if (result.success) {
        claimIdsRef.current = null
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        setStep("success")
      } else if (result.error === "AbortError") {
        return
      } else {
        claimIdsRef.current = null
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        // See executeClaim's mirror: suppress success → error flips
        // when the UI already flipped to success at Mining start.
        if (transitionedToSuccessRef.current) return
        setErrorMessage(result.error ?? "Claim failed")
        setStep("error")
      }
    } catch (error) {
      const isAbort =
        error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
      if (isAbort) return
      logger.error("[ClaimPaylink] Direct claim failed:", error)
      claimIdsRef.current = null
      inFlightAttemptRef.current = null
      cancelRequestedRef.current = false
      if (transitionedToSuccessRef.current) return
      setErrorMessage(error instanceof Error ? error.message : "Unknown error")
      setStep("error")
    }
  }, [claimDirectPaylink, mintAndStoreClaimIds, isCancelled, onPreDispatchAbortTerminalized])

  // Cached proof claim — no OAuth needed
  const handleClaimCached = useCallback(async () => {
    if (inFlightAttemptRef.current !== null) return
    if (!parsedParamsRef.current || !cachedZkProofRef.current) return

    const attemptId = Symbol("paylink-claim-cached")
    inFlightAttemptRef.current = attemptId
    claimIdsRef.current = null
    cancelRequestedRef.current = false
    awaitingPreDispatchAbortRef.current = false
    transitionedToSuccessRef.current = false
    setStep("claiming")

    const cachedProvider = cachedZkProofRef.current.provider
    const claimIds = await mintAndStoreClaimIds(attemptId)
    if (claimIds === null) return

    // Pre-dispatch Symbol check before handing off to executeZkClaim.
    if (inFlightAttemptRef.current !== attemptId) return

    await executeZkClaim(claimIds, attemptId, "", cachedProvider)
  }, [executeZkClaim, mintAndStoreClaimIds])

  // Apple Sign-In + Claim (routes to ZK or legacy path based on paylink type)
  const handleClaimWithApple = useCallback(async () => {
    if (inFlightAttemptRef.current !== null) return
    if (!parsedParamsRef.current) return
    const isZk = parsedParamsRef.current.paylinkType === "paylinkEmail"

    const attemptId = Symbol("paylink-claim-apple")
    inFlightAttemptRef.current = attemptId
    claimIdsRef.current = null
    cancelRequestedRef.current = false
    awaitingPreDispatchAbortRef.current = false
    transitionedToSuccessRef.current = false

    // For ZK path with cached proof, skip OAuth entirely
    if (isZk && cachedZkProofRef.current) {
      setStep("claiming")
      const claimIds = await mintAndStoreClaimIds(attemptId)
      if (claimIds === null) return
      if (inFlightAttemptRef.current !== attemptId) return
      await executeZkClaim(claimIds, attemptId, "", "apple")
      return
    }

    const nonceData = computeNonce()
    if (!nonceData) {
      setErrorMessage("Account not ready")
      inFlightAttemptRef.current = null
      return
    }

    setStep("claiming")

    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL],
        nonce: nonceData.nonce,
      })

      // Post-OAuth Symbol check. Back tapped during the Apple sheet
      // invalidates the captured token; bail before pre-mint.
      if (inFlightAttemptRef.current !== attemptId) return

      if (!credential.identityToken) {
        throw new Error("No identity token received from Apple")
      }

      const claimIds = await mintAndStoreClaimIds(attemptId)
      if (claimIds === null) return

      // Post-pre-mint Symbol check.
      if (inFlightAttemptRef.current !== attemptId) return

      if (isZk) {
        await executeZkClaim(claimIds, attemptId, credential.identityToken, "apple")
      } else {
        await executeClaim(
          claimIds,
          attemptId,
          credential.identityToken,
          "apple",
          credential.authorizationCode ?? undefined,
        )
      }
    } catch (error: unknown) {
      if ((error as { code?: string }).code === "ERR_REQUEST_CANCELED") {
        inFlightAttemptRef.current = null
        setStep("input")
        return
      }
      logger.error("[ClaimPaylink] Apple Sign-In failed:", error)
      inFlightAttemptRef.current = null
      setErrorMessage(error instanceof Error ? error.message : "Apple Sign-In failed")
      setStep("error")
    }
  }, [computeNonce, executeClaim, executeZkClaim, mintAndStoreClaimIds])

  // Google Sign-In + Claim (routes to ZK or legacy path based on paylink type)
  const handleClaimWithGoogle = useCallback(async () => {
    if (inFlightAttemptRef.current !== null) return
    if (!parsedParamsRef.current) return
    const isZk = parsedParamsRef.current.paylinkType === "paylinkEmail"
    const emailHint = resolvedRef.current?.email

    const attemptId = Symbol("paylink-claim-google")
    inFlightAttemptRef.current = attemptId
    claimIdsRef.current = null
    cancelRequestedRef.current = false
    awaitingPreDispatchAbortRef.current = false
    transitionedToSuccessRef.current = false

    // For ZK path with cached proof, skip OAuth entirely
    if (isZk && cachedZkProofRef.current) {
      setStep("claiming")
      const claimIds = await mintAndStoreClaimIds(attemptId)
      if (claimIds === null) return
      if (inFlightAttemptRef.current !== attemptId) return
      await executeZkClaim(claimIds, attemptId, "", "google")
      return
    }

    const nonceData = computeNonce()
    if (!nonceData) {
      setErrorMessage("Account not ready")
      inFlightAttemptRef.current = null
      return
    }

    if (!GOOGLE_IOS_CLIENT_ID) {
      setErrorMessage("Google Client ID not configured")
      inFlightAttemptRef.current = null
      setStep("error")
      return
    }

    // Dev-time sanity check: the OAuth redirect URL scheme must be registered
    // in Info.plist as a CFBundleURLScheme, otherwise the callback won't route
    // back to the app and the flow hangs silently. This warns in dev; the
    // real defense is the plist entry itself (see Info.plist).
    if (__DEV__) {
      const expectedScheme = `com.googleusercontent.apps.${GOOGLE_IOS_CLIENT_ID.split(".")[0]}`
      logger.log(
        `[ClaimPaylink] Google OAuth expects Info.plist CFBundleURLScheme "${expectedScheme}"`,
      )
    }

    setStep("claiming")

    try {
      const result = await authorize({
        issuer: "https://accounts.google.com",
        clientId: GOOGLE_IOS_CLIENT_ID,
        redirectUrl: `com.googleusercontent.apps.${
          GOOGLE_IOS_CLIENT_ID.split(".")[0]
        }:/oauthredirect`,
        scopes: ["openid", "email"],
        // useNonce MUST be true for the custom nonce to reach Google.
        // RNAppAuth's iOS impl (RNAppAuth.m) resolves the request nonce as
        // `useNonce ? (additionalParameters["nonce"] ?? generated) : nil` and
        // unconditionally strips "nonce" from additionalParameters — so with
        // useNonce:false the auth request carries NO nonce, Google omits the
        // nonce claim from the id_token, and the zkJWT circuit fails at
        // get_claim_string("nonce") with an opaque Brillig assertion.
        useNonce: true,
        additionalParameters: {
          nonce: nonceData.nonce,
          // Pre-select the locked email in Google's chooser; the commitment check still gates
          // whatever account comes back.
          ...(emailHint ? { login_hint: emailHint } : {}),
        },
      })

      // Post-OAuth Symbol check.
      if (inFlightAttemptRef.current !== attemptId) return

      if (!result.idToken) {
        throw new Error("No id_token received from Google")
      }

      const claimIds = await mintAndStoreClaimIds(attemptId)
      if (claimIds === null) return

      // Post-pre-mint Symbol check.
      if (inFlightAttemptRef.current !== attemptId) return

      if (isZk) {
        await executeZkClaim(claimIds, attemptId, result.idToken, "google")
      } else {
        await executeClaim(claimIds, attemptId, result.idToken, "google")
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes("cancelled") || message.includes("canceled")) {
        inFlightAttemptRef.current = null
        setStep("input")
        return
      }
      logger.error("[ClaimPaylink] Google Sign-In failed:", error)
      inFlightAttemptRef.current = null
      setErrorMessage(message)
      setStep("error")
    }
  }, [computeNonce, executeClaim, executeZkClaim, mintAndStoreClaimIds])

  const handleRetry = useCallback(() => {
    // writeback-failure path reuses the existing "error" step with a
    // `"Cancel failed:"`-prefixed message. Route retry into the hook's
    // `retryWriteback` rather than `resetAll`.
    if (errorMessage.startsWith("Cancel failed:")) {
      inFlowCancel.retryWriteback()
      return
    }
    resetAll()
  }, [errorMessage, inFlowCancel, resetAll])

  const handleBack = useCallback(() => {
    // ids-first ordering. The Symbol stays set even after ids land —
    // checking it first would make the post-dispatch cancel path
    // unreachable. Mirror SendFundsLinkNative.tsx:575-587.
    if (step === "claiming") {
      // (a) Post-dispatch window — ids have landed; delegate to the hook
      //     and IMMEDIATELY return the UI to "input". The wallet's
      //     discarded prove continues running in the background and is
      //     thrown away; the user gets their input view back instantly
      //     (Bug A on real device — bb-rn.js's proving JSI doesn't check
      //     the abort signal often enough for the operation-context-
      //     change-gated cleaning-up release to feel responsive).
      if (claimIdsRef.current !== null) {
        cancelRequestedRef.current = true
        // Fire cancel FIRST so the orchestrator captures ids via
        // getIds() synchronously (it reads on entry — see
        // useInFlowCancel.ts:172). Only then clear refs.
        inFlowCancel.cancel()
        claimIdsRef.current = null
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        awaitingPreDispatchAbortRef.current = false
        setStep("input")
        return
      }
      // (b) Pre-dispatch window — Symbol minted but ids not yet stored.
      // Invalidate the token so the resuming handler closure bails;
      // synchronously reset to "input".
      if (inFlightAttemptRef.current !== null) {
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        setStep("input")
        return
      }
    }
    if (step === "cleaning-up") {
      // Already cancelling — swallow further Back taps so the user can't
      // double-fire the latch (the hook latches anyway, but reflecting
      // this at the UI layer keeps intent crisp).
      return
    }
    resetAll()
    onBack()
  }, [step, onBack, resetAll, inFlowCancel])

  const handleDone = useCallback(() => {
    resetAll()
    onDone()
  }, [onDone, resetAll])

  // Dedicated Cancel button affordance during the
  // `"claiming"` step. Same body as `handleBack`'s ids-first (a) branch —
  // immediately returns the UI to "input" while the wallet's discarded
  // prove continues running in the background (Bug A — bb-rn.js doesn't
  // honor the abort signal mid-proof). Mirror `handleRefundCancel`.
  const handleCancelClaim = useCallback(() => {
    if (step !== "claiming") return
    if (claimIdsRef.current === null) {
      // Pre-dispatch window — Symbol minted but ids not yet stored.
      if (inFlightAttemptRef.current !== null) {
        inFlightAttemptRef.current = null
        cancelRequestedRef.current = false
        setStep("input")
      }
      return
    }
    cancelRequestedRef.current = true
    inFlowCancel.cancel()
    claimIdsRef.current = null
    inFlightAttemptRef.current = null
    cancelRequestedRef.current = false
    awaitingPreDispatchAbortRef.current = false
    setStep("input")
  }, [step, inFlowCancel])

  return (
    <NativeClaimPaylinkView
      style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={step}
      parsedAmount={parsedAmount}
      parsedType={parsedType}
      parsedEmail={parsedEmail}
      parsedMemo={parsedMemo}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      signing={signing}
      errorMessage={errorMessage}
      hasCachedProof={!!cachedZkProofRef.current}
      cachedEmail={cachedEmail}
      counterparty={counterparty ?? ""}
      onBack={handleBack}
      onUrlPasted={handleUrlPasted}
      onClaimDirect={handleClaimDirect}
      onClaimCached={handleClaimCached}
      onClaimWithApple={handleClaimWithApple}
      onClaimWithGoogle={handleClaimWithGoogle}
      onCancelClaim={handleCancelClaim}
      onDone={handleDone}
      onRetry={handleRetry}
    />
  )
}
