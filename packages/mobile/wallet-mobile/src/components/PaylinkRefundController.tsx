import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { StyleSheet, Alert, type StyleProp, type ViewStyle } from "react-native"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { TxLifecycleService, usePaylink, usePaylinkEmail } from "@obsidion/front-core"
import { nextOperationId, PaylinkActionEnum, PaylinkService } from "@obsidion/sdk"
import { NativeTxDetailView, type NativeTxDetailDTO } from "../../modules/native-ui"

/**
 * ⚠️ NOT YET WIRED — held pending a contract change (2026-06-26).
 *
 * This is the built-but-dormant "Cancel link → escrow refund from history"
 * wiring. It is intentionally NOT mounted: `buildTxDetailDTO` (both tabs) no
 * longer emits `bottomAction: "cancelReclaim"`, so no "Cancel link" button is
 * shown and this controller isn't routed to — paylink rows render the plain
 * view-only `NativeTxDetailView`.
 *
 * WHY HELD: the escrow contract only lets the *sender* reclaim a link when
 * `now < from_claimable` (`refund_pre_claim`) or `now > until_claimable`
 * (`refund_post_claim`). The create flow sets `from_claimable = creation`, so
 * the pre-claim path is never satisfiable, and a depositor can only reclaim an
 * unclaimed link AFTER it expires. The Figma's "Cancel link" sits on *active*
 * unclaimed links, which the contract can't refund yet — and the claim-window
 * timestamps aren't persisted or in the URL, so expiry isn't even detectable
 * client-side. (The create-time modal's hardcoded `gracePeriod=true` is
 * affected by the same constraint.)
 *
 * TO RE-ENABLE once the contract supports cancelling an active link (e.g.
 * `from_claimable = creation + grace`, or a depositor cancel-while-unclaimed
 * path): (1) re-emit `bottomAction: "cancelReclaim"` for unclaimed paylinks in
 * `buildTxDetailDTO` in `app/activity.tsx` and `app/(tabs)/index.tsx`; (2)
 * route paylink rows (`detail.kind === "paylink"`) to this component instead of
 * the bare `NativeTxDetailView` in both tabs' render; (3) re-check the
 * `gracePeriod` value below against the contract's then-current reclaim window.
 *
 * HOW IT WORKS: the create-time `SendFundsLinkNative` modal can only refund the
 * link it just created (it holds the live `PaylinkParams` in a ref). From
 * history we have only the persisted claim URL on `detail.paylink.claimURL`, so
 * we reconstruct the full `PaylinkParams` (secret / initHash / ciphertext /
 * txHash / type) by decrypting the URL via `PaylinkService.parsePaylinkUrl`
 * (the same path the claim flow uses), then route to the direct vs email/zk
 * refund hook off `params.paylinkType`. In-flight UX reuses the sheet's
 * remediation `inFlightStatusView` ("Cancelling link…" spinner); the moment the
 * refund hits Mining we dismiss and let the activity feed track it to
 * "Refunded". `gracePeriod` is `false` (`refund_post_claim`) — the only path
 * valid for a created link, and only once it has expired.
 */
export function PaylinkRefundController(props: {
  detail: NativeTxDetailDTO
  onClose: () => void
  style?: StyleProp<ViewStyle>
  onOpenExplorer?: (event: { nativeEvent: { url: string } }) => void
  onCopyLink?: () => void
  onShareLink?: () => void
  onShowContact?: () => void
}) {
  const { detail, onClose, style, onOpenExplorer, onCopyLink, onShareLink, onShowContact } = props

  const { refundPaylink: refundDirectPaylink } = usePaylink()
  const { refundPayment, paylinkService } = usePaylinkEmail()

  const [refunding, setRefunding] = useState(false)
  // Single-flight latch so a double-tap can't mint two refund queue rows.
  const inFlightRef = useRef(false)
  // operationId of the in-flight refund, used to gate proving events.
  const opIdRef = useRef<string | null>(null)
  // Flips true once the refund reaches Mining (submitted on-chain) and we've
  // dismissed the sheet — suppresses the later awaited result from re-acting.
  const submittedRef = useRef(false)

  // Dismiss the sheet the moment the refund is submitted (Mining stage),
  // mirroring ClaimPaylinkNative — the wallet finishes the prove in the
  // background and the activity feed owns the post-submit lifecycle.
  useEffect(() => {
    if (!refunding) return
    const handleStageStart = ({
      stage,
      operationId,
    }: {
      stage: string
      operationId?: string
    }) => {
      if (operationId === undefined || operationId !== opIdRef.current) return
      if (stage === ProvingStage.Mining && !submittedRef.current) {
        submittedRef.current = true
        onClose()
      }
    }
    provingProgress.on("stage-start", handleStageStart)
    return () => {
      provingProgress.off("stage-start", handleStageStart)
    }
  }, [refunding, onClose])

  const handleCancelReclaim = useCallback(async () => {
    if (inFlightRef.current) return
    const url = detail.paylink?.claimURL
    if (!url || !paylinkService) {
      Alert.alert("Couldn't cancel link", "This payment link can't be cancelled right now.")
      return
    }
    inFlightRef.current = true
    submittedRef.current = false
    setRefunding(true)

    try {
      // Decrypt the stored URL back into the full escrow params (incl. the
      // ciphertext fetched from the paylink backend).
      const params = await PaylinkService.parsePaylinkUrl(url)

      const txLifecycleService = TxLifecycleService.getInstance()
      const queueId = await txLifecycleService.startTrackingTx(
        PaylinkActionEnum.CLAIM_BACK,
        240000,
        paylinkService,
      )
      const operationId = nextOperationId("paylink-refund")
      opIdRef.current = operationId
      const ids = { queueId, operationId }

      // No in-flow cancel from history (v1): the prove runs to submission.
      const opts = { isCancelled: () => false }
      // gracePeriod=false → `refund_post_claim`. With `from_claimable = creation`
      // the pre-claim path is never valid for a created link; a sender can only
      // reclaim once the link has expired. (Held — see the file header.)
      const result =
        params.paylinkType === "paylinkDirect"
          ? await refundDirectPaylink(ids, params, false, opts)
          : await refundPayment(ids, params, false, opts)

      // Submitted-and-dismissed already (Mining handler closed us): nothing
      // more to do — the activity feed tracks the row to terminal.
      if (submittedRef.current) return

      if (result.success) {
        onClose()
        return
      }
      Alert.alert(
        "Couldn't cancel link",
        result.error ?? "Failed to cancel the payment link. Please try again.",
      )
    } catch (error) {
      if (submittedRef.current) return
      console.error("[PaylinkRefund] refund failed:", error)
      Alert.alert(
        "Couldn't cancel link",
        error instanceof Error ? error.message : "Unknown error",
      )
    } finally {
      inFlightRef.current = false
      opIdRef.current = null
      setRefunding(false)
    }
  }, [detail.paylink?.claimURL, paylinkService, refundDirectPaylink, refundPayment, onClose])

  // While refunding, swap the bottom "Cancel link" button for the sheet's
  // in-flight spinner (driven by a synthetic remediation payload) so the user
  // sees "Cancelling link…" instead of a tappable button.
  const detailJson = useMemo(() => {
    const forRender: NativeTxDetailDTO = refunding
      ? {
          ...detail,
          bottomAction: "none",
          remediation: {
            inFlight: "cancel",
            provingPhase: "submitting",
            transitionalCopy: "Cancelling link…",
          },
        }
      : detail
    return JSON.stringify(forRender)
  }, [detail, refunding])

  return (
    <NativeTxDetailView
      style={style ?? StyleSheet.absoluteFill}
      detail={detailJson}
      onClose={onClose}
      onOpenExplorer={onOpenExplorer}
      onCopyLink={onCopyLink}
      onShareLink={onShareLink}
      onShowContact={onShowContact}
      onCancelReclaim={handleCancelReclaim}
    />
  )
}
