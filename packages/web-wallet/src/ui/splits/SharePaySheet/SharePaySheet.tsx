import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { exceedsBalance, NO_SERVICE, serviceStatus } from "@obsidion/front-core"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import { useStore } from "@obsidion/front-core/react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import {
  linkShareSavesRequester,
  openSharePayFlow,
  sharePayFlowDeps,
  type PayableShare,
  type ShareLink,
} from "@obsidion/wallet-features/flows/splits/sharePayFlow"
import type { LinkShare } from "@obsidion/wallet-features/flows/splits/splitLanding"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { linkSharePaid, sharePayWords } from "@obsidion/wallet-features/splits/sharePay"
import payCopy from "@obsidion/wallet-features/contacts/PayConfirmForm.copy"
import splitCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import copy from "@obsidion/wallet-features/splits/SharePaySheet/SharePaySheet.copy"
import { LocalPasskeyHint } from "../../identity/LocalPasskeyHint/LocalPasskeyHint"
import { PayWorking } from "../../contacts/PayWorking"
import balanceCopy from "../../parts/balance.copy"
import { Modal } from "../../parts/Modal"
import { PayModalChrome } from "../../parts/PayModalChrome"
import { useProvingOutcome } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { contactBook } from "../../../session/contacts"
import { useOpenSession, useSession } from "../../../session/session"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import styles from "./SharePaySheet.module.css"

/**
 * A split share paid in one tap over the page. The bell's Pay and Activity's Send open a share the
 * account was tagged in, by its request id. A split's link opens the share its signed-in payer took
 * there, as E2.Z2 draws it. A share already paid opens on its paid page.
 */
export function SharePaySheet(
  props: ({ requestId: string } | { linkShare: LinkShare }) & { onClose: () => void },
) {
  const session = useSession()
  const { requests, reads } = session
  const id = "linkShare" in props ? props.linkShare.share.id : props.requestId
  const tagged = useStore(requests.view, (all) => all.find((r) => r.id === id))
  const sending = useStore(reads.transfers)
  const paying = useStore(reads.paying)
  const contacts = useStore(contactBook(session))
  if (!("linkShare" in props))
    return tagged ? (
      <ShareSheet
        share={tagged}
        fulfilled={tagged.status === "fulfilled"}
        onClose={props.onClose}
      />
    ) : null
  const { share, link } = props.linkShare
  return (
    <ShareSheet
      share={share}
      link={link}
      fulfilled={linkSharePaid(tagged, [sending, paying], id)}
      savesRequester={linkShareSavesRequester(contacts, share.contactTag, link.requesterPin)}
      onClose={props.onClose}
    />
  )
}

function ShareSheet({
  share,
  link,
  fulfilled,
  savesRequester = false,
  onClose,
}: {
  share: PayableShare
  link?: ShareLink
  /** Paid already: `undefined` while that is not known yet. */
  fulfilled: boolean | undefined
  /** The payment adds the requester to the contacts, so the sheet says so. */
  savesRequester?: boolean
  onClose: () => void
}) {
  const session = useSession()
  const outcome = useProvingOutcome("send")
  const flow = useScreenFlow(
    { share, ...(link && { link }), savesRequester, outcome, close: onClose },
    (latest) =>
      openSharePayFlow(
        sharePayFlowDeps(session, resolveAssetConstants(session.network).DAI),
        latest,
      ),
  )
  const s = useStore(flow.state)
  const balance = useStore(session.balances.view)
  const decimals = useStore(session.mainToken)?.decimals ?? DEFAULT_DECIMALS
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const tokenBuilt = useStore(session.token ?? NO_SERVICE, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const railReady = useActionVerdict(session, "send", session.page.demo.active()) === "open"
  const ready = railReady && walletBuilt && unlocked && tokenBuilt && contracts
  const busy = useUserFlowActive(useSession())
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))

  const words = sharePayWords(share)
  const paying = s.phase === "paying"
  const done = s.phase === "done" || (!paying && fulfilled === true)
  // Only a known shortfall blocks: a balance still loading reads 0 and would flag every share.
  const checking = !balance.readThisSession || fulfilled === undefined
  const overspent = exceedsBalance(balance, BigInt(share.amountAtomic ?? 0))
  const main = balance.main

  return (
    <Modal
      variant="bare"
      label={done ? words.paid : words.title}
      className="ww-pay"
      onClose={paying ? flow.leave : onClose}
    >
      {paying ? (
        <PayWorking
          beat={s.stage === "proving" || s.stage === "submitting" ? "proving" : "preparing"}
          onCancel={s.stage === "resolving" ? flow.cancel : undefined}
          hint={
            s.stage === "proving" || s.stage === "submitting" ? undefined : <LocalPasskeyHint />
          }
        />
      ) : done ? (
        <>
          <PayModalChrome
            title={words.paid}
            subtitle={words.seen}
            onClose={onClose}
            avatar={
              <span className={styles.mark}>
                <Icon name="check" size={28} color="var(--surface-sheet)" strokeWidth={3} />
              </span>
            }
          />
          <div className="ww-pay__form">
            <PrimaryGradientButton title={splitCopy.done} onClick={onClose} />
          </div>
        </>
      ) : (
        <>
          <PayModalChrome title={words.title} subtitle={words.caption} onClose={onClose} />
          <div className="ww-pay__form">
            <div className="ww-paylink-summary">
              <span className="ww-paylink-summary__amount">{words.amount}</span>
              {main && (
                <span className="ww-paylink-summary__note" aria-busy={checking}>
                  {fmt(copy.balance, { amount: usdAtomicFloor(main.atomic, decimals) })}
                </span>
              )}
            </div>
            {savesRequester && (
              <p className="ww-pay__notice">
                <Icon name="user-follow" size={16} color="currentColor" />
                {fmt(payCopy.savesContact, { tag: share.contactTag })}
              </p>
            )}
            {overspent ? (
              <span className="ww-pay__error">{payCopy.overspent}</span>
            ) : (
              s.phase === "failed" && (
                <span className="ww-pay__error" role="alert">
                  {errorMessage(s.error)}
                </span>
              )
            )}
            <PrimaryGradientButton
              title={
                busy
                  ? busyLabel
                  : !ready
                  ? payCopy.connecting
                  : checking
                  ? balanceCopy.checking
                  : words.pay
              }
              isDisabled={!ready || checking || overspent || busy}
              onClick={() => void flow.pay()}
            />
          </div>
        </>
      )}
    </Modal>
  )
}
