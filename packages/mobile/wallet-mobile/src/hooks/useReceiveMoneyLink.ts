/**
 * useReceiveMoneyLink — owns the "Receive money via link" flow:
 * a link that lets ANYONE pay the current user's @tag,
 * with an OPTIONAL amount/note and a 7/15/30/60-day expiry.
 *
 * SCOPE (requester-side UI only — see DESIGN.md §3.4): "Create link" generates a
 * REPRESENTATIVE shareable link string CLIENT-SIDE. It does NOT write to the
 * paylink backend and does NOT deploy an escrow contract (this is the inverse of
 * the send-side `usePaylink`, which locks the sender's funds for a recipient to
 * claim). What happens when someone OPENS the link (payment routing) is deferred,
 * matching the deferred-delivery scope used across the receive/request flow.
 *
 * The native form owns the ephemeral amount/note/expiry input and emits them via
 * `onCreateLink`; this hook formats the result + flips the step to "result".
 */

import { useCallback, useEffect, useRef, useState } from "react"
import { Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import { parseUnits } from "viem"
import { encodeRequestInline, useAztecContext } from "@obsidion/front-core"

import { RequestStorage } from "../utils/requestStorage"
import { TOKEN_DECIMALS } from "../wallet/config"

export type ReceiveLinkStep = "form" | "result"

const MS_PER_DAY = 24 * 60 * 60 * 1000

interface UseReceiveMoneyLinkArgs {
  /** Current wallet tag (bare, no @) — becomes "<tag>.zk.money". */
  userTag: string
  /** Whether the flow is mounted/visible — drives the open/reset lifecycle. */
  visible: boolean
  /** Close the whole flow (dismiss back to the Receive page). */
  onClose: () => void
}

export function useReceiveMoneyLink({ userTag, visible, onClose }: UseReceiveMoneyLinkArgs) {
  const { rollupAddress } = useAztecContext()
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  const [step, setStep] = useState<ReceiveLinkStep>("form")
  const [linkUrl, setLinkUrl] = useState("")
  const [linkDisplay, setLinkDisplay] = useState("")
  const [amountLabel, setAmountLabel] = useState("")
  const [note, setNote] = useState("")
  const [expiryLabel, setExpiryLabel] = useState("")

  const userAddress = userTag ? `${userTag}.zk.money` : "zk.money"

  // Reset to the form whenever the flow (re)opens.
  useEffect(() => {
    if (!visible) return
    setStep("form")
    setLinkUrl("")
    setLinkDisplay("")
    setAmountLabel("")
    setNote("")
    setExpiryLabel("")
  }, [visible])

  const handleCreateLink = useCallback(
    (event: { nativeEvent: { amount: string; note: string; expirationDays: number } }) => {
      // Capture synchronously — the synthetic native event is recycled.
      const { amount, note: noteValue, expirationDays } = event.nativeEvent
      const parsed = parseFloat(amount)
      const hasAmount = Number.isFinite(parsed) && parsed > 0
      // "Any amount" links carry amount 0 and fulfill on the first payment.
      // parseUnits keeps atomic units exact at 18-dp; fall back to the float path
      // for any input it rejects (e.g. locale grouping) rather than crash the mint.
      let amountAtomic = "0"
      if (hasAmount) {
        try {
          amountAtomic = parseUnits(amount, TOKEN_DECIMALS).toString()
        } catch {
          amountAtomic = BigInt(Math.round(parsed * 10 ** TOKEN_DECIMALS)).toString()
        }
      }
      const expiresAt = Date.now() + expirationDays * MS_PER_DAY
      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const note = noteValue?.trim() || undefined

      // The fragment must carry a network id; bail rather than mint a link that
      // can't be decoded (the account/node context is normally hydrated here).
      if (!rollupAddress) {
        console.warn("[ReceiveMoneyLink] no rollup id yet — cannot mint request link")
        return
      }

      // Self-contained request: everything the payer needs rides in the fragment
      // (no server, no persistence backend — mirrors the paylink posture).
      const fragment = encodeRequestInline({
        requestId,
        requesterTag: userTag,
        amountAtomic: BigInt(amountAtomic),
        tokenDecimals: TOKEN_DECIMALS,
        tokenSymbol: "USDC",
        note,
        expiresAt,
        networkId: rollupAddress,
      })

      // Persist an outgoing `kind:"link"` row keyed by the same `requestId` — the
      // join key the `request-fulfilled` signal flips when the link is paid.
      void RequestStorage.add({
        id: requestId,
        contactTag: "",
        amount: hasAmount ? parsed : 0,
        asset: "USDC",
        direction: "outgoing",
        status: "pending",
        createdAt: Date.now(),
        kind: "link",
        amountAtomic,
        tokenDecimals: TOKEN_DECIMALS,
        note,
        expiresAt,
        networkId: rollupAddress,
      }).catch((err) => console.warn("[ReceiveMoneyLink] persist link request failed:", err))

      setLinkUrl(`https://paylink.zk.money/request#${fragment}`)
      setLinkDisplay("paylink.zk.money/request")
      setAmountLabel(hasAmount ? `$${amount}` : "Any amount")
      setNote(note ?? "")
      setExpiryLabel(`${expirationDays} days`)
      setStep("result")
    },
    [userTag, rollupAddress],
  )

  // Nav back: result → form (edit & regenerate); form → close the flow.
  const handleBack = useCallback(() => {
    if (step === "result") {
      setStep("form")
    } else {
      onCloseRef.current()
    }
  }, [step])

  const handleCopyLink = useCallback(async () => {
    if (!linkUrl) return
    try {
      await Clipboard.setStringAsync(linkUrl)
    } catch (err) {
      console.warn("[ReceiveMoneyLink] Clipboard copy failed:", err)
    }
  }, [linkUrl])

  const handleShareLink = useCallback(async () => {
    if (!linkUrl) return
    try {
      await Share.share({ message: linkUrl })
    } catch (err) {
      console.warn("[ReceiveMoneyLink] Share failed:", err)
    }
  }, [linkUrl])

  const props = {
    step,
    userAddress,
    linkUrl,
    linkDisplay,
    amountLabel,
    note,
    expiryLabel,
    onCreateLink: handleCreateLink,
    onCopyLink: handleCopyLink,
    onShareLink: handleShareLink,
    onBack: handleBack,
  }

  return { step, props }
}
