import { Modal } from "../parts/Modal"
/**
 * Confirm sheet for the two creator-side link recoveries (`creatorLinkActions.ts`): cancel an
 * unclaimed link inside its refund window, or reclaim one whose claim window has closed. Nothing to choose — the
 * row fixed the amount and the destination is the creator's own balance — so this is copy, three
 * facts, and a button.
 *
 * A claim that lands first spends the escrow's nullifier and makes the submit revert, which the send
 * fails as `paylink.alreadySpent`, a code with words of its own. Everything else stays reportable.
 *
 * A link the previous account made is refunded as that account, signed with the sign-up passkey,
 * so its funds go back to the earlier address, which Settings → Account history moves from.
 */
import { useRef, useState } from "react"
import { WalletError } from "@obsidion/core/errors"
import { TxInFlightError } from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  ConfirmationSheetDetailRow,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { useAnalytics } from "../../lib/analytics"
import { whenLabel } from "../parts/detailRows"
import copy from "@obsidion/wallet-features/paylink/LinkRecoverModal/LinkRecoverModal.copy"
import type { CreatorLinkAction } from "@obsidion/front-core"
import {
  recoverSponsoredLink,
  type SponsoredPaylinkDeps,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { useOpenSession, useSession } from "../../session/session"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../operations/OperationHandOff/OperationHandOff"

const ACTION_TAG: Record<CreatorLinkAction, string> = {
  reclaim: "paylink:reclaim",
  cancel: "paylink:cancel",
}

export function LinkRecoverModal({
  action,
  deps,
  fragment,
  amount,
  createdMs,
  untilClaimableSec,
  refundableUntilSec,
  previous = false,
  onClose,
}: {
  action: CreatorLinkAction
  /** Undefined until the wallet finishes loading; submitting then refuses before anything moves. */
  deps: SponsoredPaylinkDeps | undefined
  fragment: string
  /** Display amount in dollars, e.g. "$30". */
  amount: string
  createdMs: number
  untilClaimableSec?: number
  refundableUntilSec?: number
  /** The previous account made the link, so the refund signs as it. */
  previous?: boolean
  onClose: () => void
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const words = copy.actions[action]
  const busy = useUserFlowActive(session)
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const { errors } = session.page.platform
  const today = useStore(session.page.wallClock, localDay)
  const windowSec = action === "cancel" ? refundableUntilSec : untilClaimableSec
  const [phase, setPhase] = useState<"form" | "working">("form")
  const left = useRef(false)
  const leave = () => {
    left.current = true
    onClose()
  }

  const submit = async () => {
    if (!deps) {
      errors.report(new WalletError("wallet.notReady"), ACTION_TAG[action])
      return
    }
    setPhase("working")
    try {
      const watcher = session.previousAccount
      const payer =
        previous && watcher ? await watcher.linkPayer(await session.wallet.ready()) : undefined
      await recoverSponsoredLink({ ...deps, ...payer }, fragment)
    } catch (e) {
      if (isPasskeyCancelled(e)) {
        setPhase("form")
        return
      }
      // At the node already: back to the form is an invitation to send it twice.
      if (e instanceof TxInFlightError) return
      actionFailed(analytics.fireEvent, ACTION_TAG[action], e)
      if (left.current) return
      setPhase("form")
      errors.report(e, ACTION_TAG[action])
    }
  }

  return (
    <Modal variant="bare" label={words.title} onClose={phase === "working" ? undefined : onClose}>
      {phase === "working" ? (
        <OperationHandOff onLeave={leave} />
      ) : (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 12,
            }}
          >
            <span className="zkm-type-title-sm" style={{ color: "var(--text-primary)" }}>
              {words.title}
            </span>
            <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
              {words.explainer}
            </p>
            {previous && (
              <p
                style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}
              >
                {copy.previous}
              </p>
            )}
            <div>
              <ConfirmationSheetDetailRow label={copy.amount} value={amount} />
              <ConfirmationSheetDetailRow
                label={copy.linkCreated}
                value={whenLabel(createdMs, today)}
              />
              {windowSec != null && (
                <ConfirmationSheetDetailRow
                  label={words.windowLabel}
                  value={whenLabel(windowSec * 1000, today)}
                />
              )}
            </div>
            <PrimaryGradientButton
              title={busy ? busyLabel : words.cta}
              isDisabled={busy}
              onClick={() => void submit()}
            />
          </div>
        </>
      )}
    </Modal>
  )
}
