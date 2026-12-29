import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { floorToCents, parseAmount, usd } from "../../parts/format"
import { fixedCents } from "@obsidion/wallet-features/money"
import { Modal, ModalSteps } from "../../parts/Modal"
import flowStyles from "../../parts/flow/flow.module.css"
import { settleStep } from "../../parts/flow/useFlowSteps"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { l2ContactLabel } from "@obsidion/wallet-features/contactName"
import { useState } from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import { exceedsBalance, NO_SERVICE, serviceStatus } from "@obsidion/front-core"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import { useStore } from "@obsidion/front-core/react"
import { Icon } from "@obsidion/web-ds"
import { MessagingBanner } from "../MessagingBanner/MessagingBanner"
import { PayeeTitle, PayModalChrome } from "../../parts/PayModalChrome"
import { useBack, useProvingOutcome } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import {
  contactPayFlowDeps,
  openContactPayFlow,
} from "@obsidion/wallet-features/flows/contacts/contactPayFlow"
import {
  contactPayBlocked,
  contactPayChecking,
  contactPayNotFound,
  contactPaySavesPayee,
  contactPayTarget,
  contactPayUpgraded,
  type ContactPayPhase,
  type ContactPayRouteState,
} from "@obsidion/wallet-features/flows/contacts/contactPayTransition"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { useUserFlowActive } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { PayAmountForm } from "../PayAmountForm"
import { PayConfirmForm } from "../PayConfirmForm"
import { PayWorking } from "../PayWorking"
import { sendLimitError } from "@obsidion/wallet-features/limits/withdrawalLimit"
import { useSession } from "../../../session/session"
import { errorMessage } from "../../../errors/catalog"
import copy from "@obsidion/wallet-features/contacts/ContactPayScreen/ContactPayScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { useToWallet } from "../../operations/OperationHandOff/useToWallet"

/** Send to / request from a contact as a modal over the page it was opened from: amount →
 *  confirm → progress, then straight into the contact chat. A fulfilling send (activity-row Send on an
 *  incoming request) also works for an unsaved requester tag — the send rail registry-resolves the
 *  tag itself — starts on confirm with the requested amount, and on success fulfills the request
 *  and saves the requester as a contact. A plain send to a tag opened unsaved from search saves
 *  nothing. */
export function ContactPayScreen({ mode }: { mode: "send" | "request" }) {
  // A new recipient is a new flow: nothing typed or confirmed for the last one may carry over.
  const { idOrTag } = useParams()
  return <ContactPayFlow key={idOrTag} mode={mode} />
}

/** How deep each phase sits, so a step back swaps the other way. */
const PHASE_DEPTH: Record<ContactPayPhase, number> = { amount: 0, confirm: 1, working: 2, sent: 3 }

function ContactPayFlow({ mode }: { mode: "send" | "request" }) {
  const navigate = useNavigate()
  const openDeposit = useOpenDeposit()
  const { idOrTag } = useParams()
  const routerState = useLocation().state as ContactPayRouteState | null
  const request = routerState?.request
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const tokenBuilt = useStore(session.token ?? NO_SERVICE, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const allBuilt = walletBuilt && unlocked && tokenBuilt && contracts
  const balances = session.balances
  const balance = useStore(balances.view)
  const main = balance.main

  const [amount, setAmount] = useState(request?.amount ?? "")
  const [note, setNote] = useState(request?.note ?? "")
  const outcome = useProvingOutcome("send")

  const parsed = parseAmount(amount)
  const toWallet = useToWallet()
  const fromChat = routerState?.from === "detail"
  // The chat pushed this page, so a sent payment steps back to it rather than stacking a copy.
  const toChat = useBack(`/contacts/${encodeURIComponent(idOrTag ?? "")}`)
  const toStatus = () => (fromChat ? toChat() : toWallet(true))
  const flow = useScreenFlow({ amount, note, outcome, navigate, toStatus }, (latest) =>
    openContactPayFlow(
      contactPayFlowDeps(
        session,
        { ...routerState, mode, idOrTag: idOrTag ?? "" },
        resolveAssetConstants(session.network).DAI,
      ),
      latest,
    ),
  )
  const s = useStore(flow.state)
  const { entry, lookupFailure, phase, refused } = s

  const validAmount = Number.isFinite(parsed) && parsed > 0
  const isSend = mode === "send"
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const decimals = useStore(session.mainToken)?.decimals ?? DEFAULT_DECIMALS
  const overspent =
    isSend && exceedsBalance(balance, validAmount ? parseUnits(amount, decimals) : undefined)
  // A request over the limit is one its payer can't send.
  const limitError = validAmount
    ? sendLimitError(parseUnits(amount, decimals), decimals)
    : undefined
  const targetTag = contactPayTarget(s, flow.route)
  const upgraded = contactPayUpgraded(s, flow.route)
  const railReady = useActionVerdict(session, "send", session.page.demo.active()) === "open"
  const ready = isSend ? railReady && allBuilt : tokenBuilt
  const busy = useUserFlowActive(useSession())
  const savesPayee = contactPaySavesPayee(s, flow.route)
  // Abandoning the flow: pop history so the close returns wherever the user came from.
  const back = useBack(entry ? `/contacts/${idOrTag}` : "/send")

  if ((entry === undefined && !request && !lookupFailure) || upgraded === false) return null

  const notFound = contactPayNotFound(s, flow.route)
  const checking = contactPayChecking(s, flow.route)
  const blocked = contactPayBlocked(s, flow.route)
  const handle = targetTag ?? (entry ? entry.tag ?? entry.name : "")
  // Paying a request or a pay page.
  const paying = isSend && !!request
  const title = paying ? copy.title.pay : isSend ? copy.title.send : copy.title.request
  const payee = (entry && l2ContactLabel(entry)) ?? `@${handle}`
  const payTitle = paying ? (
    <PayeeTitle
      template={copy.payRequest}
      name={payee}
      onOpen={() => navigate(`/contacts/${encodeURIComponent(handle)}`, { replace: true })}
    />
  ) : (
    title
  )

  // Hosted, so a sheet it replaces on the page's overlay, as the request it pays, slides away.
  return (
    <ModalSteps
      hosted
      label={title}
      className={flowStyles.stepped}
      dir="fwd"
      animateHeight
      onAnimationEnd={settleStep}
    >
      <Modal
        variant="bare"
        label={title}
        className="ww-pay"
        step={phase}
        stepDepth={PHASE_DEPTH[phase]}
        onClose={phase === "working" || phase === "sent" ? undefined : back}
      >
        {phase === "sent" ? (
          <div className="ww-pay__working">
            <Icon name="check" size={36} color="var(--accent-green)" strokeWidth={2.5} />
            <span className="ww-pay__title">{copy.requestSent}</span>
          </div>
        ) : phase === "working" && isSend ? (
          <OperationHandOff
            onLeave={flow.leave}
            note={fmt(copy.passkeySend, { amount: usd(parsed), name: payee })}
          />
        ) : phase === "working" ? (
          <PayWorking beat="preparing" title={copy.sendingRequest} note={null} />
        ) : (
          <>
            <PayModalChrome
              title={payTitle}
              subtitle={paying ? note.trim() || null : fmt(copy.tag, { handle })}
              name={paying ? undefined : handle}
              saved={!savesPayee}
              onClose={back}
              // A request that names an amount opens on review: there is no amount to go back to.
              onBack={phase === "confirm" && !request?.amount ? flow.toAmount : undefined}
            />
            {/* A request fails while messaging can't start; surface the state before submit. */}
            {!isSend && <MessagingBanner />}

            {notFound && <div className="ww-pay__handle">{copy.notFound}</div>}
            {lookupFailure && (
              <div className="ww-pay__handle">{errorMessage(new WalletError(lookupFailure))}</div>
            )}
            {checking && <div className="ww-pay__handle">{fmt(copy.checking, { handle })}</div>}
            {refused && <p className="ww-pay__hint">{recipientNotUpgradedCopy.payHint(handle)}</p>}

            {!blocked && phase === "amount" && (
              <PayAmountForm
                amount={amount}
                note={note}
                isSend={isSend}
                walletBalance={fixedCents(main && { ...main, decimals })}
                maxAmount={main ? floorToCents(main.atomic, decimals) : undefined}
                overspent={overspent}
                balanceUnconfirmed={!balance.readThisSession}
                limitError={limitError}
                validAmount={validAmount}
                onAmount={setAmount}
                onNote={setNote}
                onContinue={paying || !isSend ? flow.toConfirm : () => void flow.sendNow()}
                submitLabel={paying ? fmt(copy.payTag, { handle }) : undefined}
                sends={paying || !isSend ? undefined : { ready, busy }}
              />
            )}

            {!blocked && phase === "confirm" && (
              <PayConfirmForm
                title={title}
                amount={parsed}
                note={note}
                ready={ready}
                busy={busy}
                overspent={overspent}
                balanceUnconfirmed={!balance.readThisSession}
                limitError={limitError}
                isSend={isSend}
                payee={
                  paying
                    ? {
                        tag: handle,
                        savesContact: savesPayee,
                        amount: validAmount
                          ? usdAtomicFloor(parseUnits(amount, decimals), decimals)
                          : usd(parsed),
                        balance: main ? usdAtomicFloor(main.atomic, decimals) : undefined,
                      }
                    : undefined
                }
                onConfirm={flow.submit}
                onAddMoney={isSend ? () => openDeposit() : undefined}
              />
            )}
          </>
        )}
      </Modal>
    </ModalSteps>
  )
}
