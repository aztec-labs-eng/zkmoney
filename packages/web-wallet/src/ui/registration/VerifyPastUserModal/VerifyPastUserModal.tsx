import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core/react"
import {
  GradientSpinner,
  GradientText,
  Icon,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import coinsArt from "../../../assets/onboarding/past-user-coins.webp"
import { Modal, ModalSteps } from "../../parts/Modal"
import flowStyles from "../../parts/flow/flow.module.css"
import { settleStep, useStepDir } from "../../parts/flow/useFlowSteps"
import { shortL1Addr } from "../../parts/format"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { ScreeningBlockedReport, ScreeningNotice, useScreenedAddress } from "../../parts/screening"
import { useL1Wallet } from "../../../session/useL1Wallet"
import type { ChosenNameClaim } from "@obsidion/wallet-features/flows/registration/chooseOwnName"
import { PastUserAddressInput } from "../PastUserAddressInput/PastUserAddressInput"
import { GoldenTicket } from "../../parts/GoldenTicket/GoldenTicket"
import { usePastUserCheck } from "@obsidion/wallet-features/flows/registration/usePastUserCheck"
import { openVerifyPastUserFlow } from "@obsidion/wallet-features/flows/registration/verifyPastUserFlow"
import { l1Account } from "../../../session/l1Wallet"
import { lookupPastUser } from "../../../platform/pastUser/pastUserProver"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/registration/VerifyPastUserModal/VerifyPastUserModal.copy"
import { WalletError } from "@obsidion/core/errors"
import { errorMessage } from "../../../errors/catalog"

function Close({ onClick }: { onClick: () => void }) {
  return (
    <div className="ww-verify__close">
      <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClick} />
    </div>
  )
}

function Result(props: {
  step: string
  label: string
  art: ReactNode
  body: ReactNode
  onClose: () => void
  closeButton?: boolean
  children: ReactNode
}) {
  return (
    <Modal
      variant="bare"
      className="ww-verify ww-verify--result"
      label={props.label}
      step={props.step}
      onClose={props.onClose}
    >
      {props.closeButton && <Close onClick={props.onClose} />}
      {props.art}
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        {props.label}
      </GradientText>
      <p className="ww-verify__body">{props.body}</p>
      {props.children}
    </Modal>
  )
}

/** A signed-in pass: its welcome-back ticket and the one action under it. */
function TicketResult(props: {
  step: string
  ticket: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Modal
      variant="bare"
      className="ww-verify ww-verify--result"
      label={copy.title}
      step={props.step}
      onClose={props.onClose}
    >
      <Close onClick={props.onClose} />
      {props.ticket}
      {props.children}
    </Modal>
  )
}

/**
 * Proves a past zk.money wallet. The address is checked against the list in this browser before
 * any signature. A pass before any account goes on to the signup on its link's page, and a pass
 * with no link left goes on to the free name's pick. A signed-in pass shows its link as its
 * ticket, under which it claims `tag` (a paid tag waiting on activation) at the free price or
 * picks its free name.
 */
export function VerifyPastUserModal(props: {
  tag?: string
  claim: ChosenNameClaim
  onChoose: () => void
  /** The account has its tag already: a pass earns only the paylink. */
  registered?: boolean
}) {
  const session = useSession()
  const { state: check, owner } = usePastUserCheck(session)
  // A registered account holds its tag already, so a pass recalled from earlier earns nothing more:
  // it checks again for the paylink.
  const state =
    props.registered && check.step === "confirmed" ? { step: "connect" as const } : check
  const wallet = useL1Wallet()
  const { pastUser } = session
  const setVerifyOpen = pastUser.setOpen
  const navigate = useNavigate()
  const flow = useScreenFlow(
    { connect: wallet.connect, navigate, choose: props.onChoose, tag: props.tag },
    (latest) =>
      openVerifyPastUserFlow(
        {
          session,
          l1Account: l1Account(session.page.l1Wallet),
          claim: props.claim,
          lookup: (address) => lookupPastUser(session.page.config, address),
          registered: props.registered,
        },
        latest,
      ),
  )
  const { address, lookup, claiming, error: claimError } = useStore(flow.view)
  const ticket = useStore(flow.ticket)
  // A listed address is screened before it signs, and a blocked check shows the verdict it ended on.
  const screened = useScreenedAddress(
    state.step === "blocked" ? state.account ?? null : lookup.kind === "found" ? address : null,
  )

  const close = () => {
    pastUser.reset(owner)
    setVerifyOpen(false)
  }
  const same = (account: string | null) => account?.toLowerCase() === address.toLowerCase()
  const verdict = screened.cleared
    ? "cleared"
    : screened.verdict?.status === "blocked" || screened.verdict?.status === "error"
    ? "refused"
    : "checking"
  const shown =
    state.step === "confirmed" ||
    state.step === "linked" ||
    state.step === "claimed" ||
    state.step === "not_found" ||
    state.step === "blocked"
      ? state.step
      : state.step === "check" && !state.error
      ? "check"
      : "verify"
  const dir = useStepDir(shown, shown === "verify" ? 0 : shown === "check" ? 1 : 2)
  const steps = (sheet: ReactNode) => (
    <ModalSteps
      label={copy.title}
      className={flowStyles.stepped}
      dir={dir}
      animateHeight
      onAnimationEnd={settleStep}
    >
      {sheet}
    </ModalSteps>
  )

  if (state.step === "confirmed" || state.step === "linked") {
    const { tag } = props
    // The flow hands this pass on: to its link's page, or to the free name's pick.
    if (state.step === "confirmed" && !tag && (!ticket || !owner)) return null
    const art = (
      <GoldenTicket
        {...ticket}
        tokenDecimals={tokenDecimalsForNetwork(session.page.config.network)}
        tokenSymbol={WALLET_TOKEN_SYMBOL}
        tag={tag ?? ""}
        variant="welcomeBack"
        unpaid={!ticket}
        // A linked pass earned only its link, not a free name.
        free={state.step === "confirmed"}
      />
    )
    if (state.step === "linked") {
      return steps(
        <TicketResult step={shown} ticket={art} onClose={close}>
          <PrimaryGradientButton title={copy.close} testId="past-user-linked" onClick={close} />
        </TicketResult>,
      )
    }
    return steps(
      <TicketResult step={shown} ticket={art} onClose={claiming ? () => {} : close}>
        {claimError !== undefined && (
          <p className="ww-invite__error" role="alert">
            {errorMessage(claimError)}
          </p>
        )}
        <PrimaryGradientButton
          title={tag ? fmt(copy.confirmed.claimTag, { tag }) : copy.confirmed.choose}
          testId="past-user-choose"
          isLoading={claiming}
          onClick={() => {
            if (tag) return void flow.claimTag(tag)
            setVerifyOpen(false)
            props.onChoose()
          }}
        />
      </TicketResult>,
    )
  }

  if (state.step === "claimed") {
    return steps(
      <Result
        step={shown}
        label={copy.claimed.title}
        art={
          <svg width="64" height="64" viewBox="0 0 24 24" fill="var(--accent-gold)" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm-1 8v7h2v-7h-2Zm0-3v2h2V7h-2Z" />
          </svg>
        }
        body={copy.claimed.body}
        onClose={close}
      >
        <button
          type="button"
          className="zkm-btn-reset ww-verify__pill"
          onClick={() => {
            pastUser.reset(owner)
            flow.type("")
          }}
        >
          {copy.claimed.retry}
        </button>
      </Result>,
    )
  }

  if (state.step === "blocked") {
    const reason = screened.verdict?.status === "blocked" ? screened.verdict.reason : undefined
    return steps(
      <Result
        step={shown}
        label={copy.blocked.title}
        art={<Icon name="x" size={48} color="var(--accent-pink)" />}
        body={reason?.message ?? copy.blocked.body}
        onClose={close}
      >
        {state.account && <ScreeningBlockedReport address={state.account} flow="past-user" />}
        <button
          type="button"
          className="zkm-btn-reset ww-verify__pill"
          onClick={() => {
            pastUser.reset(owner)
            flow.type("")
          }}
        >
          {copy.blocked.retry}
        </button>
      </Result>,
    )
  }

  if (state.step === "not_found") {
    return steps(
      <Result
        step={shown}
        label={copy.notFound.title}
        art={<Icon name="x" size={48} color="var(--accent-pink)" />}
        body={copy.notFound.body}
        onClose={close}
      >
        <button type="button" className="zkm-btn-reset ww-verify__pill" onClick={close}>
          {copy.close}
        </button>
      </Result>,
    )
  }

  if (state.step === "check" && !state.error) {
    return steps(
      <Result
        step={shown}
        label={copy.checking.title}
        art={<GradientSpinner size={40} />}
        body={copy.checking.body}
        onClose={() => setVerifyOpen(false)}
        closeButton
      >
        <PrimaryGradientButton title={copy.checking.button} isDisabled />
      </Result>,
    )
  }

  const signing = state.step === "sign" && !state.error
  return steps(
    <Modal
      step={shown}
      variant="bare"
      className="ww-verify"
      label={copy.title}
      onClose={signing ? () => setVerifyOpen(false) : close}
    >
      <div className="ww-verify__privacy">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="var(--accent-green)" aria-hidden>
          <path d="M12 1l8.22 1.83a1 1 0 0 1 .78.97v9.99a6 6 0 0 1-2.67 4.99L12 23l-6.33-4.22A6 6 0 0 1 3 13.79V3.8a1 1 0 0 1 .78-.97L12 1Zm4.45 7.4-5.36 5.36-2.83-2.83-1.41 1.41 4.24 4.25 6.78-6.78-1.42-1.41Z" />
        </svg>
        <p>{copy.privacy}</p>
      </div>
      <Close onClick={signing ? () => setVerifyOpen(false) : close} />
      <img className="ww-verify__art" src={coinsArt} alt="" />
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        {copy.title}
      </GradientText>
      <p className="ww-verify__lede">{props.registered ? copy.ledeRegistered : copy.lede}</p>
      <div className="ww-verify__connect ww-connect-wallet">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-verify__connect-main"
          data-testid="past-user-connect"
          disabled={signing}
          onClick={flow.connectWallet}
        >
          <span className="ww-verify__connect-icon">
            <Icon name="plugs-connected" size={20} color="var(--ink)" />
          </span>
          <span className="ww-verify__connect-text">
            <b>
              {wallet.account
                ? fmt(copy.connect.use, { address: shortL1Addr(wallet.account) })
                : copy.connect.title}
            </b>
            <span>
              {wallet.account
                ? fmt(copy.connect.connected, {
                    with: wallet.walletName
                      ? fmt(copy.connect.connectedWith, { name: wallet.walletName })
                      : "",
                  })
                : copy.connect.options}
            </span>
          </span>
          {!wallet.account && <Icon name="chevron-right" size={16} color="var(--text-secondary)" />}
        </button>
        {wallet.account && (
          <button
            type="button"
            className="zkm-btn-reset ww-verify__pill"
            data-testid="past-user-disconnect"
            disabled={signing}
            onClick={() => {
              if (same(wallet.account)) flow.type("")
              wallet.disconnect()
            }}
          >
            {copy.disconnect}
          </button>
        )}
      </div>
      <div className="ww-verify__or">
        <hr />
        <span>{copy.or}</span>
        <hr />
      </div>
      <PastUserAddressInput
        address={address}
        state={lookup}
        connected={same(wallet.account)}
        verdict={verdict}
        onAddress={flow.type}
        onRetry={flow.retry}
      />
      {state.error && (
        <p className="ww-invite__error" role="alert">
          {errorMessage(new WalletError(state.error))}
        </p>
      )}
      {lookup.kind === "found" && !screened.cleared && (
        <ScreeningNotice
          flow="past-user"
          verdict={screened.verdict}
          checkingCopy={copy.screening.checking}
          blockedFallback={copy.screening.blocked}
          errorCopy={copy.screening.unreachable}
          onRetry={screened.rescreen}
        />
      )}
      {lookup.kind === "found" && (
        <div className="ww-verify__sign">
          <PrimaryGradientButton
            title={signing ? copy.signing : copy.sign}
            testId="past-user-sign"
            isDisabled={signing || !screened.cleared}
            onClick={flow.sign}
          />
          <p className="ww-verify__note">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="var(--text-secondary)"
              aria-hidden
            >
              <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm1 9h-2v6h2v-6Zm0-4h-2v2h2V7Z" />
            </svg>
            {copy.signNote}
          </p>
        </div>
      )}
    </Modal>,
  )
}
