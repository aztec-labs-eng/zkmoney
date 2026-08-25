/**
 * useReceiveMoneyLink — owns the "Request money by paylink" flow: a
 * self-contained v3 fragment link that lets ANYONE pay the current user's @tag,
 * with an OPTIONAL amount/note and a preset or custom day-count expiry. No
 * server and no escrow — the fragment is the whole request (inverse of the
 * send-side `usePaylink`, which locks the sender's funds).
 *
 * The native form owns the ephemeral amount/note/expiry input and emits them via
 * `onCreateLink`; this hook gates the mint (registered tag, hydrated network and
 * token context), awaits the RequestStorage row — the fulfilled-signal join key —
 * before revealing the link, and surfaces every failure as an Alert.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, Share } from "react-native"
import { Fr } from "@aztec/aztec.js/fields"
import {
  mintRequestLink,
  paylinkLandingBaseUrl,
  formatExpiryDuration,
  RequestLinkMintError,
  useAztecContext,
} from "@obsidion/front-core"
import { Network } from "@obsidion/core/constants"

import { setSecureClipboardString } from "../../modules/secure-clipboard"
import { FORCE_TEST_EXPIRY_OPTION, PAYLINK_TEST_EXPIRY_SECONDS } from "../config"
import { pendingTagShareWarning } from "../onboarding/registrationPendingCopy"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import { RequestStorage } from "../utils/requestStorage"
import { TOKEN_DECIMALS } from "../wallet/config"
import { logger } from "@/utils/logger"

export type ReceiveLinkStep = "form" | "result"

const MS_PER_DAY = 24 * 60 * 60 * 1000

interface UseReceiveMoneyLinkArgs {
  /** Raw REGISTERED tag (bare, no @; "" when unregistered — the mint is blocked). */
  userTag: string
  /** Requester's L2 address — embedded so the payer can pin the recipient. */
  requesterAddress?: string
  /** Whether the flow is mounted/visible — drives the open/reset lifecycle. */
  visible: boolean
  /** Close the whole flow (dismiss back to the Receive page). */
  onClose: () => void
}

export function useReceiveMoneyLink({
  userTag,
  requesterAddress,
  visible,
  onClose,
}: UseReceiveMoneyLinkArgs) {
  const { rollupAddress, currentNetwork } = useAztecContext()
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])
  const creatingRef = useRef(false)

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
    async (event: { nativeEvent: { amount: string; note: string; expirationDays: number } }) => {
      // Capture synchronously — the synthetic native event is recycled.
      const { amount, note: noteValue, expirationDays } = event.nativeEvent

      // The link embeds the tag the payer resolves — an unregistered account
      // must not mint one (same posture as the ETH deposit-address flow).
      if (!userTag) {
        Alert.alert(
          "Tag required",
          "Register your @tag before creating a request link — the link embeds the tag people pay.",
        )
        return
      }
      // The fragment must carry a network id; bail rather than mint a link that
      // can't be decoded (the account/node context is normally hydrated here).
      if (!rollupAddress) {
        Alert.alert("Network not ready", "Still connecting to the network — try again in a moment.")
        return
      }

      // The form stays mounted until `step` flips, which is after the manifest fetch.
      if (creatingRef.current) return
      creatingRef.current = true
      try {
        let tokenAddress: string | undefined
        try {
          tokenAddress = (await loadOxideManifestTuple()).l2Token
        } catch (err) {
          logger.warn("[ReceiveMoneyLink] token address lookup failed:", err)
        }
        if (!tokenAddress) {
          Alert.alert("Network not ready", "Couldn't prepare the link — try again in a moment.")
          return
        }

        // 0 days is the bridge sentinel for the dev-only ~5-min test expiry.
        const isTestExpiry = (__DEV__ || FORCE_TEST_EXPIRY_OPTION) && expirationDays === 0
        const durationMs = isTestExpiry
          ? PAYLINK_TEST_EXPIRY_SECONDS * 1000
          : expirationDays * MS_PER_DAY

        const baseUrl = paylinkLandingBaseUrl(currentNetwork?.type ?? Network.TESTNET)

        let minted
        try {
          minted = mintRequestLink({
            requestId: Fr.random().toString(),
            requesterTag: userTag,
            requesterAddress,
            tokenAddress,
            tokenDecimals: TOKEN_DECIMALS,
            tokenSymbol: WALLET_TOKEN_SYMBOL,
            networkId: rollupAddress,
            baseUrl,
            amountInput: amount,
            noteInput: noteValue,
            durationMs,
            now: Date.now(),
          })
        } catch (err) {
          if (err instanceof RequestLinkMintError) {
            Alert.alert(
              "Invalid amount",
              "Enter a valid amount, or leave it blank for an any-amount link.",
            )
          } else {
            logger.warn("[ReceiveMoneyLink] mint failed:", err)
            Alert.alert("Couldn't create the link", "Something went wrong — try again.")
          }
          return
        }

        // The row is the fulfilled-signal join key — a link without it can never
        // flip to paid, so persist BEFORE revealing the link.
        try {
          await RequestStorage.add(minted.row)
        } catch (err) {
          logger.warn("[ReceiveMoneyLink] persist link request failed:", err)
          Alert.alert("Couldn't save the request", "The link wasn't created — try again.")
          return
        }

        setLinkUrl(minted.url)
        setLinkDisplay(`${new URL(baseUrl).host}/request`)
        setAmountLabel(
          minted.row.amount > 0
            ? `$${minted.row.amount.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}`
            : "Any amount",
        )
        setNote(minted.note ?? "")
        setExpiryLabel(formatExpiryDuration(durationMs))
        setStep("result")
      } finally {
        creatingRef.current = false
      }
    },
    [userTag, requesterAddress, rollupAddress, currentNetwork?.type],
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
      await setSecureClipboardString(linkUrl)
      // The copied link embeds the tag a recipient resolves — surface the same pending caveat as
      // sharing (non-blocking; the link is already on the clipboard).
      const warning = pendingTagShareWarning()
      if (warning) Alert.alert("Tag still registering", warning)
    } catch (err) {
      logger.warn("[ReceiveMoneyLink] Clipboard copy failed:", err)
    }
  }, [linkUrl])

  const handleShareLink = useCallback(async () => {
    if (!linkUrl) return
    const doShare = async () => {
      try {
        await Share.share({ url: linkUrl })
      } catch (err) {
        logger.warn("[ReceiveMoneyLink] Share failed:", err)
      }
    }
    // The link embeds the tag, which third parties resolve — warn (not block) while the
    // registration is still pending.
    const warning = pendingTagShareWarning()
    if (warning) {
      Alert.alert("Tag still registering", warning, [
        { text: "Cancel", style: "cancel" },
        { text: "Share anyway", onPress: () => void doShare() },
      ])
      return
    }
    await doShare()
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
