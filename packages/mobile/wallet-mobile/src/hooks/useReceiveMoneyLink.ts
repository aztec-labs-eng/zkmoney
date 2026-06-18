/**
 * useReceiveMoneyLink — owns the "Receive money via link" flow (Figma nodes
 * 7406:7050 form / 7406:7051 result): a link that lets ANYONE pay the current
 * user's @tag, with an OPTIONAL amount/note and a 7/15/30/60-day expiry.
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

export type ReceiveLinkStep = "form" | "result"

interface UseReceiveMoneyLinkArgs {
  /** Current wallet tag (bare, no @) — becomes "<tag>.zk.money". */
  userTag: string
  /** Whether the flow is mounted/visible — drives the open/reset lifecycle. */
  visible: boolean
  /** Close the whole flow (dismiss back to the Receive page). */
  onClose: () => void
}

/** Unambiguous base-58-ish alphabet (no 0/O/1/l/I) for the stub link id. */
const LINK_ID_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"

function randomLinkId(length = 8): string {
  let out = ""
  for (let i = 0; i < length; i++) {
    out += LINK_ID_ALPHABET[Math.floor(Math.random() * LINK_ID_ALPHABET.length)]
  }
  return out
}

export function useReceiveMoneyLink({ userTag, visible, onClose }: UseReceiveMoneyLinkArgs) {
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
      const tag = userTag || "you"
      const id = randomLinkId()
      setLinkUrl(`https://${tag}.zk.money/${id}`)
      // Figma shows the link truncated with a literal "(...)" marker.
      setLinkDisplay(`${tag}.zk.money/(...)`)
      const parsed = parseFloat(amount)
      setAmountLabel(Number.isFinite(parsed) && parsed > 0 ? `$${amount}` : "Any amount")
      setNote(noteValue ?? "")
      setExpiryLabel(`${expirationDays} days`)
      setStep("result")
    },
    [userTag],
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
