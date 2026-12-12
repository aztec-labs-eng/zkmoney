import { useCallback, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { exceedsBalance, NO_SERVICE, serviceStatus } from "@obsidion/front-core"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import { useStore } from "@obsidion/front-core/react"
import { FocusAmount, FocusSheet, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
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
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { sendLimitError } from "@obsidion/wallet-features/limits/withdrawalLimit"
import balanceCopy from "../../parts/balance.copy"
import { Modal, ModalSteps } from "../../parts/Modal"
import flowStyles from "../../parts/flow/flow.module.css"
import { settleStep } from "../../parts/flow/useFlowSteps"
import { PayeeTitle, PayModalChrome } from "../../parts/PayModalChrome"
import { payeeName } from "@obsidion/wallet-features/contactName"
import { useProvingOutcome } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useDomEffect } from "../../parts/useDomEffect"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { contactBook } from "../../../session/contacts"
import { useOpenSession, useSession } from "../../../session/session"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import styles from "./SharePaySheet.module.css"

/**
 * A request paid in one tap over the page, a split share or not: the Pay sheet. The bell, Requests
 * and the chat open a contact's request by its request id. A request's or split's link opens the
 * request its signed-in payer took there, as E2.Z2 draws it. A request already paid opens on its
 * paid page.
 */
export function SharePaySheet(
  props: ({ requestId: string } | { linkShare: LinkShare }) & {
    onClose: () => void
    /** The balance is short of the share: Add money, then this share again once it covers it. */
    onAddMoney?: (amountAtomic: bigint) => void
    /**
     * The request's own sheet, shown first as a step: its Pay slides straight to the passkey, or
     * to the Pay sheet where the balance is short or the payment can't start yet.
     */
    intro?: (pay: () => void) => ReactNode
    /** Close once the passkey is done, as a send to a tag does: the bell carries the payment. */
    handOff?: boolean
  },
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
        savesRequester={linkShareSavesRequester(contacts, tagged.contactTag)}
        intro={props.intro}
        handOff={props.handOff}
        onClose={props.onClose}
        {...(props.onAddMoney && { onAddMoney: props.onAddMoney })}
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
      {...(props.onAddMoney && { onAddMoney: props.onAddMoney })}
    />
  )
}

function ShareSheet({
  share,
  link,
  fulfilled,
  savesRequester = false,
  intro,
  handOff = false,
  onClose,
  onAddMoney,
}: {
  share: PayableShare
  link?: ShareLink
  /** Paid already: `undefined` while that is not known yet. */
  fulfilled: boolean | undefined
  /** The payment adds the requester to the contacts. A link's sheet says so. */
  savesRequester?: boolean
  intro?: (pay: () => void) => ReactNode
  handOff?: boolean
  onClose: () => void
  onAddMoney?: (amountAtomic: bigint) => void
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

  const navigate = useNavigate()
  const { pathname } = useLocation()
  const contacts = useStore(contactBook(session)).records
  const name = payeeName(contacts, share.contactTag)
  const words = sharePayWords(share, name)
  const chatPath = `/contacts/${encodeURIComponent(share.contactTag)}`
  // On the chat page itself, closing the sheet is the way there.
  const openChat = () => {
    onClose()
    if (pathname !== chatPath) navigate(chatPath)
  }
  const paying = s.phase === "paying"
  const stage = s.phase === "paying" ? s.stage : undefined
  const done = s.phase === "done" || (!paying && fulfilled === true)
  // Only a known shortfall blocks: a balance still loading reads 0 and would flag every share.
  const checking = !balance.readThisSession || fulfilled === undefined
  const overspent = exceedsBalance(balance, BigInt(share.amountAtomic ?? 0))
  // A request over the limit is one no send can pay.
  const limitError = sendLimitError(
    BigInt(share.amountAtomic ?? 0),
    share.tokenDecimals ?? DEFAULT_DECIMALS,
  )
  const unsponsored = useSponsoredActionBlock(true)
  const main = balance.main
  const [atIntro, setAtIntro] = useState(!!intro)
  // The intro's Pay: the passkey at once, as the payment waits for the wallet itself. The Pay sheet
  // shows where the balance is known short or nothing can pay it now.
  const payFromIntro = () => {
    setAtIntro(false)
    if (!(overspent && !checking) && !busy && !limitError && !unsponsored) void flow.pay()
  }

  const sheet = (
    <Modal
      variant="bare"
      label={done ? words.paid : words.title}
      className={paying || done ? "ww-pay" : "ww-focus-sheet"}
      onClose={paying ? flow.leave : onClose}
      {...(intro && { step: "pay", stepDepth: 1 })}
    >
      {paying && handOff ? (
        <OperationHandOff onLeave={flow.leave} />
      ) : paying ? (
        <PayWorking
          beat={stage === "proving" || stage === "submitting" ? "proving" : "preparing"}
          onCancel={stage === "resolving" ? flow.cancel : undefined}
          hint={stage === "proving" || stage === "submitting" ? undefined : <LocalPasskeyHint />}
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
        <FocusSheet
          title={<PayeeTitle template={copy.payName} name={name} onOpen={openChat} />}
          description={words.caption}
          onClose={onClose}
          focus={
            <FocusAmount
              amount={words.amount}
              caption={main && fmt(copy.balance, { amount: usdAtomicFloor(main.atomic, decimals) })}
              captionBusy={checking}
            />
          }
          actions={
            overspent && !checking && !busy && onAddMoney ? (
              <PrimaryGradientButton
                title={copy.addMoney}
                onClick={() => onAddMoney(BigInt(share.amountAtomic ?? 0))}
              />
            ) : (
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
                isDisabled={
                  !ready || checking || overspent || busy || !!limitError || !!unsponsored
                }
                onClick={() => void flow.pay()}
              />
            )
          }
        >
          {savesRequester && link && (
            <p className="ww-pay__notice">
              <Icon name="user-follow" size={16} color="currentColor" />
              {fmt(payCopy.savesContact, { tag: share.contactTag })}
            </p>
          )}
          {s.phase === "failed" ? (
            <span className="ww-pay__error" role="alert">
              {errorMessage(s.error)}
            </span>
          ) : (
            limitError && <span className="ww-pay__error">{limitError}</span>
          )}
          <SponsoredActionNotice reason={unsponsored} />
        </FocusSheet>
      )}
    </Modal>
  )
  if (!intro) return sheet
  return (
    <ModalSteps
      label={words.title}
      className={flowStyles.stepped}
      animateHeight
      onAnimationEnd={settleStep}
    >
      {atIntro ? intro(payFromIntro) : sheet}
    </ModalSteps>
  )
}

/**
 * A request's own sheet, then its payment: Pay slides straight to the passkey, or to the Pay sheet
 * where the balance is short. Back from Add money, the Pay sheet waits for Pay. Past the passkey
 * the sheet closes and the bell carries the payment, as a send to a tag does.
 */
export function RequestPayer({
  requestId,
  intro,
  onClose,
}: {
  requestId: string
  intro: (pay: () => void) => ReactNode
  onClose: () => void
}) {
  const [step, setStep] = useState<"intro" | "away" | "pay">("intro")
  const addMoneyFor = useAddMoneyFor<string>(() => setStep("pay"))
  if (step === "away") return null
  return (
    <SharePaySheet
      key={step}
      requestId={requestId}
      {...(step === "intro" && { intro })}
      handOff
      onClose={onClose}
      onAddMoney={(amountAtomic) => {
        setStep("away")
        addMoneyFor(requestId, amountAtomic)
      }}
    />
  )
}

/**
 * Add money for a share the balance is short of: opens Add money as the rest of the app does, and
 * once Add money is closed and the balance covers the share, hands `sheet` back to `reopen`, so its
 * pay sheet opens again.
 */
export function useAddMoneyFor<T>(
  reopen: (sheet: T) => void,
): (sheet: T, amountAtomic: bigint) => void {
  const session = useSession()
  const openDeposit = useOpenDeposit()
  const [waiting, setWaiting] = useState<{ sheet: T; amountAtomic: bigint }>()
  const balance = useStore(session.balances.view)
  const depositing = useStore(session.page.depositSheet)
  useDomEffect(() => {
    if (!waiting || depositing || !balance.readThisSession) return
    if (exceedsBalance(balance, waiting.amountAtomic)) return
    setWaiting(undefined)
    reopen(waiting.sheet)
  }, [waiting, depositing, balance, reopen])
  return useCallback(
    (sheet: T, amountAtomic: bigint) => {
      setWaiting({ sheet, amountAtomic })
      openDeposit()
    },
    [openDeposit],
  )
}
